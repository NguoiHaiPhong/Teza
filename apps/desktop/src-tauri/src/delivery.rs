//! Outbound message rules. Callers retain authorization, account checks,
//! idempotency, scheduling, and their own event sinks.
use zalo_core::chat::messaging::{self, OutgoingMention};
use zalo_core::chat::parser::format_thread_preview;
use zalo_core::chat::{MessageDto, TextStyleSpanDto, ThreadKind};
use zalo_core::session::Session;
use zalo_core::store::MessageStore;

pub(crate) const MESSAGE_NEW: &str = "core://message-new";
pub(crate) const THREADS_UPDATED: &str = "core://threads-updated";

pub(crate) struct TextOptions<'a> {
    pub mentions: &'a [OutgoingMention],
    pub urgency: u8,
    pub styles: Option<&'a [TextStyleSpanDto]>,
    pub thread_ttl_ms: i64,
}

impl<'a> TextOptions<'a> {
    // Preserve the existing API, MCP and scheduled-send policy. Interactive
    // chat and forwarding pass the destination thread's TTL explicitly.
    pub(crate) fn automated(styles: Option<&'a [TextStyleSpanDto]>) -> Self {
        Self {
            mentions: &[],
            urgency: 0,
            styles,
            thread_ttl_ms: 0,
        }
    }
}

pub(crate) async fn send_text(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    options: TextOptions<'_>,
) -> anyhow::Result<MessageDto> {
    messaging::send_text_with_styles_and_ttl(
        session,
        thread_id,
        kind,
        text,
        options.mentions,
        options.urgency,
        options.styles,
        options.thread_ttl_ms,
    )
    .await
}

pub(crate) async fn send_plain(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
) -> anyhow::Result<MessageDto> {
    send_text(session, thread_id, kind, text, TextOptions::automated(None)).await
}

pub(crate) fn is_reminder_for_dedupe(msg: &MessageDto) -> bool {
    msg.msg_type.eq_ignore_ascii_case("chat.reminder")
        || msg
            .attachment_name
            .as_deref()
            .is_some_and(|s| s.starts_with("teza-reminder:"))
        || zalo_core::store::is_synthetic_reminder_msg_id(&msg.msg_id)
}

pub(crate) struct SavedMessage {
    pub message: MessageDto,
    pub event: &'static str,
    pub created_thread: bool,
}

fn update_preview(
    store: &MessageStore,
    msg: &MessageDto,
    kind: Option<ThreadKind>,
    title: Option<&str>,
) -> bool {
    let preview = format_thread_preview(&msg.text, true, "", false);
    store
        .update_thread_preview_with_fallback_kind_and_meta(
            &msg.thread_id,
            &preview,
            msg.ts,
            false,
            true,
            kind,
            title,
            None,
        )
        .unwrap_or(false)
}

pub(crate) fn persist(store: &mut MessageStore, msg: MessageDto) -> Result<SavedMessage, String> {
    let (message, merged) = if is_reminder_for_dedupe(&msg) {
        let (saved, updated, _) = store
            .upsert_or_merge_reminder_message(&msg)
            .map_err(|error| error.to_string())?;
        (saved, updated)
    } else {
        store
            .upsert_message(&msg)
            .map_err(|error| error.to_string())?;
        (msg, false)
    };
    let created_thread = update_preview(store, &message, None, None);
    Ok(SavedMessage {
        message,
        created_thread,
        event: if merged {
            "core://message-updated"
        } else {
            MESSAGE_NEW
        },
    })
}

// Local API and scheduled jobs have already sent the message. Preserve their
// best-effort local write so an SQLite error cannot trigger another send.
pub(crate) fn record_delivered(
    store: &mut MessageStore,
    msg: &MessageDto,
    kind: ThreadKind,
    title: Option<&str>,
) {
    let _ = store.upsert_message(msg);
    update_preview(store, msg, Some(kind), title);
}

#[cfg(test)]
mod tests {
    use super::*;
    use zalo_core::chat::FolderFilter;

    #[test]
    fn automation_has_no_implicit_thread_ttl() {
        let automated = TextOptions::automated(Some(&[]));
        assert_eq!(automated.thread_ttl_ms, 0);
        assert_eq!(automated.urgency, 0);
        assert!(automated.mentions.is_empty());
        assert!(automated.styles.is_some());
    }

    #[test]
    fn shared_store_preserves_thread_kind_title_and_creation_events() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap();
        let dir = std::env::temp_dir().join(format!(
            "teza-delivery-{}-{}",
            std::process::id(),
            now.as_nanos()
        ));
        let mut store = MessageStore::open(&dir.join("history.db")).unwrap();
        let mut msg = MessageDto {
            msg_id: "m-1".into(),
            thread_id: "t-1".into(),
            sender_id: "me".into(),
            msg_type: "chat.text".into(),
            text: "first".into(),
            is_outgoing: true,
            ts: 1_700_000_000_000,
            ..Default::default()
        };
        let saved = persist(&mut store, msg.clone()).unwrap();
        assert_eq!(saved.event, MESSAGE_NEW);
        assert!(saved.created_thread);
        assert!(!persist(&mut store, msg.clone()).unwrap().created_thread);
        msg.thread_id = "t-2".into();
        msg.msg_id = "m-2".into();
        record_delivered(&mut store, &msg, ThreadKind::Group, Some("Team"));
        let threads = store.list_threads(FolderFilter::All).unwrap();
        let group = threads.iter().find(|th| th.id == "t-2").unwrap();
        assert_eq!(group.title, "Team");
        assert!(matches!(group.kind, ThreadKind::Group));
        assert_eq!(group.unread_count, 0);
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
