use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use zalo_core::data_dir::{ensure_private_dir, write_private_atomic};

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

/// One instance per authenticated UID. Neither the unscoped 0.14.54 WAVs nor
/// their index have an owner field. Never import them into the next login.
pub struct CallRecordingsStore {
    data_root: PathBuf,
    lock: Mutex<()>,
}

impl CallRecordingsStore {
    pub fn open(root: &Path, uid: &str) -> Result<Self, String> {
        if uid.is_empty() || uid == "0" || !uid.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Cần đăng nhập để dùng kho ghi âm.".into());
        }
        let data_root = root.join("accounts").join(uid).join("voice");
        ensure_private_dir(&data_root).map_err(|e| e.to_string())?;
        Ok(Self {
            data_root,
            lock: Mutex::new(()),
        })
    }

    pub fn dir(&self) -> PathBuf {
        call_recordings_dir(&self.data_root)
    }

    pub fn prefs(&self) -> CallRecordingPrefs {
        load_call_recording_prefs(&self.data_root)
    }

    pub fn set_prefs(&self, prefs: CallRecordingPrefs) -> Result<CallRecordingPrefs, String> {
        save_call_recording_prefs(&self.data_root, &prefs)?;
        Ok(prefs)
    }

    pub fn new_recording(&self, call_id: i64, name: &str) -> Result<(String, PathBuf), String> {
        build_recording_file_path(&self.data_root, call_id, name)
    }

    pub fn read_voice_cache(&self) -> Result<Option<Vec<u8>>, String> {
        match std::fs::read(self.data_root.join("voice_transcripts.json")) {
            Ok(data) => Ok(Some(data)),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err.to_string()),
        }
    }

    pub fn write_voice_cache(&self, bytes: &[u8]) -> Result<(), String> {
        write_private_atomic(&self.data_root.join("voice_transcripts.json"), bytes)
            .map_err(|e| e.to_string())
    }

    fn read_index_unlocked(&self) -> Result<Vec<CallRecordingEntry>, String> {
        let bytes = match std::fs::read(call_recordings_index_file(&self.data_root)) {
            Ok(data) => data,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(err) => return Err(err.to_string()),
        };
        // A corrupt index must never be treated as an empty one on the next save.
        let mut items: Vec<CallRecordingEntry> = serde_json::from_slice(&bytes)
            .map_err(|e| format!("Không đọc được danh sách ghi âm: {e}"))?;
        let dir = self.dir();
        for entry in &mut items {
            let name = Path::new(&entry.file_name);
            if name.file_name() != Some(name.as_os_str())
                || !entry.file_name.ends_with(".wav")
                || entry.file_name.contains(['/', '\\', ':'])
            {
                return Err("Tên tệp ghi âm không hợp lệ.".into());
            }
            // Do not trust the absolute path serialized by another installation.
            entry.file_path = dir.join(name).to_string_lossy().into_owned();
        }
        Ok(items)
    }

    fn write_index_unlocked(&self, entries: &[CallRecordingEntry]) -> Result<(), String> {
        let json = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
        write_private_atomic(&call_recordings_index_file(&self.data_root), &json)
            .map_err(|e| e.to_string())
    }

    pub async fn list(&self) -> Result<Vec<CallRecordingEntry>, String> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked()?;
        items.retain(|e| Path::new(&e.file_path).is_file());
        items.sort_by_key(|a| std::cmp::Reverse(a.started_at_ms));
        Ok(items)
    }

    pub async fn get(&self, id: &str) -> Result<Option<CallRecordingEntry>, String> {
        let _g = self.lock.lock().await;
        let found = self
            .read_index_unlocked()?
            .into_iter()
            .find(|e| e.id == id && Path::new(&e.file_path).is_file());
        if let Some(entry) = &found {
            if !is_path_inside_recordings_dir(&self.data_root, Path::new(&entry.file_path)) {
                return Err("Tệp ghi âm không thuộc tài khoản này.".into());
            }
        }
        Ok(found)
    }

    pub async fn insert(&self, entry: CallRecordingEntry) -> Result<CallRecordingEntry, String> {
        let _g = self.lock.lock().await;
        let mut items = self.read_index_unlocked()?;
        items.retain(|e| e.id != entry.id);
        items.insert(0, entry.clone());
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
        let mut items = self.read_index_unlocked()?;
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
        let mut items = self.read_index_unlocked()?;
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
        let mut items = self.read_index_unlocked()?;
        let Some(pos) = items.iter().position(|e| e.id == id) else {
            return Ok(false);
        };
        let removed = items.remove(pos);
        let file_path = PathBuf::from(&removed.file_path);
        if file_path.try_exists().map_err(|e| e.to_string())? {
            if !is_path_inside_recordings_dir(&self.data_root, &file_path) {
                return Err("Đường dẫn bản ghi không hợp lệ.".into());
            }
            tokio::fs::remove_file(&file_path)
                .await
                .map_err(|e| format!("Không xóa được bản ghi âm. Hãy đóng tệp rồi thử lại. {e}"))?;
        }
        self.write_index_unlocked(&items)?;
        Ok(true)
    }

    pub async fn read_audio_data_url(&self, id: &str) -> Result<String, String> {
        let entry = self
            .get(id)
            .await?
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
        assert!(CallRecordingsStore::open(&dir, "").is_err());
        assert!(CallRecordingsStore::open(&dir, "../1234").is_err());
        let store = CallRecordingsStore::open(&dir, "1234").unwrap();
        let other = CallRecordingsStore::open(&dir, "5678").unwrap();
        store.set_prefs(prefs).unwrap();
        assert!(store.prefs().auto_record);
        assert!(!other.prefs().auto_record);
        let (id, wav_path) = store.new_recording(42, "Demo").unwrap();
        let audio = b"RIFF0123WAVEfmt ";
        std::fs::write(&wav_path, audio).unwrap();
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
        store.insert(entry.clone()).await.unwrap();
        assert_eq!(store.list().await.unwrap().len(), 1);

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

        store
            .update_ai_summary(&id, "PRIVATE".into())
            .await
            .unwrap();
        assert!(other.list().await.unwrap().is_empty());
        assert!(!other.delete(&id).await.unwrap());
        store.write_voice_cache(b"SECRET").unwrap();
        assert_eq!(store.read_voice_cache().unwrap().unwrap(), b"SECRET");
        assert!(other.read_voice_cache().unwrap().is_none());
        let raw = std::fs::read(call_recordings_index_file(&store.data_root)).unwrap();
        assert!(String::from_utf8_lossy(&raw).contains("PRIVATE"));
        assert_eq!(std::fs::read(&wav_path).unwrap(), audio);
        assert_eq!(
            std::fs::read(store.data_root.join("voice_transcripts.json")).unwrap(),
            b"SECRET"
        );
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let held = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&wav_path)
                .unwrap();
            assert!(store.delete(&id).await.is_err());
            assert!(wav_path.is_file());
            assert_eq!(store.list().await.unwrap().len(), 1);
            drop(held);
        }
        let reopened = CallRecordingsStore::open(&dir, "1234").unwrap();
        assert_eq!(
            reopened
                .get(&id)
                .await
                .unwrap()
                .unwrap()
                .ai_summary
                .as_deref(),
            Some("PRIVATE")
        );
        assert!(store.delete(&id).await.unwrap());
        assert!(store.list().await.unwrap().is_empty());
        assert!(!wav_path.exists());
        let fixture = |n| {
            let mut item = entry.clone();
            item.id = format!("rec_{n}");
            item.file_name = format!("rec_{n}.wav");
            let p = store.dir().join(&item.file_name);
            std::fs::write(&p, audio).unwrap();
            item.file_path = p.to_string_lossy().into_owned();
            item
        };
        let initial: Vec<_> = (0..200).map(fixture).collect();
        store.write_index_unlocked(&initial).unwrap();
        store.insert(fixture(200)).await.unwrap();
        assert_eq!(store.list().await.unwrap().len(), 201);
        let index = call_recordings_index_file(&store.data_root);
        std::fs::write(&index, b"bad index").unwrap();
        assert!(store.insert(fixture(201)).await.is_err());
        assert_eq!(std::fs::read(index).unwrap(), b"bad index");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
