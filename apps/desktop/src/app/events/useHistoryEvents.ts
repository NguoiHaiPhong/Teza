import { useEffect } from "react";
import { bridge } from "../../bridge";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import { chatStore } from "../../stores/chatStore";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { OwnProfileModel } from "../contacts/useOwnProfile";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "authed">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory"
    | "selectedIdRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  shortcuts: Pick<ShortcutsModel, "setQuickMessages">;
  messageQuery: Pick<MessageQueryModel, "setInChatSearchRevision" | "inChatSearchInputRef">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
  ownProfile: OwnProfileModel;
}

export function useHistoryEvents({
  environment: { tRef },
  account: { authed },
  inbox: { setThreads, setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef },
  outbox: { outboxByThreadRef },
  shortcuts: { setQuickMessages },
  messageQuery: { setInChatSearchRevision, inChatSearchInputRef },
  alerts: { showSocialNotice },
  threadSync: { scheduleRefreshLocalThreads },
  ownProfile: { handleSelfProfileUpdated },
}: Inputs) {
  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlistenQuickMessages: (() => void) | null = null;
    let unlistenThreadTtl: (() => void) | null = null;
    let unlistenMessagesExpired: (() => void) | null = null;
    let unlistenProfileUpdated: (() => void) | null = null;
    let unlistenHistoryImported: (() => void) | null = null;

    void bridge
      .onQuickMessagesUpdated((data) => {
        if (cancelled) return;
        setQuickMessages(data?.items ?? []);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenQuickMessages = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onThreadTtlUpdated((ev) => {
        if (cancelled || !ev?.thread_id) return;
        const nextTtl = Number(ev.ttl_ms) || 0;
        if (!chatStore.patchThread(ev.thread_id, { ttl_ms: nextTtl })) {
          setThreads((prev) =>
            prev.map((th) => (th.id === ev.thread_id ? { ...th, ttl_ms: nextTtl } : th)),
          );
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenThreadTtl = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onMessagesExpired((ev) => {
        if (cancelled || !ev || ev.deleted_count <= 0) return;
        const affected = ev.thread_ids ?? [];
        const curTid = selectedIdRef.current;
        if (curTid && affected.includes(curTid)) {
          if (inChatSearchInputRef.current) setInChatSearchRevision((v) => v + 1);
          void bridge
            .loadMessages(curTid, undefined, false)
            .then((page) => {
              if (cancelled || selectedIdRef.current !== curTid) return;
              setMessages(
                mergeOutboxIntoMessages(
                  curTid,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(page.has_more);
            })
            .catch(() => undefined);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenMessagesExpired = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onProfileUpdated((updated) => {
        if (cancelled || !updated) return;
        handleSelfProfileUpdated(updated);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenProfileUpdated = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onHistoryImported((ev) => {
        if (cancelled || !ev) return;
        scheduleRefreshLocalThreads(true);
        const curTid = selectedIdRef.current;
        if (curTid) {
          void bridge
            .loadMessages(curTid, undefined, false)
            .then((page) => {
              if (cancelled || selectedIdRef.current !== curTid) return;
              setMessages(
                mergeOutboxIntoMessages(
                  curTid,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(page.has_more);
              setHasNewerHistory(false);
            })
            .catch(() => undefined);
        }
        if (ev.imported_messages > 0 || ev.imported_threads > 0) {
          showSocialNotice(
            tRef.current("localBackupImportedToast", {
              messages: ev.imported_messages,
              threads: ev.imported_threads,
            }),
            "success",
          );
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenHistoryImported = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlistenQuickMessages?.();
      unlistenThreadTtl?.();
      unlistenMessagesExpired?.();
      unlistenProfileUpdated?.();
      unlistenHistoryImported?.();
    };
  }, [
    authed,
    handleSelfProfileUpdated,
    scheduleRefreshLocalThreads,
    setMessages,
    setThreads,
    showSocialNotice,
  ]);
}
