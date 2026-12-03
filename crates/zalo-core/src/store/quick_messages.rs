use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};

use super::crypto::quick_message_aad;
use super::{DbCipher, MessageStore, MessageStoreReader};
use crate::chat::{QuickMessageItemDto, QuickMessageListDto, QuickMessageMediaItemDto};

const QUICK_MESSAGES_VERSION_META_KEY: &str = "quick_messages_version_v1";

impl MessageStore {
    pub(super) fn get_quick_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
    ) -> Result<QuickMessageListDto> {
        let version: i64 = conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = ?1 LIMIT 1",
                params![QUICK_MESSAGES_VERSION_META_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0);

        let mut stmt = conn.prepare(
            "SELECT id, keyword, title, msg_type, created_time, last_modified, media_json
             FROM main.quick_messages
             ORDER BY last_modified DESC, id DESC",
        )?;
        let mut rows = stmt.query([])?;
        let mut items = Vec::new();
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            let raw_keyword: String = r.get(1)?;
            let raw_title: String = r.get(2)?;
            let msg_type: i32 = r.get(3)?;
            let created_time: i64 = r.get(4)?;
            let last_modified: i64 = r.get(5)?;
            let raw_media_json: String = r.get(6)?;

            let aad = quick_message_aad(id);
            let keyword = cipher.decrypt_or_legacy(&aad, &raw_keyword)?;
            let title = cipher.decrypt_or_legacy(&aad, &raw_title)?;
            let media_json = cipher.decrypt_or_legacy(&aad, &raw_media_json)?;
            let media_items: Vec<QuickMessageMediaItemDto> = if media_json.trim().is_empty() {
                Vec::new()
            } else {
                serde_json::from_str(&media_json).unwrap_or_default()
            };

            items.push(QuickMessageItemDto {
                id,
                keyword,
                title,
                msg_type,
                created_time,
                last_modified,
                media_items,
            });
        }

        Ok(QuickMessageListDto { version, items })
    }

    pub fn get_quick_messages(&self) -> Result<QuickMessageListDto> {
        Self::get_quick_messages_with_conn(&self.conn, &self.cipher)
    }

    pub fn get_quick_message_by_id(&self, item_id: i64) -> Result<Option<QuickMessageItemDto>> {
        let list = self.get_quick_messages()?;
        Ok(list.items.into_iter().find(|item| item.id == item_id))
    }

    pub fn replace_quick_messages(&mut self, list: &QuickMessageListDto) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM main.quick_messages", [])?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO main.quick_messages
                    (id, keyword, title, msg_type, created_time, last_modified, media_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for item in &list.items {
                let aad = quick_message_aad(item.id);
                let enc_keyword = self.cipher.encrypt_str(&aad, &item.keyword)?;
                let enc_title = self.cipher.encrypt_str(&aad, &item.title)?;
                let media_json = serde_json::to_string(&item.media_items)?;
                let enc_media = self.cipher.encrypt_str(&aad, &media_json)?;
                stmt.execute(params![
                    item.id,
                    enc_keyword,
                    enc_title,
                    item.msg_type,
                    item.created_time,
                    item.last_modified,
                    enc_media,
                ])?;
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
            params![QUICK_MESSAGES_VERSION_META_KEY, list.version.to_string()],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn upsert_quick_message_items(
        &mut self,
        items: &[QuickMessageItemDto],
        version: Option<i64>,
    ) -> Result<QuickMessageListDto> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO main.quick_messages
                    (id, keyword, title, msg_type, created_time, last_modified, media_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                    keyword = excluded.keyword,
                    title = excluded.title,
                    msg_type = excluded.msg_type,
                    created_time = CASE
                        WHEN excluded.created_time > 0 THEN excluded.created_time
                        ELSE quick_messages.created_time
                    END,
                    last_modified = excluded.last_modified,
                    media_json = excluded.media_json",
            )?;
            for item in items {
                let aad = quick_message_aad(item.id);
                let enc_keyword = self.cipher.encrypt_str(&aad, &item.keyword)?;
                let enc_title = self.cipher.encrypt_str(&aad, &item.title)?;
                let media_json = serde_json::to_string(&item.media_items)?;
                let enc_media = self.cipher.encrypt_str(&aad, &media_json)?;
                stmt.execute(params![
                    item.id,
                    enc_keyword,
                    enc_title,
                    item.msg_type,
                    item.created_time,
                    item.last_modified,
                    enc_media,
                ])?;
            }
        }
        if let Some(ver) = version {
            if ver >= 0 {
                tx.execute(
                    "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
                    params![QUICK_MESSAGES_VERSION_META_KEY, ver.to_string()],
                )?;
            }
        }
        tx.commit()?;
        self.get_quick_messages()
    }

    pub fn delete_quick_message_items(
        &mut self,
        item_ids: &[i64],
        version: Option<i64>,
    ) -> Result<QuickMessageListDto> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare("DELETE FROM main.quick_messages WHERE id = ?1")?;
            for &id in item_ids {
                stmt.execute(params![id])?;
            }
        }
        if let Some(ver) = version {
            if ver >= 0 {
                tx.execute(
                    "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
                    params![QUICK_MESSAGES_VERSION_META_KEY, ver.to_string()],
                )?;
            }
        }
        tx.commit()?;
        self.get_quick_messages()
    }
}

impl MessageStoreReader {
    pub fn get_quick_messages(&self) -> Result<QuickMessageListDto> {
        self.with_conn(|conn| MessageStore::get_quick_messages_with_conn(conn, &self.cipher))
    }
}
