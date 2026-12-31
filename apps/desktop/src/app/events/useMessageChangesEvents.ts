import { useEffect } from "react";
import { bridge, isTauri } from "../../bridge";
import { applyPollUpdateToMessages, reconcileUpdatedMessage } from "../../utils/threadState";
import { parsePollPayload } from "../../utils/richMessage";
import type { MessageDto } from "../../types";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { InboxModel } from "../conversation/useInbox";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { PinsModel } from "../conversation/usePins";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { PinnedMessagesModel } from "../conversation/usePinnedMessages";

interface Inputs {
  inbox: Pick<InboxModel, "setMessages" | "selectedIdRef" | "messagesRef">;
  actionsState: Pick<ActionsStateModel, "pollRefreshTimersRef">;
  pins: Pick<PinsModel, "pinnedMsgIdsRef">;
  messageQuery: Pick<MessageQueryModel, "setInChatSearchRevision" | "inChatSearchInputRef">;
  pinnedMessages: Pick<PinnedMessagesModel, "refreshPinnedMessages">;
}

export function useMessageChangesEvents({
  inbox: { setMessages, selectedIdRef, messagesRef },
  actionsState: { pollRefreshTimersRef },
  pins: { pinnedMsgIdsRef },
  messageQuery: { setInChatSearchRevision, inChatSearchInputRef },
  pinnedMessages: { refreshPinnedMessages },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://message-updated", (ev) => {
        const msg = ev.payload;
        const updatedPoll = parsePollPayload(msg);
        if (updatedPoll && updatedPoll.poll_id > 0 && updatedPoll.options.length > 0) {
          const pendingTimer = pollRefreshTimersRef.current.get(updatedPoll.poll_id);
          if (pendingTimer !== undefined) {
            window.clearTimeout(pendingTimer);
            pollRefreshTimersRef.current.delete(updatedPoll.poll_id);
          }
        }
        if (msg.thread_id === selectedIdRef.current) {
          setMessages((prev) => reconcileUpdatedMessage(prev, msg));
          if (msg.is_pinned || pinnedMsgIdsRef.current.has(msg.msg_id)) {
            void refreshPinnedMessages(msg.thread_id);
          }
        }
      }),
      onDesktopEvent("core://poll-updated", (ev) => {
        const pid = ev.payload?.poll_id;
        const tid = ev.payload?.thread_id;
        if (!pid || pid <= 0) return;
        const curSelectedId = selectedIdRef.current;
        if (!curSelectedId) return;
        if (tid && tid !== curSelectedId) return;
        const matched = messagesRef.current.find((m) => parsePollPayload(m)?.poll_id === pid);
        const targetThreadId = matched?.thread_id || tid || curSelectedId;
        if (targetThreadId !== curSelectedId) return;
        if (!matched && !tid) return;
        const existingTimer = pollRefreshTimersRef.current.get(pid);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
        }
        const timerId = window.setTimeout(() => {
          pollRefreshTimersRef.current.delete(pid);
          if (selectedIdRef.current !== targetThreadId) return;
          const curMsg = messagesRef.current.find((m) => parsePollPayload(m)?.poll_id === pid);
          void bridge
            .getPollDetail(pid, targetThreadId, curMsg?.msg_id)
            .then((updated) => {
              if (selectedIdRef.current !== targetThreadId) return;
              setMessages((prev) =>
                applyPollUpdateToMessages(prev, pid, updated, curMsg?.msg_id),
              );
            })
            .catch(() => undefined);
        }, 250);
        pollRefreshTimersRef.current.set(pid, timerId);
      }),
      onDesktopEvent("core://message-recalled",
        (ev) => {
          const payload = ev.payload;
          const tid = payload?.thread_id;
          const mid = payload?.msg_id;
          if (!tid || !mid) return;
          if (tid === selectedIdRef.current) {
            if (inChatSearchInputRef.current) setInChatSearchRevision((v) => v + 1);
            if ("ts" in payload && typeof payload.ts === "number") {
              setMessages((prev) =>
                reconcileUpdatedMessage(prev, {
                  ...(payload as MessageDto),
                  is_recalled: true,
                }),
              );
            } else {
              setMessages((prev) =>
                prev.map((m) =>
                  m.msg_id === mid
                    ? {
                        ...m,
                        is_recalled: true,
                        text: "[Tin nhắn đã thu hồi]",
                        attachment_url: null,
                        attachment_name: null,
                      }
                    : m,
                ),
              );
            }
            if (pinnedMsgIdsRef.current.has(mid)) {
              void refreshPinnedMessages(tid);
            }
          }
        },
      ),
      onDesktopEvent("core://message-deleted", (ev) => {
        if (ev.payload.thread_id === selectedIdRef.current) {
          if (inChatSearchInputRef.current) setInChatSearchRevision((v) => v + 1);
          setMessages((prev) => prev.filter((m) => m.msg_id !== ev.payload.msg_id));
          if (pinnedMsgIdsRef.current.has(ev.payload.msg_id)) {
            void refreshPinnedMessages(ev.payload.thread_id);
          }
        }
      }),
    ]);
  }, [
    refreshPinnedMessages,
  ]);
}
