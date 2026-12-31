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
        next.contacts
            .retain(|key, value| before.contacts.get(key) != Some(value));
        next.topics
            .retain(|key, value| before.topics.get(key) != Some(value));
        let mut contacts: Vec<_> = next.contacts.into_values().collect();
        let mut topics: Vec<_> = next.topics.into_values().collect();
        contacts.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        topics.sort_by(|a, b| a.thread_title.cmp(&b.thread_title));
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
                counts,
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
}
