use std::path::{Path, PathBuf};

use anyhow::{bail, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::MessageStore;
use crate::data_dir::{ensure_private_dir, write_private_atomic};

pub const MEDIA_LIBRARY_MAX_FILE_BYTES: usize = 15 * 1024 * 1024;
pub const MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB
pub const MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS: usize = 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedMediaItemDto {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub tags: String,
    pub mime: String,
    pub ext: String,
    pub file_name: String,
    pub byte_size: u64,
    pub width: u32,
    pub height: u32,
    pub source: String,
    pub source_url: String,
    pub pinned: bool,
    pub use_count: u64,
    pub created_at: i64,
    pub last_used_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaLibraryStatsDto {
    pub total_count: usize,
    pub pinned_count: usize,
    pub total_bytes: u64,
    pub quota_bytes: u64,
    pub quota_items: usize,
    pub folder_path: String,
}

#[derive(Debug, Clone, Default)]
pub struct SaveMediaLibraryInput {
    pub kind: String,
    pub title: String,
    pub tags: String,
    pub width: u32,
    pub height: u32,
    pub source: String,
    pub source_url: String,
    pub pinned: bool,
}

pub fn is_valid_media_library_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn sniff_allowed_media_mime(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() < 12 {
        return None;
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(("image/gif", "gif"));
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(("image/png", "png"));
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return Some(("image/jpeg", "jpg"));
    }
    if bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp"));
    }
    if &bytes[4..8] == b"ftyp" {
        return Some(("video/mp4", "mp4"));
    }
    None
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn fold_vn_search(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let mapped = match ch {
            'á' | 'à' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ắ' | 'ằ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ấ' | 'ầ'
            | 'ẩ' | 'ẫ' | 'ậ' | 'Á' | 'À' | 'Ả' | 'Ã' | 'Ạ' | 'Ă' | 'Ắ' | 'Ằ' | 'Ẳ' | 'Ẵ' | 'Ặ'
            | 'Â' | 'Ấ' | 'Ầ' | 'Ẩ' | 'Ẫ' | 'Ậ' => 'a',
            'é' | 'è' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ế' | 'ề' | 'ể' | 'ễ' | 'ệ' | 'É' | 'È' | 'Ẻ'
            | 'Ẽ' | 'Ẹ' | 'Ê' | 'Ế' | 'Ề' | 'Ể' | 'Ễ' | 'Ệ' => 'e',
            'í' | 'ì' | 'ỉ' | 'ĩ' | 'ị' | 'Í' | 'Ì' | 'Ỉ' | 'Ĩ' | 'Ị' => 'i',
            'ó' | 'ò' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ố' | 'ồ' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ớ' | 'ờ'
            | 'ở' | 'ỡ' | 'ợ' | 'Ó' | 'Ò' | 'Ỏ' | 'Õ' | 'Ọ' | 'Ô' | 'Ố' | 'Ồ' | 'Ổ' | 'Ỗ' | 'Ộ'
            | 'Ơ' | 'Ớ' | 'Ờ' | 'Ở' | 'Ỡ' | 'Ợ' => 'o',
            'ú' | 'ù' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ứ' | 'ừ' | 'ử' | 'ữ' | 'ự' | 'Ú' | 'Ù' | 'Ủ'
            | 'Ũ' | 'Ụ' | 'Ư' | 'Ứ' | 'Ừ' | 'Ử' | 'Ữ' | 'Ự' => 'u',
            'ý' | 'ỳ' | 'ỷ' | 'ỹ' | 'ỵ' | 'Ý' | 'Ỳ' | 'Ỷ' | 'Ỹ' | 'Ỵ' => 'y',
            'đ' | 'Đ' => 'd',
            other => other.to_ascii_lowercase(),
        };
        out.push(mapped);
    }
    out
}

fn normalize_kind(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "meme" => "meme",
        "sticker" => "sticker",
        "clip" => "clip",
        _ => "gif",
    }
}

fn normalize_source(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "klipy" => "klipy",
        "meme_studio" => "meme_studio",
        "ai_card" => "ai_card",
        "upload" => "upload",
        _ => "chat",
    }
}

fn row_to_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<SavedMediaItemDto> {
    Ok(SavedMediaItemDto {
        id: r.get(0)?,
        kind: r.get(1)?,
        title: r.get(2)?,
        tags: r.get(3)?,
        mime: r.get(4)?,
        ext: r.get(5)?,
        file_name: r.get(6)?,
        byte_size: r.get::<_, i64>(7)?.max(0) as u64,
        width: r.get::<_, i64>(8)?.max(0) as u32,
        height: r.get::<_, i64>(9)?.max(0) as u32,
        source: r.get(10)?,
        source_url: r.get(11)?,
        pinned: r.get::<_, i64>(12)? != 0,
        use_count: r.get::<_, i64>(13)?.max(0) as u64,
        created_at: r.get(14)?,
        last_used_at: r.get(15)?,
    })
}

fn sanitize_library_path(dir: &Path, file_name: &str) -> Option<PathBuf> {
    let base = Path::new(file_name).file_name()?.to_str()?;
    if base != file_name || base.contains("..") || base.contains('/') || base.contains('\\') {
        return None;
    }
    Some(dir.join(base))
}

impl MessageStore {
    pub fn get_media_library_item(&self, id: &str) -> Result<Option<SavedMediaItemDto>> {
        if !is_valid_media_library_id(id) {
            return Ok(None);
        }
        let item = self
            .conn
            .query_row(
                "SELECT id, kind, title, tags, mime, ext, file_name, byte_size, width, height, source, source_url, pinned, use_count, created_at, last_used_at
                 FROM main.saved_media_library
                 WHERE id = ?1
                 LIMIT 1",
                params![id],
                row_to_item,
            )
            .optional()?;
        Ok(item)
    }

    pub fn save_media_library_bytes(
        &self,
        dir: &Path,
        bytes: &[u8],
        input: &SaveMediaLibraryInput,
        quota_bytes: u64,
        quota_items: usize,
    ) -> Result<SavedMediaItemDto> {
        if bytes.is_empty() || bytes.len() > MEDIA_LIBRARY_MAX_FILE_BYTES {
            bail!("Kích thước tệp không hợp lệ (tối đa 15 MB)");
        }
        let Some((mime, ext)) = sniff_allowed_media_mime(bytes) else {
            bail!("Định dạng tệp không được hỗ trợ trong kho GIF/Meme");
        };
        let id = sha256_hex(bytes);
        let file_name = format!("{id}.{ext}");
        let now_ms = super::current_store_now_ms();
        let kind = normalize_kind(&input.kind);
        let source = normalize_source(&input.source);
        let title = input.title.trim().chars().take(120).collect::<String>();
        let tags = input.tags.trim().chars().take(240).collect::<String>();
        let source_url = input.source_url.trim().chars().take(1024).collect::<String>();

        ensure_private_dir(dir)?;
        let existing = self.get_media_library_item(&id)?;
        let target_path = dir.join(&file_name);
        if !target_path.exists() {
            write_private_atomic(&target_path, bytes)?;
        }
        if let Some(prev) = existing {
            let next_title = if !title.is_empty() && prev.title.is_empty() {
                title
            } else {
                prev.title
            };
            let next_tags = if !tags.is_empty() {
                if prev.tags.is_empty() {
                    tags
                } else if !prev.tags.to_lowercase().contains(&tags.to_lowercase()) {
                    format!("{}, {tags}", prev.tags).chars().take(240).collect()
                } else {
                    prev.tags
                }
            } else {
                prev.tags
            };
            let next_pinned = prev.pinned || input.pinned;
            let next_w = if input.width > 0 { input.width } else { prev.width };
            let next_h = if input.height > 0 { input.height } else { prev.height };
            self.conn.execute(
                "UPDATE main.saved_media_library
                 SET title = ?2,
                     tags = ?3,
                     width = ?4,
                     height = ?5,
                     pinned = ?6,
                     use_count = use_count + 1,
                     last_used_at = ?7
                 WHERE id = ?1",
                params![
                    id,
                    next_title,
                    next_tags,
                    next_w as i64,
                    next_h as i64,
                    i64::from(next_pinned),
                    now_ms
                ],
            )?;
        } else {
            self.conn.execute(
                "INSERT INTO main.saved_media_library
                    (id, kind, title, tags, mime, ext, file_name, byte_size, width, height, source, source_url, pinned, use_count, created_at, last_used_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, ?14, ?14)",
                params![
                    id,
                    kind,
                    title,
                    tags,
                    mime,
                    ext,
                    file_name,
                    bytes.len() as i64,
                    input.width as i64,
                    input.height as i64,
                    source,
                    source_url,
                    i64::from(input.pinned),
                    now_ms
                ],
            )?;
        }

        let _ = self.prune_media_library_lru(dir, quota_bytes, quota_items);
        self.get_media_library_item(&id)?
            .ok_or_else(|| anyhow::anyhow!("Không đọc được mục vừa lưu trong kho"))
    }

    pub fn prune_media_library_lru(
        &self,
        dir: &Path,
        quota_bytes: u64,
        quota_items: usize,
    ) -> Result<usize> {
        let mut stmt = self.conn.prepare(
            "SELECT id, file_name, byte_size
             FROM main.saved_media_library
             WHERE pinned = 0
             ORDER BY last_used_at ASC, created_at ASC",
        )?;
        let rows: Vec<(String, String, u64)> = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.max(0) as u64,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut total_count = rows.len();
        let mut total_bytes: u64 = rows.iter().map(|(_, _, s)| *s).sum();
        let mut removed = 0usize;
        for (id, file_name, byte_size) in rows {
            if total_count <= quota_items && total_bytes <= quota_bytes {
                break;
            }
            self.conn.execute(
                "DELETE FROM main.saved_media_library WHERE id = ?1 AND pinned = 0",
                params![id],
            )?;
            if let Some(p) = sanitize_library_path(dir, &file_name) {
                let _ = std::fs::remove_file(p);
            }
            total_count = total_count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(byte_size);
            removed += 1;
        }
        Ok(removed)
    }

    pub fn list_media_library(
        &self,
        kind_filter: Option<&str>,
        pinned_only: bool,
        query: &str,
        limit: usize,
    ) -> Result<Vec<SavedMediaItemDto>> {
        let cap = limit.clamp(1, 500) as i64;
        let kind_norm = kind_filter
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, title, tags, mime, ext, file_name, byte_size, width, height, source, source_url, pinned, use_count, created_at, last_used_at
             FROM main.saved_media_library
             ORDER BY pinned DESC, last_used_at DESC, created_at DESC",
        )?;
        let rows = stmt
            .query_map([], row_to_item)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let q_fold = fold_vn_search(query.trim());
        let tokens: Vec<&str> = q_fold.split_whitespace().filter(|s| !s.is_empty()).collect();
        let mut out = Vec::new();
        for item in rows {
            if pinned_only && !item.pinned {
                continue;
            }
            if let Some(kf) = kind_norm {
                if !item.kind.eq_ignore_ascii_case(kf) {
                    continue;
                }
            }
            if !tokens.is_empty() {
                let hay = fold_vn_search(&format!("{} {} {} {}", item.title, item.tags, item.kind, item.source));
                if !tokens.iter().all(|tok| hay.contains(tok)) {
                    continue;
                }
            }
            out.push(item);
            if out.len() >= cap as usize {
                break;
            }
        }
        Ok(out)
    }

    pub fn get_media_library_stats(&self, dir: &Path) -> Result<MediaLibraryStatsDto> {
        let (total_count, pinned_count, total_bytes): (i64, i64, i64) = self.conn.query_row(
            "SELECT COUNT(1), COALESCE(SUM(CASE WHEN pinned != 0 THEN 1 ELSE 0 END), 0), COALESCE(SUM(byte_size), 0)
             FROM main.saved_media_library",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok(MediaLibraryStatsDto {
            total_count: total_count.max(0) as usize,
            pinned_count: pinned_count.max(0) as usize,
            total_bytes: total_bytes.max(0) as u64,
            quota_bytes: MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES,
            quota_items: MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS,
            folder_path: dir.to_string_lossy().into_owned(),
        })
    }

    pub fn touch_media_library_item(&self, id: &str) -> Result<bool> {
        if !is_valid_media_library_id(id) {
            return Ok(false);
        }
        let now_ms = super::current_store_now_ms();
        let affected = self.conn.execute(
            "UPDATE main.saved_media_library SET use_count = use_count + 1, last_used_at = ?2 WHERE id = ?1",
            params![id, now_ms],
        )?;
        Ok(affected > 0)
    }

    pub fn set_media_library_pinned(&self, id: &str, pinned: bool) -> Result<bool> {
        if !is_valid_media_library_id(id) {
            return Ok(false);
        }
        let affected = self.conn.execute(
            "UPDATE main.saved_media_library SET pinned = ?2 WHERE id = ?1",
            params![id, i64::from(pinned)],
        )?;
        Ok(affected > 0)
    }

    pub fn update_media_library_meta(&self, id: &str, title: &str, tags: &str) -> Result<bool> {
        if !is_valid_media_library_id(id) {
            return Ok(false);
        }
        let clean_title: String = title.trim().chars().take(120).collect();
        let clean_tags: String = tags.trim().chars().take(240).collect();
        let affected = self.conn.execute(
            "UPDATE main.saved_media_library SET title = ?2, tags = ?3 WHERE id = ?1",
            params![id, clean_title, clean_tags],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_media_library_item(&self, dir: &Path, id: &str) -> Result<bool> {
        if !is_valid_media_library_id(id) {
            return Ok(false);
        }
        let Some(item) = self.get_media_library_item(id)? else {
            return Ok(false);
        };
        let affected = self
            .conn
            .execute("DELETE FROM main.saved_media_library WHERE id = ?1", params![id])?;
        if let Some(p) = sanitize_library_path(dir, &item.file_name) {
            let _ = std::fs::remove_file(p);
        }
        Ok(affected > 0)
    }

    pub fn clear_unpinned_media_library(&self, dir: &Path) -> Result<usize> {
        let mut stmt = self
            .conn
            .prepare("SELECT file_name FROM main.saved_media_library WHERE pinned = 0")?;
        let files: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);
        let affected = self
            .conn
            .execute("DELETE FROM main.saved_media_library WHERE pinned = 0", [])?;
        for f in files {
            if let Some(p) = sanitize_library_path(dir, &f) {
                let _ = std::fs::remove_file(p);
            }
        }
        Ok(affected)
    }

    pub fn resolve_media_library_file_path(&self, dir: &Path, id: &str) -> Result<Option<(PathBuf, String)>> {
        let Some(item) = self.get_media_library_item(id)? else {
            return Ok(None);
        };
        let Some(path) = sanitize_library_path(dir, &item.file_name) else {
            return Ok(None);
        };
        if !path.is_file() {
            return Ok(None);
        }
        Ok(Some((path, item.mime)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_gif(seed: u8) -> Vec<u8> {
        let mut v = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".to_vec();
        v.push(seed);
        v
    }

    #[test]
    fn dedup_search_and_lru_preserve_pinned_items() {
        let dir = std::env::temp_dir().join(format!("teza-media-lib-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let lib_dir = dir.join("gif-meme-library");
        let store = MessageStore::open(&dir.join("test.db")).unwrap();

        let gif_a = fake_gif(1);
        let gif_b = fake_gif(2);
        let gif_c = fake_gif(3);

        let a1 = store
            .save_media_library_bytes(
                &lib_dir,
                &gif_a,
                &SaveMediaLibraryInput {
                    kind: "gif".into(),
                    title: "Cười xỉu".into(),
                    tags: "haha vui".into(),
                    source: "chat".into(),
                    pinned: true,
                    ..Default::default()
                },
                10_000,
                10,
            )
            .unwrap();
        let a2 = store
            .save_media_library_bytes(
                &lib_dir,
                &gif_a,
                &SaveMediaLibraryInput {
                    kind: "gif".into(),
                    title: "Ignored override".into(),
                    tags: "cuoi".into(),
                    source: "klipy".into(),
                    ..Default::default()
                },
                10_000,
                10,
            )
            .unwrap();
        assert_eq!(a1.id, a2.id);
        assert_eq!(a2.use_count, 2);
        assert!(a2.pinned);

        let found = store.list_media_library(Some("gif"), false, "cuoi xiu", 10).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, a1.id);

        // Save 2 unpinned items with quota_items = 1 -> older unpinned evicted, pinned item stays!
        let _b = store
            .save_media_library_bytes(
                &lib_dir,
                &gif_b,
                &SaveMediaLibraryInput {
                    kind: "gif".into(),
                    title: "Old unpinned".into(),
                    source: "chat".into(),
                    ..Default::default()
                },
                10_000,
                1,
            )
            .unwrap();
        let c = store
            .save_media_library_bytes(
                &lib_dir,
                &gif_c,
                &SaveMediaLibraryInput {
                    kind: "gif".into(),
                    title: "New unpinned".into(),
                    source: "chat".into(),
                    ..Default::default()
                },
                10_000,
                1,
            )
            .unwrap();

        let all = store.list_media_library(None, false, "", 10).unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|i| i.id == a1.id && i.pinned));
        assert!(all.iter().any(|i| i.id == c.id));

        assert!(store.save_media_library_bytes(
            &lib_dir,
            b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
            &SaveMediaLibraryInput::default(),
            10_000,
            10,
        ).is_err());

        assert!(store.get_media_library_item("../etc/passwd").unwrap().is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
