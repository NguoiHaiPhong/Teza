use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use zalo_core::data_dir::{ensure_private_dir, write_private_atomic};

pub const MAX_CALL_RECORDINGS_INDEX: usize = 200;
const MAX_AUDIO_DATA_URL_BYTES: u64 = 48 * 1024 * 1024; // 48 MiB (~12 min stereo 16kHz WAV)

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallRecordingPrefs {
    #[serde(default)]
    pub auto_record: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CallRecordingSegmentDto {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
    pub start: f32,
    pub end: f32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CallRecordingEntry {
    pub id: String,
    pub call_id: i64,
    pub partner_id: String,
    pub partner_name: String,
    pub call_type: String,
    pub is_caller: bool,
    pub started_at_ms: u64,
    pub ended_at_ms: u64,
    pub duration_ms: u64,
    pub size_bytes: u64,
    pub sample_rate: u32,
    pub channels: u16,
    pub file_name: String,
    pub file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript: Option<String>,
    #[serde(default)]
    pub segments: Vec<CallRecordingSegmentDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallRecordingStateDto {
    pub active: bool,
    pub call_id: Option<i64>,
    pub started_at_ms: u64,
    pub elapsed_ms: u64,
    pub auto_record: bool,
}

pub fn call_recordings_dir(data_root: &Path) -> PathBuf {
    data_root.join("call_recordings")
}

pub fn call_recordings_index_file(data_root: &Path) -> PathBuf {
    call_recordings_dir(data_root).join("index.json")
}

pub fn call_recording_prefs_file(data_root: &Path) -> PathBuf {
    data_root.join("call_recording_prefs.json")
}

pub fn load_call_recording_prefs(data_root: &Path) -> CallRecordingPrefs {
    let path = call_recording_prefs_file(data_root);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<CallRecordingPrefs>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_call_recording_prefs(
    data_root: &Path,
    prefs: &CallRecordingPrefs,
) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(prefs)
        .map_err(|e| format!("Không tuần tự hóa được cài đặt ghi âm cuộc gọi: {e}"))?;
    write_private_atomic(&call_recording_prefs_file(data_root), &json)
        .map_err(|e| format!("Không lưu được cài đặt ghi âm cuộc gọi: {e}"))
}

pub fn sanitize_recording_slug(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if (ch.is_whitespace() || ch == '-' || ch == '_') && !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "call".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn build_recording_file_path(
    data_root: &Path,
    call_id: i64,
    partner_name: &str,
) -> Result<(String, PathBuf), String> {
    let dir = call_recordings_dir(data_root);
    ensure_private_dir(&dir)
        .map_err(|e| format!("Không tạo được thư mục ghi âm cuộc gọi: {e}"))?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let slug = sanitize_recording_slug(partner_name);
    let id = format!("rec_{now_ms}_{}", call_id.unsigned_abs());
    let file_name = format!("{id}_{slug}.wav");
    Ok((id, dir.join(file_name)))
}

fn is_path_inside_recordings_dir(data_root: &Path, candidate: &Path) -> bool {
    let dir = call_recordings_dir(data_root);
    let Ok(canon_dir) = std::fs::canonicalize(&dir) else {
        return false;
    };
    let Ok(canon_cand) = std::fs::canonicalize(candidate) else {
        return false;
    };
    canon_cand.starts_with(&canon_dir) && canon_cand != canon_dir
}

pub struct CallRecordingsStore {
    data_root: PathBuf,
    lock: Mutex<()>,
}

impl CallRecordingsStore {
    pub fn new(data_root: PathBuf) -> Self {
        Self {
            data_root,
            lock: Mutex::new(()),
        }
    }

    pub fn dir(&self) -> PathBuf {
        call_recordings_dir(&self.data_root)
    }

    fn read_index_unlocked(&self) -> Vec<CallRecordingEntry> {
        let path = call_recordings_index_file(&self.data_root);
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Vec::new();
        };
        serde_json::from_str::<Vec<CallRecordingEntry>>(&raw).unwrap_or_default()
    }

    fn write_index_unlocked(&self, entries: &[CallRecordingEntry]) -> Result<(), String> {
        let dir = call_recordings_dir(&self.data_root);
        ensure_private_dir(&dir)
            .map_err(|e| format!("Không tạo được thư mục ghi âm cuộc gọi: {e}"))?;
        let json = serde_json::to_vec_pretty(entries)
            .map_err(|e| format!("Không tuần tự hóa được danh sách ghi âm cuộc gọi: {e}"))?;
        write_private_atomic(&call_recordings_index_file(&self.data_root), &json)
            .map_err(|e| format!("Không lưu được danh sách ghi âm cuộc gọi: {e}"))
    }

    pub async fn list(&self) -> Vec<CallRecordingEntry> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked();
        items.retain(|e| Path::new(&e.file_path).is_file());
        items.sort_by_key(|a| std::cmp::Reverse(a.started_at_ms));
        items
    }

    pub async fn get(&self, id: &str) -> Option<CallRecordingEntry> {
        let _g = self.lock.lock().await;
        self.read_index_unlocked()
            .into_iter()
            .find(|e| e.id == id && Path::new(&e.file_path).is_file())
    }

    pub async fn insert(&self, entry: CallRecordingEntry) -> Result<CallRecordingEntry, String> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked();
        items.retain(|e| e.id != entry.id);
        items.insert(0, entry.clone());
        if items.len() > MAX_CALL_RECORDINGS_INDEX {
            items.truncate(MAX_CALL_RECORDINGS_INDEX);
        }
        self.write_index_unlocked(&items)?;
        Ok(entry)
    }

    pub async fn update_transcript(
        &self,
        id: &str,
        transcript: String,
        segments: Vec<CallRecordingSegmentDto>,
    ) -> Result<CallRecordingEntry, String> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked();
        let entry = items
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or_else(|| "Không tìm thấy bản ghi âm cuộc gọi.".to_string())?;
        entry.transcript = Some(transcript);
        entry.segments = segments;
        let updated = entry.clone();
        self.write_index_unlocked(&items)?;
        Ok(updated)
    }

    pub async fn update_ai_summary(
        &self,
        id: &str,
        summary: String,
    ) -> Result<CallRecordingEntry, String> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked();
        let entry = items
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or_else(|| "Không tìm thấy bản ghi âm cuộc gọi.".to_string())?;
        entry.ai_summary = Some(summary);
        let updated = entry.clone();
        self.write_index_unlocked(&items)?;
        Ok(updated)
    }

    pub async fn delete(&self, id: &str) -> Result<bool, String> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked();
        let Some(pos) = items.iter().position(|e| e.id == id) else {
            return Ok(false);
        };
        let removed = items.remove(pos);
        let file_path = PathBuf::from(&removed.file_path);
        if file_path.is_file() && is_path_inside_recordings_dir(&self.data_root, &file_path) {
            let _ = std::fs::remove_file(&file_path);
        }
        self.write_index_unlocked(&items)?;
        Ok(true)
    }

    pub async fn read_audio_data_url(&self, id: &str) -> Result<String, String> {
        let entry = self
            .get(id)
            .await
            .ok_or_else(|| "Không tìm thấy tệp ghi âm cuộc gọi.".to_string())?;
        let path = PathBuf::from(&entry.file_path);
        if !is_path_inside_recordings_dir(&self.data_root, &path) {
            return Err("Đường dẫn tệp ghi âm không nằm trong thư mục hợp lệ.".to_string());
        }
        let meta = std::fs::metadata(&path)
            .map_err(|e| format!("Không kiểm tra được tệp ghi âm: {e}"))?;
        if meta.len() > MAX_AUDIO_DATA_URL_BYTES {
            return Err(
                "Bản ghi âm quá lớn để phát trực tiếp trong app (> 48 MB). Hãy mở trong thư mục để nghe bằng trình phát Windows."
                    .to_string(),
            );
        }
        let bytes = tokio::fs::read(&path)
            .await
            .map_err(|e| format!("Không đọc được tệp ghi âm: {e}"))?;
        Ok(format!("data:audio/wav;base64,{}", B64_STANDARD.encode(bytes)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn recordings_store_crud_and_prefs_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "teza_call_rec_store_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let prefs = CallRecordingPrefs { auto_record: true };
        save_call_recording_prefs(&dir, &prefs).unwrap();
        assert!(load_call_recording_prefs(&dir).auto_record);

        let (id, wav_path) = build_recording_file_path(&dir, 42, "A Hùng (MTL)").unwrap();
        std::fs::write(&wav_path, b"RIFF\x24\x00\x00\x00WAVEfmt ").unwrap();

        let store = CallRecordingsStore::new(dir.clone());
        let entry = CallRecordingEntry {
            id: id.clone(),
            call_id: 42,
            partner_id: "u1".into(),
            partner_name: "A Hùng".into(),
            call_type: "DirectVoice".into(),
            is_caller: true,
            started_at_ms: 1_700_000_000_000,
            ended_at_ms: 1_700_000_010_000,
            duration_ms: 10_000,
            size_bytes: 16,
            sample_rate: 16_000,
            channels: 2,
            file_name: wav_path.file_name().unwrap().to_string_lossy().to_string(),
            file_path: wav_path.to_string_lossy().to_string(),
            transcript: None,
            segments: Vec::new(),
            ai_summary: None,
        };
        store.insert(entry).await.unwrap();
        assert_eq!(store.list().await.len(), 1);

        let updated = store
            .update_transcript(
                &id,
                "[00:01] Bạn: Xin chào".into(),
                vec![CallRecordingSegmentDto {
                    speaker: Some("Bạn".into()),
                    start: 1.0,
                    end: 2.0,
                    text: "Xin chào".into(),
                }],
            )
            .await
            .unwrap();
        assert_eq!(updated.transcript.as_deref(), Some("[00:01] Bạn: Xin chào"));

        let data_url = store.read_audio_data_url(&id).await.unwrap();
        assert!(data_url.starts_with("data:audio/wav;base64,"));

        assert!(store.delete(&id).await.unwrap());
        assert!(store.list().await.is_empty());
        assert!(!wav_path.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
