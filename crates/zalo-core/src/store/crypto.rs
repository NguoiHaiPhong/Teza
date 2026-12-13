use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use md5::{Digest, Md5};
use sha2::Sha256;
use std::path::{Path, PathBuf};

use crate::{data_dir, dpapi};

pub(super) const ENC_PREFIX: &str = "enc:v1:";
pub(super) const KEY_CHECK_VALUE: &str = "litechat-db-v1";

pub(super) struct DbCipher {
    cipher: Aes256Gcm,
    raw_key: [u8; 32],
    page_encrypted: bool,
}

fn volatile_zeroize(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        // SAFETY: `b` is a valid, aligned mutable reference to a byte inside `bytes`.
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

impl Drop for DbCipher {
    fn drop(&mut self) {
        volatile_zeroize(&mut self.raw_key);
    }
}

impl DbCipher {
    /// Create a v5 page-encrypted cipher: SQLite3MultipleCiphers ChaCha20-Poly1305
    /// encrypts every 4 KB page and WAL frame on disk using domain-separated 256-bit
    /// keys derived from `key`, while row values avoid redundant per-row AES-GCM + Base64
    /// overhead. Still transparently decrypts any legacy `enc:v1:` string if encountered.
    pub(super) fn from_raw_key_page_encrypted(key: &[u8; 32]) -> Self {
        Self {
            cipher: Aes256Gcm::new_from_slice(key).expect("32-byte AES-256 key"),
            raw_key: *key,
            page_encrypted: true,
        }
    }

    /// Legacy v4 row-level AES-256-GCM cipher (used for one-time v4 -> v5 migration).
    pub(super) fn from_raw_key_legacy_v4(key: &[u8; 32]) -> Self {
        Self {
            cipher: Aes256Gcm::new_from_slice(key).expect("32-byte AES-256 key"),
            raw_key: *key,
            page_encrypted: false,
        }
    }

    pub(super) fn raw_key(&self) -> &[u8; 32] {
        &self.raw_key
    }

    #[inline]
    pub(super) fn is_page_encrypted(&self) -> bool {
        self.page_encrypted
    }

    pub(super) fn meta_page_key(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"teza-sqlite3mc-meta-v5:");
        h.update(self.raw_key);
        h.finalize().into()
    }

    pub(super) fn hist_page_key(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"teza-sqlite3mc-hist-v5:");
        h.update(self.raw_key);
        h.finalize().into()
    }

    pub(super) fn meta_pragma_key(&self) -> String {
        teza_sqlite3mc::format_raw_hex_key(&self.meta_page_key())
    }

    pub(super) fn hist_pragma_key(&self) -> String {
        teza_sqlite3mc::format_raw_hex_key(&self.hist_page_key())
    }

    pub(super) fn key_path_for_db(db_path: &Path) -> PathBuf {
        let mut p = db_path.as_os_str().to_os_string();
        p.push(".key");
        PathBuf::from(p)
    }

    pub(super) fn load_or_create(db_path: &Path) -> Result<(Self, bool)> {
        let key_path = Self::key_path_for_db(db_path);
        if key_path.exists() {
            let sealed = std::fs::read_to_string(&key_path)
                .with_context(|| format!("Không đọc được tệp khóa {}", key_path.display()))?;
            let plain = dpapi::unprotect_secret(sealed.trim())
                .context("Không giải mã được khóa database bằng DPAPI")?;
            let raw = B64
                .decode(plain.trim())
                .context("Khóa database giải mã không hợp lệ")?;
            let key: [u8; 32] = raw
                .try_into()
                .map_err(|_| anyhow!("Độ dài khóa database không đúng 32 byte"))?;
            return Ok((Self::from_raw_key_page_encrypted(&key), true));
        }

        let mut key = [0u8; 32];
        getrandom::fill(&mut key).context("Không tạo được khóa ngẫu nhiên CSPRNG")?;
        let sealed = dpapi::protect_secret(&B64.encode(key))?;
        data_dir::write_private_atomic(&key_path, sealed.as_bytes())?;
        Ok((Self::from_raw_key_page_encrypted(&key), false))
    }

    pub(super) fn encrypt_str(&self, aad: &[u8], plain: &str) -> Result<String> {
        if self.page_encrypted {
            return Ok(plain.to_string());
        }
        self.encrypt_row_v4(aad, plain)
    }

    pub(super) fn encrypt_row_v4(&self, aad: &[u8], plain: &str) -> Result<String> {
        let mut nonce_bytes = [0u8; 12];
        getrandom::fill(&mut nonce_bytes).context("OS CSPRNG failure")?;
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ct = self
            .cipher
            .encrypt(
                nonce,
                Payload {
                    msg: plain.as_bytes(),
                    aad,
                },
            )
            .map_err(|_| anyhow!("Mã hóa bản ghi lịch sử thất bại"))?;
        let mut blob = Vec::with_capacity(12 + ct.len());
        blob.extend_from_slice(&nonce_bytes);
        blob.extend_from_slice(&ct);
        Ok(format!("{ENC_PREFIX}{}", B64.encode(blob)))
    }

    pub(super) fn encrypt_opt(&self, aad: &[u8], plain: Option<&str>) -> Result<Option<String>> {
        plain.map(|s| self.encrypt_str(aad, s)).transpose()
    }

    pub(super) fn decrypt_row_v4(&self, aad: &[u8], stored: &str) -> Result<String> {
        let rest = stored
            .strip_prefix(ENC_PREFIX)
            .ok_or_else(|| anyhow!("Dữ liệu chưa được mã hóa đúng định dạng"))?;
        let blob = B64
            .decode(rest.trim())
            .context("Base64 ciphertext không hợp lệ")?;
        if blob.len() < 12 + 16 {
            bail!("Bản ghi mã hóa quá ngắn hoặc bị hỏng");
        }
        let nonce = Nonce::from_slice(&blob[..12]);
        let pt = self
            .cipher
            .decrypt(
                nonce,
                Payload {
                    msg: &blob[12..],
                    aad,
                },
            )
            .map_err(|_| anyhow!("Giải mã lịch sử thất bại (sai khóa hoặc dữ liệu bị sửa đổi)"))?;
        String::from_utf8(pt).context("Dữ liệu giải mã không phải UTF-8 hợp lệ")
    }

    pub(super) fn decrypt_str(&self, aad: &[u8], stored: &str) -> Result<String> {
        if self.page_encrypted {
            if stored.starts_with(ENC_PREFIX) {
                return Ok(self
                    .decrypt_row_v4(aad, stored)
                    .unwrap_or_else(|_| stored.to_string()));
            }
            return Ok(stored.to_string());
        }
        self.decrypt_row_v4(aad, stored)
    }

    pub(super) fn decrypt_opt(&self, aad: &[u8], stored: Option<String>) -> Result<Option<String>> {
        stored.map(|s| self.decrypt_str(aad, &s)).transpose()
    }

    pub(super) fn decrypt_or_legacy(&self, aad: &[u8], value: &str) -> Result<String> {
        if value.starts_with(ENC_PREFIX) {
            if self.page_encrypted {
                Ok(self
                    .decrypt_row_v4(aad, value)
                    .unwrap_or_else(|_| value.to_string()))
            } else {
                self.decrypt_row_v4(aad, value)
            }
        } else {
            Ok(value.to_string())
        }
    }

    pub(super) fn keyed_translation_mac(&self, msg_id: &str, text: &str) -> String {
        let mut ipad = [0x36u8; 64];
        let mut opad = [0x5cu8; 64];
        for (i, &kb) in self.raw_key.iter().enumerate() {
            ipad[i] ^= kb;
            opad[i] ^= kb;
        }

        let mut inner = Md5::new();
        inner.update(ipad);
        inner.update(b"tr-v2:");
        inner.update(msg_id.as_bytes());
        inner.update(b"\0");
        inner.update(text.trim().as_bytes());
        let inner_digest = inner.finalize();

        let mut outer = Md5::new();
        outer.update(opad);
        outer.update(inner_digest);
        let out = outer.finalize();
        out.iter().fold(String::with_capacity(32), |mut acc, b| {
            use std::fmt::Write;
            let _ = write!(acc, "{b:02x}");
            acc
        })
    }
}

pub(super) fn thread_aad(thread_id: &str) -> Vec<u8> {
    format!("thread:{thread_id}").into_bytes()
}

pub(super) fn msg_aad(thread_id: &str, msg_id: &str) -> Vec<u8> {
    format!("msg:{thread_id}:{msg_id}").into_bytes()
}

pub(super) fn folder_aad(folder_id: &str) -> Vec<u8> {
    format!("folder:{folder_id}").into_bytes()
}

pub(super) fn translation_aad(msg_id: &str, target_lang: &str) -> Vec<u8> {
    format!("tr:{msg_id}:{target_lang}").into_bytes()
}

pub(super) fn message_media_aad(thread_id: &str, msg_id: &str, variant: &str) -> Vec<u8> {
    format!("msg_media:{thread_id}:{msg_id}:{variant}").into_bytes()
}

pub(super) fn ai_msg_aad(id: &str) -> Vec<u8> {
    format!("ai_msg:{id}").into_bytes()
}

pub(super) fn ai_session_aad(id: &str) -> Vec<u8> {
    format!("ai_session:{id}").into_bytes()
}

pub(super) fn sched_aad(id: &str) -> Vec<u8> {
    format!("sched:{id}").into_bytes()
}

pub(super) fn api_audit_aad(id: i64) -> Vec<u8> {
    format!("api_audit:{id}").into_bytes()
}

pub(super) fn api_idem_aad(client_id: &str, idem_key: &str) -> Vec<u8> {
    format!("api_idem:{client_id}:{idem_key}").into_bytes()
}

pub(super) fn quick_message_aad(id: i64) -> Vec<u8> {
    format!("quick_msg:{id}").into_bytes()
}
