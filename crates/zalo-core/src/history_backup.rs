//! Encrypted local chat history export/import (`.tezabak`, `TZHB` v1 container).
//!
//! ## Container Format (`TZHB` v1 — zero plaintext on disk, AEAD header binding, zip-bomb safe)
//! - Header (exact 37 bytes):
//!   - `[0..4]`   `magic`: `b"TZHB"` (4 bytes)
//!   - `[4]`      `version`: `1u8` (1 byte)
//!   - `[5..9]`   `kdf_iters`: `u32` big-endian (`600_000`; import enforces `100_000..=5_000_000`)
//!   - `[9..25]`  `salt`: `[u8; 16]` OS CSPRNG random bytes
//!   - `[25..37]` `nonce`: `[u8; 12]` OS CSPRNG random bytes
//! - KDF: `PBKDF2-HMAC-SHA256(passphrase.as_bytes(), &salt, kdf_iters) -> [u8; 32]`
//! - Cipher: `AES-256-GCM` with `Payload { msg: &gzip_json_bytes, aad: &header_37_bytes }`
//! - Decompression on import: `GzDecoder` wrapped in `Read::take(128 * 1024 * 1024 + 1)`,
//!   strictly rejecting any decompressed payload exceeding 128 MiB.

use std::io::{Cursor, Read, Write};
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::chat::{MessageDto, ThreadDto};
use crate::data_dir;
use crate::gdrive::MIN_VAULT_PASSPHRASE_LEN;
use crate::media_vault::constant_time_eq;
use crate::store::MessageStore;

pub const TEZABAK_MAGIC: &[u8; 4] = b"TZHB";
pub const TEZABAK_FORMAT_VERSION: u8 = 1;
pub const TEZABAK_ARCHIVE_JSON_VERSION: u32 = 1;
pub const TEZABAK_HEADER_LEN: usize = 37;
pub const TEZABAK_GCM_TAG_LEN: usize = 16;
pub const TEZABAK_DEFAULT_KDF_ITERS: u32 = 600_000;
pub const TEZABAK_MIN_KDF_ITERS: u32 = 100_000;
pub const TEZABAK_MAX_KDF_ITERS: u32 = 5_000_000;
pub const TEZABAK_MAX_DECOMPRESSED_BYTES: u64 = 128 * 1024 * 1024;
pub const MIN_BACKUP_PASSPHRASE_LEN: usize = MIN_VAULT_PASSPHRASE_LEN;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LocalHistoryExportResultDto {
    pub cancelled: bool,
    pub path: Option<String>,
    pub thread_count: usize,
    pub message_count: usize,
    pub bytes_written: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LocalHistoryImportResultDto {
    pub cancelled: bool,
    pub path: Option<String>,
    pub imported_threads: usize,
    pub imported_messages: usize,
    pub skipped_messages: usize,
}

/// Inner JSON payload stored strictly inside gzip + AES-256-GCM encryption (never plaintext on disk).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalHistoryArchiveV1 {
    pub format_version: u32,
    pub exported_at_ms: i64,
    pub account_uid_hash: String,
    pub scope_thread_id: Option<String>,
    pub threads: Vec<ThreadDto>,
    pub messages: Vec<MessageDto>,
}

fn volatile_zeroize(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        // SAFETY: `b` is a valid, aligned mutable reference to a single byte inside `bytes`.
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    std::sync::atomic::compiler_fence(Ordering::SeqCst);
}

pub fn clean_uid_for_hash(raw_uid: &str) -> String {
    raw_uid
        .trim()
        .split('_')
        .next()
        .unwrap_or(raw_uid.trim())
        .trim()
        .to_string()
}

/// Lowercase hex SHA-256 of `clean_uid(self_uid)` (empty string when `self_uid` is empty).
/// Stored strictly inside the encrypted payload, NEVER in the unencrypted header.
pub fn compute_account_uid_hash(raw_uid: &str) -> String {
    let clean = clean_uid_for_hash(raw_uid);
    if clean.is_empty() {
        return String::new();
    }
    let digest = Sha256::digest(clean.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(out, "{b:02x}");
    }
    out
}

pub fn validate_backup_passphrase(passphrase: &str) -> Result<()> {
    if passphrase.trim().is_empty() || passphrase.chars().count() < MIN_BACKUP_PASSPHRASE_LEN {
        bail!("Mật khẩu mã hóa phải có ít nhất {MIN_BACKUP_PASSPHRASE_LEN} ký tự");
    }
    Ok(())
}

fn derive_tezabak_key(passphrase: &str, salt: &[u8; 16], kdf_iters: u32) -> Result<[u8; 32]> {
    let iters = NonZeroU32::new(kdf_iters)
        .ok_or_else(|| anyhow!("Số vòng KDF không hợp lệ"))?;
    let mut key = [0u8; 32];
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA256,
        iters,
        salt,
        passphrase.as_bytes(),
        &mut key,
    );
    Ok(key)
}

fn build_header(kdf_iters: u32, salt: &[u8; 16], nonce: &[u8; 12]) -> [u8; TEZABAK_HEADER_LEN] {
    let mut header = [0u8; TEZABAK_HEADER_LEN];
    header[0..4].copy_from_slice(TEZABAK_MAGIC);
    header[4] = TEZABAK_FORMAT_VERSION;
    header[5..9].copy_from_slice(&kdf_iters.to_be_bytes());
    header[9..25].copy_from_slice(salt);
    header[25..37].copy_from_slice(nonce);
    header
}

/// Seal raw gzip bytes into a `TZHB` v1 encrypted container using `kdf_iters` PBKDF2-HMAC-SHA256 rounds.
pub(crate) fn seal_gzip_bytes_with_iters(
    gzip_bytes: &[u8],
    passphrase: &str,
    kdf_iters: u32,
) -> Result<Vec<u8>> {
    validate_backup_passphrase(passphrase)?;
    if !(TEZABAK_MIN_KDF_ITERS..=TEZABAK_MAX_KDF_ITERS).contains(&kdf_iters) {
        bail!(
            "Số vòng KDF không nằm trong giới hạn cho phép ({TEZABAK_MIN_KDF_ITERS}..={TEZABAK_MAX_KDF_ITERS})"
        );
    }

    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    getrandom::fill(&mut salt).map_err(|e| anyhow!("OS CSPRNG lỗi khi tạo salt: {e}"))?;
    getrandom::fill(&mut nonce_bytes).map_err(|e| anyhow!("OS CSPRNG lỗi khi tạo nonce: {e}"))?;

    let header = build_header(kdf_iters, &salt, &nonce_bytes);
    let mut key = derive_tezabak_key(passphrase, &salt, kdf_iters)?;
    let cipher = Aes256Gcm::new_from_slice(&key).expect("32-byte AES-256-GCM key");
    let enc_res = cipher.encrypt(
        Nonce::from_slice(&nonce_bytes),
        Payload {
            msg: gzip_bytes,
            aad: &header,
        },
    );
    volatile_zeroize(&mut key);
    let ciphertext = enc_res.map_err(|_| anyhow!("Mã hóa gói lịch sử thất bại"))?;

    let mut out = Vec::with_capacity(TEZABAK_HEADER_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

fn ensure_archive_json_within_limit(json_len: usize, max_bytes: u64) -> Result<()> {
    if (json_len as u64) > max_bytes {
        let size_mib = json_len as f64 / (1024.0 * 1024.0);
        let max_mib = max_bytes / (1024 * 1024);
        bail!(
            "Dữ liệu lịch sử sao lưu ({size_mib:.1} MiB) vượt quá giới hạn tối đa {max_mib} MiB của định dạng .tezabak. Hãy xuất theo từng cuộc trò chuyện riêng lẻ."
        );
    }
    Ok(())
}

/// Serialize, gzip-compress, and encrypt a `LocalHistoryArchiveV1` into a `TZHB` v1 `.tezabak` blob
/// using an explicit PBKDF2 iteration count (`100_000..=5_000_000`).
pub fn seal_archive_bytes_with_iters(
    archive: &LocalHistoryArchiveV1,
    passphrase: &str,
    kdf_iters: u32,
) -> Result<Vec<u8>> {
    validate_backup_passphrase(passphrase)?;
    let mut json_bytes = serde_json::to_vec(archive)
        .context("Không thể tuần tự hóa dữ liệu lịch sử để sao lưu")?;
    if let Err(err) = ensure_archive_json_within_limit(json_bytes.len(), TEZABAK_MAX_DECOMPRESSED_BYTES) {
        volatile_zeroize(&mut json_bytes);
        return Err(err);
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    let write_res = encoder.write_all(&json_bytes);
    volatile_zeroize(&mut json_bytes);
    write_res.context("Không thể nén dữ liệu lịch sử")?;
    let gzip_bytes = encoder
        .finish()
        .context("Không thể hoàn tất nén gzip cho gói lịch sử")?;
    seal_gzip_bytes_with_iters(&gzip_bytes, passphrase, kdf_iters)
}

/// Serialize, gzip-compress, and encrypt a `LocalHistoryArchiveV1` into a `TZHB` v1 `.tezabak` blob
/// with the default 600,000 PBKDF2-HMAC-SHA256 iterations.
pub fn seal_archive_bytes(archive: &LocalHistoryArchiveV1, passphrase: &str) -> Result<Vec<u8>> {
    seal_archive_bytes_with_iters(archive, passphrase, TEZABAK_DEFAULT_KDF_ITERS)
}

/// Decrypt, verify AEAD header binding, decompress (strict 128 MiB cap), parse, and verify
/// account UID hash of a `TZHB` v1 `.tezabak` container.
pub fn open_archive_bytes(
    blob: &[u8],
    passphrase: &str,
    expected_self_uid: Option<&str>,
) -> Result<LocalHistoryArchiveV1> {
    validate_backup_passphrase(passphrase)?;

    if blob.len() < TEZABAK_HEADER_LEN + TEZABAK_GCM_TAG_LEN {
        bail!("Tệp sao lưu bị hỏng hoặc không đầy đủ dữ liệu (.tezabak)");
    }
    let header = &blob[..TEZABAK_HEADER_LEN];
    if &header[0..4] != TEZABAK_MAGIC {
        bail!("Tệp sao lưu không đúng định dạng Teza (.tezabak)");
    }
    let version = header[4];
    if version != TEZABAK_FORMAT_VERSION {
        bail!("Phiên bản tệp sao lưu ({version}) không được hỗ trợ");
    }
    let kdf_iters = u32::from_be_bytes([header[5], header[6], header[7], header[8]]);
    if !(TEZABAK_MIN_KDF_ITERS..=TEZABAK_MAX_KDF_ITERS).contains(&kdf_iters) {
        bail!("Tham số KDF trong tệp sao lưu không hợp lệ ({kdf_iters})");
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&header[9..25]);
    let mut nonce_bytes = [0u8; 12];
    nonce_bytes.copy_from_slice(&header[25..37]);

    let mut key = derive_tezabak_key(passphrase, &salt, kdf_iters)?;
    let cipher = Aes256Gcm::new_from_slice(&key).expect("32-byte AES-256-GCM key");
    let dec_res = cipher.decrypt(
        Nonce::from_slice(&nonce_bytes),
        Payload {
            msg: &blob[TEZABAK_HEADER_LEN..],
            aad: header,
        },
    );
    volatile_zeroize(&mut key);
    let gzip_bytes =
        dec_res.map_err(|_| anyhow!("Sai mật khẩu giải mã hoặc tệp sao lưu bị hỏng"))?;

    // Strict 128 MiB zip-bomb cap using `GzDecoder` wrapped in `Read::take(128 MiB + 1)`.
    let decoder = GzDecoder::new(Cursor::new(gzip_bytes));
    let mut limited = decoder.take(TEZABAK_MAX_DECOMPRESSED_BYTES + 1);
    let mut plain_json = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let n = limited
            .read(&mut chunk)
            .map_err(|e| anyhow!("Không thể giải nén tệp sao lưu (dữ liệu gzip lỗi): {e}"))?;
        if n == 0 {
            break;
        }
        if (plain_json.len() as u64).saturating_add(n as u64) > TEZABAK_MAX_DECOMPRESSED_BYTES {
            volatile_zeroize(&mut plain_json);
            volatile_zeroize(&mut chunk);
            bail!("Tệp sao lưu giải nén vượt quá giới hạn an toàn 128 MiB");
        }
        plain_json.extend_from_slice(&chunk[..n]);
    }
    volatile_zeroize(&mut chunk);

    let parsed = serde_json::from_slice::<LocalHistoryArchiveV1>(&plain_json);
    volatile_zeroize(&mut plain_json);
    let archive = parsed.map_err(|e| anyhow!("Nội dung gói sao lưu không hợp lệ: {e}"))?;

    if archive.format_version != TEZABAK_ARCHIVE_JSON_VERSION {
        bail!(
            "Phiên bản nội dung gói sao lưu ({}) không được hỗ trợ",
            archive.format_version
        );
    }

    if let Some(expected_uid) = expected_self_uid
        .map(clean_uid_for_hash)
        .filter(|s| !s.is_empty())
    {
        let expected_hash = compute_account_uid_hash(&expected_uid);
        let archive_hash = archive.account_uid_hash.trim().to_ascii_lowercase();
        if archive_hash.is_empty()
            || !constant_time_eq(expected_hash.as_bytes(), archive_hash.as_bytes())
        {
            bail!("Tệp sao lưu thuộc tài khoản Zalo khác và không khớp tài khoản hiện tại");
        }
    }

    Ok(archive)
}

/// Write sealed `.tezabak` bytes atomically to `<target>.tmp`, fsync, and rename onto `<target>`.
pub fn write_tezabak_atomic(target: &Path, sealed_bytes: &[u8]) -> Result<u64> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            data_dir::ensure_private_dir(parent)?;
        }
    }
    let mut tmp_os = target.as_os_str().to_os_string();
    tmp_os.push(".tmp");
    let tmp_path = PathBuf::from(tmp_os);

    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = opts
        .open(&tmp_path)
        .with_context(|| format!("Không thể tạo tệp tạm {}", tmp_path.display()))?;
    if let Err(err) = file.write_all(sealed_bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err).with_context(|| format!("Ghi tệp tạm thất bại: {}", tmp_path.display()));
    }
    drop(file);

    if let Err(err) = std::fs::rename(&tmp_path, target) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err)
            .with_context(|| format!("Không thể lưu tệp sao lưu tới {}", target.display()));
    }

    Ok(sealed_bytes.len() as u64)
}

/// Build an in-memory `LocalHistoryArchiveV1` from `MessageStore` (paginated, zero message drops).
pub fn build_archive_from_store(
    store: &MessageStore,
    self_uid: &str,
    scope_thread_id: Option<&str>,
) -> Result<LocalHistoryArchiveV1> {
    let clean_scope = scope_thread_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (threads, messages) = store.export_local_history_data(clean_scope.as_deref())?;
    let resolved_scope = clean_scope.map(|_| {
        threads
            .first()
            .map(|t| t.id.clone())
            .unwrap_or_default()
    });
    Ok(LocalHistoryArchiveV1 {
        format_version: TEZABAK_ARCHIVE_JSON_VERSION,
        exported_at_ms: chrono::Utc::now().timestamp_millis(),
        account_uid_hash: compute_account_uid_hash(self_uid),
        scope_thread_id: resolved_scope.filter(|s| !s.is_empty()),
        threads,
        messages,
    })
}

/// Export local history from `MessageStore` directly to an encrypted `.tezabak` file atomically.
pub fn export_store_to_tezabak_file_with_iters(
    store: &MessageStore,
    self_uid: &str,
    scope_thread_id: Option<&str>,
    passphrase: &str,
    target_path: &Path,
    kdf_iters: u32,
) -> Result<LocalHistoryExportResultDto> {
    validate_backup_passphrase(passphrase)?;
    let archive = build_archive_from_store(store, self_uid, scope_thread_id)?;
    let thread_count = archive.threads.len();
    let message_count = archive.messages.len();
    let sealed = seal_archive_bytes_with_iters(&archive, passphrase, kdf_iters)?;
    let bytes_written = write_tezabak_atomic(target_path, &sealed)?;
    Ok(LocalHistoryExportResultDto {
        cancelled: false,
        path: Some(target_path.to_string_lossy().into_owned()),
        thread_count,
        message_count,
        bytes_written,
    })
}

/// Export local history from `MessageStore` directly to an encrypted `.tezabak` file using default
/// 600,000 PBKDF2-HMAC-SHA256 iterations.
pub fn export_store_to_tezabak_file(
    store: &MessageStore,
    self_uid: &str,
    scope_thread_id: Option<&str>,
    passphrase: &str,
    target_path: &Path,
) -> Result<LocalHistoryExportResultDto> {
    export_store_to_tezabak_file_with_iters(
        store,
        self_uid,
        scope_thread_id,
        passphrase,
        target_path,
        TEZABAK_DEFAULT_KDF_ITERS,
    )
}

/// Read, decrypt, validate, and idempotently import a `.tezabak` file into `MessageStore`.
pub fn import_tezabak_file_into_store(
    store: &mut MessageStore,
    expected_self_uid: Option<&str>,
    passphrase: &str,
    source_path: &Path,
) -> Result<LocalHistoryImportResultDto> {
    validate_backup_passphrase(passphrase)?;
    let blob = std::fs::read(source_path)
        .with_context(|| format!("Không thể đọc tệp sao lưu {}", source_path.display()))?;
    let archive = open_archive_bytes(&blob, passphrase, expected_self_uid)?;
    let stats = store.import_local_history_data(&archive.threads, &archive.messages)?;
    Ok(LocalHistoryImportResultDto {
        cancelled: false,
        path: Some(source_path.to_string_lossy().into_owned()),
        imported_threads: stats.imported_threads,
        imported_messages: stats.imported_messages,
        skipped_messages: stats.skipped_messages,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{MessageDto, ReactionActorSummary, ReactionSummary, ThreadDto, ThreadKind};
    use crate::store::MessageStore;

    fn temp_dir(label: &str) -> PathBuf {
        let mut rnd = [0u8; 6];
        let _ = getrandom::fill(&mut rnd);
        let hex: String = rnd.iter().map(|b| format!("{b:02x}")).collect();
        let dir = std::env::temp_dir().join(format!("teza-tezabak-{label}-{hex}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    fn sample_thread_and_messages() -> (ThreadDto, Vec<MessageDto>) {
        let base_ts = chrono::Utc::now().timestamp_millis() - 10_000;
        let thread = ThreadDto {
            id: "10001".into(),
            title: "Sếp An".into(),
            original_name: "Nguyễn Văn An".into(),
            alias: "Sếp An".into(),
            avatar: "https://s120-ava-talk.zadn.vn/a.jpg".into(),
            kind: ThreadKind::Direct,
            last_preview: "Hẹn gặp sáng mai".into(),
            last_ts: base_ts + 2_000,
            unread_count: 1,
            is_pinned: true,
            is_muted: false,
            last_read_in_ts: base_ts + 1_000,
            peer_read_ts: base_ts + 1_500,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 86_400_000,
        };
        let msgs = vec![
            MessageDto {
                msg_id: "m101".into(),
                cli_msg_id: Some("1735000001000".into()),
                thread_id: "10001".into(),
                sender_id: "10001".into(),
                sender_name: "Nguyễn Văn An".into(),
                text: "Gửi em báo cáo nhé".into(),
                msg_type: "share.file".into(),
                ts: base_ts + 1_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: true,
                quote: None,
                reactions: vec![ReactionSummary {
                    emoji: "❤️".into(),
                    count: 2,
                    me: true,
                }],
                attachment_url: Some("https://f10-zpg-r.zdn.vn/bao_cao.pdf".into()),
                attachment_name: Some("bao_cao_q4.pdf".into()),
                mentions: vec![],
                group_layout_id: None,
                urgency: 1,
                duration_ms: None,
                thumb_url: None,
                reaction_actors: vec![ReactionActorSummary {
                    actor_id: "me".into(),
                    emoji: "❤️".into(),
                    count: 2,
                    me: true,
                }],
                text_styles: None,
                ttl_ms: 86_400_000,
                saved_path: None,
            },
            MessageDto {
                msg_id: "m102".into(),
                cli_msg_id: Some("1735000002000".into()),
                thread_id: "10001".into(),
                sender_id: "self_999".into(),
                sender_name: "Bạn".into(),
                text: "Hẹn gặp sáng mai".into(),
                msg_type: "webchat".into(),
                ts: base_ts + 2_000,
                is_outgoing: true,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: vec![],
                attachment_url: None,
                attachment_name: None,
                mentions: vec![],
                group_layout_id: None,
                urgency: 0,
                duration_ms: None,
                thumb_url: None,
                reaction_actors: vec![],
                text_styles: None,
                ttl_ms: 604_800_000,
                saved_path: None,
            },
        ];
        (thread, msgs)
    }

    #[test]
    fn tezabak_roundtrip_export_import_and_idempotent_reimport_preserves_rich_fields() {
        let dir = temp_dir("roundtrip");
        let src_db = dir.join("src_history.db");
        let dst_db = dir.join("dst_history.db");
        let bak_path = dir.join("backup.tezabak");
        let passphrase = "SuperSecret!Pass2026";
        let self_uid = "999888777_1";

        let (thread, msgs) = sample_thread_and_messages();
        {
            let mut src = MessageStore::open(&src_db).unwrap();
            src.upsert_thread(&thread).unwrap();
            for m in &msgs {
                src.upsert_message(m).unwrap();
            }

            // Export using full default 600,000 PBKDF2 iterations!
            let export_res = export_store_to_tezabak_file(
                &src,
                self_uid,
                None,
                passphrase,
                &bak_path,
            )
            .unwrap();
            assert!(!export_res.cancelled);
            assert_eq!(export_res.thread_count, 1);
            assert_eq!(export_res.message_count, 2);
            assert!(export_res.bytes_written > TEZABAK_HEADER_LEN as u64);
        }

        // Verify raw container header format and zero plaintext leakage on disk.
        let raw_bytes = std::fs::read(&bak_path).unwrap();
        assert_eq!(&raw_bytes[0..4], TEZABAK_MAGIC);
        assert_eq!(raw_bytes[4], TEZABAK_FORMAT_VERSION);
        assert_eq!(
            u32::from_be_bytes([raw_bytes[5], raw_bytes[6], raw_bytes[7], raw_bytes[8]]),
            TEZABAK_DEFAULT_KDF_ITERS
        );
        let raw_lossy = String::from_utf8_lossy(&raw_bytes);
        assert!(!raw_lossy.contains("999888777"));
        assert!(!raw_lossy.contains("Sếp An"));
        assert!(!raw_lossy.contains("bao_cao_q4.pdf"));
        assert!(!bak_path.with_extension("tezabak.tmp").exists());

        // Import into a brand new empty store.
        let mut dst = MessageStore::open(&dst_db).unwrap();
        let imp1 = import_tezabak_file_into_store(&mut dst, Some("999888777"), passphrase, &bak_path)
            .unwrap();
        assert!(!imp1.cancelled);
        assert_eq!(imp1.imported_threads, 1);
        assert_eq!(imp1.imported_messages, 2);
        assert_eq!(imp1.skipped_messages, 0);

        let restored_thread = dst.get_thread_by_id("10001").unwrap().unwrap();
        assert_eq!(restored_thread.alias, "Sếp An");
        assert_eq!(restored_thread.original_name, "Nguyễn Văn An");
        assert_eq!(restored_thread.title, "Sếp An");
        assert_eq!(restored_thread.ttl_ms, 86_400_000);
        assert_eq!(restored_thread.peer_read_ts, thread.peer_read_ts);
        assert_eq!(restored_thread.last_read_in_ts, thread.last_read_in_ts);
        assert!(restored_thread.is_pinned);

        let restored_m1 = dst.get_message("10001", "m101").unwrap().unwrap();
        assert_eq!(restored_m1.ttl_ms, 86_400_000);
        assert_eq!(restored_m1.attachment_name.as_deref(), Some("bao_cao_q4.pdf"));
        assert_eq!(restored_m1.reactions.len(), 1);
        assert_eq!(restored_m1.reactions[0].emoji, "❤️");
        assert_eq!(restored_m1.reactions[0].count, 2);
        assert!(restored_m1.reactions[0].me);
        assert!(restored_m1.is_pinned);

        let restored_m2 = dst.get_message("10001", "m102").unwrap().unwrap();
        assert_eq!(restored_m2.ttl_ms, 604_800_000);

        // Idempotent re-import must skip all identical messages and avoid duplicating rows.
        let imp2 = import_tezabak_file_into_store(&mut dst, Some("999888777"), passphrase, &bak_path)
            .unwrap();
        assert_eq!(imp2.imported_threads, 0);
        assert_eq!(imp2.imported_messages, 0);
        assert_eq!(imp2.skipped_messages, 2);

        // Sparser archive must NEVER downgrade richer local message rows.
        let sparse_archive = LocalHistoryArchiveV1 {
            format_version: 1,
            exported_at_ms: 1_735_000_003_000,
            account_uid_hash: compute_account_uid_hash("999888777"),
            scope_thread_id: Some("10001".into()),
            threads: vec![ThreadDto {
                id: "10001".into(),
                title: "10001".into(),
                kind: ThreadKind::Direct,
                ttl_ms: 0,
                ..Default::default()
            }],
            messages: vec![MessageDto {
                msg_id: "m101".into(),
                thread_id: "10001".into(),
                sender_id: "10001".into(),
                sender_name: "10001".into(),
                text: "Gửi em báo cáo nhé".into(),
                msg_type: "webchat".into(),
                ts: 1_735_000_001_000,
                ttl_ms: 0,
                attachment_name: None,
                reactions: vec![],
                ..Default::default()
            }],
        };
        let sparse_blob =
            seal_archive_bytes_with_iters(&sparse_archive, passphrase, TEZABAK_MIN_KDF_ITERS)
                .unwrap();
        let sparse_path = dir.join("sparse.tezabak");
        write_tezabak_atomic(&sparse_path, &sparse_blob).unwrap();
        let imp3 =
            import_tezabak_file_into_store(&mut dst, Some("999888777"), passphrase, &sparse_path)
                .unwrap();
        assert_eq!(imp3.imported_threads, 0);
        assert_eq!(imp3.imported_messages, 0);
        assert_eq!(imp3.skipped_messages, 1);
        let still_rich = dst.get_message("10001", "m101").unwrap().unwrap();
        assert_eq!(still_rich.attachment_name.as_deref(), Some("bao_cao_q4.pdf"));
        assert_eq!(still_rich.ttl_ms, 86_400_000);
        assert_eq!(still_rich.reactions.len(), 1);

        drop(dst);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tezabak_scoped_thread_export_and_pagination_never_drops_messages() {
        let dir = temp_dir("scoped");
        let db = dir.join("hist.db");
        let mut store = MessageStore::open(&db).unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "10001".into(),
                title: "Alpha".into(),
                kind: ThreadKind::Direct,
                last_ts: 5000,
                ..Default::default()
            })
            .unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "20002".into(),
                title: "Beta".into(),
                kind: ThreadKind::Direct,
                last_ts: 5000,
                ..Default::default()
            })
            .unwrap();
        // Insert 2,105 messages in thread 10001 (> EXPORT_PAGE_SIZE=2000) including identical timestamps!
        let mut batch = Vec::with_capacity(2106);
        for i in 0..2105 {
            batch.push(MessageDto {
                msg_id: format!("m_{i:05}"),
                thread_id: "10001".into(),
                sender_id: "10001".into(),
                sender_name: "Alpha".into(),
                text: format!("msg #{i}"),
                msg_type: "webchat".into(),
                ts: 1_735_000_000_000 + (i / 10) as i64, // 10 msgs share each timestamp
                ..Default::default()
            });
        }
        batch.push(MessageDto {
            msg_id: "other_1".into(),
            thread_id: "20002".into(),
            sender_id: "20002".into(),
            sender_name: "Beta".into(),
            text: "other thread".into(),
            msg_type: "webchat".into(),
            ts: 1_735_000_000_500,
            ..Default::default()
        });
        store.upsert_messages_batch(&batch).unwrap();

        let scoped = build_archive_from_store(&store, "555", Some("10001")).unwrap();
        assert_eq!(scoped.scope_thread_id.as_deref(), Some("10001"));
        assert_eq!(scoped.threads.len(), 1);
        assert_eq!(scoped.messages.len(), 2105);
        assert!(scoped.messages.iter().all(|m| m.thread_id == "10001"));

        let full = build_archive_from_store(&store, "555", None).unwrap();
        assert_eq!(full.scope_thread_id, None);
        assert_eq!(full.threads.len(), 2);
        assert_eq!(full.messages.len(), 2106);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tezabak_security_rejects_wrong_passphrase_tampered_header_bad_magic_iters_uid_and_zipbomb() {
        let (thread, msgs) = sample_thread_and_messages();
        let archive = LocalHistoryArchiveV1 {
            format_version: 1,
            exported_at_ms: 1_735_000_010_000,
            account_uid_hash: compute_account_uid_hash("111222333"),
            scope_thread_id: None,
            threads: vec![thread],
            messages: msgs,
        };
        let passphrase = "CorrectHorsePassword99";
        let sealed =
            seal_archive_bytes_with_iters(&archive, passphrase, TEZABAK_MIN_KDF_ITERS).unwrap();

        // 1. Short passphrase rejected on both seal & open.
        assert!(seal_archive_bytes(&archive, "short7!").is_err());
        assert!(open_archive_bytes(&sealed, "short7!", Some("111222333")).is_err());

        // 2. Wrong passphrase rejected with clear error.
        let wrong_err = open_archive_bytes(&sealed, "WrongHorsePassword99", Some("111222333"))
            .unwrap_err()
            .to_string();
        assert!(
            wrong_err.contains("Sai mật khẩu giải mã"),
            "unexpected wrong passphrase error: {wrong_err}"
        );

        // 3. Tampered header byte (e.g. flipping a nonce or salt byte) fails AAD verification.
        let mut tampered_nonce = sealed.clone();
        tampered_nonce[30] ^= 0x01;
        let aad_err = open_archive_bytes(&tampered_nonce, passphrase, Some("111222333"))
            .unwrap_err()
            .to_string();
        assert!(aad_err.contains("Sai mật khẩu giải mã"));

        let mut tampered_salt = sealed.clone();
        tampered_salt[12] ^= 0x80;
        assert!(open_archive_bytes(&tampered_salt, passphrase, Some("111222333")).is_err());

        // 4. Invalid magic rejected.
        let mut bad_magic = sealed.clone();
        bad_magic[0] = b'X';
        let magic_err = open_archive_bytes(&bad_magic, passphrase, Some("111222333"))
            .unwrap_err()
            .to_string();
        assert!(magic_err.contains("không đúng định dạng"));

        // 5. Invalid version rejected.
        let mut bad_ver = sealed.clone();
        bad_ver[4] = 2;
        assert!(open_archive_bytes(&bad_ver, passphrase, Some("111222333")).is_err());

        // 6. Out-of-bounds KDF iterations rejected (< 100_000 and > 5_000_000).
        let mut low_iters = sealed.clone();
        low_iters[5..9].copy_from_slice(&99_999u32.to_be_bytes());
        let low_err = open_archive_bytes(&low_iters, passphrase, Some("111222333"))
            .unwrap_err()
            .to_string();
        assert!(low_err.contains("KDF"));

        let mut high_iters = sealed.clone();
        high_iters[5..9].copy_from_slice(&5_000_001u32.to_be_bytes());
        let high_err = open_archive_bytes(&high_iters, passphrase, Some("111222333"))
            .unwrap_err()
            .to_string();
        assert!(high_err.contains("KDF"));

        // 7. Cross-account UID hash mismatch rejected.
        let uid_err = open_archive_bytes(&sealed, passphrase, Some("999888777"))
            .unwrap_err()
            .to_string();
        assert!(
            uid_err.contains("tài khoản Zalo khác"),
            "unexpected cross-account error: {uid_err}"
        );

        // 8. >128 MiB zip-bomb rejected cleanly without OOM.
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        let zero_block = vec![b' '; 1024 * 1024]; // 1 MiB block of ASCII spaces
        for _ in 0..129 {
            gz.write_all(&zero_block).unwrap();
        }
        let bomb_gz = gz.finish().unwrap();
        assert!(
            bomb_gz.len() < 1024 * 1024,
            "compressed bomb should be tiny (<1 MiB), got {} bytes",
            bomb_gz.len()
        );
        let bomb_sealed =
            seal_gzip_bytes_with_iters(&bomb_gz, passphrase, TEZABAK_MIN_KDF_ITERS).unwrap();
        let bomb_err = open_archive_bytes(&bomb_sealed, passphrase, Some("111222333"))
            .unwrap_err()
            .to_string();
        assert!(
            bomb_err.contains("128 MiB"),
            "expected 128 MiB zip-bomb rejection error, got: {bomb_err}"
        );

        // 9. Export size guard refuses JSON payloads exceeding TEZABAK_MAX_DECOMPRESSED_BYTES
        // so export never writes an archive that open_archive_bytes would reject on import.
        assert!(ensure_archive_json_within_limit(
            TEZABAK_MAX_DECOMPRESSED_BYTES as usize,
            TEZABAK_MAX_DECOMPRESSED_BYTES
        )
        .is_ok());
        let export_limit_err = ensure_archive_json_within_limit(
            (TEZABAK_MAX_DECOMPRESSED_BYTES as usize) + 1,
            TEZABAK_MAX_DECOMPRESSED_BYTES,
        )
        .unwrap_err()
        .to_string();
        assert!(
            export_limit_err.contains("128 MiB"),
            "expected clear 128 MiB export size limit error, got: {export_limit_err}"
        );
    }
}
