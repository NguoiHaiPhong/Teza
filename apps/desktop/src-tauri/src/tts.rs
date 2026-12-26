use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex as AsyncMutex;
use zalo_core::data_dir::{ensure_private_dir, write_private_atomic};
use zalo_core::network_health::NetworkHealthDto;
use zalo_core::relay::RelayConfig;

pub const TTS_RUNTIME_PACK_VERSION: &str = "vieneu_q8_v1";
pub const TTS_RUNTIME_ZIP_NAME: &str = "VieNeu-Q8-x64.zip";
pub const TTS_RUNTIME_ZIP_URL: &str =
    "https://github.com/NguoiHaiPhong/Teza/releases/download/tts-runtime-v1/VieNeu-Q8-x64.zip";
pub const TTS_RUNTIME_ZIP_BYTES: u64 = 171_003_073;
pub const TTS_RUNTIME_ZIP_SHA256: &str =
    "60876d350f901f1b76914d2c365a8a999278f009e4ca62cb93a9de17c616c6a0";

pub const TTS_PREFETCH_MIN_DISK_FREE_BYTES: u64 = 2_500_000_000; // 2.5 GB
pub const TTS_PREFETCH_MIN_EWMA_BPS: u64 = 750 * 1024; // ~6 Mbps
pub const TTS_PREFETCH_THROTTLE_BPS: u64 = 1_600_000; // ~1.6 MB/s background cap
pub const TTS_WORKER_MODEL_IDLE_SECS: u64 = 25;
pub const TTS_WORKER_PROCESS_IDLE_SECS: u64 = 180;
pub const TTS_DEFAULT_SAMPLE_RATE: u32 = 48_000;
const MAX_TTS_SCENE_CHARS: usize = 460;
const MAX_TTS_SCENES: usize = 36;
const MAX_TTS_TEXT_CHARS: usize = 12_000;
const MAX_TTS_ZIP_BYTES: u64 = 220 * 1024 * 1024;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TtsSource {
    #[default]
    VieneuAuto,
    VieneuLocal,
    OpenaiServer,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TtsNotifyScope {
    All,
    DirectOnly,
    #[default]
    MentionsAndUrgent,
    SelectedFolders,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TtsProsody {
    #[default]
    Auto,
    Expressive,
    Off,
}

impl TtsProsody {
    pub fn as_vieneu_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Expressive => "expressive",
            Self::Off => "off",
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_voice() -> String {
    "hai_dang".to_string()
}

fn default_speed() -> f32 {
    1.0
}

fn default_volume() -> f32 {
    0.95
}

fn default_notify_max_chars() -> usize {
    150
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsConfig {
    #[serde(default)]
    pub source: TtsSource,
    #[serde(default = "default_true")]
    pub auto_prefetch: bool,
    #[serde(default)]
    pub prefetch_opted_out: bool,
    #[serde(default)]
    pub local_dir: String,
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub server_api_key: Option<String>,
    #[serde(default = "default_voice")]
    pub voice: String,
    #[serde(default = "default_speed")]
    pub speed: f32,
    #[serde(default)]
    pub prosody: TtsProsody,
    #[serde(default = "default_volume")]
    pub volume: f32,
    #[serde(default = "default_true")]
    pub fallback_to_system: bool,
    #[serde(default)]
    pub notify_read_enabled: bool,
    #[serde(default)]
    pub notify_read_scope: TtsNotifyScope,
    #[serde(default)]
    pub notify_read_folder_ids: Vec<String>,
    #[serde(default = "default_notify_max_chars")]
    pub notify_read_max_chars: usize,
    #[serde(default)]
    pub ai_auto_read_replies: bool,
    #[serde(default = "default_true")]
    pub ai_allow_speak_tool: bool,
}

impl Default for TtsConfig {
    fn default() -> Self {
        Self {
            source: TtsSource::VieneuAuto,
            auto_prefetch: true,
            prefetch_opted_out: false,
            local_dir: String::new(),
            server_url: String::new(),
            server_api_key: None,
            voice: default_voice(),
            speed: default_speed(),
            prosody: TtsProsody::Auto,
            volume: default_volume(),
            fallback_to_system: true,
            notify_read_enabled: false,
            notify_read_scope: TtsNotifyScope::MentionsAndUrgent,
            notify_read_folder_ids: Vec::new(),
            notify_read_max_chars: default_notify_max_chars(),
            ai_auto_read_replies: false,
            ai_allow_speak_tool: true,
        }
    }
}

impl TtsConfig {
    pub fn normalize(&mut self) {
        self.local_dir = self.local_dir.trim().to_string();
        self.server_url = self.server_url.trim().trim_end_matches('/').to_string();
        if let Some(ref mut k) = self.server_api_key {
            let trimmed = k.trim().to_string();
            if trimmed.is_empty() {
                self.server_api_key = None;
            } else {
                *k = trimmed;
            }
        }
        let v = self.voice.trim();
        self.voice = if v.is_empty() {
            default_voice()
        } else {
            v.to_string()
        };
        if !self.speed.is_finite() {
            self.speed = 1.0;
        }
        self.speed = self.speed.clamp(0.6, 1.8);
        if !self.volume.is_finite() {
            self.volume = 0.95;
        }
        self.volume = self.volume.clamp(0.1, 1.0);
        self.notify_read_max_chars = self.notify_read_max_chars.clamp(60, 300);
        let mut deduped = Vec::new();
        for id in &self.notify_read_folder_ids {
            let clean = id.trim();
            if !clean.is_empty() && !deduped.iter().any(|x: &String| x == clean) {
                deduped.push(clean.to_string());
            }
        }
        self.notify_read_folder_ids = deduped;
    }

    pub fn load_from_file(path: &Path) -> Self {
        let mut cfg = std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<TtsConfig>(&s).ok())
            .unwrap_or_default();
        cfg.normalize();
        cfg
    }

    pub fn save_to_file(&self, path: &Path) -> Result<(), String> {
        let mut clean = self.clone();
        clean.normalize();
        let json = serde_json::to_string_pretty(&clean)
            .map_err(|e| format!("Không tuần tự hóa được cấu hình TTS: {e}"))?;
        write_private_atomic(path, json.as_bytes())
            .map_err(|e| format!("Không lưu được cấu hình TTS: {e}"))
    }

    pub fn to_public(&self) -> TtsConfigPublicDto {
        TtsConfigPublicDto {
            source: self.source,
            auto_prefetch: self.auto_prefetch,
            prefetch_opted_out: self.prefetch_opted_out,
            local_dir: self.local_dir.clone(),
            server_url: self.server_url.clone(),
            has_server_api_key: self
                .server_api_key
                .as_deref()
                .is_some_and(|k| !k.trim().is_empty()),
            voice: self.voice.clone(),
            speed: self.speed,
            prosody: self.prosody,
            volume: self.volume,
            fallback_to_system: self.fallback_to_system,
            notify_read_enabled: self.notify_read_enabled,
            notify_read_scope: self.notify_read_scope,
            notify_read_folder_ids: self.notify_read_folder_ids.clone(),
            notify_read_max_chars: self.notify_read_max_chars,
            ai_auto_read_replies: self.ai_auto_read_replies,
            ai_allow_speak_tool: self.ai_allow_speak_tool,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsConfigPublicDto {
    pub source: TtsSource,
    pub auto_prefetch: bool,
    pub prefetch_opted_out: bool,
    pub local_dir: String,
    pub server_url: String,
    pub has_server_api_key: bool,
    pub voice: String,
    pub speed: f32,
    pub prosody: TtsProsody,
    pub volume: f32,
    pub fallback_to_system: bool,
    pub notify_read_enabled: bool,
    pub notify_read_scope: TtsNotifyScope,
    pub notify_read_folder_ids: Vec<String>,
    pub notify_read_max_chars: usize,
    pub ai_auto_read_replies: bool,
    pub ai_allow_speak_tool: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TtsConfigUpdate {
    pub source: Option<TtsSource>,
    pub auto_prefetch: Option<bool>,
    pub prefetch_opted_out: Option<bool>,
    pub local_dir: Option<String>,
    pub server_url: Option<String>,
    pub server_api_key: Option<String>,
    pub clear_server_api_key: Option<bool>,
    pub voice: Option<String>,
    pub speed: Option<f32>,
    pub prosody: Option<TtsProsody>,
    pub volume: Option<f32>,
    pub fallback_to_system: Option<bool>,
    pub notify_read_enabled: Option<bool>,
    pub notify_read_scope: Option<TtsNotifyScope>,
    pub notify_read_folder_ids: Option<Vec<String>>,
    pub notify_read_max_chars: Option<usize>,
    pub ai_auto_read_replies: Option<bool>,
    pub ai_allow_speak_tool: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtsVoiceInfoDto {
    pub id: String,
    pub name: String,
    pub gender: String,
    pub region: String,
    pub style: String,
    pub featured: Option<u32>,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtsStatusDto {
    pub managed_installed: bool,
    pub managed_dir: String,
    pub managed_bytes: u64,
    pub total_pack_bytes: u64,
    pub partial_bytes: u64,
    pub downloading: bool,
    pub download_throttled: bool,
    pub local_dir_ready: bool,
    pub local_dir_error: Option<String>,
    pub effective_engine: String,
    pub worker_running: bool,
    pub metered_network: bool,
    pub disk_free_bytes: Option<u64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtsDownloadProgressDto {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub bytes_per_sec: u64,
    pub throttled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtsStreamEventDto {
    pub request_id: String,
    pub kind: String, // "loading" | "audio" | "done" | "error"
    pub sample_rate: u32,
    pub pcm_b64: Option<String>,
    pub engine: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtsServerTestResultDto {
    pub ok: bool,
    pub message: String,
    pub voices_count: Option<usize>,
    pub latency_ms: u64,
}

#[derive(Debug, Clone)]
pub struct ResolvedVieneuInstall {
    pub exe_path: PathBuf,
    pub home_dir: PathBuf,
    pub model_path: PathBuf,
    pub voices_json_path: Option<PathBuf>,
}

pub fn tts_config_file(data_root: &Path) -> PathBuf {
    data_root.join("tts_config.json")
}

pub fn managed_vieneu_dir(data_root: &Path) -> PathBuf {
    data_root.join("tts").join(TTS_RUNTIME_PACK_VERSION)
}

fn tts_part_zip_path(data_root: &Path) -> PathBuf {
    managed_vieneu_dir(data_root).join(format!("{TTS_RUNTIME_ZIP_NAME}.part"))
}

pub fn resolve_vieneu_install(dir: &Path) -> Result<ResolvedVieneuInstall, String> {
    if !dir.is_dir() {
        return Err("Thư mục VieNeu không tồn tại.".into());
    }
    let exe_name = if cfg!(target_os = "windows") {
        "vieneu.exe"
    } else {
        "vieneu"
    };
    let candidate_exes = [
        dir.join(exe_name),
        dir.join("target").join("release").join(exe_name),
        dir.join("bin").join(exe_name),
    ];
    let exe_path = candidate_exes
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| format!("Không tìm thấy tệp thực thi `{exe_name}` trong thư mục đã chọn."))?;

    let gguf_rel = Path::new("models")
        .join("vieneu-tts-v3-turbo")
        .join("gguf")
        .join("vieneu-v3-turbo-q8_0.gguf");
    let candidate_models = [
        dir.join(&gguf_rel),
        dir.join("models").join("turbo-q4-mix.gguf"),
        dir.join("vieneu-v3-turbo-q8_0.gguf"),
    ];
    let model_path = candidate_models
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| {
            "Không tìm thấy tệp model `vieneu-v3-turbo-q8_0.gguf` trong thư mục `models/`."
                .to_string()
        })?;

    let g2p_path = dir.join("models").join("sea_g2p.bin");
    if !g2p_path.is_file() {
        return Err("Thiếu tệp từ điển phát âm `models/sea_g2p.bin`.".into());
    }

    let voices_json_path = [
        dir.join("models").join("voices_v3_turbo.json"),
        dir.join("assets").join("voices_v3_turbo.json"),
    ]
    .into_iter()
    .find(|p| p.is_file());

    if voices_json_path.is_none() {
        return Err("Thiếu danh mục giọng đọc `voices_v3_turbo.json`.".into());
    }

    Ok(ResolvedVieneuInstall {
        exe_path,
        home_dir: dir.to_path_buf(),
        model_path,
        voices_json_path,
    })
}

pub fn is_managed_vieneu_installed(data_root: &Path) -> bool {
    resolve_vieneu_install(&managed_vieneu_dir(data_root)).is_ok()
}

pub fn managed_vieneu_bytes(data_root: &Path) -> u64 {
    let dir = managed_vieneu_dir(data_root);
    let Ok(inst) = resolve_vieneu_install(&dir) else {
        return 0;
    };
    let mut sum = 0u64;
    for p in [
        Some(inst.exe_path),
        Some(inst.model_path),
        Some(dir.join("models").join("sea_g2p.bin")),
        inst.voices_json_path,
    ]
    .into_iter()
    .flatten()
    {
        if let Ok(m) = std::fs::metadata(p) {
            sum = sum.saturating_add(m.len());
        }
    }
    sum
}

pub fn validate_tts_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Vui lòng nhập địa chỉ máy chủ TTS (ví dụ http://127.0.0.1:8080).".into());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "Địa chỉ máy chủ TTS không đúng định dạng URL.".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Địa chỉ máy chủ TTS chỉ hỗ trợ http:// hoặc https://.".into());
    }
    if parsed.host_str().is_none() {
        return Err("Địa chỉ máy chủ TTS thiếu tên máy chủ hoặc IP.".into());
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrefetchSkipReason {
    Disabled,
    OptedOut,
    SourceNotAuto,
    AlreadyInstalled,
    NetworkSlow,
    NetworkTimeouts,
    NetworkLowThroughput,
    MeteredConnection,
    InActiveCall,
    LowDiskSpace,
}

pub struct PrefetchEligibilityInput<'a> {
    pub config: &'a TtsConfig,
    pub managed_installed: bool,
    pub network: &'a NetworkHealthDto,
    pub metered_network: bool,
    pub in_active_call: bool,
    pub disk_free_bytes: Option<u64>,
}

pub fn evaluate_prefetch_eligibility(
    input: &PrefetchEligibilityInput<'_>,
) -> Result<(), PrefetchSkipReason> {
    if !input.config.auto_prefetch {
        return Err(PrefetchSkipReason::Disabled);
    }
    if input.config.prefetch_opted_out {
        return Err(PrefetchSkipReason::OptedOut);
    }
    if input.config.source != TtsSource::VieneuAuto {
        return Err(PrefetchSkipReason::SourceNotAuto);
    }
    if input.managed_installed {
        return Err(PrefetchSkipReason::AlreadyInstalled);
    }
    if input.in_active_call {
        return Err(PrefetchSkipReason::InActiveCall);
    }
    if input.metered_network {
        return Err(PrefetchSkipReason::MeteredConnection);
    }
    if input.network.is_slow {
        return Err(PrefetchSkipReason::NetworkSlow);
    }
    if input.network.recent_timeouts > 0 {
        return Err(PrefetchSkipReason::NetworkTimeouts);
    }
    if let Some(bps) = input.network.ewma_bytes_per_sec {
        if bps < TTS_PREFETCH_MIN_EWMA_BPS {
            return Err(PrefetchSkipReason::NetworkLowThroughput);
        }
    }
    if let Some(free) = input.disk_free_bytes {
        if free < TTS_PREFETCH_MIN_DISK_FREE_BYTES {
            return Err(PrefetchSkipReason::LowDiskSpace);
        }
    }
    Ok(())
}

pub fn is_metered_network() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};
        let Ok(profile) = NetworkInformation::GetInternetConnectionProfile() else {
            return false;
        };
        let Ok(cost) = profile.GetConnectionCost() else {
            return false;
        };
        let Ok(cost_type) = cost.NetworkCostType() else {
            return false;
        };
        let approaching = cost.ApproachingDataLimit().unwrap_or(false);
        let over_limit = cost.OverDataLimit().unwrap_or(false);
        let roaming = cost.Roaming().unwrap_or(false);
        approaching
            || over_limit
            || roaming
            || cost_type == NetworkCostType::Fixed
            || cost_type == NetworkCostType::Variable
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn disk_free_bytes(path: &Path) -> Option<u64> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(
                lp_directory_name: *const u16,
                lp_free_bytes_available_to_caller: *mut u64,
                lp_total_number_of_bytes: *mut u64,
                lp_total_number_of_free_bytes: *mut u64,
            ) -> i32;
        }

        let mut target = path.to_path_buf();
        while !target.exists() {
            if !target.pop() {
                break;
            }
        }
        let wide: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut avail: u64 = 0;
        let mut total: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut avail as *mut u64,
                &mut total as *mut u64,
                &mut total_free as *mut u64,
            )
        };
        if ok != 0 {
            Some(avail)
        } else {
            None
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        None
    }
}

/// Split arbitrary narration into worker-safe chunks (each <= `max_chars` and <= 600 chars),
/// stripping VieNeu control tokens `<|` / `|>` that worker rejects.
pub fn split_tts_scenes(raw: &str, max_chars: usize) -> Vec<String> {
    let cap = max_chars.clamp(80, 560);
    let cleaned = raw
        .replace("<|", " ")
        .replace("|>", " ")
        .replace('\r', "\n");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut current = String::new();
    let mut total_chars = 0usize;

    let flush = |buf: &mut String, dest: &mut Vec<String>| {
        let s = buf.trim();
        if !s.is_empty() && dest.len() < MAX_TTS_SCENES {
            dest.push(s.to_string());
        }
        buf.clear();
    };

    for para in trimmed.split('\n') {
        let p = para.trim();
        if p.is_empty() {
            continue;
        }
        if total_chars >= MAX_TTS_TEXT_CHARS || out.len() >= MAX_TTS_SCENES {
            break;
        }
        let mut start = 0usize;
        let bytes = p.as_bytes();
        let mut sentences: Vec<&str> = Vec::new();
        for (idx, ch) in p.char_indices() {
            if matches!(ch, '.' | '!' | '?' | '…' | ';') {
                let end = idx + ch.len_utf8();
                let next_is_space_or_end =
                    end >= bytes.len() || p[end..].starts_with(char::is_whitespace);
                if next_is_space_or_end {
                    let seg = p[start..end].trim();
                    if !seg.is_empty() {
                        sentences.push(seg);
                    }
                    start = end;
                }
            }
        }
        if start < p.len() {
            let tail = p[start..].trim();
            if !tail.is_empty() {
                sentences.push(tail);
            }
        }

        for sent in sentences {
            if total_chars >= MAX_TTS_TEXT_CHARS || out.len() >= MAX_TTS_SCENES {
                break;
            }
            let sent_len = sent.chars().count();
            if sent_len <= cap {
                let cur_len = current.chars().count();
                if !current.is_empty() && cur_len + 1 + sent_len > cap {
                    flush(&mut current, &mut out);
                    if out.len() >= MAX_TTS_SCENES {
                        break;
                    }
                }
                if !current.is_empty() {
                    current.push(' ');
                }
                current.push_str(sent);
                total_chars = total_chars.saturating_add(sent_len);
            } else {
                flush(&mut current, &mut out);
                let mut piece = String::new();
                for word in sent.split_whitespace() {
                    let wlen = word.chars().count();
                    let plen = piece.chars().count();
                    if !piece.is_empty() && plen + 1 + wlen > cap {
                        flush(&mut piece, &mut out);
                        if out.len() >= MAX_TTS_SCENES {
                            break;
                        }
                    }
                    if wlen > cap {
                        let truncated: String = word.chars().take(cap).collect();
                        if !piece.is_empty() {
                            flush(&mut piece, &mut out);
                        }
                        if out.len() < MAX_TTS_SCENES {
                            out.push(truncated);
                            total_chars = total_chars.saturating_add(cap);
                        }
                    } else {
                        if !piece.is_empty() {
                            piece.push(' ');
                        }
                        piece.push_str(word);
                        total_chars = total_chars.saturating_add(wlen);
                    }
                }
                flush(&mut piece, &mut out);
            }
        }
        flush(&mut current, &mut out);
    }
    flush(&mut current, &mut out);
    out
}

pub fn vietnamese_slug(name: &str) -> String {
    let mut out = String::new();
    let mut prev_us = false;
    for ch in name.chars() {
        let mapped = match ch {
            'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ' | 'ă' | 'ằ' | 'ắ'
            | 'ặ' | 'ẳ' | 'ẵ' | 'À' | 'Á' | 'Ạ' | 'Ả' | 'Ã' | 'Â' | 'Ầ' | 'Ấ' | 'Ậ' | 'Ẩ' | 'Ẫ'
            | 'Ă' | 'Ằ' | 'Ắ' | 'Ặ' | 'Ẳ' | 'Ẵ' => 'a',
            'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' | 'È' | 'É' | 'Ẹ'
            | 'Ẻ' | 'Ẽ' | 'Ê' | 'Ề' | 'Ế' | 'Ệ' | 'Ể' | 'Ễ' => 'e',
            'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' | 'Ì' | 'Í' | 'Ị' | 'Ỉ' | 'Ĩ' => 'i',
            'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ' | 'ơ' | 'ờ' | 'ớ'
            | 'ợ' | 'ở' | 'ỡ' | 'Ò' | 'Ó' | 'Ọ' | 'Ỏ' | 'Õ' | 'Ô' | 'Ồ' | 'Ố' | 'Ộ' | 'Ổ' | 'Ỗ'
            | 'Ơ' | 'Ờ' | 'Ớ' | 'Ợ' | 'Ở' | 'Ỡ' => 'o',
            'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' | 'Ù' | 'Ú' | 'Ụ'
            | 'Ủ' | 'Ũ' | 'Ư' | 'Ừ' | 'Ứ' | 'Ự' | 'Ử' | 'Ữ' => 'u',
            'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' | 'Ỳ' | 'Ý' | 'Ỵ' | 'Ỷ' | 'Ỹ' => 'y',
            'đ' | 'Đ' => 'd',
            c if c.is_ascii_alphanumeric() => c.to_ascii_lowercase(),
            _ => '_',
        };
        if mapped == '_' {
            if !prev_us && !out.is_empty() {
                out.push('_');
                prev_us = true;
            }
        } else {
            out.push(mapped);
            prev_us = false;
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    out
}

pub fn built_in_vieneu_voices() -> Vec<TtsVoiceInfoDto> {
    type VoiceRow = (&'static str, &'static str, &'static str, &'static str, &'static str, Option<u32>, &'static str);
    let rows: &[VoiceRow] = &[
        ("hai_dang", "Hải Đăng", "male", "Bắc", "tu_nhien", Some(1), "Nam · Bắc · Tự nhiên (mặc định)"),
        ("mai_anh", "Mai Anh", "female", "Bắc", "tin_tuc", Some(2), "Nữ · Bắc · Tin tức"),
        ("truc_ly", "Trúc Ly", "female", "Bắc", "tu_nhien", Some(3), "Nữ · Bắc · Tự nhiên"),
        ("ngoc_huyen", "Ngọc Huyền", "female", "Bắc", "tu_nhien", Some(4), "Nữ · Bắc · Tự nhiên"),
        ("thuy_dung", "Thùy Dung", "female", "Nam", "tin_tuc", Some(5), "Nữ · Nam · Tin tức"),
        ("thien_minh", "Thiện Minh", "male", "Bắc", "doc_truyen", Some(6), "Nam · Bắc · Kể chuyện"),
        ("quang_son", "Quang Sơn", "male", "Trung", "tu_nhien", Some(7), "Nam · Trung · Tự nhiên"),
        ("ngoc_tran", "Ngọc Trân", "female", "Trung", "tu_nhien", Some(8), "Nữ · Trung · Tự nhiên"),
        ("thien_tam_duc", "Thiền Tâm Đức", "male", "Bắc", "doc_truyen", Some(9), "Nam · Bắc · Kể chuyện"),
        ("adam_bua", "Adam bựa", "male", "Bắc", "tu_nhien", Some(10), "Nam · Bắc · Tự nhiên"),
        ("minh_duc", "Minh Đức", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("huu_duc", "Hữu Đức", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("pham_tuyen", "Phạm Tuyên", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("quang_minh", "Quang Minh", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("quoc_tuan", "Quốc Tuấn", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("thanh_binh", "Thanh Bình", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("tien_dat", "Tiến Đạt", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("xuan_vinh", "Xuân Vĩnh", "male", "Bắc", "tu_nhien", None, "Nam · Bắc"),
        ("bao_trang", "Bảo Trang", "female", "Bắc", "tu_nhien", None, "Nữ · Bắc"),
        ("ha_my", "Hà My", "female", "Bắc", "tu_nhien", None, "Nữ · Bắc"),
        ("mai_chi", "Mai Chi", "female", "Bắc", "tu_nhien", None, "Nữ · Bắc"),
        ("ngoc_linh", "Ngọc Linh", "female", "Bắc", "tu_nhien", None, "Nữ · Bắc"),
        ("quynh_anh", "Quỳnh Anh", "female", "Bắc", "tu_nhien", None, "Nữ · Bắc"),
        ("doan_trang", "Đoan Trang", "female", "Bắc", "tu_nhien", None, "Nữ · Bắc"),
        ("adam", "Adam", "male", "Nam", "tu_nhien", None, "Nam · Nam"),
        ("gia_huy", "Gia Huy", "male", "Nam", "tu_nhien", None, "Nam · Nam"),
        ("minh_triet", "Minh Triết", "male", "Nam", "tu_nhien", None, "Nam · Nam"),
        ("thai_son", "Thái Sơn", "male", "Nam", "tu_nhien", None, "Nam · Nam"),
        ("duc_tri", "Đức Trí", "male", "Nam", "tu_nhien", None, "Nam · Nam"),
        ("kim_oanh", "Kim Oanh", "female", "Nam", "tu_nhien", None, "Nữ · Nam"),
        ("kim_thanh", "Kim Thanh", "female", "Nam", "tu_nhien", None, "Nữ · Nam"),
        ("my_duyen", "Mỹ Duyên", "female", "Nam", "tu_nhien", None, "Nữ · Nam"),
        ("thuc_doan", "Thục Đoan", "female", "Nam", "tu_nhien", None, "Nữ · Nam"),
    ];
    rows.iter()
        .map(|&(id, name, gender, region, style, featured, desc)| TtsVoiceInfoDto {
            id: id.to_string(),
            name: name.to_string(),
            gender: gender.to_string(),
            region: region.to_string(),
            style: style.to_string(),
            featured,
            description: desc.to_string(),
        })
        .collect()
}

pub fn load_voices_from_json(path: &Path) -> Option<Vec<TtsVoiceInfoDto>> {
    let raw = std::fs::read_to_string(path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let presets = val.get("presets")?.as_object()?;
    let mut voices = Vec::with_capacity(presets.len());
    for (name, entry) in presets {
        let gender = entry
            .get("gender")
            .and_then(Value::as_str)
            .unwrap_or("male")
            .to_string();
        let region = entry
            .get("region")
            .and_then(Value::as_str)
            .unwrap_or("Bắc")
            .to_string();
        let style = entry
            .get("style")
            .and_then(Value::as_str)
            .unwrap_or("tu_nhien")
            .to_string();
        let featured = entry
            .get("featured")
            .and_then(Value::as_u64)
            .map(|n| n as u32);
        let description = entry
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        voices.push(TtsVoiceInfoDto {
            id: vietnamese_slug(name),
            name: name.clone(),
            gender,
            region,
            style,
            featured,
            description,
        });
    }
    if voices.is_empty() {
        return None;
    }
    voices.sort_by(|a, b| {
        let fa = a.featured.unwrap_or(999);
        let fb = b.featured.unwrap_or(999);
        fa.cmp(&fb)
            .then_with(|| a.region.cmp(&b.region))
            .then_with(|| a.name.cmp(&b.name))
    });
    Some(voices)
}

#[cfg(target_os = "windows")]
struct WinChildJob {
    handle: isize,
}

#[cfg(target_os = "windows")]
unsafe impl Send for WinChildJob {}
#[cfg(target_os = "windows")]
unsafe impl Sync for WinChildJob {}

#[cfg(target_os = "windows")]
impl WinChildJob {
    fn attach_pid(pid: u32) -> Option<Self> {
        #[repr(C)]
        struct JobObjectBasicLimitInformation {
            per_process_user_time_limit: i64,
            per_job_user_time_limit: i64,
            limit_flags: u32,
            minimum_working_set_size: usize,
            maximum_working_set_size: usize,
            active_process_limit: u32,
            affinity: usize,
            priority_class: u32,
            scheduling_class: u32,
        }
        #[repr(C)]
        struct IoCounters {
            read_operation_count: u64,
            write_operation_count: u64,
            other_operation_count: u64,
            read_transfer_count: u64,
            write_transfer_count: u64,
            other_transfer_count: u64,
        }
        #[repr(C)]
        struct JobObjectExtendedLimitInformation {
            basic_limit_information: JobObjectBasicLimitInformation,
            io_info: IoCounters,
            process_memory_limit: usize,
            job_memory_limit: usize,
            peak_process_memory_used: usize,
            peak_job_memory_used: usize,
        }

        const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
        const JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS: u32 = 9;
        const PROCESS_SET_QUOTA: u32 = 0x0100;
        const PROCESS_TERMINATE: u32 = 0x0001;

        #[link(name = "kernel32")]
        extern "system" {
            fn CreateJobObjectW(attrs: *const std::ffi::c_void, name: *const u16) -> isize;
            fn SetInformationJobObject(
                job: isize,
                class: u32,
                info: *const std::ffi::c_void,
                len: u32,
            ) -> i32;
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
            fn AssignProcessToJobObject(job: isize, proc: isize) -> i32;
            fn CloseHandle(handle: isize) -> i32;
        }

        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job == 0 {
                return None;
            }
            let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS,
                (&info as *const JobObjectExtendedLimitInformation).cast(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            );
            if ok == 0 {
                CloseHandle(job);
                return None;
            }
            let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if proc == 0 {
                CloseHandle(job);
                return None;
            }
            let assigned = AssignProcessToJobObject(job, proc);
            CloseHandle(proc);
            if assigned == 0 {
                CloseHandle(job);
                return None;
            }
            Some(Self { handle: job })
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for WinChildJob {
    fn drop(&mut self) {
        #[link(name = "kernel32")]
        extern "system" {
            fn CloseHandle(handle: isize) -> i32;
        }
        if self.handle != 0 {
            unsafe {
                CloseHandle(self.handle);
            }
            self.handle = 0;
        }
    }
}

struct VieneuWorkerProcess {
    exe_path: PathBuf,
    home_dir: PathBuf,
    model_path: PathBuf,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    last_used: Instant,
    #[cfg(target_os = "windows")]
    _job: Option<WinChildJob>,
}

impl VieneuWorkerProcess {
    fn matches(&self, inst: &ResolvedVieneuInstall) -> bool {
        self.exe_path == inst.exe_path
            && self.home_dir == inst.home_dir
            && self.model_path == inst.model_path
    }

    fn spawn(inst: &ResolvedVieneuInstall) -> Result<Self, String> {
        let mut cmd = Command::new(&inst.exe_path);
        cmd.arg("worker")
            .arg("--cpu")
            .arg("--model")
            .arg(&inst.model_path)
            .arg("--idle-timeout")
            .arg(TTS_WORKER_MODEL_IDLE_SECS.to_string())
            .env("VIENEU_HOME", &inst.home_dir)
            .env("VIENEU_SUPPRESS_WARNINGS", "1")
            .current_dir(&inst.home_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Không khởi chạy được bộ đọc VieNeu ({e})."))?;

        #[cfg(target_os = "windows")]
        let job = child.id().and_then(WinChildJob::attach_pid);

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Không mở được luồng đầu vào cho VieNeu worker.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Không mở được luồng đầu ra cho VieNeu worker.".to_string())?;

        Ok(Self {
            exe_path: inst.exe_path.clone(),
            home_dir: inst.home_dir.clone(),
            model_path: inst.model_path.clone(),
            child,
            stdin,
            stdout: BufReader::new(stdout),
            last_used: Instant::now(),
            #[cfg(target_os = "windows")]
            _job: job,
        })
    }

    async fn shutdown(mut self) {
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}

struct TempDirGuard(PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sha256_file_hex_streaming(path: &Path) -> Result<String, String> {
    let mut f = std::fs::File::open(path)
        .map_err(|e| format!("Không mở được tệp gói TTS để kiểm tra: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("Lỗi đọc tệp gói TTS: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

fn safe_relative_zip_path(raw: &str) -> Result<PathBuf, String> {
    let p = Path::new(raw);
    let mut clean = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Đường dẫn không hợp lệ trong gói ZIP TTS: {raw}"));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err("Mục tệp rỗng trong gói ZIP TTS.".into());
    }
    Ok(clean)
}

pub fn extract_vieneu_zip_verified(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let staging = dest_dir.join(".staging_extract");
    if staging.exists() {
        let _ = std::fs::remove_dir_all(&staging);
    }
    ensure_private_dir(&staging)
        .map_err(|e| format!("Không tạo được thư mục giải nén tạm TTS: {e}"))?;

    let file = std::fs::File::open(zip_path)
        .map_err(|e| format!("Không mở được tệp ZIP gói giọng nói: {e}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Tệp gói giọng nói không phải định dạng ZIP hợp lệ: {e}"))?;

    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("Lỗi đọc mục ZIP #{idx}: {e}"))?;
        let name = entry
            .name()
            .map_err(|e| format!("Tên tệp ZIP không hợp lệ #{idx}: {e}"))?
            .into_owned();
        if name.ends_with('/') || name.ends_with('\\') {
            continue;
        }
        let rel = safe_relative_zip_path(&name)?;
        let out_path = staging.join(&rel);
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục con giải nén TTS: {e}"))?;
        }
        let mut out_file = std::fs::File::create(&out_path)
            .map_err(|e| format!("Không tạo được tệp giải nén {}: {e}", rel.display()))?;
        std::io::copy(&mut entry, &mut out_file)
            .map_err(|e| format!("Lỗi giải nén {}: {e}", rel.display()))?;
    }

    // Verify extracted staging passes full install check before moving into place
    resolve_vieneu_install(&staging).map_err(|e| {
        let _ = std::fs::remove_dir_all(&staging);
        format!("Gói giọng nói giải nén bị thiếu thành phần: {e}")
    })?;

    for rel in [
        Path::new("vieneu.exe"),
        Path::new("LICENSE"),
        Path::new("HUONG-DAN.txt"),
        Path::new("models/sea_g2p.bin"),
        Path::new("models/voices_v3_turbo.json"),
        Path::new("models/vieneu-tts-v3-turbo/gguf/vieneu-v3-turbo-q8_0.gguf"),
    ] {
        let src = staging.join(rel);
        if !src.is_file() {
            continue;
        }
        let dst = dest_dir.join(rel);
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục đích {}: {e}", parent.display()))?;
        }
        if dst.exists() {
            let _ = std::fs::remove_file(&dst);
        }
        std::fs::rename(&src, &dst)
            .map_err(|e| format!("Không hoàn tất cài đặt {}: {e}", rel.display()))?;
    }

    let _ = std::fs::remove_dir_all(&staging);
    resolve_vieneu_install(dest_dir)?;
    Ok(())
}

pub struct TtsManager {
    data_root: PathBuf,
    config: AsyncMutex<TtsConfig>,
    worker: AsyncMutex<Option<VieneuWorkerProcess>>,
    download_lock: AsyncMutex<()>,
    downloading: AtomicBool,
    download_throttled: Arc<AtomicBool>,
    download_cancel: Arc<AtomicBool>,
    active_cancels: std::sync::Mutex<HashMap<String, Arc<AtomicBool>>>,
    last_error: std::sync::Mutex<Option<String>>,
    req_seq: AtomicU64,
}

impl TtsManager {
    pub fn new(data_root: PathBuf) -> Self {
        let cfg = TtsConfig::load_from_file(&tts_config_file(&data_root));
        Self {
            data_root,
            config: AsyncMutex::new(cfg),
            worker: AsyncMutex::new(None),
            download_lock: AsyncMutex::new(()),
            downloading: AtomicBool::new(false),
            download_throttled: Arc::new(AtomicBool::new(false)),
            download_cancel: Arc::new(AtomicBool::new(false)),
            active_cancels: std::sync::Mutex::new(HashMap::new()),
            last_error: std::sync::Mutex::new(None),
            req_seq: AtomicU64::new(1),
        }
    }

    pub async fn get_config(&self) -> TtsConfig {
        self.config.lock().await.clone()
    }

    pub async fn update_config(&self, update: TtsConfigUpdate) -> Result<TtsConfigPublicDto, String> {
        let mut cfg = self.config.lock().await;
        if let Some(v) = update.source {
            cfg.source = v;
        }
        if let Some(v) = update.auto_prefetch {
            cfg.auto_prefetch = v;
        }
        if let Some(v) = update.prefetch_opted_out {
            cfg.prefetch_opted_out = v;
        }
        if let Some(v) = update.local_dir {
            cfg.local_dir = v;
        }
        if let Some(v) = update.server_url {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                validate_tts_server_url(trimmed)?;
            }
            cfg.server_url = trimmed.trim_end_matches('/').to_string();
        }
        if update.clear_server_api_key == Some(true) {
            cfg.server_api_key = None;
        } else if let Some(v) = update.server_api_key {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                cfg.server_api_key = Some(trimmed.to_string());
            }
        }
        if let Some(v) = update.voice {
            cfg.voice = v;
        }
        if let Some(v) = update.speed {
            cfg.speed = v;
        }
        if let Some(v) = update.prosody {
            cfg.prosody = v;
        }
        if let Some(v) = update.volume {
            cfg.volume = v;
        }
        if let Some(v) = update.fallback_to_system {
            cfg.fallback_to_system = v;
        }
        if let Some(v) = update.notify_read_enabled {
            cfg.notify_read_enabled = v;
        }
        if let Some(v) = update.notify_read_scope {
            cfg.notify_read_scope = v;
        }
        if let Some(v) = update.notify_read_folder_ids {
            cfg.notify_read_folder_ids = v;
        }
        if let Some(v) = update.notify_read_max_chars {
            cfg.notify_read_max_chars = v;
        }
        if let Some(v) = update.ai_auto_read_replies {
            cfg.ai_auto_read_replies = v;
        }
        if let Some(v) = update.ai_allow_speak_tool {
            cfg.ai_allow_speak_tool = v;
        }
        cfg.normalize();
        cfg.save_to_file(&tts_config_file(&self.data_root))?;
        Ok(cfg.to_public())
    }

    pub async fn status(&self) -> TtsStatusDto {
        let cfg = self.config.lock().await.clone();
        let managed_dir = managed_vieneu_dir(&self.data_root);
        let managed_installed = is_managed_vieneu_installed(&self.data_root);
        let managed_bytes = if managed_installed {
            managed_vieneu_bytes(&self.data_root)
        } else {
            0
        };
        let partial_bytes = std::fs::metadata(tts_part_zip_path(&self.data_root))
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .unwrap_or(0);
        let (local_dir_ready, local_dir_error) = if cfg.local_dir.is_empty() {
            (false, None)
        } else {
            match resolve_vieneu_install(Path::new(&cfg.local_dir)) {
                Ok(_) => (true, None),
                Err(e) => (false, Some(e)),
            }
        };

        let effective_engine = match cfg.source {
            TtsSource::VieneuAuto => {
                if managed_installed {
                    "vieneu_managed"
                } else if cfg.fallback_to_system {
                    "system"
                } else {
                    "unavailable"
                }
            }
            TtsSource::VieneuLocal => {
                if local_dir_ready {
                    "vieneu_local"
                } else if cfg.fallback_to_system {
                    "system"
                } else {
                    "unavailable"
                }
            }
            TtsSource::OpenaiServer => {
                if validate_tts_server_url(&cfg.server_url).is_ok() {
                    "openai_server"
                } else if cfg.fallback_to_system {
                    "system"
                } else {
                    "unavailable"
                }
            }
            TtsSource::System => "system",
        }
        .to_string();

        let worker_running = self.worker.lock().await.is_some();
        let last_error = self
            .last_error
            .lock()
            .ok()
            .and_then(|g| g.clone());

        TtsStatusDto {
            managed_installed,
            managed_dir: managed_dir.to_string_lossy().to_string(),
            managed_bytes,
            total_pack_bytes: TTS_RUNTIME_ZIP_BYTES,
            partial_bytes,
            downloading: self.downloading.load(Ordering::SeqCst),
            download_throttled: self.download_throttled.load(Ordering::SeqCst),
            local_dir_ready,
            local_dir_error,
            effective_engine,
            worker_running,
            metered_network: is_metered_network(),
            disk_free_bytes: disk_free_bytes(&managed_dir),
            last_error,
        }
    }

    pub async fn list_voices(&self) -> Vec<TtsVoiceInfoDto> {
        let cfg = self.config.lock().await.clone();
        let candidate_dirs = match cfg.source {
            TtsSource::VieneuLocal if !cfg.local_dir.is_empty() => {
                vec![PathBuf::from(&cfg.local_dir), managed_vieneu_dir(&self.data_root)]
            }
            _ => vec![managed_vieneu_dir(&self.data_root)],
        };
        for dir in candidate_dirs {
            if let Ok(inst) = resolve_vieneu_install(&dir) {
                if let Some(vp) = inst.voices_json_path {
                    if let Some(list) = load_voices_from_json(&vp) {
                        return list;
                    }
                }
            }
        }
        built_in_vieneu_voices()
    }

    pub fn boost_download_if_active(&self) -> bool {
        if self.downloading.load(Ordering::SeqCst) {
            self.download_throttled.store(false, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub fn cancel_download(&self) {
        self.download_cancel.store(true, Ordering::SeqCst);
    }

    pub async fn delete_managed_runtime(&self) -> Result<TtsStatusDto, String> {
        self.cancel_download();
        self.shutdown_worker().await;
        let _guard = self.download_lock.lock().await;
        let dir = managed_vieneu_dir(&self.data_root);
        if dir.exists() {
            tokio::fs::remove_dir_all(&dir)
                .await
                .map_err(|e| format!("Không xóa được gói giọng nói VieNeu: {e}"))?;
        }
        {
            let mut cfg = self.config.lock().await;
            cfg.prefetch_opted_out = true;
            let _ = cfg.save_to_file(&tts_config_file(&self.data_root));
        }
        if let Ok(mut err) = self.last_error.lock() {
            *err = None;
        }
        Ok(self.status().await)
    }

    pub async fn ensure_downloaded<F>(
        &self,
        relay_cfg: &RelayConfig,
        throttled: bool,
        mut on_progress: F,
    ) -> Result<TtsStatusDto, String>
    where
        F: FnMut(TtsDownloadProgressDto),
    {
        if !throttled && self.downloading.load(Ordering::SeqCst) {
            // Upgrade in-flight throttled prefetch to full-speed priority download
            self.download_throttled.store(false, Ordering::SeqCst);
        }

        let _guard = self.download_lock.lock().await;
        if is_managed_vieneu_installed(&self.data_root) {
            on_progress(TtsDownloadProgressDto {
                stage: "ready".into(),
                downloaded_bytes: TTS_RUNTIME_ZIP_BYTES,
                total_bytes: TTS_RUNTIME_ZIP_BYTES,
                percent: 100,
                bytes_per_sec: 0,
                throttled: false,
                error: None,
            });
            return Ok(self.status().await);
        }

        if !throttled {
            let mut cfg = self.config.lock().await;
            if cfg.prefetch_opted_out {
                cfg.prefetch_opted_out = false;
                let _ = cfg.save_to_file(&tts_config_file(&self.data_root));
            }
        }

        self.download_cancel.store(false, Ordering::SeqCst);
        self.download_throttled.store(throttled, Ordering::SeqCst);
        self.downloading.store(true, Ordering::SeqCst);
        if let Ok(mut err) = self.last_error.lock() {
            *err = None;
        }

        let res = self
            .download_and_extract_zip(relay_cfg, &mut on_progress)
            .await;

        self.downloading.store(false, Ordering::SeqCst);
        self.download_throttled.store(false, Ordering::SeqCst);

        if let Err(ref e) = res {
            if let Ok(mut err) = self.last_error.lock() {
                *err = Some(e.clone());
            }
            on_progress(TtsDownloadProgressDto {
                stage: if e.contains("tạm dừng") || e.contains("đã hủy") {
                    "paused".into()
                } else {
                    "error".into()
                },
                downloaded_bytes: std::fs::metadata(tts_part_zip_path(&self.data_root))
                    .ok()
                    .map(|m| m.len())
                    .unwrap_or(0),
                total_bytes: TTS_RUNTIME_ZIP_BYTES,
                percent: 0,
                bytes_per_sec: 0,
                throttled: false,
                error: Some(e.clone()),
            });
        }
        res?;
        Ok(self.status().await)
    }

    async fn download_and_extract_zip<F>(
        &self,
        relay_cfg: &RelayConfig,
        on_progress: &mut F,
    ) -> Result<(), String>
    where
        F: FnMut(TtsDownloadProgressDto),
    {
        let dest_dir = managed_vieneu_dir(&self.data_root);
        ensure_private_dir(&dest_dir)
            .map_err(|e| format!("Không tạo được thư mục gói giọng nói: {e}"))?;

        let part_path = tts_part_zip_path(&self.data_root);
        let mut existing_bytes = std::fs::metadata(&part_path)
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .unwrap_or(0);
        if existing_bytes > TTS_RUNTIME_ZIP_BYTES {
            let _ = tokio::fs::remove_file(&part_path).await;
            existing_bytes = 0;
        }

        if existing_bytes < TTS_RUNTIME_ZIP_BYTES {
            let builder = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(45))
                .user_agent("TezaDesktop-TTS/1.0");
            let builder = relay_cfg
                .apply_to_client_builder(builder)
                .map_err(|e| format!("Lỗi cấu hình kết nối mạng cho tải gói giọng nói: {e}"))?;
            let client = builder
                .build()
                .map_err(|e| format!("Không khởi tạo được kết nối tải gói giọng nói: {e}"))?;

            let mut req = client.get(TTS_RUNTIME_ZIP_URL);
            if existing_bytes > 0 {
                req = req.header(
                    reqwest::header::RANGE,
                    format!("bytes={existing_bytes}-"),
                );
            }

            let resp = req
                .send()
                .await
                .map_err(|e| format!("Không kết nối được máy chủ tải gói VieNeu Q8 ({e})"))?;

            let status = resp.status();
            let mut file = if existing_bytes > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT {
                tokio::fs::OpenOptions::new()
                    .append(true)
                    .open(&part_path)
                    .await
                    .map_err(|e| format!("Không mở tiếp được tệp tải dở: {e}"))?
            } else if status.is_success() {
                existing_bytes = 0;
                tokio::fs::File::create(&part_path)
                    .await
                    .map_err(|e| format!("Không tạo được tệp tải gói giọng nói: {e}"))?
            } else if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err("Tệp tải dở không khớp kích thước, vui lòng thử tải lại.".into());
            } else {
                return Err(format!(
                    "Máy chủ trả về mã {} khi tải gói VieNeu Q8.",
                    status.as_u16()
                ));
            };

            let mut downloaded = existing_bytes;
            let mut last_emit = Instant::now();
            let mut window_start = Instant::now();
            let mut window_bytes: u64 = 0;
            let mut stream = resp.bytes_stream();

            on_progress(TtsDownloadProgressDto {
                stage: "downloading".into(),
                downloaded_bytes: downloaded,
                total_bytes: TTS_RUNTIME_ZIP_BYTES,
                percent: ((downloaded * 100) / TTS_RUNTIME_ZIP_BYTES.max(1)).min(99) as u8,
                bytes_per_sec: 0,
                throttled: self.download_throttled.load(Ordering::SeqCst),
                error: None,
            });

            while let Some(chunk_res) = stream.next().await {
                if self.download_cancel.load(Ordering::SeqCst) {
                    let _ = file.flush().await;
                    return Err("Đã hủy tải gói giọng nói (tiến độ đã được giữ lại).".into());
                }
                let is_throttled = self.download_throttled.load(Ordering::SeqCst);
                if is_throttled {
                    let net = zalo_core::network_health::global_network_health().snapshot();
                    if net.is_slow || is_metered_network() {
                        let _ = file.flush().await;
                        return Err("Tạm dừng tải ngầm vì mạng đang chậm hoặc đang dùng mạng tính phí.".into());
                    }
                }

                let chunk = chunk_res
                    .map_err(|e| format!("Đường truyền bị gián đoạn khi tải gói giọng nói ({e})"))?;
                downloaded = downloaded.saturating_add(chunk.len() as u64);
                if downloaded > MAX_TTS_ZIP_BYTES {
                    let _ = tokio::fs::remove_file(&part_path).await;
                    return Err("Tệp tải về vượt quá kích thước an toàn cho phép.".into());
                }
                file.write_all(&chunk)
                    .await
                    .map_err(|e| format!("Không ghi được dữ liệu gói giọng nói: {e}"))?;

                window_bytes = window_bytes.saturating_add(chunk.len() as u64);
                let elapsed_secs = window_start.elapsed().as_secs_f64();
                let current_bps = if elapsed_secs > 0.05 {
                    (window_bytes as f64 / elapsed_secs) as u64
                } else {
                    0
                };

                if is_throttled && window_bytes >= 64 * 1024 {
                    let expected = Duration::from_secs_f64(
                        window_bytes as f64 / TTS_PREFETCH_THROTTLE_BPS as f64,
                    );
                    if let Some(sleep_dur) = expected.checked_sub(window_start.elapsed()) {
                        if sleep_dur > Duration::from_millis(10) {
                            tokio::time::sleep(sleep_dur.min(Duration::from_millis(400))).await;
                        }
                    }
                }

                if last_emit.elapsed() >= Duration::from_millis(180) {
                    last_emit = Instant::now();
                    let pct = ((downloaded * 100) / TTS_RUNTIME_ZIP_BYTES.max(1)).min(99) as u8;
                    on_progress(TtsDownloadProgressDto {
                        stage: "downloading".into(),
                        downloaded_bytes: downloaded,
                        total_bytes: TTS_RUNTIME_ZIP_BYTES,
                        percent: pct,
                        bytes_per_sec: current_bps,
                        throttled: self.download_throttled.load(Ordering::SeqCst),
                        error: None,
                    });
                    if window_start.elapsed() >= Duration::from_secs(2) {
                        window_start = Instant::now();
                        window_bytes = 0;
                    }
                }
            }

            file.flush()
                .await
                .map_err(|e| format!("Lỗi hoàn tất ghi gói giọng nói: {e}"))?;
            drop(file);
        }

        on_progress(TtsDownloadProgressDto {
            stage: "verifying".into(),
            downloaded_bytes: TTS_RUNTIME_ZIP_BYTES,
            total_bytes: TTS_RUNTIME_ZIP_BYTES,
            percent: 99,
            bytes_per_sec: 0,
            throttled: false,
            error: None,
        });

        let part_for_hash = part_path.clone();
        let computed = tokio::task::spawn_blocking(move || sha256_file_hex_streaming(&part_for_hash))
            .await
            .map_err(|e| format!("Lỗi kiểm tra toàn vẹn gói giọng nói: {e}"))??;
        if !computed.eq_ignore_ascii_case(TTS_RUNTIME_ZIP_SHA256) {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(
                "Kiểm tra SHA-256 gói VieNeu Q8 không khớp. Đã xóa tệp lỗi, vui lòng tải lại."
                    .into(),
            );
        }

        on_progress(TtsDownloadProgressDto {
            stage: "extracting".into(),
            downloaded_bytes: TTS_RUNTIME_ZIP_BYTES,
            total_bytes: TTS_RUNTIME_ZIP_BYTES,
            percent: 99,
            bytes_per_sec: 0,
            throttled: false,
            error: None,
        });

        let part_for_extract = part_path.clone();
        let dest_for_extract = dest_dir.clone();
        tokio::task::spawn_blocking(move || {
            extract_vieneu_zip_verified(&part_for_extract, &dest_for_extract)
        })
        .await
        .map_err(|e| format!("Lỗi tác vụ giải nén gói giọng nói: {e}"))??;

        let _ = tokio::fs::remove_file(&part_path).await;

        on_progress(TtsDownloadProgressDto {
            stage: "ready".into(),
            downloaded_bytes: TTS_RUNTIME_ZIP_BYTES,
            total_bytes: TTS_RUNTIME_ZIP_BYTES,
            percent: 100,
            bytes_per_sec: 0,
            throttled: false,
            error: None,
        });
        Ok(())
    }

    pub fn cancel_request(&self, request_id: Option<&str>) {
        if let Ok(map) = self.active_cancels.lock() {
            match request_id {
                Some(id) => {
                    if let Some(flag) = map.get(id) {
                        flag.store(true, Ordering::SeqCst);
                    }
                }
                None => {
                    for flag in map.values() {
                        flag.store(true, Ordering::SeqCst);
                    }
                }
            }
        }
    }

    pub async fn shutdown_worker(&self) {
        let taken = self.worker.lock().await.take();
        if let Some(w) = taken {
            w.shutdown().await;
        }
    }

    pub async fn sweep_idle_worker(&self) {
        let should_kill = {
            let guard = self.worker.lock().await;
            guard
                .as_ref()
                .is_some_and(|w| w.last_used.elapsed() >= Duration::from_secs(TTS_WORKER_PROCESS_IDLE_SECS))
        };
        if should_kill {
            self.shutdown_worker().await;
        }
    }

    pub async fn test_openai_server(
        &self,
        url: &str,
        api_key: Option<&str>,
        relay_cfg: &RelayConfig,
    ) -> TtsServerTestResultDto {
        let started = Instant::now();
        let base = match validate_tts_server_url(url) {
            Ok(u) => u,
            Err(e) => {
                return TtsServerTestResultDto {
                    ok: false,
                    message: e,
                    voices_count: None,
                    latency_ms: 0,
                };
            }
        };
        let cfg = self.config.lock().await.clone();
        let effective_key = api_key
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or(cfg.server_api_key);

        let builder = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(10))
            .user_agent("TezaDesktop-TTS/1.0");
        let client = match relay_cfg
            .apply_to_client_builder(builder)
            .map_err(|e| format!("Lỗi cấu hình mạng: {e}"))
            .and_then(|b| b.build().map_err(|e| format!("Lỗi khởi tạo kết nối: {e}")))
        {
            Ok(c) => c,
            Err(e) => {
                return TtsServerTestResultDto {
                    ok: false,
                    message: e,
                    voices_count: None,
                    latency_ms: started.elapsed().as_millis() as u64,
                };
            }
        };

        let mut req = client.get(format!("{base}/v1/voices"));
        if let Some(ref k) = effective_key {
            req = req.bearer_auth(k);
        }
        match req.send().await {
            Ok(resp) if resp.status().is_success() => {
                let voices_count = resp
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| {
                        v.as_array()
                            .map(|a| a.len())
                            .or_else(|| v.get("voices").and_then(Value::as_array).map(|a| a.len()))
                            .or_else(|| v.get("data").and_then(Value::as_array).map(|a| a.len()))
                    });
                TtsServerTestResultDto {
                    ok: true,
                    message: match voices_count {
                        Some(n) => format!("Kết nối thành công ({n} giọng đọc sẵn sàng)."),
                        None => "Kết nối máy chủ TTS thành công.".into(),
                    },
                    voices_count,
                    latency_ms: started.elapsed().as_millis() as u64,
                }
            }
            Ok(resp) if resp.status() == reqwest::StatusCode::NOT_FOUND => {
                // Fallback probe /health for custom OpenAI-compatible servers without /v1/voices
                let mut hreq = client.get(format!("{base}/health"));
                if let Some(ref k) = effective_key {
                    hreq = hreq.bearer_auth(k);
                }
                match hreq.send().await {
                    Ok(hr) if hr.status().is_success() => TtsServerTestResultDto {
                        ok: true,
                        message: "Kết nối máy chủ TTS thành công.".into(),
                        voices_count: None,
                        latency_ms: started.elapsed().as_millis() as u64,
                    },
                    Ok(hr) => TtsServerTestResultDto {
                        ok: false,
                        message: format!("Máy chủ phản hồi mã {}.", hr.status().as_u16()),
                        voices_count: None,
                        latency_ms: started.elapsed().as_millis() as u64,
                    },
                    Err(e) => TtsServerTestResultDto {
                        ok: false,
                        message: format!("Không kết nối được máy chủ TTS: {e}"),
                        voices_count: None,
                        latency_ms: started.elapsed().as_millis() as u64,
                    },
                }
            }
            Ok(resp) => TtsServerTestResultDto {
                ok: false,
                message: format!("Máy chủ từ chối với mã {}.", resp.status().as_u16()),
                voices_count: None,
                latency_ms: started.elapsed().as_millis() as u64,
            },
            Err(e) => TtsServerTestResultDto {
                ok: false,
                message: format!("Không kết nối được máy chủ TTS: {e}"),
                voices_count: None,
                latency_ms: started.elapsed().as_millis() as u64,
            },
        }
    }

    pub async fn speak_stream<F>(
        &self,
        request_id: String,
        text: String,
        voice_override: Option<String>,
        speed_override: Option<f32>,
        relay_cfg: &RelayConfig,
        mut emit: F,
    ) -> Result<String, String>
    where
        F: FnMut(TtsStreamEventDto),
    {
        let cfg = self.config.lock().await.clone();
        let voice = voice_override
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(cfg.voice.as_str())
            .to_string();
        let speed = speed_override
            .filter(|v| v.is_finite())
            .unwrap_or(cfg.speed)
            .clamp(0.6, 1.8);

        let scenes = split_tts_scenes(&text, MAX_TTS_SCENE_CHARS);
        if scenes.is_empty() {
            return Err("Nội dung đọc đang trống.".into());
        }

        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.active_cancels.lock() {
            map.insert(request_id.clone(), Arc::clone(&cancel_flag));
        }

        let result = match cfg.source {
            TtsSource::System => Err("USE_SYSTEM_TTS".into()),
            TtsSource::OpenaiServer => {
                self.speak_via_openai_server(
                    &request_id,
                    &scenes,
                    &voice,
                    speed,
                    &cfg,
                    relay_cfg,
                    &cancel_flag,
                    &mut emit,
                )
                .await
            }
            TtsSource::VieneuLocal => {
                let inst = resolve_vieneu_install(Path::new(&cfg.local_dir))?;
                self.speak_via_worker(
                    &request_id,
                    &inst,
                    "vieneu_local",
                    &scenes,
                    &voice,
                    speed,
                    cfg.prosody,
                    &cancel_flag,
                    &mut emit,
                )
                .await
            }
            TtsSource::VieneuAuto => {
                let managed_dir = managed_vieneu_dir(&self.data_root);
                let inst = resolve_vieneu_install(&managed_dir)
                    .map_err(|_| "VIENEU_NOT_INSTALLED".to_string())?;
                self.speak_via_worker(
                    &request_id,
                    &inst,
                    "vieneu_managed",
                    &scenes,
                    &voice,
                    speed,
                    cfg.prosody,
                    &cancel_flag,
                    &mut emit,
                )
                .await
            }
        };

        if let Ok(mut map) = self.active_cancels.lock() {
            map.remove(&request_id);
        }

        match &result {
            Ok(engine_name) => {
                emit(TtsStreamEventDto {
                    request_id,
                    kind: "done".into(),
                    sample_rate: TTS_DEFAULT_SAMPLE_RATE,
                    pcm_b64: None,
                    engine: engine_name.clone(),
                    error: None,
                });
            }
            Err(err) if err != "USE_SYSTEM_TTS" && err != "VIENEU_NOT_INSTALLED" => {
                emit(TtsStreamEventDto {
                    request_id,
                    kind: "error".into(),
                    sample_rate: TTS_DEFAULT_SAMPLE_RATE,
                    pcm_b64: None,
                    engine: String::new(),
                    error: Some(err.clone()),
                });
            }
            _ => {}
        }

        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn speak_via_worker<F>(
        &self,
        request_id: &str,
        inst: &ResolvedVieneuInstall,
        engine_label: &str,
        scenes: &[String],
        voice: &str,
        speed: f32,
        prosody: TtsProsody,
        cancel_flag: &AtomicBool,
        emit: &mut F,
    ) -> Result<String, String>
    where
        F: FnMut(TtsStreamEventDto),
    {
        let mut guard = self.worker.lock().await;
        if cancel_flag.load(Ordering::SeqCst) {
            return Ok(engine_label.to_string());
        }

        let need_respawn = match guard.as_mut() {
            None => true,
            Some(w) => !w.matches(inst) || w.child.try_wait().ok().flatten().is_some(),
        };
        if need_respawn {
            if let Some(old) = guard.take() {
                old.shutdown().await;
            }
            *guard = Some(VieneuWorkerProcess::spawn(inst)?);
        }

        let seq = self.req_seq.fetch_add(1, Ordering::Relaxed);
        let tmp_dir = self.data_root.join("tts").join("tmp").join(format!("r{seq}"));
        ensure_private_dir(&tmp_dir)
            .map_err(|e| format!("Không tạo được thư mục tạm phát âm: {e}"))?;
        let _tmp_guard = TempDirGuard(tmp_dir.clone());

        let scene_objs: Vec<Value> = scenes
            .iter()
            .map(|s| {
                json!({
                    "narration": s,
                    "voice": voice,
                    "prosody": prosody.as_vieneu_str(),
                })
            })
            .collect();

        let payload = json!({
            "id": request_id,
            "directory": tmp_dir.to_string_lossy().to_string(),
            "voice": voice,
            "stream": true,
            "scenes": scene_objs,
            "options": {
                "speed": speed,
                "prosody": prosody.as_vieneu_str(),
                "cloneCandidates": 1,
            }
        });
        let mut line = serde_json::to_string(&payload)
            .map_err(|e| format!("Lỗi đóng gói yêu cầu TTS: {e}"))?;
        line.push('\n');

        let worker = guard.as_mut().unwrap();
        if let Err(e) = worker.stdin.write_all(line.as_bytes()).await {
            if let Some(old) = guard.take() {
                old.shutdown().await;
            }
            return Err(format!("Không gửi được lệnh tới VieNeu worker: {e}"));
        }
        let _ = worker.stdin.flush().await;
        worker.last_used = Instant::now();

        let mut sample_rate = TTS_DEFAULT_SAMPLE_RATE;
        let mut line_buf = String::new();
        let mut cancelled_mid_stream = false;

        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                cancelled_mid_stream = true;
                break;
            }
            line_buf.clear();
            let read_res = tokio::time::timeout(
                Duration::from_secs(45),
                worker.stdout.read_line(&mut line_buf),
            )
            .await;

            match read_res {
                Ok(Ok(0)) => {
                    if let Some(old) = guard.take() {
                        old.shutdown().await;
                    }
                    return Err("Tiến trình VieNeu worker đã dừng đột ngột.".into());
                }
                Ok(Ok(_)) => {
                    worker.last_used = Instant::now();
                    let trimmed = line_buf.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(ev) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };
                    let ev_name = ev.get("event").and_then(Value::as_str).unwrap_or("");
                    match ev_name {
                        "loading" => {
                            emit(TtsStreamEventDto {
                                request_id: request_id.to_string(),
                                kind: "loading".into(),
                                sample_rate,
                                pcm_b64: None,
                                engine: engine_label.to_string(),
                                error: None,
                            });
                        }
                        "loaded" => {
                            if let Some(sr) = ev.get("sampleRate").and_then(Value::as_u64) {
                                sample_rate = (sr as u32).clamp(8_000, 96_000);
                            }
                        }
                        "audio" => {
                            if cancel_flag.load(Ordering::SeqCst) {
                                cancelled_mid_stream = true;
                                break;
                            }
                            if let Some(pcm) = ev.get("pcm").and_then(Value::as_str) {
                                emit(TtsStreamEventDto {
                                    request_id: request_id.to_string(),
                                    kind: "audio".into(),
                                    sample_rate,
                                    pcm_b64: Some(pcm.to_string()),
                                    engine: engine_label.to_string(),
                                    error: None,
                                });
                            }
                        }
                        "complete" => {
                            break;
                        }
                        "error" => {
                            let msg = ev
                                .get("message")
                                .or_else(|| ev.get("error"))
                                .and_then(Value::as_str)
                                .unwrap_or("Lỗi tổng hợp giọng nói VieNeu.");
                            return Err(msg.to_string());
                        }
                        _ => {}
                    }
                }
                Ok(Err(e)) => {
                    if let Some(old) = guard.take() {
                        old.shutdown().await;
                    }
                    return Err(format!("Lỗi đọc dữ liệu từ VieNeu worker: {e}"));
                }
                Err(_) => {
                    if let Some(old) = guard.take() {
                        old.shutdown().await;
                    }
                    return Err("Quá thời gian chờ phản hồi từ VieNeu worker.".into());
                }
            }
        }

        if cancelled_mid_stream {
            // Restart worker cleanly on next utterance so stale audio chunks are discarded
            if let Some(old) = guard.take() {
                old.shutdown().await;
            }
        }

        Ok(engine_label.to_string())
    }

    #[allow(clippy::too_many_arguments)]
    async fn speak_via_openai_server<F>(
        &self,
        request_id: &str,
        scenes: &[String],
        voice: &str,
        speed: f32,
        cfg: &TtsConfig,
        relay_cfg: &RelayConfig,
        cancel_flag: &AtomicBool,
        emit: &mut F,
    ) -> Result<String, String>
    where
        F: FnMut(TtsStreamEventDto),
    {
        let base = validate_tts_server_url(&cfg.server_url)?;
        let builder = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(45))
            .user_agent("TezaDesktop-TTS/1.0");
        let client = relay_cfg
            .apply_to_client_builder(builder)
            .map_err(|e| format!("Lỗi cấu hình mạng TTS: {e}"))?
            .build()
            .map_err(|e| format!("Không tạo được kết nối HTTP TTS: {e}"))?;

        for scene in scenes {
            if cancel_flag.load(Ordering::SeqCst) {
                break;
            }
            let body = json!({
                "model": "tts-1",
                "voice": voice,
                "input": scene,
                "response_format": "pcm",
                "speed": speed,
                "stream": true,
                "prosody": cfg.prosody.as_vieneu_str(),
            });
            let mut req = client.post(format!("{base}/v1/audio/speech")).json(&body);
            if let Some(ref k) = cfg.server_api_key {
                req = req.bearer_auth(k);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format!("Không gọi được máy chủ TTS ({e})"))?;
            if !resp.status().is_success() {
                return Err(format!(
                    "Máy chủ TTS trả về mã lỗi {}.",
                    resp.status().as_u16()
                ));
            }

            let mut sample_rate = TTS_DEFAULT_SAMPLE_RATE;
            let mut checked_header = false;
            let mut carry: Vec<u8> = Vec::new();
            let mut stream = resp.bytes_stream();

            while let Some(chunk_res) = stream.next().await {
                if cancel_flag.load(Ordering::SeqCst) {
                    return Ok("openai_server".to_string());
                }
                let chunk = chunk_res.map_err(|e| format!("Lỗi luồng âm thanh TTS: {e}"))?;
                carry.extend_from_slice(&chunk);

                if !checked_header {
                    if carry.len() < 44 {
                        continue;
                    }
                    checked_header = true;
                    if carry.len() >= 44 && &carry[0..4] == b"RIFF" && &carry[8..12] == b"WAVE" {
                        let sr = u32::from_le_bytes([carry[24], carry[25], carry[26], carry[27]]);
                        if (8_000..=96_000).contains(&sr) {
                            sample_rate = sr;
                        }
                        // Strip 44-byte canonical WAV header
                        carry.drain(0..44);
                    }
                }

                let usable = carry.len() & !1; // align to 2-byte PCM16 samples
                if usable >= 4096 {
                    let b64 = B64_STANDARD.encode(&carry[..usable]);
                    carry.drain(0..usable);
                    emit(TtsStreamEventDto {
                        request_id: request_id.to_string(),
                        kind: "audio".into(),
                        sample_rate,
                        pcm_b64: Some(b64),
                        engine: "openai_server".into(),
                        error: None,
                    });
                }
            }

            let usable = carry.len() & !1;
            if usable > 0 && !cancel_flag.load(Ordering::SeqCst) {
                let b64 = B64_STANDARD.encode(&carry[..usable]);
                emit(TtsStreamEventDto {
                    request_id: request_id.to_string(),
                    kind: "audio".into(),
                    sample_rate,
                    pcm_b64: Some(b64),
                    engine: "openai_server".into(),
                    error: None,
                });
            }
        }

        Ok("openai_server".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zalo_core::network_health::NetworkSpeedTier;

    fn normal_net(ewma: Option<u64>) -> NetworkHealthDto {
        NetworkHealthDto {
            tier: NetworkSpeedTier::Normal,
            is_slow: false,
            ewma_bytes_per_sec: ewma,
            recent_timeouts: 0,
            reason: None,
            updated_at_ms: 0,
        }
    }

    #[test]
    fn prefetch_eligibility_enforces_all_safety_guards() {
        let cfg = TtsConfig::default();
        let net = normal_net(Some(2_000_000));
        let base = PrefetchEligibilityInput {
            config: &cfg,
            managed_installed: false,
            network: &net,
            metered_network: false,
            in_active_call: false,
            disk_free_bytes: Some(10_000_000_000),
        };
        assert_eq!(evaluate_prefetch_eligibility(&base), Ok(()));

        let mut opted_out = cfg.clone();
        opted_out.prefetch_opted_out = true;
        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                config: &opted_out,
                ..base
            }),
            Err(PrefetchSkipReason::OptedOut)
        );

        let mut disabled = cfg.clone();
        disabled.auto_prefetch = false;
        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                config: &disabled,
                ..base
            }),
            Err(PrefetchSkipReason::Disabled)
        );

        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                metered_network: true,
                ..base
            }),
            Err(PrefetchSkipReason::MeteredConnection)
        );
        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                in_active_call: true,
                ..base
            }),
            Err(PrefetchSkipReason::InActiveCall)
        );
        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                disk_free_bytes: Some(500_000_000),
                ..base
            }),
            Err(PrefetchSkipReason::LowDiskSpace)
        );

        let slow_net = NetworkHealthDto {
            tier: NetworkSpeedTier::Slow,
            is_slow: true,
            ..net.clone()
        };
        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                network: &slow_net,
                ..base
            }),
            Err(PrefetchSkipReason::NetworkSlow)
        );

        let low_bps = normal_net(Some(300_000));
        assert_eq!(
            evaluate_prefetch_eligibility(&PrefetchEligibilityInput {
                network: &low_bps,
                ..base
            }),
            Err(PrefetchSkipReason::NetworkLowThroughput)
        );
    }

    #[test]
    fn split_tts_scenes_respects_bounds_and_strips_control_tokens() {
        let scenes = split_tts_scenes(
            "Xin chào <|special|> bạn! Hôm nay trời đẹp quá. Chúng ta họp lúc 14:30 nhé.",
            60,
        );
        assert!(!scenes.is_empty());
        for s in &scenes {
            assert!(!s.contains("<|"));
            assert!(!s.contains("|>"));
            assert!(s.chars().count() <= 80);
        }
        assert!(split_tts_scenes("   \n  ", 120).is_empty());
    }

    #[test]
    fn vietnamese_slug_normalizes_accents() {
        assert_eq!(vietnamese_slug("Hải Đăng"), "hai_dang");
        assert_eq!(vietnamese_slug("Đức Trí"), "duc_tri");
        assert_eq!(vietnamese_slug("Thiền Tâm Đức"), "thien_tam_duc");
    }

    #[test]
    fn safe_relative_zip_path_blocks_traversal() {
        assert!(safe_relative_zip_path("vieneu.exe").is_ok());
        assert!(safe_relative_zip_path("models/sea_g2p.bin").is_ok());
        assert!(safe_relative_zip_path("../evil.exe").is_err());
        assert!(safe_relative_zip_path("/etc/passwd").is_err());
    }

    #[test]
    fn config_normalizes_and_redacts_api_key_in_public_dto() {
        let mut cfg = TtsConfig {
            speed: 9.0,
            volume: -1.0,
            notify_read_max_chars: 10,
            server_url: " http://127.0.0.1:8080/ ".into(),
            server_api_key: Some(" sk-secret-123 ".into()),
            voice: "   ".into(),
            ..TtsConfig::default()
        };
        cfg.normalize();
        assert!((cfg.speed - 1.8).abs() < 1e-6);
        assert!((cfg.volume - 0.1).abs() < 1e-6);
        assert_eq!(cfg.notify_read_max_chars, 60);
        assert_eq!(cfg.server_url, "http://127.0.0.1:8080");
        assert_eq!(cfg.voice, "hai_dang");
        let pub_dto = cfg.to_public();
        assert!(pub_dto.has_server_api_key);
        let serialized = serde_json::to_string(&pub_dto).unwrap();
        assert!(!serialized.contains("sk-secret-123"));
    }

    #[test]
    fn builtin_voices_has_all_33_presets() {
        let list = built_in_vieneu_voices();
        assert_eq!(list.len(), 33);
        assert_eq!(list[0].id, "hai_dang");
    }

    #[tokio::test]
    async fn live_local_vieneu_worker_streams_pcm_if_present() {
        let local_repo = PathBuf::from(r"L:\VieNeu-TTS-Rust");
        if resolve_vieneu_install(&local_repo).is_err() {
            return;
        }
        let tmp_root = std::env::temp_dir().join(format!(
            "teza-tts-live-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ));
        let _ = std::fs::create_dir_all(&tmp_root);
        let mgr = TtsManager::new(tmp_root.clone());
        mgr.update_config(TtsConfigUpdate {
            source: Some(TtsSource::VieneuLocal),
            local_dir: Some(local_repo.to_string_lossy().to_string()),
            voice: Some("hai_dang".into()),
            ..TtsConfigUpdate::default()
        })
        .await
        .expect("update_config");

        let status = mgr.status().await;
        assert!(status.local_dir_ready);
        assert_eq!(status.effective_engine, "vieneu_local");

        let voices = mgr.list_voices().await;
        assert_eq!(voices.len(), 33);

        let mut audio_chunks = 0usize;
        let mut total_pcm_bytes = 0usize;
        let mut saw_done = false;
        let relay = RelayConfig::default();
        let engine = mgr
            .speak_stream(
                "live-req-1".into(),
                "Xin chào từ Teza!".into(),
                None,
                None,
                &relay,
                |ev| {
                    if ev.kind == "audio" {
                        audio_chunks += 1;
                        if let Some(b64) = ev.pcm_b64 {
                            total_pcm_bytes += b64.len();
                        }
                    } else if ev.kind == "done" {
                        saw_done = true;
                    }
                },
            )
            .await
            .expect("live speak_stream should succeed");
        assert_eq!(engine, "vieneu_local");
        assert!(saw_done);
        assert!(audio_chunks > 0, "expected streamed PCM chunks");
        assert!(total_pcm_bytes > 10_000, "expected non-trivial PCM audio payload");

        mgr.shutdown_worker().await;
        let _ = std::fs::remove_dir_all(&tmp_root);
    }
}
