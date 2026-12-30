//! Session-local metadata for a group that may no longer have a sidebar row.
use std::collections::HashMap;
use std::sync::Mutex;

use crate::runtime::is_raw_numeric_uid_like;
use zalo_core::chat::parser::clean_group_id;

#[derive(Default)]
struct Profiles {
    epoch: Option<u64>,
    groups: HashMap<String, (String, String)>,
}

#[derive(Default)]
pub(crate) struct GroupProfiles(Mutex<Profiles>);

fn group_key(id: &str) -> &str {
    clean_group_id(id)
        .split('_')
        .next()
        .unwrap_or_default()
        .trim()
}

pub(crate) fn unresolved_title(title: &str, id: &str) -> bool {
    let title = title.trim();
    let key = group_key(id);
    title.is_empty()
        || title == id
        || title == key
        || is_raw_numeric_uid_like(title)
        || title
            .strip_prefix("Nhóm ")
            .map(str::trim)
            .is_some_and(|suffix| suffix == key || is_raw_numeric_uid_like(suffix))
}

impl GroupProfiles {
    pub(crate) fn get(&self, epoch: Option<u64>, id: &str) -> Option<(String, String)> {
        let state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.epoch != epoch || epoch.is_none() {
            return None;
        }
        state.groups.get(group_key(id)).cloned()
    }

    pub(crate) fn reset(&self, epoch: u64) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.epoch.is_none_or(|current| current < epoch) {
            state.epoch = Some(epoch);
            state.groups.clear();
        }
    }

    pub(crate) fn remember(
        &self,
        epoch: Option<u64>,
        profiles: impl IntoIterator<Item = (String, String, String)>,
    ) {
        let Some(epoch) = epoch else { return };
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        // A fetch from a previous account may finish after reset.
        if *state.epoch.get_or_insert(epoch) != epoch {
            return;
        }
        for (id, name, image) in profiles {
            let key = group_key(&id);
            let valid_name = !unresolved_title(&name, &id);
            let avatar = image.trim();
            if key.is_empty() || key == "0" || (!valid_name && avatar.is_empty()) {
                continue;
            }
            let entry = state.groups.entry(key.to_owned()).or_default();
            if valid_name {
                entry.0 = name.trim().to_owned();
            }
            if !avatar.is_empty() {
                entry.1 = avatar.to_owned();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_profiles_reject_late_updates_and_merge_partial_results() {
        let cache = GroupProfiles::default();
        let update = |epoch, name: &str, image: &str| {
            cache.remember(
                Some(epoch),
                [("g123456789_1".into(), name.into(), image.into())],
            );
        };
        update(1, "Team", "");
        update(1, "Nhóm 123456789", "photo");
        assert_eq!(
            cache.0.lock().unwrap().groups["123456789"],
            ("Team".into(), "photo".into())
        );
        assert!(cache.get(Some(2), "123456789").is_none());
        assert_eq!(cache.get(Some(1), "123456789").unwrap().0, "Team");
        cache.reset(2);
        assert!(cache.get(Some(1), "123456789").is_none());
        update(1, "Stale", "stale");
        assert!(cache.0.lock().unwrap().groups.is_empty());
        update(2, "Other", "");
        assert_eq!(
            cache.0.lock().unwrap().groups["123456789"],
            ("Other".into(), String::new())
        );
    }
}
