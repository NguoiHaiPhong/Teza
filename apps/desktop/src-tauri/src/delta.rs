//! Standardized Event Delta Bus (`core://delta`, inspired by TDLib / `tdesktop` `Data::Changes`).
//!
//! Emits compact, epoch-stamped, strictly ordered state-change envelopes so the frontend
//! external store can patch threads and messages in `O(1)` without refetching entire lists.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use zalo_core::chat::{MessageDto, ThreadDto};

use crate::runtime::{AccountRuntime, AppState};

pub const CORE_DELTA_EVENT: &str = "core://delta";

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ThreadDeltaPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ts: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unread_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_pinned: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_muted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muted_until_ts: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_archived: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_hidden: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_low_priority: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_read_in_ts: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_read_ts: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_ms: Option<i64>,
}

impl ThreadDeltaPatch {
    #[allow(dead_code)]
    pub fn from_thread(thread: &ThreadDto) -> Self {
        Self {
            title: Some(thread.title.clone()),
            original_name: Some(thread.original_name.clone()),
            alias: Some(thread.alias.clone()),
            avatar: Some(thread.avatar.clone()),
            last_preview: Some(thread.last_preview.clone()),
            last_ts: Some(thread.last_ts),
            unread_count: Some(thread.unread_count),
            is_pinned: Some(thread.is_pinned),
            is_muted: Some(thread.is_muted),
            muted_until_ts: Some(thread.muted_until_ts),
            is_archived: Some(thread.is_archived),
            is_hidden: Some(thread.is_hidden),
            is_low_priority: Some(thread.is_low_priority),
            last_read_in_ts: Some(thread.last_read_in_ts),
            peer_read_ts: Some(thread.peer_read_ts),
            ttl_ms: Some(thread.ttl_ms),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
#[allow(dead_code)]
pub enum CoreDeltaOp {
    ThreadUpsert {
        thread: Box<ThreadDto>,
    },
    ThreadPatch {
        thread_id: String,
        patch: ThreadDeltaPatch,
    },
    ThreadDelete {
        thread_id: String,
    },
    UnreadChanged {
        thread_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        unread_count: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        is_unread: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        peer_read_ts: Option<i64>,
    },
    MessageUpsert {
        thread_id: String,
        message: Box<MessageDto>,
    },
    MessageRecalled {
        thread_id: String,
        msg_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<Box<MessageDto>>,
    },
    MessageDeleted {
        thread_id: String,
        msg_id: String,
    },
    ThreadsInvalidate,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoreDeltaEnvelope {
    pub epoch: u64,
    pub seq: u64,
    pub ops: Vec<CoreDeltaOp>,
}

impl CoreDeltaEnvelope {
    pub fn from_runtime(runtime: &AccountRuntime, ops: Vec<CoreDeltaOp>) -> Self {
        Self {
            epoch: runtime.current_epoch(),
            seq: runtime.next_delta_seq(),
            ops,
        }
    }
}

/// Emit a typed `core://delta` batch stamped with the active `AccountRuntime`'s `(epoch, seq)`.
pub(crate) fn emit_core_delta(app: &AppHandle, runtime: &AccountRuntime, ops: Vec<CoreDeltaOp>) {
    if ops.is_empty() {
        return;
    }
    let env = CoreDeltaEnvelope::from_runtime(runtime, ops);
    let _ = app.emit(CORE_DELTA_EVENT, env);
}

/// Emit a typed `core://delta` batch from background workers that only hold an `AppHandle`.
pub(crate) fn emit_core_delta_for_app(app: &AppHandle, ops: Vec<CoreDeltaOp>) {
    if ops.is_empty() {
        return;
    }
    if let Some(st) = app.try_state::<AppState>() {
        emit_core_delta(app, &st.account, ops);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zalo_core::chat::ThreadKind;

    #[test]
    fn core_delta_envelope_serializes_discriminated_ops_cleanly() {
        let env = CoreDeltaEnvelope {
            epoch: 3,
            seq: 42,
            ops: vec![
                CoreDeltaOp::ThreadPatch {
                    thread_id: "u123".into(),
                    patch: ThreadDeltaPatch {
                        is_pinned: Some(true),
                        unread_count: Some(0),
                        ..Default::default()
                    },
                },
                CoreDeltaOp::UnreadChanged {
                    thread_id: "u123".into(),
                    unread_count: Some(0),
                    is_unread: Some(false),
                    peer_read_ts: Some(1_700_000_000_000),
                },
                CoreDeltaOp::MessageDeleted {
                    thread_id: "u123".into(),
                    msg_id: "m99".into(),
                },
                CoreDeltaOp::ThreadUpsert {
                    thread: Box::new(ThreadDto {
                        id: "g456".into(),
                        title: "Team".into(),
                        original_name: "Team Original".into(),
                        alias: String::new(),
                        avatar: String::new(),
                        kind: ThreadKind::Group,
                        last_preview: "Hi".into(),
                        last_ts: 1_700_000_000_123,
                        unread_count: 1,
                        is_pinned: false,
                        is_muted: false,
                        last_read_in_ts: 0,
                        peer_read_ts: 0,
                        muted_until_ts: 0,
                        is_archived: false,
                        is_hidden: false,
                        is_low_priority: false,
                        ttl_ms: 0,
                    }),
                },
                CoreDeltaOp::ThreadsInvalidate,
            ],
        };

        let val = serde_json::to_value(&env).unwrap();
        assert_eq!(val["epoch"], 3);
        assert_eq!(val["seq"], 42);
        assert_eq!(val["ops"][0]["op"], "thread_patch");
        assert_eq!(val["ops"][0]["thread_id"], "u123");
        assert_eq!(val["ops"][0]["patch"]["is_pinned"], true);
        assert!(val["ops"][0]["patch"].get("avatar").is_none());
        assert!(val["ops"][0]["patch"].get("original_name").is_none());
        assert!(val["ops"][0]["patch"].get("alias").is_none());
        assert_eq!(val["ops"][1]["op"], "unread_changed");
        assert_eq!(val["ops"][2]["op"], "message_deleted");
        assert_eq!(val["ops"][3]["op"], "thread_upsert");
        assert_eq!(val["ops"][4]["op"], "threads_invalidate");

        let roundtrip: CoreDeltaEnvelope = serde_json::from_value(val.clone()).unwrap();
        assert_eq!(serde_json::to_value(&roundtrip).unwrap(), val);

        let full_patch = ThreadDeltaPatch::from_thread(&ThreadDto {
            id: "u123".into(),
            title: "Sếp An".into(),
            original_name: "Nguyễn Văn An".into(),
            alias: "Sếp An".into(),
            ttl_ms: 86_400_000,
            ..Default::default()
        });
        assert_eq!(full_patch.title.as_deref(), Some("Sếp An"));
        assert_eq!(full_patch.original_name.as_deref(), Some("Nguyễn Văn An"));
        assert_eq!(full_patch.alias.as_deref(), Some("Sếp An"));
        assert_eq!(full_patch.ttl_ms, Some(86_400_000));

        let ttl_only = ThreadDeltaPatch {
            ttl_ms: Some(604_800_000),
            ..Default::default()
        };
        let ttl_val = serde_json::to_value(&ttl_only).unwrap();
        assert_eq!(ttl_val["ttl_ms"], 604_800_000);
        assert!(ttl_val.get("title").is_none());
    }
}
