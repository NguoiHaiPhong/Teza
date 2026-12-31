use super::types::{BotContactProfile, BotMemoryStore, BotSeedResult, BotTopicMemory};
use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub token: String,
    pub contacts: Vec<BotContactProfile>,
    pub topics: Vec<BotTopicMemory>,
    pub counts: BotSeedResult,
}

pub(crate) struct Plan {
    owner: String,
    generation: u64,
    epoch: u64,
    before: BotMemoryStore,
    pub preview: Preview,
}

fn contact_content_eq(a: &BotContactProfile, b: &BotContactProfile) -> bool {
    a.sender_id == b.sender_id
        && a.display_name == b.display_name
        && a.alias == b.alias
        && a.addressing_style == b.addressing_style
        && a.tone == b.tone
        && a.interests == b.interests
        && a.notes == b.notes
        && a.source == b.source
        && a.message_count == b.message_count
}

fn topic_content_eq(a: &BotTopicMemory, b: &BotTopicMemory) -> bool {
    a.thread_id == b.thread_id
        && a.thread_title == b.thread_title
        && a.summary == b.summary
        && a.open_items == b.open_items
        && a.facts == b.facts
        && a.source == b.source
        && a.message_count == b.message_count
}

impl Plan {
    pub fn prepare(
        owner: String,
        generation: u64,
        epoch: u64,
        before: BotMemoryStore,
        mut next: BotMemoryStore,
        counts: BotSeedResult,
    ) -> Result<Self, String> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(1);
        if next.contacts.len() > super::storage::MAX_CONTACTS
            || next.topics.len() > super::storage::MAX_TOPICS
        {
            return Err("Không đủ chỗ trong bộ nhớ Bot. Hãy giảm số mục đã chọn.".into());
        }
        next.contacts.retain(|key, value| {
            before
                .contacts
                .get(key)
                .is_none_or(|prev| !contact_content_eq(prev, value))
        });
        next.topics.retain(|key, value| {
            before
                .topics
                .get(key)
                .is_none_or(|prev| !topic_content_eq(prev, value))
        });
        let mut contacts: Vec<_> = next.contacts.into_values().collect();
        let mut topics: Vec<_> = next.topics.into_values().collect();
        contacts.sort_by(|a, b| {
            a.display_name
                .cmp(&b.display_name)
                .then_with(|| a.sender_id.cmp(&b.sender_id))
        });
        topics.sort_by(|a, b| {
            a.thread_title
                .cmp(&b.thread_title)
                .then_with(|| a.thread_id.cmp(&b.thread_id))
        });
        let effective_counts = BotSeedResult {
            contacts_imported: contacts.len().min(counts.contacts_imported + counts.styles_learned),
            styles_learned: counts.styles_learned.min(contacts.len()),
            topics_seeded: topics.len(),
        };
        let token = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
        Ok(Self {
            owner,
            generation,
            epoch,
            before,
            preview: Preview {
                token,
                contacts,
                topics,
                counts: effective_counts,
            },
        })
    }

    pub fn reviewed(
        &self,
        token: &str,
        owner: &str,
        generation: u64,
        epoch: u64,
        current: &BotMemoryStore,
    ) -> Result<BotMemoryStore, String> {
        if self.preview.token != token
            || self.owner != owner
            || self.generation != generation
            || self.epoch != epoch
            || &self.before != current
        {
            return Err("Tài khoản hoặc bộ nhớ đã thay đổi. Hãy xem trước lại.".into());
        }
        let mut updated = current.clone();
        for contact in &self.preview.contacts {
            updated
                .contacts
                .insert(contact.sender_id.clone(), contact.clone());
        }
        for topic in &self.preview.topics {
            updated
                .topics
                .insert(topic.thread_id.clone(), topic.clone());
        }
        Ok(updated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commit_only_the_previewed_records_to_the_original_account() {
        let store = BotMemoryStore::default();
        let mut proposed = store.clone();
        proposed.contacts.insert(
            "x".into(),
            BotContactProfile {
                sender_id: "x".into(),
                ..Default::default()
            },
        );
        let counts = BotSeedResult {
            contacts_imported: 1,
            styles_learned: 0,
            topics_seeded: 0,
        };
        let p = Plan::prepare("B".into(), 7, 2, store.clone(), proposed.clone(), counts).unwrap();
        let id = &p.preview.token;
        assert!(store.contacts.is_empty());
        assert_eq!(p.reviewed(id, "B", 7, 2, &store).unwrap(), proposed);
        assert!(p.reviewed(id, "A", 7, 2, &store).is_err());
        assert!(p.reviewed(id, "B", 7, 3, &store).is_err());
        assert!(p.reviewed(id, "B", 8, 2, &store).is_err());
        assert!(p.reviewed("stale", "B", 7, 2, &store).is_err());
        assert!(p.reviewed(id, "B", 7, 2, &proposed).is_err());
    }

    #[test]
    fn unchanged_records_with_only_newer_timestamp_are_omitted_from_preview() {
        let mut before = BotMemoryStore::default();
        before.contacts.insert(
            "u1".into(),
            BotContactProfile {
                sender_id: "u1".into(),
                display_name: "Nam".into(),
                updated_ts: 100,
                ..Default::default()
            },
        );
        let mut next = before.clone();
        next.contacts.get_mut("u1").unwrap().updated_ts = 999;
        let p = Plan::prepare(
            "B".into(),
            1,
            1,
            before,
            next,
            BotSeedResult {
                contacts_imported: 1,
                styles_learned: 0,
                topics_seeded: 0,
            },
        )
        .unwrap();
        assert!(p.preview.contacts.is_empty());
        assert_eq!(p.preview.counts.contacts_imported, 0);
    }
}
