use crate::call_recordings::CallRecordingsStore;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex as AsyncMutex;
use zalo_core::data_dir::{ensure_private_dir, write_private_atomic};
use zalo_core::relay::RelayConfig;

pub const STT_RUNTIME_PACK_VERSION: &str = "tinyasr_v1";
pub const STT_WORKER_EXE_NAME: &str = if cfg!(target_os = "windows") {
    "teza-stt-worker.exe"
} else {
    "teza-stt-worker"
};
pub const STT_WORKER_ZIP_URL: &str =
    "https://github.com/NguoiHaiPhong/Teza/releases/download/stt-runtime-v1/Teza-STT-Worker-x64.zip";
pub const STT_HF_MODELS_BASE: &str =
    "https://huggingface.co/TelegramMessenger/TinyASR/resolve/fd84d0d9d53869464859e521b7e783ddae89f056/models";

pub const STT_VAD_FILE: &str = "silero_vad.onnx.gz";
pub const STT_VAD_EST_BYTES: u64 = 1_250_000;
pub const STT_PARA_FILE: &str = "tinypar.tpar.gz";
pub const STT_PARA_EST_BYTES: u64 = 720_000;
pub const STT_WORKER_EST_BYTES: u64 = 1_800_000;

pub const STT_AUTO_PREFETCH_LANGS: &[&str] = &["vi", "en"];
pub const STT_PREFETCH_MIN_DISK_FREE_BYTES: u64 = 1_500_000_000; // 1.5 GB
pub const STT_PREFETCH_MIN_EWMA_BPS: u64 = 750 * 1024; // ~6 Mbps
pub const STT_PREFETCH_THROTTLE_BPS: u64 = 1_600_000; // ~1.6 MB/s background cap

pub const STT_WORKER_IDLE_SECS: u64 = 120;
const MAX_VOICE_TRANSCRIPT_CACHE: usize = 500;
const INLINE_PCM_B64_THRESHOLD: usize = 450_000;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy)]
pub struct SttLanguageSpec {
    pub id: &'static str,
    pub tinyasr_code: &'static str,
    pub label: &'static str,
    pub model_file: &'static str,
    pub est_bytes: u64,
}

pub const STT_LANGUAGES: &[SttLanguageSpec] = &[
    SttLanguageSpec {
        id: "vi",
        tinyasr_code: "vi",
        label: "Tiếng Việt",
        model_file: "vi.tzf.gz",
        est_bytes: 36_800_000,
    },
    SttLanguageSpec {
        id: "en",
        tinyasr_code: "en",
        label: "English",
        model_file: "en-es-it-pt.tzf.gz",
        est_bytes: 32_200_000,
    },
    SttLanguageSpec {
        id: "ko",
        tinyasr_code: "ko",
        label: "한국어 (Tiếng Hàn)",
        model_file: "ko.tzf.gz",
        est_bytes: 31_500_000,
    },
];

pub fn find_language_spec(lang: &str) -> &'static SttLanguageSpec {
    let clean = lang.trim().to_ascii_lowercase();
    STT_LANGUAGES
        .iter()
        .find(|s| s.id == clean || s.tinyasr_code == clean)
        .unwrap_or(&STT_LANGUAGES[0])
}

fn default_lang() -> String {
    "vi".to_string()
}

fn default_beam() -> usize {
    4
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttConfig {
    #[serde(default = "default_lang")]
    pub language: String,
    #[serde(default)]
    pub local_dir: String,
    #[serde(default)]
    pub low_cpu: bool,
    #[serde(default = "default_beam")]
    pub beam: usize,
    #[serde(default = "default_true")]
    pub auto_prefetch: bool,
    #[serde(default)]
    pub prefetch_opted_out: bool,
}

impl Default for SttConfig {
    fn default() -> Self {
        Self {
            language: default_lang(),
            local_dir: String::new(),
            low_cpu: false,
            beam: default_beam(),
            auto_prefetch: true,
            prefetch_opted_out: false,
        }
    }
}

impl SttConfig {
    pub fn normalize(&mut self) {
        self.language = find_language_spec(&self.language).id.to_string();
        self.local_dir = self.local_dir.trim().to_string();
        self.beam = self.beam.clamp(1, 8);
    }

    pub fn load_from_file(path: &Path) -> Self {
        let mut cfg = std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<SttConfig>(&s).ok())
            .unwrap_or_default();
        cfg.normalize();
        cfg
    }

    pub fn save_to_file(&self, path: &Path) -> Result<(), String> {
        let mut clean = self.clone();
        clean.normalize();
        let json = serde_json::to_string_pretty(&clean)
            .map_err(|e| format!("Không tuần tự hóa được cấu hình STT: {e}"))?;
        write_private_atomic(path, json.as_bytes())
            .map_err(|e| format!("Không lưu được cấu hình STT: {e}"))
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SttConfigUpdate {
    pub language: Option<String>,
    pub local_dir: Option<String>,
    pub low_cpu: Option<bool>,
    pub beam: Option<usize>,
    pub auto_prefetch: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SttPrefetchSkipReason {
    Disabled,
    OptedOut,
    UsingCustomLocalDir,
    AlreadyInstalled,
    InActiveCall,
    MeteredConnection,
    NetworkSlow,
    NetworkTimeouts,
    NetworkLowThroughput,
    LowDiskSpace,
}

pub struct SttPrefetchEligibilityInput<'a> {
    pub config: &'a SttConfig,
    pub all_prefetch_installed: bool,
    pub network: &'a zalo_core::network_health::NetworkHealthDto,
    pub metered_network: bool,
    pub in_active_call: bool,
    pub disk_free_bytes: Option<u64>,
}

pub fn evaluate_stt_prefetch_eligibility(
    input: &SttPrefetchEligibilityInput<'_>,
) -> Result<(), SttPrefetchSkipReason> {
    if !input.config.auto_prefetch {
        return Err(SttPrefetchSkipReason::Disabled);
    }
    if input.config.prefetch_opted_out {
        return Err(SttPrefetchSkipReason::OptedOut);
    }
    if !input.config.local_dir.trim().is_empty() {
        return Err(SttPrefetchSkipReason::UsingCustomLocalDir);
    }
    if input.all_prefetch_installed {
        return Err(SttPrefetchSkipReason::AlreadyInstalled);
    }
    if input.in_active_call {
        return Err(SttPrefetchSkipReason::InActiveCall);
    }
    if input.metered_network {
        return Err(SttPrefetchSkipReason::MeteredConnection);
    }
    if input.network.is_slow {
        return Err(SttPrefetchSkipReason::NetworkSlow);
    }
    if input.network.recent_timeouts > 0 {
        return Err(SttPrefetchSkipReason::NetworkTimeouts);
    }
    if let Some(bps) = input.network.ewma_bytes_per_sec {
        if bps < STT_PREFETCH_MIN_EWMA_BPS {
            return Err(SttPrefetchSkipReason::NetworkLowThroughput);
        }
    }
    if let Some(free) = input.disk_free_bytes {
        if free < STT_PREFETCH_MIN_DISK_FREE_BYTES {
            return Err(SttPrefetchSkipReason::LowDiskSpace);
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttLanguagePackDto {
    pub id: String,
    pub label: String,
    pub model_file: String,
    pub est_bytes: u64,
    pub installed: bool,
    pub disk_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttStatusDto {
    pub ready: bool,
    pub worker_installed: bool,
    pub worker_path: Option<String>,
    pub vad_installed: bool,
    pub para_installed: bool,
    pub managed_dir: String,
    pub managed_bytes: u64,
    pub downloading: bool,
    pub worker_running: bool,
    pub loaded_language: Option<String>,
    pub active_language: String,
    pub languages: Vec<SttLanguagePackDto>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttDownloadProgressDto {
    pub stage: String,
    pub item: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub bytes_per_sec: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttSegmentDto {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
    pub start: f32,
    pub end: f32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttStreamUpdateDto {
    pub session_id: String,
    pub committed: String,
    pub partial: String,
    pub full_text: String,
    pub changed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttStreamDoneDto {
    pub session_id: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttTranscribeResultDto {
    pub text: String,
    pub duration_secs: f32,
    pub segments: Vec<SttSegmentDto>,
    pub language: String,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedVoiceTranscript {
    pub key: String,
    pub text: String,
    pub language: String,
    pub duration_secs: f32,
    pub updated_at_ms: u64,
}

pub fn stt_config_file(data_root: &Path) -> PathBuf {
    data_root.join("stt_config.json")
}

pub fn managed_stt_dir(data_root: &Path) -> PathBuf {
    data_root.join("stt").join(STT_RUNTIME_PACK_VERSION)
}

fn candidate_model_paths(dir: &Path, filename: &str) -> [PathBuf; 4] {
    let uncompressed = filename.strip_suffix(".gz").unwrap_or(filename);
    [
        dir.join("models").join(uncompressed),
        dir.join("models").join(filename),
        dir.join(uncompressed),
        dir.join(filename),
    ]
}

fn find_model_file(dirs: &[PathBuf], filename: &str) -> Option<PathBuf> {
    for d in dirs {
        for cand in candidate_model_paths(d, filename) {
            if cand.is_file() && std::fs::metadata(&cand).is_ok_and(|m| m.len() > 0) {
                return Some(cand);
            }
        }
    }
    None
}

// Pin the official worker release and the TinyASR revision above.
fn expected_stt_hash(name: &str) -> Option<&'static str> {
    Some(match name {
        "Teza-STT-Worker-x64.zip" => {
            "3b637673bab63ec1de455c86bd962de118009381f15f44aea3d8e1dfa46845f5"
        }
        "teza-stt-worker.exe" => "ddea2eee36288d4c4d0a42a1bee4aba5b6eb475ecae78a5a9e4ff983b0013687",
        "vi.tzf.gz" => "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe",
        "en-es-it-pt.tzf.gz" => "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
        "ko.tzf.gz" => "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
        "silero_vad.onnx.gz" => "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
        "tinypar.tpar.gz" => "cc84c450dd4e4fd84932e09f1e4154cced22ce2026a2e949d26ceeca072a4d50",
        "vi.tzf" => "6c4f2ad58ad6444bae8c636c98d0ed6ef8305f266bac5769d948dcb366ade31f",
        "en-es-it-pt.tzf" => "93d31b5893148bc52012611ad0075fd84d1b51eee5b32bac8fca39fa1c8afdf3",
        "ko.tzf" => "e35c44fd5da9f41daed7a7a2f18ef5cf3c00946a828de698258a28dce367dc4b",
        "silero_vad.onnx" => "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
        "tinypar.tpar" => "0a1d94dd4580a67ba3a38946ff66681e2640bf02e411604410a12b6103896ac9",
        _ => return None,
    })
}

fn verify_stt_file(path: &Path) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let expected =
        expected_stt_hash(name).ok_or_else(|| format!("Gói STT không xác định: {name}"))?;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
    if format!("{:x}", hash.finalize()) != expected {
        return Err(format!(
            "Sai SHA-256 của {name}. Hãy xóa và tải lại gói STT."
        ));
    }
    Ok(())
}

fn resolve_worker_exe(data_root: &Path, local_dir: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let trimmed = local_dir.trim();
    if !trimmed.is_empty() {
        let p = PathBuf::from(trimmed);
        candidates.push(p.join(STT_WORKER_EXE_NAME));
        candidates.push(p.join("bin").join(STT_WORKER_EXE_NAME));
        candidates.push(p.join("target").join("release").join(STT_WORKER_EXE_NAME));
    }
    let managed = managed_stt_dir(data_root);
    candidates.push(managed.join(STT_WORKER_EXE_NAME));
    candidates.push(managed.join("bin").join(STT_WORKER_EXE_NAME));

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(STT_WORKER_EXE_NAME));
            #[cfg(debug_assertions)]
            // Dev workspace fallback: target/debug/teza.exe -> ../../tools/teza-stt-worker/target/release/
            for ancestor in dir.ancestors().take(5) {
                let dev_bin = ancestor
                    .join("tools")
                    .join("teza-stt-worker")
                    .join("target")
                    .join("release")
                    .join(STT_WORKER_EXE_NAME);
                candidates.push(dev_bin);
            }
        }
    }
    #[cfg(debug_assertions)]
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors().take(4) {
            candidates.push(
                ancestor
                    .join("tools")
                    .join("teza-stt-worker")
                    .join("target")
                    .join("release")
                    .join(STT_WORKER_EXE_NAME),
            );
        }
    }

    candidates.into_iter().find(|p| {
        p.is_file()
            && if p.starts_with(&managed)
                || (!cfg!(debug_assertions) && (trimmed.is_empty() || !p.starts_with(trimmed)))
            {
                verify_stt_file(p).is_ok()
            } else {
                std::fs::metadata(p).is_ok_and(|m| m.len() > 0)
            }
    })
}

fn search_model_dirs(data_root: &Path, local_dir: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let trimmed = local_dir.trim();
    if !trimmed.is_empty() {
        dirs.push(PathBuf::from(trimmed));
    }
    dirs.push(managed_stt_dir(data_root));
    dirs
}

fn dir_disk_bytes(dir: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            total = total.saturating_add(dir_disk_bytes(&p));
        } else if let Ok(m) = entry.metadata() {
            total = total.saturating_add(m.len());
        }
    }
    total
}

fn safe_relative_zip_path(raw: &str) -> Result<PathBuf, String> {
    let normalized = raw.replace('\\', "/");
    let p = Path::new(&normalized);
    let mut clean = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Đường dẫn không hợp lệ trong gói ZIP STT: {raw}"));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err("Mục tệp rỗng trong gói ZIP STT.".into());
    }
    Ok(clean)
}

fn build_http_client(relay_cfg: &RelayConfig) -> Result<reqwest::Client, String> {
    let builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .user_agent("TezaDesktop-STT/1.0");
    relay_cfg
        .apply_to_client_builder(builder)
        .map_err(|e| format!("Lỗi cấu hình kết nối mạng tải STT: {e}"))?
        .build()
        .map_err(|e| format!("Không khởi tạo được kết nối tải STT: {e}"))
}

struct DownloadTask<'a> {
    url: &'a str,
    dst_path: &'a Path,
    item_label: &'a str,
    base_done: u64,
    overall_total: u64,
    throttle_bps: Option<u64>,
    background: bool,
}

async fn download_file_with_progress<F>(
    client: &reqwest::Client,
    task: DownloadTask<'_>,
    cancel: &AtomicBool,
    on_progress: &F,
) -> Result<u64, String>
where
    F: Fn(SttDownloadProgressDto) + Send + Sync,
{
    let DownloadTask {
        url,
        dst_path,
        item_label,
        base_done,
        overall_total,
        throttle_bps,
        background,
    } = task;
    if let Some(parent) = dst_path.parent() {
        ensure_private_dir(parent)
            .map_err(|e| format!("Không tạo được thư mục tải STT: {e}"))?;
    }
    let expected = dst_path
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(expected_stt_hash)
        .ok_or_else(|| format!("Gói STT không xác định: {item_label}"))?;
    let mut hash = Sha256::new();
    let part_path = dst_path.with_extension(format!(
        "{}.part",
        dst_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("bin")
    ));
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Không kết nối được nguồn tải {item_label}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Máy chủ tải {item_label} trả về mã lỗi HTTP {}.",
            resp.status().as_u16()
        ));
    }
    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|e| format!("Không tạo được tệp tạm {item_label}: {e}"))?;
    let mut stream = resp.bytes_stream();
    let mut written: u64 = 0;
    let started = Instant::now();
    let mut last_emit = Instant::now();

    while let Some(chunk_res) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err("Đã hủy tải gói nhận dạng giọng nói.".into());
        }
        if background && zalo_core::network_health::global_network_health().is_slow() {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err("Tạm dừng tải ngầm STT do mạng chậm.".into());
        }
        let chunk = chunk_res
            .map_err(|e| format!("Lỗi mạng khi tải {item_label}: {e}"))?;
        if written.saturating_add(chunk.len() as u64) > 64 * 1024 * 1024 {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(format!("Gói {item_label} vượt giới hạn kích thước."));
        }
        hash.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Lỗi ghi tệp {item_label}: {e}"))?;
        written = written.saturating_add(chunk.len() as u64);
        if let Some(cap_bps) = throttle_bps {
            if cap_bps > 0 {
                let target_secs = (written as f64) / (cap_bps as f64);
                let elapsed_secs = started.elapsed().as_secs_f64();
                if target_secs > elapsed_secs + 0.02 {
                    let sleep_ms = ((target_secs - elapsed_secs) * 1000.0).min(400.0) as u64;
                    if sleep_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(sleep_ms)).await;
                    }
                }
            }
        }
        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            let elapsed = started.elapsed().as_secs_f64().max(0.05);
            let bps = ((written as f64) / elapsed) as u64;
            let done_total = base_done.saturating_add(written);
            let pct = done_total
                .saturating_mul(100)
                .checked_div(overall_total)
                .map_or(0, |v| v.min(99) as u8);
            on_progress(SttDownloadProgressDto {
                stage: "downloading".into(),
                item: item_label.to_string(),
                downloaded_bytes: done_total,
                total_bytes: overall_total.max(done_total),
                percent: pct,
                bytes_per_sec: bps,
                error: None,
            });
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Không flush tệp {item_label}: {e}"))?;
    drop(file);

    if format!("{:x}", hash.finalize()) != expected {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(format!(
            "Gói {item_label} không khớp SHA-256. Đã hủy cài đặt."
        ));
    }
    tokio::fs::rename(&part_path, dst_path).await.map_err(|e| {
        format!("Không hoàn tất lưu {item_label}: {e}")
    })?;
    Ok(written)
}

fn extract_worker_zip(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    verify_stt_file(zip_path)?;
    let file = std::fs::File::open(zip_path)
        .map_err(|e| format!("Không mở được gói ZIP worker STT: {e}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Tệp worker STT không phải định dạng ZIP hợp lệ: {e}"))?;
    ensure_private_dir(dest_dir)
        .map_err(|e| format!("Không tạo được thư mục cài worker STT: {e}"))?;

    let mut found_exe = false;
    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("Lỗi đọc mục ZIP STT #{idx}: {e}"))?;
        let name = entry
            .name()
            .map_err(|e| format!("Tên tệp ZIP STT không hợp lệ #{idx}: {e}"))?
            .into_owned();
        if name.ends_with('/') || name.ends_with('\\') {
            continue;
        }
        let rel = safe_relative_zip_path(&name)?;
        if rel
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case(STT_WORKER_EXE_NAME))
        {
            found_exe = true;
        }
        let out_path = dest_dir.join(&rel);
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục con STT: {e}"))?;
        }
        let mut data = Vec::new();
        std::io::copy(&mut entry, &mut data)
            .map_err(|e| format!("Lỗi giải nén {}: {e}", rel.display()))?;
        if rel == Path::new(STT_WORKER_EXE_NAME)
            && Some(format!("{:x}", Sha256::digest(&data)).as_str())
                != expected_stt_hash(STT_WORKER_EXE_NAME)
        {
            return Err("Gói chương trình STT không khớp SHA-256.".into());
        }
        write_private_atomic(&out_path, &data).map_err(|e| e.to_string())?;
    }
    if !found_exe {
        return Err(format!("Gói ZIP không chứa `{STT_WORKER_EXE_NAME}`."));
    }
    Ok(())
}

struct SttWorkerProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    exe_path: PathBuf,
    loaded_lang: Option<String>,
    loaded_asr_path: Option<PathBuf>,
    last_used: Instant,
    active_stream_ids: HashSet<String>,
}

impl SttWorkerProcess {
    fn spawn(exe_path: &Path) -> Result<Self, String> {
        let mut cmd = Command::new(exe_path);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "Không khởi động được tiến trình nhận dạng giọng nói ({}): {e}",
                exe_path.display()
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Không mở được stdin cho tiến trình STT.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Không mở được stdout cho tiến trình STT.".to_string())?;

        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            exe_path: exe_path.to_path_buf(),
            loaded_lang: None,
            loaded_asr_path: None,
            last_used: Instant::now(),
            active_stream_ids: HashSet::new(),
        })
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    async fn send_cmd(&mut self, payload: &Value, timeout_secs: u64) -> Result<Value, String> {
        self.last_used = Instant::now();
        let line = serde_json::to_string(payload)
            .map_err(|e| format!("Lỗi mã hóa lệnh STT: {e}"))?;
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("Không gửi được lệnh tới tiến trình STT: {e}"))?;
        self.stdin
            .write_all(b"\n")
            .await
            .map_err(|e| format!("Không ghi được ký tự kết thúc lệnh STT: {e}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| format!("Không flush lệnh STT: {e}"))?;

        let mut resp_line = String::new();
        let read_res = tokio::time::timeout(
            Duration::from_secs(timeout_secs),
            self.stdout.read_line(&mut resp_line),
        )
        .await
        .map_err(|_| "Tiến trình nhận dạng giọng nói phản hồi quá chậm (timeout).".to_string())?;
        let n = read_res.map_err(|e| format!("Lỗi đọc kết quả STT: {e}"))?;
        if n == 0 {
            return Err("Tiến trình nhận dạng giọng nói đã đóng đột ngột.".to_string());
        }
        let val: Value = serde_json::from_str(resp_line.trim())
            .map_err(|e| format!("Phản hồi JSON từ tiến trình STT không hợp lệ: {e}"))?;
        if val.get("event").and_then(Value::as_str) == Some("error") {
            let msg = val
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Lỗi nhận dạng giọng nói.");
            return Err(msg.to_string());
        }
        self.last_used = Instant::now();
        Ok(val)
    }

    async fn shutdown(mut self) {
        let _ = self.stdin.write_all(b"{\"cmd\":\"quit\"}\n").await;
        let _ = self.stdin.flush().await;
        let _ = tokio::time::timeout(Duration::from_millis(600), self.child.wait()).await;
        let _ = self.child.kill().await;
    }
}

pub struct SttManager {
    data_root: PathBuf,
    config: AsyncMutex<SttConfig>,
    worker: AsyncMutex<Option<SttWorkerProcess>>,
    download_lock: AsyncMutex<()>,
    downloading: AtomicBool,
    download_cancel: Arc<AtomicBool>,
    last_error: std::sync::Mutex<Option<String>>,
    voice_cache_lock: AsyncMutex<()>,
    req_seq: AtomicU64,
}

impl SttManager {
    pub fn new(data_root: PathBuf) -> Self {
        let cfg = SttConfig::load_from_file(&stt_config_file(&data_root));
        Self {
            data_root,
            config: AsyncMutex::new(cfg),
            worker: AsyncMutex::new(None),
            download_lock: AsyncMutex::new(()),
            downloading: AtomicBool::new(false),
            download_cancel: Arc::new(AtomicBool::new(false)),
            last_error: std::sync::Mutex::new(None),
            voice_cache_lock: AsyncMutex::new(()),
            req_seq: AtomicU64::new(1),
        }
    }

    pub async fn get_config(&self) -> SttConfig {
        self.config.lock().await.clone()
    }

    pub async fn update_config(&self, update: SttConfigUpdate) -> Result<SttConfig, String> {
        let mut cfg = self.config.lock().await;
        if let Some(v) = update.language {
            cfg.language = v;
        }
        if let Some(v) = update.local_dir {
            cfg.local_dir = v;
        }
        if let Some(v) = update.low_cpu {
            cfg.low_cpu = v;
        }
        if let Some(v) = update.beam {
            cfg.beam = v;
        }
        if let Some(v) = update.auto_prefetch {
            cfg.auto_prefetch = v;
            if v {
                cfg.prefetch_opted_out = false;
            }
        }
        cfg.normalize();
        cfg.save_to_file(&stt_config_file(&self.data_root))?;
        Ok(cfg.clone())
    }

    pub fn managed_dir(&self) -> PathBuf {
        managed_stt_dir(&self.data_root)
    }

    pub fn are_prefetch_packs_installed(&self, cfg: &SttConfig) -> bool {
        if resolve_worker_exe(&self.data_root, &cfg.local_dir).is_none() {
            return false;
        }
        let model_dirs = search_model_dirs(&self.data_root, &cfg.local_dir);
        if find_model_file(&model_dirs, STT_VAD_FILE).is_none()
            || find_model_file(&model_dirs, STT_PARA_FILE).is_none()
        {
            return false;
        }
        STT_AUTO_PREFETCH_LANGS
            .iter()
            .all(|lang| find_model_file(&model_dirs, find_language_spec(lang).model_file).is_some())
    }

    pub async fn status(&self) -> SttStatusDto {
        let cfg = self.config.lock().await.clone();
        let managed_dir = managed_stt_dir(&self.data_root);
        let worker_exe = resolve_worker_exe(&self.data_root, &cfg.local_dir);
        let model_dirs = search_model_dirs(&self.data_root, &cfg.local_dir);

        let vad_installed = find_model_file(&model_dirs, STT_VAD_FILE).is_some();
        let para_installed = find_model_file(&model_dirs, STT_PARA_FILE).is_some();

        let mut languages = Vec::with_capacity(STT_LANGUAGES.len());
        let mut active_lang_installed = false;
        for spec in STT_LANGUAGES {
            let found = find_model_file(&model_dirs, spec.model_file);
            let disk_bytes = found
                .as_ref()
                .and_then(|p| std::fs::metadata(p).ok())
                .map(|m| m.len())
                .unwrap_or(0);
            let installed = found.is_some();
            if spec.id == cfg.language && installed {
                active_lang_installed = true;
            }
            languages.push(SttLanguagePackDto {
                id: spec.id.to_string(),
                label: spec.label.to_string(),
                model_file: spec.model_file.to_string(),
                est_bytes: spec.est_bytes,
                installed,
                disk_bytes,
            });
        }

        let (worker_running, loaded_language) = {
            let mut wg = self.worker.lock().await;
            if let Some(proc) = wg.as_mut() {
                if proc.is_alive() {
                    (true, proc.loaded_lang.clone())
                } else {
                    *wg = None;
                    (false, None)
                }
            } else {
                (false, None)
            }
        };

        let last_error = self.last_error.lock().ok().and_then(|g| g.clone());
        let worker_installed = worker_exe.is_some();

        SttStatusDto {
            ready: worker_installed && vad_installed && active_lang_installed,
            worker_installed,
            worker_path: worker_exe.map(|p| p.to_string_lossy().to_string()),
            vad_installed,
            para_installed,
            managed_dir: managed_dir.to_string_lossy().to_string(),
            managed_bytes: dir_disk_bytes(&managed_dir),
            downloading: self.downloading.load(Ordering::Relaxed),
            worker_running,
            loaded_language,
            active_language: cfg.language,
            languages,
            last_error,
        }
    }

    pub fn cancel_download(&self) {
        self.download_cancel.store(true, Ordering::Release);
    }

    pub async fn download_pack<F>(
        &self,
        lang: Option<&str>,
        relay_cfg: &RelayConfig,
        on_progress: F,
    ) -> Result<SttStatusDto, String>
    where
        F: Fn(SttDownloadProgressDto) + Send + Sync,
    {
        let _dl_guard = self.download_lock.lock().await;
        self.download_cancel.store(false, Ordering::Release);
        self.downloading.store(true, Ordering::Release);
        if let Ok(mut e) = self.last_error.lock() {
            *e = None;
        }

        let target_lang = match lang {
            Some(l) => find_language_spec(l).id,
            None => {
                let cfg = self.config.lock().await.clone();
                find_language_spec(&cfg.language).id
            }
        };
        let res = self
            .download_packs_inner(&[target_lang], relay_cfg, false, &on_progress)
            .await;
        self.downloading.store(false, Ordering::Release);
        if let Err(ref err) = res {
            if let Ok(mut e) = self.last_error.lock() {
                *e = Some(err.clone());
            }
            on_progress(SttDownloadProgressDto {
                stage: "error".into(),
                item: String::new(),
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0,
                bytes_per_sec: 0,
                error: Some(err.clone()),
            });
        }
        res?;
        Ok(self.status().await)
    }

    pub async fn prefetch_default_packs<F>(
        &self,
        relay_cfg: &RelayConfig,
        on_progress: F,
    ) -> Result<SttStatusDto, String>
    where
        F: Fn(SttDownloadProgressDto) + Send + Sync,
    {
        let Ok(_dl_guard) = self.download_lock.try_lock() else {
            return Ok(self.status().await);
        };
        self.download_cancel.store(false, Ordering::Release);
        self.downloading.store(true, Ordering::Release);
        let res = self
            .download_packs_inner(STT_AUTO_PREFETCH_LANGS, relay_cfg, true, &on_progress)
            .await;
        self.downloading.store(false, Ordering::Release);
        res?;
        Ok(self.status().await)
    }

    async fn download_packs_inner<F>(
        &self,
        langs: &[&str],
        relay_cfg: &RelayConfig,
        background: bool,
        on_progress: &F,
    ) -> Result<(), String>
    where
        F: Fn(SttDownloadProgressDto) + Send + Sync,
    {
        let cfg = self.config.lock().await.clone();
        let mut specs: Vec<&'static SttLanguageSpec> = Vec::with_capacity(langs.len());
        for l in langs {
            let s = find_language_spec(l);
            if !specs.iter().any(|existing| existing.id == s.id) {
                specs.push(s);
            }
        }
        if specs.is_empty() {
            specs.push(find_language_spec(&cfg.language));
        }

        let managed_dir = managed_stt_dir(&self.data_root);
        let models_dir = managed_dir.join("models");
        ensure_private_dir(&models_dir)
            .map_err(|e| format!("Không tạo được thư mục model STT: {e}"))?;

        let model_dirs = search_model_dirs(&self.data_root, &cfg.local_dir);
        let need_worker = resolve_worker_exe(&self.data_root, &cfg.local_dir).is_none();
        let need_vad = find_model_file(&model_dirs, STT_VAD_FILE).is_none();
        let need_para = find_model_file(&model_dirs, STT_PARA_FILE).is_none();
        let missing_langs: Vec<&'static SttLanguageSpec> = specs
            .iter()
            .copied()
            .filter(|s| find_model_file(&model_dirs, s.model_file).is_none())
            .collect();

        let total_est = (if need_worker { STT_WORKER_EST_BYTES } else { 0 })
            + (if need_vad { STT_VAD_EST_BYTES } else { 0 })
            + (if need_para { STT_PARA_EST_BYTES } else { 0 })
            + missing_langs.iter().map(|s| s.est_bytes).sum::<u64>();

        let done_label = if specs.len() == 1 {
            specs[0].label.to_string()
        } else {
            specs.iter().map(|s| s.label).collect::<Vec<_>>().join(" + ")
        };

        if total_est == 0 {
            on_progress(SttDownloadProgressDto {
                stage: "done".into(),
                item: done_label,
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 100,
                bytes_per_sec: 0,
                error: None,
            });
            return Ok(());
        }

        let client = build_http_client(relay_cfg)?;
        let throttle_bps = background.then_some(STT_PREFETCH_THROTTLE_BPS);
        let mut done_bytes = 0u64;

        if need_worker {
            let zip_dst = managed_dir.join("Teza-STT-Worker-x64.zip");
            let w_bytes = download_file_with_progress(
                &client,
                DownloadTask {
                    url: STT_WORKER_ZIP_URL,
                    dst_path: &zip_dst,
                    item_label: "Trình nhận dạng tinyasr",
                    base_done: done_bytes,
                    overall_total: total_est,
                    throttle_bps,
                    background,
                },
                &self.download_cancel,
                on_progress,
            )
            .await?;
            done_bytes = done_bytes.saturating_add(w_bytes);
            on_progress(SttDownloadProgressDto {
                stage: "extracting".into(),
                item: "Trình nhận dạng tinyasr".into(),
                downloaded_bytes: done_bytes,
                total_bytes: total_est.max(done_bytes),
                percent: ((done_bytes.saturating_mul(100)) / total_est.max(1)).min(98) as u8,
                bytes_per_sec: 0,
                error: None,
            });
            let zip_clone = zip_dst.clone();
            let dir_clone = managed_dir.clone();
            tokio::task::spawn_blocking(move || extract_worker_zip(&zip_clone, &dir_clone))
                .await
                .map_err(|e| format!("Lỗi tác vụ giải nén STT: {e}"))??;
            let _ = tokio::fs::remove_file(&zip_dst).await;
        }

        if need_vad {
            let url = format!("{STT_HF_MODELS_BASE}/{STT_VAD_FILE}");
            let dst = models_dir.join(STT_VAD_FILE);
            let n = download_file_with_progress(
                &client,
                DownloadTask {
                    url: &url,
                    dst_path: &dst,
                    item_label: "Bộ lọc giọng nói (Silero VAD)",
                    base_done: done_bytes,
                    overall_total: total_est,
                    throttle_bps,
                    background,
                },
                &self.download_cancel,
                on_progress,
            )
            .await?;
            done_bytes = done_bytes.saturating_add(n);
        }

        if need_para {
            let url = format!("{STT_HF_MODELS_BASE}/{STT_PARA_FILE}");
            let dst = models_dir.join(STT_PARA_FILE);
            let n = download_file_with_progress(
                &client,
                DownloadTask {
                    url: &url,
                    dst_path: &dst,
                    item_label: "Bộ ngắt đoạn (TinyPar)",
                    base_done: done_bytes,
                    overall_total: total_est,
                    throttle_bps,
                    background,
                },
                &self.download_cancel,
                on_progress,
            )
            .await?;
            done_bytes = done_bytes.saturating_add(n);
        }

        for spec in missing_langs {
            let url = format!("{STT_HF_MODELS_BASE}/{}", spec.model_file);
            let dst = models_dir.join(spec.model_file);
            let label = format!("Gói ngôn ngữ {}", spec.label);
            let n = download_file_with_progress(
                &client,
                DownloadTask {
                    url: &url,
                    dst_path: &dst,
                    item_label: &label,
                    base_done: done_bytes,
                    overall_total: total_est,
                    throttle_bps,
                    background,
                },
                &self.download_cancel,
                on_progress,
            )
            .await?;
            done_bytes = done_bytes.saturating_add(n);
        }

        on_progress(SttDownloadProgressDto {
            stage: "done".into(),
            item: done_label,
            downloaded_bytes: done_bytes,
            total_bytes: done_bytes,
            percent: 100,
            bytes_per_sec: 0,
            error: None,
        });
        Ok(())
    }

    pub async fn delete_runtime(&self) -> Result<SttStatusDto, String> {
        self.shutdown_worker().await;
        let dir = managed_stt_dir(&self.data_root);
        if dir.exists() {
            tokio::fs::remove_dir_all(&dir)
                .await
                .map_err(|e| format!("Không xóa được gói STT: {e}"))?;
        }
        {
            let mut cfg = self.config.lock().await;
            cfg.prefetch_opted_out = true;
            let _ = cfg.save_to_file(&stt_config_file(&self.data_root));
        }
        Ok(self.status().await)
    }

    pub async fn delete_language_pack(&self, lang: &str) -> Result<SttStatusDto, String> {
        let spec = find_language_spec(lang);
        {
            let wg = self.worker.lock().await;
            if wg
                .as_ref()
                .and_then(|w| w.loaded_lang.as_deref())
                == Some(spec.id)
            {
                drop(wg);
                self.shutdown_worker().await;
            }
        }
        let managed = managed_stt_dir(&self.data_root);
        for cand in candidate_model_paths(&managed, spec.model_file) {
            if cand.is_file() {
                let _ = tokio::fs::remove_file(&cand).await;
            }
        }
        if STT_AUTO_PREFETCH_LANGS.contains(&spec.id) {
            let mut cfg = self.config.lock().await;
            cfg.prefetch_opted_out = true;
            let _ = cfg.save_to_file(&stt_config_file(&self.data_root));
        }
        Ok(self.status().await)
    }

    pub async fn shutdown_worker(&self) {
        if let Some(proc) = self.worker.lock().await.take() {
            proc.shutdown().await;
        }
    }

    pub async fn sweep_idle_worker(&self) {
        let mut wg = self.worker.lock().await;
        let should_stop = wg.as_ref().is_some_and(|w| {
            w.active_stream_ids.is_empty()
                && w.last_used.elapsed() >= Duration::from_secs(STT_WORKER_IDLE_SECS)
        });
        if should_stop {
            if let Some(proc) = wg.take() {
                drop(wg);
                proc.shutdown().await;
            }
        }
    }

    async fn ensure_worker_loaded<'a>(
        &self,
        wg: &'a mut Option<SttWorkerProcess>,
        lang: &str,
    ) -> Result<&'a mut SttWorkerProcess, String> {
        let cfg = self.config.lock().await.clone();
        let spec = find_language_spec(lang);
        let exe_path = resolve_worker_exe(&self.data_root, &cfg.local_dir).ok_or_else(|| {
            "Chưa cài đặt trình nhận dạng giọng nói (tinyasr). Hãy tải gói STT trong Cài đặt → Trợ lý AI & Giọng nói.".to_string()
        })?;
        let model_dirs = search_model_dirs(&self.data_root, &cfg.local_dir);
        let asr_path = find_model_file(&model_dirs, spec.model_file).ok_or_else(|| {
            format!(
                "Chưa tải gói ngôn ngữ {} ({}). Hãy tải trong Cài đặt → Trợ lý AI & Giọng nói.",
                spec.label, spec.model_file
            )
        })?;
        let vad_path = find_model_file(&model_dirs, STT_VAD_FILE).ok_or_else(|| {
            "Thiếu mô hình Silero VAD. Hãy tải lại gói STT trong Cài đặt.".to_string()
        })?;
        let par_path = find_model_file(&model_dirs, STT_PARA_FILE);

        let needs_spawn = match wg.as_mut() {
            Some(proc) => !proc.is_alive() || proc.exe_path != exe_path,
            None => true,
        };
        if needs_spawn {
            if let Some(old) = wg.take() {
                old.shutdown().await;
            }
            *wg = Some(SttWorkerProcess::spawn(&exe_path)?);
        }

        let proc = wg.as_mut().expect("worker spawned");
        let needs_load = proc.loaded_asr_path.as_deref() != Some(asr_path.as_path());
        if needs_load {
            let managed = managed_stt_dir(&self.data_root);
            let files: Vec<_> = [Some(&asr_path), Some(&vad_path), par_path.as_ref()]
                .into_iter()
                .flatten()
                .filter(|p| p.starts_with(&managed))
                .cloned()
                .collect();
            tokio::task::spawn_blocking(move || {
                for path in files {
                    verify_stt_file(&path)?;
                }
                Ok::<_, String>(())
            })
            .await
            .map_err(|e| e.to_string())??;
            let cmd = json!({
                "cmd": "load",
                "asr_path": asr_path.to_string_lossy(),
                "vad_path": vad_path.to_string_lossy(),
                "par_path": par_path.as_ref().map(|p| p.to_string_lossy().to_string()),
            });
            if let Err(err) = proc.send_cmd(&cmd, 45).await {
                if let Some(dead) = wg.take() {
                    dead.shutdown().await;
                }
                return Err(err);
            }
            proc.loaded_lang = Some(spec.id.to_string());
            proc.loaded_asr_path = Some(asr_path);
        }
        Ok(wg.as_mut().expect("worker loaded"))
    }

    pub async fn stream_start(
        &self,
        language: Option<String>,
    ) -> Result<String, String> {
        self.stream_start_with_opts(language, None, None).await
    }

    pub async fn stream_start_with_opts(
        &self,
        language: Option<String>,
        low_cpu_override: Option<bool>,
        beam_override: Option<usize>,
    ) -> Result<String, String> {
        let cfg = self.config.lock().await.clone();
        let spec = find_language_spec(language.as_deref().unwrap_or(&cfg.language));
        let session_id = format!(
            "stt_{}_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0),
            self.req_seq.fetch_add(1, Ordering::Relaxed)
        );
        let mut wg = self.worker.lock().await;
        let proc = self.ensure_worker_loaded(&mut wg, spec.id).await?;
        let cmd = json!({
            "cmd": "stream_start",
            "id": session_id,
            "lang": spec.tinyasr_code,
            "beam": beam_override.unwrap_or(cfg.beam).clamp(1, 8),
            "low_cpu": low_cpu_override.unwrap_or(cfg.low_cpu),
        });
        proc.send_cmd(&cmd, 15).await?;
        proc.active_stream_ids.insert(session_id.clone());
        Ok(session_id)
    }

    pub async fn stream_push(
        &self,
        session_id: &str,
        pcm_i16_b64: &str,
        sample_rate: Option<u32>,
    ) -> Result<SttStreamUpdateDto, String> {
        let mut wg = self.worker.lock().await;
        let proc = wg
            .as_mut()
            .ok_or_else(|| "Phiên nhận dạng giọng nói không còn hoạt động.".to_string())?;
        let cmd = json!({
            "cmd": "stream_push",
            "id": session_id,
            "pcm_i16_b64": pcm_i16_b64,
            "sample_rate": sample_rate.unwrap_or(16_000),
        });
        let resp = proc.send_cmd(&cmd, 20).await?;
        Ok(SttStreamUpdateDto {
            session_id: session_id.to_string(),
            committed: resp
                .get("committed")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            partial: resp
                .get("partial")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            full_text: resp
                .get("full_text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            changed: resp
                .get("changed")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }

    pub async fn stream_finish(&self, session_id: &str) -> Result<SttStreamDoneDto, String> {
        let mut wg = self.worker.lock().await;
        let proc = wg
            .as_mut()
            .ok_or_else(|| "Phiên nhận dạng giọng nói không còn hoạt động.".to_string())?;
        let cmd = json!({
            "cmd": "stream_finish",
            "id": session_id,
        });
        let resp = proc.send_cmd(&cmd, 30).await;
        proc.active_stream_ids.remove(session_id);
        let resp = resp?;
        Ok(SttStreamDoneDto {
            session_id: session_id.to_string(),
            text: resp
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        })
    }

    pub async fn stream_cancel(&self, session_id: &str) {
        let mut wg = self.worker.lock().await;
        if let Some(proc) = wg.as_mut() {
            if proc.is_alive() {
                let cmd = json!({ "cmd": "stream_cancel", "id": session_id });
                let _ = proc.send_cmd(&cmd, 5).await;
            }
            proc.active_stream_ids.remove(session_id);
        }
    }

    pub async fn transcribe_pcm(
        &self,
        pcm_i16_b64: &str,
        sample_rate: Option<u32>,
        language: Option<String>,
    ) -> Result<SttTranscribeResultDto, String> {
        let cfg = self.config.lock().await.clone();
        let spec = find_language_spec(language.as_deref().unwrap_or(&cfg.language));
        let req_id = format!("pcm_{}", self.req_seq.fetch_add(1, Ordering::Relaxed));

        let temp_file = if pcm_i16_b64.len() > INLINE_PCM_B64_THRESHOLD {
            let bytes = B64_STANDARD
                .decode(pcm_i16_b64.as_bytes())
                .map_err(|e| format!("Dữ liệu âm thanh PCM base64 không hợp lệ: {e}"))?;
            let tmp = std::env::temp_dir().join(format!(
                "teza_stt_{}_{}.pcm",
                std::process::id(),
                req_id
            ));
            tokio::fs::write(&tmp, &bytes)
                .await
                .map_err(|e| format!("Không ghi được file PCM tạm: {e}"))?;
            Some(tmp)
        } else {
            None
        };

        let mut wg = self.worker.lock().await;
        let proc = match self.ensure_worker_loaded(&mut wg, spec.id).await {
            Ok(p) => p,
            Err(e) => {
                if let Some(tmp) = temp_file {
                    let _ = tokio::fs::remove_file(tmp).await;
                }
                return Err(e);
            }
        };

        let cmd = if let Some(ref tmp) = temp_file {
            json!({
                "cmd": "transcribe_pcm",
                "id": req_id,
                "pcm_path": tmp.to_string_lossy(),
                "sample_rate": sample_rate.unwrap_or(16_000),
                "lang": spec.tinyasr_code,
                "beam": cfg.beam,
            })
        } else {
            json!({
                "cmd": "transcribe_pcm",
                "id": req_id,
                "pcm_i16_b64": pcm_i16_b64,
                "sample_rate": sample_rate.unwrap_or(16_000),
                "lang": spec.tinyasr_code,
                "beam": cfg.beam,
            })
        };

        let resp = proc.send_cmd(&cmd, 180).await;
        if let Some(tmp) = temp_file {
            let _ = tokio::fs::remove_file(tmp).await;
        }
        let resp = resp?;
        Ok(parse_transcribe_response(&resp, spec.id))
    }

    pub async fn transcribe_wav(
        &self,
        wav_path: &Path,
        language: Option<String>,
        diarize_stereo: bool,
        left_label: Option<&str>,
        right_label: Option<&str>,
    ) -> Result<SttTranscribeResultDto, String> {
        let cfg = self.config.lock().await.clone();
        let spec = find_language_spec(language.as_deref().unwrap_or(&cfg.language));
        let req_id = format!("wav_{}", self.req_seq.fetch_add(1, Ordering::Relaxed));

        let mut wg = self.worker.lock().await;
        let proc = self.ensure_worker_loaded(&mut wg, spec.id).await?;
        let cmd = json!({
            "cmd": "transcribe_wav",
            "id": req_id,
            "wav_path": wav_path.to_string_lossy(),
            "lang": spec.tinyasr_code,
            "beam": cfg.beam,
            "diarize_stereo": diarize_stereo,
            "left_label": left_label,
            "right_label": right_label,
        });
        let resp = proc.send_cmd(&cmd, 600).await?;
        Ok(parse_transcribe_response(&resp, spec.id))
    }

    pub async fn get_cached_voice_transcript(
        &self,
        store: &CallRecordingsStore,
        thread_id: &str,
        msg_id: &str,
    ) -> Option<CachedVoiceTranscript> {
        let _g = self.voice_cache_lock.lock().await;
        let key = format!("{}:{}", thread_id.trim(), msg_id.trim());
        let map = read_voice_cache(store).ok()?;
        map.get(&key).cloned()
    }

    pub async fn save_cached_voice_transcript(
        &self,
        store: &CallRecordingsStore,
        thread_id: &str,
        msg_id: &str,
        text: &str,
        language: &str,
        duration_secs: f32,
    ) {
        let _g = self.voice_cache_lock.lock().await;
        let key = format!("{}:{}", thread_id.trim(), msg_id.trim());
        let Ok(mut map) = read_voice_cache(store) else {
            return;
        };
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        map.insert(
            key.clone(),
            CachedVoiceTranscript {
                key,
                text: text.to_string(),
                language: language.to_string(),
                duration_secs,
                updated_at_ms: now_ms,
            },
        );
        if map.len() > MAX_VOICE_TRANSCRIPT_CACHE {
            let mut entries: Vec<(String, u64)> = map
                .iter()
                .map(|(k, v)| (k.clone(), v.updated_at_ms))
                .collect();
            entries.sort_by_key(|(_, ts)| *ts);
            let remove_n = map.len() - MAX_VOICE_TRANSCRIPT_CACHE;
            for (k, _) in entries.into_iter().take(remove_n) {
                map.remove(&k);
            }
        }
        if let Ok(bytes) = serde_json::to_vec(&map) {
            let _ = store.write_voice_cache(&bytes);
        }
    }
}

fn read_voice_cache(
    store: &CallRecordingsStore,
) -> Result<HashMap<String, CachedVoiceTranscript>, String> {
    match store.read_voice_cache()? {
        Some(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        None => Ok(HashMap::new()),
    }
}

fn parse_transcribe_response(resp: &Value, lang_id: &str) -> SttTranscribeResultDto {
    let text = resp
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let duration_secs = resp
        .get("duration_secs")
        .and_then(Value::as_f64)
        .unwrap_or(0.0) as f32;
    let segments: Vec<SttSegmentDto> = resp
        .get("segments")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| serde_json::from_value::<SttSegmentDto>(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default();
    SttTranscribeResultDto {
        text,
        duration_secs,
        segments,
        language: lang_id.to_string(),
        cached: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stt_manifest_covers_packages_and_rejects_modified_worker() {
        for name in STT_LANGUAGES
            .iter()
            .map(|l| l.model_file)
            .chain([STT_PARA_FILE, STT_VAD_FILE])
        {
            assert!(expected_stt_hash(name).is_some());
            assert!(expected_stt_hash(name.strip_suffix(".gz").unwrap()).is_some());
        }
        let root = std::env::temp_dir().join(format!("teza-bad-stt-{}", std::process::id()));
        let managed = managed_stt_dir(&root);
        std::fs::create_dir_all(&managed).unwrap();
        let worker = managed.join(STT_WORKER_EXE_NAME);
        std::fs::write(&worker, b"invalid").unwrap();
        assert!(verify_stt_file(&worker).is_err());
        let zip = managed.join("Teza-STT-Worker-x64.zip");
        std::fs::write(&zip, b"broken archive").unwrap();
        assert!(extract_worker_zip(&zip, &managed)
            .unwrap_err()
            .contains("SHA-256"));
        assert_eq!(std::fs::read(&worker).unwrap(), b"invalid");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stt_config_normalizes_language_and_beam() {
        let mut cfg = SttConfig {
            language: "unknown".into(),
            local_dir: "  C:\\stt  ".into(),
            low_cpu: true,
            beam: 99,
            auto_prefetch: true,
            prefetch_opted_out: false,
        };
        cfg.normalize();
        assert_eq!(cfg.language, "vi");
        assert_eq!(cfg.local_dir, "C:\\stt");
        assert_eq!(cfg.beam, 8);
    }

    #[test]
    fn stt_prefetch_eligibility_enforces_all_safety_guards() {
        use zalo_core::network_health::{NetworkHealthDto, NetworkSpeedTier};

        let normal_net = |ewma: Option<u64>| NetworkHealthDto {
            tier: NetworkSpeedTier::Normal,
            is_slow: false,
            ewma_bytes_per_sec: ewma,
            recent_timeouts: 0,
            updated_at_ms: 0,
            reason: None,
        };
        let cfg = SttConfig::default();
        let net = normal_net(Some(2_000_000));
        let base = SttPrefetchEligibilityInput {
            config: &cfg,
            all_prefetch_installed: false,
            network: &net,
            metered_network: false,
            in_active_call: false,
            disk_free_bytes: Some(5_000_000_000),
        };
        assert_eq!(evaluate_stt_prefetch_eligibility(&base), Ok(()));
        assert_eq!(STT_AUTO_PREFETCH_LANGS, &["vi", "en"]);

        let mut opted_out = cfg.clone();
        opted_out.prefetch_opted_out = true;
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                config: &opted_out,
                ..base
            }),
            Err(SttPrefetchSkipReason::OptedOut)
        );

        let mut disabled = cfg.clone();
        disabled.auto_prefetch = false;
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                config: &disabled,
                ..base
            }),
            Err(SttPrefetchSkipReason::Disabled)
        );

        let mut custom = cfg.clone();
        custom.local_dir = "D:\\my_stt".into();
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                config: &custom,
                ..base
            }),
            Err(SttPrefetchSkipReason::UsingCustomLocalDir)
        );

        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                all_prefetch_installed: true,
                ..base
            }),
            Err(SttPrefetchSkipReason::AlreadyInstalled)
        );
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                metered_network: true,
                ..base
            }),
            Err(SttPrefetchSkipReason::MeteredConnection)
        );
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                in_active_call: true,
                ..base
            }),
            Err(SttPrefetchSkipReason::InActiveCall)
        );
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                disk_free_bytes: Some(500_000_000),
                ..base
            }),
            Err(SttPrefetchSkipReason::LowDiskSpace)
        );

        let slow_net = NetworkHealthDto {
            tier: NetworkSpeedTier::Slow,
            is_slow: true,
            ..net.clone()
        };
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                network: &slow_net,
                ..base
            }),
            Err(SttPrefetchSkipReason::NetworkSlow)
        );

        let low_bps = normal_net(Some(300_000));
        assert_eq!(
            evaluate_stt_prefetch_eligibility(&SttPrefetchEligibilityInput {
                network: &low_bps,
                ..base
            }),
            Err(SttPrefetchSkipReason::NetworkLowThroughput)
        );
    }

    #[test]
    fn stt_safe_zip_path_rejects_traversal() {
        assert!(safe_relative_zip_path("../evil.exe").is_err());
        assert!(safe_relative_zip_path("/abs/evil.exe").is_err());
        assert_eq!(
            safe_relative_zip_path("models/vi.tzf.gz").unwrap(),
            PathBuf::from("models").join("vi.tzf.gz")
        );
    }
}
