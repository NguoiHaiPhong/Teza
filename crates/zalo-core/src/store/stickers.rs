use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};

use super::{MessageStore, MessageStoreReader};
use crate::chat::messaging::{normalize_sticker_suggest_key, StickerItem};
use crate::chat::{StickerCategoryDto, StickerPackDetailDto};

const STICKER_PACK_INDEX_META_KEY: &str = "sticker_pack_index_v1";
const MAX_CACHED_PACK_MANIFESTS: usize = 64;

const STICKER_PERSONALIZED_META_KEY: &str = "sticker_personalized_state_v1";
const STICKER_STORE_CATEGORIES_META_KEY: &str = "sticker_store_categories_v1";
const STICKER_SUGGEST_INDEX_META_KEY: &str = "sticker_suggest_index_v1";
const STICKER_SUGGEST_KEYWORDS_META_KEY: &str = "sticker_suggest_keywords_v1";
const MAX_CACHED_SUGGEST_KEYWORDS: usize = 80;
const MAX_CACHED_SUGGEST_ITEMS_PER_KEYWORD: usize = 24;
const MAX_CACHED_DICTIONARY_KEYWORDS: usize = 4096;

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct StoredPersonalizedMeta {
    version: i64,
    sticker_cates: Vec<i64>,
    #[serde(default)]
    fetched_ts: i64,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct StoredPackManifest {
    fetched_ts: i64,
    category: StickerCategoryDto,
    ids: Vec<u64>,
}

#[derive(serde::Serialize, serde::Deserialize, Default, Clone)]
struct StoredSuggestBucket {
    updated_ts: i64,
    items: Vec<StickerItem>,
}

#[derive(serde::Serialize, serde::Deserialize, Default, Clone)]
struct StoredSuggestKeywords {
    fetched_ts: i64,
    keywords: Vec<String>,
}

fn row_to_sticker_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<StickerItem> {
    let sticker_id: i64 = r.get(0)?;
    let cate_id: i64 = r.get(1)?;
    let sticker_type: i64 = r.get(2)?;
    let url: String = r.get(3)?;
    let sticker_sprite_url: String = r.get(4)?;
    let sticker_webp_url: String = r.get(5)?;
    let total_frames: i64 = r.get(6)?;
    let duration: i64 = r.get(7)?;
    let fkey: i64 = r.get(8)?;
    let ext: i64 = r.get(9)?;
    Ok(StickerItem {
        id: sticker_id.max(0) as u64,
        cate_id: cate_id.max(0) as u64,
        sticker_type: sticker_type.max(0) as u64,
        url,
        category: String::new(),
        sticker_sprite_url,
        sticker_webp_url,
        total_frames: total_frames.clamp(0, u32::MAX as i64) as u32,
        duration: duration.clamp(0, u32::MAX as i64) as u32,
        fkey: fkey.clamp(0, u32::MAX as i64) as u32,
        ext: ext.clamp(0, u32::MAX as i64) as u32,
    })
}

impl MessageStore {
    pub(super) fn get_cached_sticker_with_conn(
        conn: &Connection,
        sticker_id: i64,
    ) -> Result<Option<StickerItem>> {
        if sticker_id <= 0 {
            return Ok(None);
        }
        let item = conn
            .query_row(
                "SELECT sticker_id, cate_id, sticker_type, url, sticker_sprite_url, sticker_webp_url, total_frames, duration, fkey, ext
                 FROM main.sticker_cache
                 WHERE sticker_id = ?1
                 LIMIT 1",
                params![sticker_id],
                row_to_sticker_item,
            )
            .optional()?;
        Ok(item)
    }

    pub fn get_cached_sticker(&self, sticker_id: i64) -> Result<Option<StickerItem>> {
        Self::get_cached_sticker_with_conn(&self.conn, sticker_id)
    }

    pub fn upsert_cached_sticker(&self, item: &StickerItem) -> Result<()> {
        if item.id == 0 {
            return Ok(());
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT INTO main.sticker_cache
                (sticker_id, cate_id, sticker_type, url, sticker_sprite_url, sticker_webp_url, total_frames, duration, fkey, ext, updated_ts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(sticker_id) DO UPDATE SET
                cate_id = CASE WHEN excluded.cate_id > 0 THEN excluded.cate_id ELSE sticker_cache.cate_id END,
                sticker_type = CASE WHEN excluded.sticker_type > 0 THEN excluded.sticker_type ELSE sticker_cache.sticker_type END,
                url = CASE WHEN excluded.url != '' THEN excluded.url ELSE sticker_cache.url END,
                sticker_sprite_url = CASE WHEN excluded.sticker_sprite_url != '' THEN excluded.sticker_sprite_url ELSE sticker_cache.sticker_sprite_url END,
                sticker_webp_url = CASE WHEN excluded.sticker_webp_url != '' THEN excluded.sticker_webp_url ELSE sticker_cache.sticker_webp_url END,
                total_frames = CASE WHEN excluded.total_frames > 0 THEN excluded.total_frames ELSE sticker_cache.total_frames END,
                duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE sticker_cache.duration END,
                fkey = CASE WHEN excluded.total_frames > 0 OR excluded.fkey > 0 THEN excluded.fkey ELSE sticker_cache.fkey END,
                ext = CASE WHEN excluded.ext > 0 OR excluded.sticker_sprite_url != '' THEN excluded.ext ELSE sticker_cache.ext END,
                updated_ts = excluded.updated_ts",
            params![
                item.id as i64,
                item.cate_id as i64,
                item.sticker_type as i64,
                item.url,
                item.sticker_sprite_url,
                item.sticker_webp_url,
                i64::from(item.total_frames),
                i64::from(item.duration),
                i64::from(item.fkey),
                i64::from(item.ext),
                now_ms,
            ],
        )?;
        Ok(())
    }

    pub fn upsert_cached_stickers_batch(&mut self, items: &[StickerItem]) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO main.sticker_cache
                    (sticker_id, cate_id, sticker_type, url, sticker_sprite_url, sticker_webp_url, total_frames, duration, fkey, ext, updated_ts)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(sticker_id) DO UPDATE SET
                    cate_id = CASE WHEN excluded.cate_id > 0 THEN excluded.cate_id ELSE sticker_cache.cate_id END,
                    sticker_type = CASE WHEN excluded.sticker_type > 0 THEN excluded.sticker_type ELSE sticker_cache.sticker_type END,
                    url = CASE WHEN excluded.url != '' THEN excluded.url ELSE sticker_cache.url END,
                    sticker_sprite_url = CASE WHEN excluded.sticker_sprite_url != '' THEN excluded.sticker_sprite_url ELSE sticker_cache.sticker_sprite_url END,
                    sticker_webp_url = CASE WHEN excluded.sticker_webp_url != '' THEN excluded.sticker_webp_url ELSE sticker_cache.sticker_webp_url END,
                    total_frames = CASE WHEN excluded.total_frames > 0 THEN excluded.total_frames ELSE sticker_cache.total_frames END,
                    duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE sticker_cache.duration END,
                    fkey = CASE WHEN excluded.total_frames > 0 OR excluded.fkey > 0 THEN excluded.fkey ELSE sticker_cache.fkey END,
                    ext = CASE WHEN excluded.ext > 0 OR excluded.sticker_sprite_url != '' THEN excluded.ext ELSE sticker_cache.ext END,
                    updated_ts = excluded.updated_ts",
            )?;
            for item in items {
                if item.id == 0 {
                    continue;
                }
                stmt.execute(params![
                    item.id as i64,
                    item.cate_id as i64,
                    item.sticker_type as i64,
                    item.url,
                    item.sticker_sprite_url,
                    item.sticker_webp_url,
                    i64::from(item.total_frames),
                    i64::from(item.duration),
                    i64::from(item.fkey),
                    i64::from(item.ext),
                    now_ms,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_cached_stickers_by_cate(&self, cate_id: i64) -> Result<Vec<StickerItem>> {
        if cate_id <= 0 {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT sticker_id, cate_id, sticker_type, url, sticker_sprite_url, sticker_webp_url, total_frames, duration, fkey, ext
             FROM main.sticker_cache
             WHERE cate_id = ?1
             ORDER BY sticker_id ASC",
        )?;
        let rows = stmt
            .query_map(params![cate_id], row_to_sticker_item)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_sticker_personalized_meta(&self) -> Result<(i64, Vec<i64>)> {
        let (version, cates, _) = self.sticker_personalized_snapshot()?;
        Ok((version, cates))
    }

    pub fn sticker_personalized_snapshot(&self) -> Result<(i64, Vec<i64>, i64)> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = ?1 LIMIT 1",
                params![STICKER_PERSONALIZED_META_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        let parsed = raw
            .and_then(|s| serde_json::from_str::<StoredPersonalizedMeta>(&s).ok())
            .unwrap_or_default();
        Ok((parsed.version, parsed.sticker_cates, parsed.fetched_ts))
    }

    pub fn set_sticker_personalized_meta(&self, version: i64, sticker_cates: &[i64]) -> Result<()> {
        let meta = StoredPersonalizedMeta {
            version: version.max(0),
            sticker_cates: sticker_cates.to_vec(),
            fetched_ts: chrono::Utc::now().timestamp_millis(),
        };
        let json_str = serde_json::to_string(&meta)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
            params![STICKER_PERSONALIZED_META_KEY, json_str],
        )?;
        Ok(())
    }

    fn sticker_pack_manifests(&self) -> Result<HashMap<i64, StoredPackManifest>> {
        Ok(self
            .get_meta_string(STICKER_PACK_INDEX_META_KEY)?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default())
    }

    pub fn cache_sticker_pack(&mut self, category: &StickerCategoryDto, items: &[StickerItem]) -> Result<()> {
        if category.id <= 0 || items.is_empty() {
            return Ok(());
        }
        self.upsert_cached_stickers_batch(items)?;
        let mut manifests = self.sticker_pack_manifests()?;
        manifests.insert(category.id, StoredPackManifest {
            category: category.clone(),
            fetched_ts: chrono::Utc::now().timestamp_millis(),
            ids: items.iter().map(|it| it.id).collect(),
        });
        while manifests.len() > MAX_CACHED_PACK_MANIFESTS {
            let Some((&oldest, _)) = manifests.iter().min_by_key(|(_, m)| m.fetched_ts) else {
                break;
            };
            manifests.remove(&oldest);
        }
        self.set_meta_string(STICKER_PACK_INDEX_META_KEY, &serde_json::to_string(&manifests)?)
    }

    pub fn local_sticker_packs(&self, ids: &[i64], stale_before: i64) -> Result<(Vec<StickerPackDetailDto>, Vec<i64>)> {
        let mut manifests = self.sticker_pack_manifests()?;
        let mut catalog = HashMap::new();
        if ids.iter().any(|id| !manifests.contains_key(id)) {
            for cat in self.get_cached_sticker_categories()? {
                catalog.insert(cat.id, cat);
            }
        }
        let mut packs = Vec::new();
        let mut stale = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for &id in ids {
            if id <= 0 || !seen.insert(id) {
                continue;
            }
            let mut stickers = self.list_cached_stickers_by_cate(id)?;
            let mut category = if let Some(manifest) = manifests.remove(&id) {
                let order: HashMap<_, _> = manifest.ids.iter().enumerate().map(|(i, &sid)| (sid, i)).collect();
                stickers.retain(|it| order.contains_key(&it.id));
                stickers.sort_by_key(|it| order[&it.id]);
                if manifest.fetched_ts < stale_before || stickers.len() != order.len() {
                    stale.push(id);
                }
                manifest.category
            } else {
                stale.push(id);
                catalog.remove(&id).unwrap_or_else(|| StickerCategoryDto {
                    id,
                    name: format!("Bộ sticker #{id}"),
                    ..Default::default()
                })
            };
            category.is_installed = true;
            if category.total_stickers == 0 {
                category.total_stickers = stickers.len() as u32;
            }
            packs.push(StickerPackDetailDto { category, stickers });
        }
        Ok((packs, stale))
    }

    pub fn get_cached_sticker_categories(&self) -> Result<Vec<StickerCategoryDto>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = ?1 LIMIT 1",
                params![STICKER_STORE_CATEGORIES_META_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(raw
            .and_then(|s| serde_json::from_str::<Vec<StickerCategoryDto>>(&s).ok())
            .unwrap_or_default())
    }

    pub fn set_cached_sticker_categories(&self, cates: &[StickerCategoryDto]) -> Result<()> {
        let json_str = serde_json::to_string(cates)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
            params![STICKER_STORE_CATEGORIES_META_KEY, json_str],
        )?;
        Ok(())
    }

    fn load_stored_suggest_index_raw(&self) -> Result<HashMap<String, StoredSuggestBucket>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = ?1 LIMIT 1",
                params![STICKER_SUGGEST_INDEX_META_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(raw
            .and_then(|s| serde_json::from_str::<HashMap<String, StoredSuggestBucket>>(&s).ok())
            .unwrap_or_default())
    }

    pub fn sticker_picker_suggestions(&self, stale_before: i64) -> Result<(Vec<StickerItem>, Vec<&'static str>)> {
        let index = self.load_stored_suggest_index_raw()?;
        let stale = crate::chat::messaging::STICKER_PICKER_KEYWORDS.into_iter()
            .filter(|key| !index.get(*key).is_some_and(|b| b.updated_ts >= stale_before && !b.items.is_empty()))
            .collect();
        let mut buckets: Vec<_> = index.into_iter().collect();
        buckets.sort_by(|a, b| b.1.updated_ts.cmp(&a.1.updated_ts).then_with(|| a.0.cmp(&b.0)));
        let items = buckets.into_iter().flat_map(|(_, b)| b.items).take(160).collect();
        Ok((items, stale))
    }

    pub fn get_cached_sticker_suggest_index(&self) -> Result<HashMap<String, Vec<StickerItem>>> {
        let raw = self.load_stored_suggest_index_raw()?;
        Ok(raw
            .into_iter()
            .filter(|(k, b)| !k.is_empty() && !b.items.is_empty())
            .map(|(k, b)| (k, b.items))
            .collect())
    }

    pub fn upsert_cached_sticker_suggest_entries(
        &self,
        entries: &[(String, Vec<StickerItem>)],
    ) -> Result<()> {
        if entries.is_empty() {
            return Ok(());
        }
        let mut index = self.load_stored_suggest_index_raw()?;
        let base_ts = chrono::Utc::now().timestamp_millis();
        let mut changed = false;
        for (offset, (raw_key, items)) in entries.iter().enumerate() {
            let key = normalize_sticker_suggest_key(raw_key);
            if key.is_empty() || key.chars().count() > 32 || items.is_empty() {
                continue;
            }
            let mut deduped: Vec<StickerItem> = Vec::with_capacity(
                items.len().min(MAX_CACHED_SUGGEST_ITEMS_PER_KEYWORD),
            );
            let mut seen = std::collections::HashSet::new();
            for item in items {
                if item.id == 0 || !seen.insert(item.id) {
                    continue;
                }
                deduped.push(item.clone());
                if deduped.len() >= MAX_CACHED_SUGGEST_ITEMS_PER_KEYWORD {
                    break;
                }
            }
            if deduped.is_empty() {
                continue;
            }
            index.insert(
                key,
                StoredSuggestBucket {
                    updated_ts: base_ts.saturating_add(offset as i64),
                    items: deduped,
                },
            );
            changed = true;
        }
        if !changed {
            return Ok(());
        }
        while index.len() > MAX_CACHED_SUGGEST_KEYWORDS {
            if let Some(oldest_key) = index
                .iter()
                .min_by_key(|(_, b)| b.updated_ts)
                .map(|(k, _)| k.clone())
            {
                index.remove(&oldest_key);
            } else {
                break;
            }
        }
        let json_str = serde_json::to_string(&index)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
            params![STICKER_SUGGEST_INDEX_META_KEY, json_str],
        )?;
        Ok(())
    }

    pub fn get_cached_sticker_keywords(&self) -> Result<(i64, Vec<String>)> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = ?1 LIMIT 1",
                params![STICKER_SUGGEST_KEYWORDS_META_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        let parsed = raw
            .and_then(|s| serde_json::from_str::<StoredSuggestKeywords>(&s).ok())
            .unwrap_or_default();
        Ok((parsed.fetched_ts, parsed.keywords))
    }

    pub fn set_cached_sticker_keywords(&self, fetched_ts: i64, keywords: &[String]) -> Result<()> {
        let mut deduped: Vec<String> =
            Vec::with_capacity(keywords.len().min(MAX_CACHED_DICTIONARY_KEYWORDS));
        let mut seen = std::collections::HashSet::new();
        for kw in keywords {
            let clean = normalize_sticker_suggest_key(kw);
            if clean.is_empty() || clean.chars().count() > 40 {
                continue;
            }
            if seen.insert(clean.clone()) {
                deduped.push(clean);
                if deduped.len() >= MAX_CACHED_DICTIONARY_KEYWORDS {
                    break;
                }
            }
        }
        let payload = StoredSuggestKeywords {
            fetched_ts: fetched_ts.max(0),
            keywords: deduped,
        };
        let json_str = serde_json::to_string(&payload)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
            params![STICKER_SUGGEST_KEYWORDS_META_KEY, json_str],
        )?;
        Ok(())
    }
}

impl MessageStoreReader {
    pub fn get_cached_sticker(&self, sticker_id: i64) -> Result<Option<StickerItem>> {
        self.with_conn(|conn| MessageStore::get_cached_sticker_with_conn(conn, sticker_id))
    }
}
