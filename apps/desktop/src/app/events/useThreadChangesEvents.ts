import { useEffect } from "react";
import { typingEnabled } from "../../utils/typingPrefs.ts";
import { bridge, isTauri } from "../../bridge";
import {
  patchThreadPageCacheDelete, patchThreadPageCacheRecall, patchThreadPageCacheUpsert,
} from "../../utils/threadPageCache";
import { chatStore } from "../../stores/chatStore";
import type { TypingEventDto } from "../../types";
import { parseTezaAppMessage } from "../../utils/tezaAppMessage";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { PinnedMessagesModel } from "../conversation/usePinnedMessages";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { GroupExitModel } from "../groups/useGroupExit";

interface Inputs {
  account: Pick<AccountModel, "myProfileRef" | "authedRef">;
  foldersState: Pick<FoldersStateModel, "setCustomFolders">;
  inbox: Pick<InboxModel,
    | "setTypingByThread" | "selectedIdRef" | "threadsRef" | "serverClockOffsetMsRef"
    | "recentThreadPagesRef"
  >;
  miniSessions: Pick<MiniSessionsModel, "setGroupDbUpdateForMiniApp" | "groupDbUpdateSeqRef">;
  pinnedMessages: Pick<PinnedMessagesModel, "refreshPinnedMessages">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
  directorySync: Pick<DirectorySyncModel, "touchLivePeerActivityRef">;
  groupExit: Pick<GroupExitModel, "removeThreadLocallyRef">;
}

export function useThreadChangesEvents({
  account: { myProfileRef, authedRef },
  foldersState: { setCustomFolders },
  inbox: {
    setTypingByThread, selectedIdRef, threadsRef, serverClockOffsetMsRef, recentThreadPagesRef,
  },
  miniSessions: { setGroupDbUpdateForMiniApp, groupDbUpdateSeqRef },
  pinnedMessages: { refreshPinnedMessages },
  threadSync: { scheduleRefreshLocalThreads },
  directorySync: { touchLivePeerActivityRef },
  groupExit: { removeThreadLocallyRef },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://threads-updated", () => {
        scheduleRefreshLocalThreads();
      }),
      bridge.onTyping((ev: TypingEventDto) => {
        if (!ev?.thread_id || !ev.sender_id) return;
        if (ev.sender_id === myProfileRef.current?.uid) return;
        const nowTs = Date.now();
        touchLivePeerActivityRef.current(ev.sender_id, nowTs);
        if (!typingEnabled("show")) return;
        setTypingByThread((prev) => {
          const cur = prev[ev.thread_id] ?? [];
          const filtered = cur.filter(
            (entry) => entry.senderId !== ev.sender_id && nowTs - entry.ts < 10_000,
          );
          return {
            ...prev,
            [ev.thread_id]: [...filtered, { senderId: ev.sender_id, ts: nowTs }],
          };
        });
      }),
      bridge.onLabelsUpdated(() => {
        if (!authedRef.current) return;
        void bridge
          .syncRemoteLabelFolders()
          .then((updated) => setCustomFolders(updated))
          .catch(() => undefined);
      }),
      bridge.onBoardUpdated((ev) => {
        const curTid = selectedIdRef.current;
        if (!curTid) return;
        const evTid = (ev?.thread_id || "").trim();
        const curClean = curTid.startsWith("group_")
          ? curTid.slice(6)
          : curTid.startsWith("g")
            ? curTid.slice(1)
            : curTid;
        const evClean = evTid.startsWith("group_")
          ? evTid.slice(6)
          : evTid.startsWith("g")
            ? evTid.slice(1)
            : evTid;
        if (!evTid || evTid === curTid || (curClean && evClean === curClean)) {
          void refreshPinnedMessages(curTid);
        }
      }),
      bridge.onCoreDelta((envelope) => {
        const report = chatStore.applyCoreDelta(envelope);
        if (!report.accepted) return;
        threadsRef.current = chatStore.getThreads();
        for (const op of envelope.ops) {
          if (op.op === "message_upsert") {
            if (
              !op.message.is_outgoing &&
              op.message.sender_id &&
              op.message.sender_id !== myProfileRef.current?.uid
            ) {
              touchLivePeerActivityRef.current(
                op.message.sender_id,
                op.message.ts || Date.now(),
              );
            }
            patchThreadPageCacheUpsert(
              recentThreadPagesRef.current,
              op.thread_id,
              op.message,
              serverClockOffsetMsRef.current,
            );
            if (op.thread_id === selectedIdRef.current) {
              const parsedApp = parseTezaAppMessage(op.message?.text);
              if (parsedApp && parsedApp.kind === "event") {
                groupDbUpdateSeqRef.current += 1;
                setGroupDbUpdateForMiniApp({
                  seq: groupDbUpdateSeqRef.current,
                  event: {
                    group_id: op.thread_id,
                    event: "group_db_updated",
                    app_id: parsedApp.appId,
                    collection: parsedApp.collection,
                    record_id: parsedApp.recordId,
                    op: parsedApp.op,
                    updated_at: parsedApp.tsMs || op.message.ts || Date.now(),
                  },
                });
              }
            }
          } else if (op.op === "message_recalled") {
            patchThreadPageCacheRecall(
              recentThreadPagesRef.current,
              op.thread_id,
              op.msg_id,
              op.message,
            );
          } else if (op.op === "message_deleted") {
            patchThreadPageCacheDelete(recentThreadPagesRef.current, op.thread_id, op.msg_id);
          } else if (op.op === "thread_delete") {
            recentThreadPagesRef.current.delete(op.thread_id);
          } else if (op.op === "thread_patch") {
            if (typeof op.patch.peer_read_ts === "number" && op.patch.peer_read_ts > 0) {
              touchLivePeerActivityRef.current(op.thread_id, op.patch.peer_read_ts);
            }
            if (op.patch.is_hidden) {
              recentThreadPagesRef.current.delete(op.thread_id);
            }
          }
        }
        for (const deletedId of report.deletedThreadIds) {
          removeThreadLocallyRef.current(deletedId);
        }
        if (report.invalidatedThreads && authedRef.current) {
          recentThreadPagesRef.current.clear();
          scheduleRefreshLocalThreads();
        }
      }),
    ]);
  }, [
    scheduleRefreshLocalThreads, refreshPinnedMessages,
  ]);
}
