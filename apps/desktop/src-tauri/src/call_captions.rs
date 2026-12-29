use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::{Mutex, RwLock};
use tokio::task::JoinHandle;

use teza_call::{CallAudioChannel, CallAudioChunk, CallPhase};
use zalo_core::ai::{ai_translate_text_with_tone_and_relay, check_ai_relay_policy, AiConfig, AiOperation};
use zalo_core::data_dir::write_private_atomic;
use zalo_core::relay::RelayConfig;
use zalo_core::store::MessageStore;
use zalo_core::translate::{
    check_translate_relay_policy, translate_api_only_with_relay, TranslateConfig,
    TranslateInputItem, TranslateProvider,
};

use crate::call::CallManager;
use crate::stt::{find_language_spec, SttManager};

const CAPTION_CHUNK_SAMPLES: usize = 5_120; // 320 ms @ 16 kHz
const CAPTION_AUDIO_QUEUE_CAP: usize = 256;
const CAPTION_LIVE_BEAM: usize = 2;
const SILENCE_RMS_THRESHOLD: f32 = 0.0035;
const SILENCE_TAIL_CHUNKS: u32 = 5; // keep pushing ~1.6s of trailing silence so VAD closes turns cleanly

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CallCaptionMode {
    #[default]
    Both,
    RemoteOnly,
}

fn default_lang() -> String {
    "vi".to_string()
}

fn default_translate_target() -> String {
    "vi".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallCaptionConfig {
    #[serde(default)]
    pub mode: CallCaptionMode,
    #[serde(default = "default_lang")]
    pub language: String,
    #[serde(default)]
    pub translate_enabled: bool,
    #[serde(default = "default_translate_target")]
    pub translate_target: String,
}

impl Default for CallCaptionConfig {
    fn default() -> Self {
        Self {
            mode: CallCaptionMode::Both,
            language: default_lang(),
            translate_enabled: false,
            translate_target: default_translate_target(),
        }
    }
}

impl CallCaptionConfig {
    pub fn normalize(&mut self) {
        self.language = find_language_spec(&self.language).id.to_string();
        let target = self.translate_target.trim().to_ascii_lowercase();
        self.translate_target = match target.as_str() {
            "vi" | "en" | "ko" | "ja" | "zh" => target,
            _ => "vi".to_string(),
        };
    }

    pub fn load(data_root: &Path) -> Self {
        let mut cfg = std::fs::read_to_string(call_caption_prefs_file(data_root))
            .ok()
            .and_then(|s| serde_json::from_str::<CallCaptionConfig>(&s).ok())
            .unwrap_or_default();
        cfg.normalize();
        cfg
    }

    pub fn save(&self, data_root: &Path) -> Result<(), String> {
        let mut clean = self.clone();
        clean.normalize();
        let json = serde_json::to_vec_pretty(&clean)
            .map_err(|e| format!("Không tuần tự hóa được cài đặt phụ đề cuộc gọi: {e}"))?;
        write_private_atomic(&call_caption_prefs_file(data_root), &json)
            .map_err(|e| format!("Không lưu được cài đặt phụ đề cuộc gọi: {e}"))
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CallCaptionUpdate {
    pub mode: Option<CallCaptionMode>,
    pub language: Option<String>,
    pub translate_enabled: Option<bool>,
    pub translate_target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallCaptionStateDto {
    pub active: bool,
    pub call_id: Option<i64>,
    pub mode: CallCaptionMode,
    pub language: String,
    pub translate_enabled: bool,
    pub translate_target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallCaptionLineDto {
    pub id: String,
    pub call_id: i64,
    pub speaker_role: String, // "self" | "peer"
    pub speaker_name: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub translated_text: Option<String>,
    pub is_final: bool,
    pub ts_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallCaptionTranslatedDto {
    pub call_id: i64,
    pub id: String,
    pub translated_text: String,
}

pub fn call_caption_prefs_file(data_root: &Path) -> PathBuf {
    data_root.join("call_caption_prefs.json")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn f32_pcm_to_i16_b64(samples: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(samples.len() * 2);
    for &s in samples {
        let clamped = if s.is_finite() {
            s.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let v = (clamped * 32767.0).round() as i16;
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    B64_STANDARD.encode(&bytes)
}

fn chunk_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / (samples.len() as f32)).sqrt()
}

/// Extract newly appended finalized text from tinyasr's cumulative `committed` string.
pub fn extract_new_committed_delta(committed: &str, prev_chars: &mut usize) -> Option<String> {
    let total_chars = committed.chars().count();
    if total_chars <= *prev_chars {
        if total_chars < *prev_chars {
            *prev_chars = total_chars;
        }
        return None;
    }
    let delta: String = committed.chars().skip(*prev_chars).collect();
    *prev_chars = total_chars;
    let clean = delta.trim().to_string();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

struct ChannelStreamTracker {
    session_id: String,
    speaker_role: &'static str,
    speaker_name: String,
    committed_chars: usize,
    last_partial: String,
    buf: Vec<f32>,
    silent_chunks_after_speech: u32,
    had_speech: bool,
}

impl ChannelStreamTracker {
    fn new(session_id: String, speaker_role: &'static str, speaker_name: String) -> Self {
        Self {
            session_id,
            speaker_role,
            speaker_name,
            committed_chars: 0,
            last_partial: String::new(),
            buf: Vec::with_capacity(CAPTION_CHUNK_SAMPLES * 2),
            silent_chunks_after_speech: 0,
            had_speech: false,
        }
    }
}

struct CaptionTranslateJob {
    app: AppHandle,
    call_id: i64,
    line_id: String,
    source_text: String,
    source_lang: String,
    target_lang: String,
    translate_cfg: Arc<Mutex<TranslateConfig>>,
    ai_cfg: Arc<Mutex<AiConfig>>,
    relay_cfg: Arc<Mutex<RelayConfig>>,
    data_root: PathBuf,
}

fn spawn_caption_translation(job: CaptionTranslateJob) {
    let CaptionTranslateJob {
        app,
        call_id,
        line_id,
        source_text,
        source_lang,
        target_lang,
        translate_cfg: translate_cfg_arc,
        ai_cfg: ai_cfg_arc,
        relay_cfg: relay_cfg_arc,
        data_root,
    } = job;
    if source_text.trim().is_empty() || source_lang.eq_ignore_ascii_case(&target_lang) {
        return;
    }
    tokio::spawn(async move {
        let t_cfg = translate_cfg_arc.lock().await.clone();
        let relay = relay_cfg_arc.lock().await.clone();
        let target_upper = target_lang.to_ascii_uppercase();

        let mut translated: Option<String> = None;

        // 1) Prefer DeepL API if configured and non-empty key (fastest latency for live captions)
        if t_cfg.provider == TranslateProvider::Deepl
            && !t_cfg.deepl_key.trim().is_empty()
            && check_translate_relay_policy(TranslateProvider::Deepl, &relay).is_ok()
        {
            let items = [TranslateInputItem {
                msg_id: line_id.clone(),
                text: source_text.clone(),
            }];
            if let Ok(res) = translate_api_only_with_relay(
                &t_cfg,
                &relay,
                &items,
                Some(&target_upper),
                Some(TranslateProvider::Deepl),
            )
            .await
            {
                if let Some(first) = res.into_iter().next() {
                    let clean = first.translated_text.trim().to_string();
                    if !clean.is_empty() && !clean.eq_ignore_ascii_case(source_text.trim()) {
                        translated = Some(clean);
                    }
                }
            }
        }

        // 2) Fallback / primary AI translate when AI is enabled
        if translated.is_none() {
            let ai_cfg = ai_cfg_arc.lock().await.clone();
            if ai_cfg.enabled && check_ai_relay_policy(&ai_cfg, &relay, AiOperation::Translate).is_ok()
            {
                if let Ok(out) = ai_translate_text_with_tone_and_relay(
                    &ai_cfg,
                    &relay,
                    Some(&data_root),
                    &source_text,
                    &target_upper,
                    None,
                )
                .await
                {
                    let clean = out.trim().to_string();
                    if !clean.is_empty() && !clean.eq_ignore_ascii_case(source_text.trim()) {
                        translated = Some(clean);
                    }
                }
            }
        }

        if let Some(translated_text) = translated {
            let _ = app.emit(
                "core://call-caption-translated",
                CallCaptionTranslatedDto {
                    call_id,
                    id: line_id,
                    translated_text,
                },
            );
        }
    });
}

struct ActiveCaptionRun {
    call_id: i64,
    stop: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

pub struct CallCaptionsContext {
    pub call_mgr: Arc<CallManager>,
    pub store: Arc<Mutex<MessageStore>>,
    pub stt: Arc<SttManager>,
    pub translate_cfg: Arc<Mutex<TranslateConfig>>,
    pub ai_cfg: Arc<Mutex<AiConfig>>,
    pub relay_cfg: Arc<Mutex<RelayConfig>>,
}

pub struct CallCaptionsManager {
    data_root: PathBuf,
    config: Arc<RwLock<CallCaptionConfig>>,
    active: Mutex<Option<ActiveCaptionRun>>,
    line_seq: Arc<AtomicU64>,
}

impl CallCaptionsManager {
    pub fn new(data_root: PathBuf) -> Self {
        let initial = CallCaptionConfig::load(&data_root);
        Self {
            data_root,
            config: Arc::new(RwLock::new(initial)),
            active: Mutex::new(None),
            line_seq: Arc::new(AtomicU64::new(1)),
        }
    }

    pub async fn state(&self) -> CallCaptionStateDto {
        let cfg = self.config.read().await.clone();
        let active_g = self.active.lock().await;
        let (is_active, call_id) = match active_g.as_ref() {
            Some(run) if !run.task.is_finished() => (true, Some(run.call_id)),
            _ => (false, None),
        };
        CallCaptionStateDto {
            active: is_active,
            call_id,
            mode: cfg.mode,
            language: cfg.language,
            translate_enabled: cfg.translate_enabled,
            translate_target: cfg.translate_target,
            error: None,
        }
    }

    pub async fn start(
        &self,
        app: &AppHandle,
        ctx: CallCaptionsContext,
        patch: Option<CallCaptionUpdate>,
    ) -> Result<CallCaptionStateDto, String> {
        if let Some(p) = patch {
            self.apply_config_patch(p).await?;
        }
        self.stop(app, &ctx.call_mgr).await;

        let eng = ctx
            .call_mgr
            .active_engine()
            .await
            .ok_or_else(|| "Không có cuộc gọi nào đang hoạt động.".to_string())?;
        let snap = eng
            .snapshot()
            .await
            .ok_or_else(|| "Không có cuộc gọi nào đang hoạt động.".to_string())?;
        if snap.phase != CallPhase::Connected {
            return Err("Chỉ có thể bật phụ đề trực tiếp khi cuộc gọi đã kết nối.".to_string());
        }

        let cfg_snap = self.config.read().await.clone();

        // Pre-open STT streams so any missing model / worker error surfaces immediately to the caller
        let rx_sid = ctx
            .stt
            .stream_start_with_opts(Some(cfg_snap.language.clone()), Some(true), Some(CAPTION_LIVE_BEAM))
            .await?;
        let tx_sid = if cfg_snap.mode == CallCaptionMode::Both {
            match ctx
                .stt
                .stream_start_with_opts(
                    Some(cfg_snap.language.clone()),
                    Some(true),
                    Some(CAPTION_LIVE_BEAM),
                )
                .await
            {
                Ok(s) => Some(s),
                Err(e) => {
                    ctx.stt.stream_cancel(&rx_sid).await;
                    return Err(e);
                }
            }
        } else {
            None
        };

        let (call_id, std_rx) = match eng.attach_caption_tap(CAPTION_AUDIO_QUEUE_CAP).await {
            Ok(pair) => pair,
            Err(e) => {
                ctx.stt.stream_cancel(&rx_sid).await;
                if let Some(ref s) = tx_sid {
                    ctx.stt.stream_cancel(s).await;
                }
                return Err(e.to_string());
            }
        };

        let partner_name = {
            let profiles = ctx
                .store
                .lock()
                .await
                .resolve_known_profiles()
                .unwrap_or_default();
            profiles
                .get(&snap.partner_id)
                .map(|(n, _)| n.trim().to_string())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| {
                    let fb = snap.partner_name.trim();
                    if fb.is_empty() {
                        "Đối phương".to_string()
                    } else {
                        fb.to_string()
                    }
                })
        };

        let stop = Arc::new(AtomicBool::new(false));
        let stop_bridge = stop.clone();
        let (async_tx, mut async_rx) = tokio::sync::mpsc::channel::<CallAudioChunk>(128);
        std::thread::Builder::new()
            .name("teza-caption-bridge".to_string())
            .spawn(move || {
                while !stop_bridge.load(Ordering::Relaxed) {
                    match std_rx.recv_timeout(std::time::Duration::from_millis(80)) {
                        Ok(chunk) => {
                            let _ = async_tx.try_send(chunk);
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .map_err(|e| format!("Không tạo được luồng cầu nối phụ đề: {e}"))?;

        let app_task = app.clone();
        let cfg_arc = self.config.clone();
        let line_seq = self.line_seq.clone();
        let stop_task = stop.clone();
        let stt = ctx.stt.clone();
        let eng_task = eng.clone();
        let translate_cfg = ctx.translate_cfg.clone();
        let ai_cfg = ctx.ai_cfg.clone();
        let relay_cfg = ctx.relay_cfg.clone();
        let data_root = self.data_root.clone();

        let task = tokio::spawn(async move {
            let mut rx_tracker =
                ChannelStreamTracker::new(rx_sid, "peer", partner_name.clone());
            let mut tx_tracker = tx_sid.map(|sid| {
                ChannelStreamTracker::new(sid, "self", "Bạn".to_string())
            });

            while !stop_task.load(Ordering::Relaxed) {
                let Some(chunk) = async_rx.recv().await else {
                    break;
                };
                let live_cfg = cfg_arc.read().await.clone();

                // Dynamically open/close TX stream if user toggled RemoteOnly <-> Both mid-call
                if live_cfg.mode == CallCaptionMode::Both && tx_tracker.is_none() {
                    if let Ok(new_sid) = stt
                        .stream_start_with_opts(
                            Some(live_cfg.language.clone()),
                            Some(true),
                            Some(CAPTION_LIVE_BEAM),
                        )
                        .await
                    {
                        tx_tracker = Some(ChannelStreamTracker::new(
                            new_sid,
                            "self",
                            "Bạn".to_string(),
                        ));
                    }
                } else if live_cfg.mode == CallCaptionMode::RemoteOnly {
                    if let Some(old_tx) = tx_tracker.take() {
                        stt.stream_cancel(&old_tx.session_id).await;
                    }
                }

                let tracker_opt = match chunk.channel {
                    CallAudioChannel::Rx => Some(&mut rx_tracker),
                    CallAudioChannel::Tx => tx_tracker.as_mut(),
                };
                let Some(tracker) = tracker_opt else {
                    continue;
                };

                tracker.buf.extend_from_slice(&chunk.pcm_16k);
                while tracker.buf.len() >= CAPTION_CHUNK_SAMPLES {
                    let slice: Vec<f32> = tracker.buf.drain(..CAPTION_CHUNK_SAMPLES).collect();
                    let rms = chunk_rms(&slice);
                    if rms >= SILENCE_RMS_THRESHOLD {
                        tracker.had_speech = true;
                        tracker.silent_chunks_after_speech = 0;
                    } else {
                        if !tracker.had_speech {
                            continue;
                        }
                        tracker.silent_chunks_after_speech += 1;
                        if tracker.silent_chunks_after_speech > SILENCE_TAIL_CHUNKS {
                            continue;
                        }
                    }

                    let b64 = f32_pcm_to_i16_b64(&slice);
                    match stt.stream_push(&tracker.session_id, &b64, Some(16_000)).await {
                        Ok(upd) => {
                            if let Some(delta) =
                                extract_new_committed_delta(&upd.committed, &mut tracker.committed_chars)
                            {
                                let line_id = format!(
                                    "cap_{}_{}",
                                    call_id,
                                    line_seq.fetch_add(1, Ordering::Relaxed)
                                );
                                tracker.last_partial.clear();
                                let line_dto = CallCaptionLineDto {
                                    id: line_id.clone(),
                                    call_id,
                                    speaker_role: tracker.speaker_role.to_string(),
                                    speaker_name: tracker.speaker_name.clone(),
                                    text: delta.clone(),
                                    translated_text: None,
                                    is_final: true,
                                    ts_ms: now_ms(),
                                };
                                let _ = app_task.emit("core://call-caption-line", &line_dto);

                                // Clear live partial slot for this speaker
                                let _ = app_task.emit(
                                    "core://call-caption-line",
                                    CallCaptionLineDto {
                                        id: format!("live_{}_{}", call_id, tracker.speaker_role),
                                        call_id,
                                        speaker_role: tracker.speaker_role.to_string(),
                                        speaker_name: tracker.speaker_name.clone(),
                                        text: String::new(),
                                        translated_text: None,
                                        is_final: false,
                                        ts_ms: now_ms(),
                                    },
                                );

                                if live_cfg.translate_enabled {
                                    spawn_caption_translation(CaptionTranslateJob {
                                        app: app_task.clone(),
                                        call_id,
                                        line_id,
                                        source_text: delta,
                                        source_lang: live_cfg.language.clone(),
                                        target_lang: live_cfg.translate_target.clone(),
                                        translate_cfg: translate_cfg.clone(),
                                        ai_cfg: ai_cfg.clone(),
                                        relay_cfg: relay_cfg.clone(),
                                        data_root: data_root.clone(),
                                    });
                                }
                            }

                            let clean_partial = upd.partial.trim();
                            if clean_partial != tracker.last_partial {
                                tracker.last_partial = clean_partial.to_string();
                                let _ = app_task.emit(
                                    "core://call-caption-line",
                                    CallCaptionLineDto {
                                        id: format!("live_{}_{}", call_id, tracker.speaker_role),
                                        call_id,
                                        speaker_role: tracker.speaker_role.to_string(),
                                        speaker_name: tracker.speaker_name.clone(),
                                        text: tracker.last_partial.clone(),
                                        translated_text: None,
                                        is_final: false,
                                        ts_ms: now_ms(),
                                    },
                                );
                            }
                        }
                        Err(err) => {
                            let cur = cfg_arc.read().await.clone();
                            let _ = app_task.emit(
                                "core://call-caption-state",
                                CallCaptionStateDto {
                                    active: false,
                                    call_id: None,
                                    mode: cur.mode,
                                    language: cur.language,
                                    translate_enabled: cur.translate_enabled,
                                    translate_target: cur.translate_target,
                                    error: Some(err),
                                },
                            );
                            stop_task.store(true, Ordering::Release);
                            break;
                        }
                    }
                }
            }

            // Flush final sentences on both streams before closing
            let final_cfg = cfg_arc.read().await.clone();
            for mut tracker in std::iter::once(rx_tracker).chain(tx_tracker) {
                if let Ok(done) = stt.stream_finish(&tracker.session_id).await {
                    if let Some(delta) =
                        extract_new_committed_delta(&done.text, &mut tracker.committed_chars)
                    {
                        let line_id = format!(
                            "cap_{}_{}",
                            call_id,
                            line_seq.fetch_add(1, Ordering::Relaxed)
                        );
                        let _ = app_task.emit(
                            "core://call-caption-line",
                            CallCaptionLineDto {
                                id: line_id.clone(),
                                call_id,
                                speaker_role: tracker.speaker_role.to_string(),
                                speaker_name: tracker.speaker_name.clone(),
                                text: delta.clone(),
                                translated_text: None,
                                is_final: true,
                                ts_ms: now_ms(),
                            },
                        );
                        if final_cfg.translate_enabled {
                            spawn_caption_translation(CaptionTranslateJob {
                                app: app_task.clone(),
                                call_id,
                                line_id,
                                source_text: delta,
                                source_lang: final_cfg.language.clone(),
                                target_lang: final_cfg.translate_target.clone(),
                                translate_cfg: translate_cfg.clone(),
                                ai_cfg: ai_cfg.clone(),
                                relay_cfg: relay_cfg.clone(),
                                data_root: data_root.clone(),
                            });
                        }
                    }
                } else {
                    stt.stream_cancel(&tracker.session_id).await;
                }
                let _ = app_task.emit(
                    "core://call-caption-line",
                    CallCaptionLineDto {
                        id: format!("live_{}_{}", call_id, tracker.speaker_role),
                        call_id,
                        speaker_role: tracker.speaker_role.to_string(),
                        speaker_name: tracker.speaker_name.clone(),
                        text: String::new(),
                        translated_text: None,
                        is_final: false,
                        ts_ms: now_ms(),
                    },
                );
            }

            eng_task.detach_caption_tap().await;
            let end_cfg = cfg_arc.read().await.clone();
            let _ = app_task.emit(
                "core://call-caption-state",
                CallCaptionStateDto {
                    active: false,
                    call_id: None,
                    mode: end_cfg.mode,
                    language: end_cfg.language,
                    translate_enabled: end_cfg.translate_enabled,
                    translate_target: end_cfg.translate_target,
                    error: None,
                },
            );
        });

        *self.active.lock().await = Some(ActiveCaptionRun {
            call_id,
            stop,
            task,
        });

        let dto = CallCaptionStateDto {
            active: true,
            call_id: Some(call_id),
            mode: cfg_snap.mode,
            language: cfg_snap.language,
            translate_enabled: cfg_snap.translate_enabled,
            translate_target: cfg_snap.translate_target,
            error: None,
        };
        let _ = app.emit("core://call-caption-state", &dto);
        Ok(dto)
    }

    async fn apply_config_patch(&self, patch: CallCaptionUpdate) -> Result<bool, String> {
        let mut cfg = self.config.write().await;
        let old_lang = cfg.language.clone();
        if let Some(m) = patch.mode {
            cfg.mode = m;
        }
        if let Some(l) = patch.language {
            cfg.language = l;
        }
        if let Some(te) = patch.translate_enabled {
            cfg.translate_enabled = te;
        }
        if let Some(tt) = patch.translate_target {
            cfg.translate_target = tt;
        }
        cfg.normalize();
        cfg.save(&self.data_root)?;
        Ok(cfg.language != old_lang)
    }

    pub async fn update(
        &self,
        app: &AppHandle,
        ctx: CallCaptionsContext,
        patch: CallCaptionUpdate,
    ) -> Result<CallCaptionStateDto, String> {
        let lang_changed = self.apply_config_patch(patch).await?;
        let is_running = {
            let g = self.active.lock().await;
            g.as_ref().is_some_and(|r| !r.task.is_finished())
        };
        if is_running && lang_changed {
            return self.start(app, ctx, None).await;
        }
        let st = self.state().await;
        let _ = app.emit("core://call-caption-state", &st);
        Ok(st)
    }

    pub async fn stop(&self, app: &AppHandle, call_mgr: &Arc<CallManager>) -> CallCaptionStateDto {
        if let Some(eng) = call_mgr.active_engine().await {
            eng.detach_caption_tap().await;
        }
        let old = self.active.lock().await.take();
        if let Some(run) = old {
            run.stop.store(true, Ordering::Release);
            let _ = tokio::time::timeout(std::time::Duration::from_secs(3), run.task).await;
        }
        let st = self.state().await;
        let _ = app.emit("core://call-caption-state", &st);
        st
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn committed_delta_extracts_only_new_vietnamese_sentences() {
        let mut prev = 0usize;
        assert_eq!(
            extract_new_committed_delta("Xin chào anh Hùng.", &mut prev),
            Some("Xin chào anh Hùng.".to_string())
        );
        assert_eq!(
            extract_new_committed_delta("Xin chào anh Hùng.", &mut prev),
            None
        );
        assert_eq!(
            extract_new_committed_delta("Xin chào anh Hùng. Chiều nay họp nhé!", &mut prev),
            Some("Chiều nay họp nhé!".to_string())
        );
    }

    #[test]
    fn caption_config_normalizes_and_persists() {
        let dir = std::env::temp_dir().join(format!("teza_cap_cfg_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mut cfg = CallCaptionConfig {
            mode: CallCaptionMode::RemoteOnly,
            language: "KO".into(),
            translate_enabled: true,
            translate_target: "VI".into(),
        };
        cfg.normalize();
        assert_eq!(cfg.language, "ko");
        assert_eq!(cfg.translate_target, "vi");
        cfg.save(&dir).unwrap();

        let loaded = CallCaptionConfig::load(&dir);
        assert_eq!(loaded, cfg);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
