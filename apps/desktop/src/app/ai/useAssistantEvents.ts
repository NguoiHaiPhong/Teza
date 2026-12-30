import { useEffect, useRef } from "react";
import { type QuoteJumpHint } from "../../utils/quoteJump.ts";
import { bridge } from "../../bridge";
import { aiStreamStore } from "../../stores/aiStreamStore";
import { mergeComposerInsertText } from "../../utils/miniAppBridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { PeopleModel } from "../contacts/usePeople";
import type { AssistantModel } from "./useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { DraftsModel } from "../composer/useDrafts";
import type { EditDraftModel } from "../composer/useEditDraft";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ScheduledItemsModel } from "../schedule/useScheduledItems";
import type { GroupDirectoryModel } from "../miniapps/useGroupDirectory";

interface Inputs {
  popoutThreadId: string | null;
  environment: Pick<EnvironmentModel, "isPopoutMode" | "tRef">;
  account: Pick<AccountModel, "authed">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  inbox: Pick<InboxModel, "selectedIdRef" | "threadsRef" | "openThreadByIdRef">;
  replies: Pick<RepliesModel, "setReplyFocusSeq">;
  people: Pick<PeopleModel, "setContactsOpen">;
  assistant: Pick<AssistantModel,
    | "setAiChatOpen" | "setPendingAiApprovals" | "aiIsStreamingRef" | "activeAiSessionIdRef"
  >;
  webWindows: Pick<WebWindowsModel, "setActiveWebAppId" | "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "setMiniAppSidePanelOpen" | "setMiniAppFullMode" | "setActiveMiniAppSession"
    | "setMiniAppSessionLoading" | "setMiniAppSessionError" | "setGroupDbUpdateForMiniApp"
    | "groupDbUpdateSeqRef" | "activeMiniAppSessionRef" | "setMiniAppPostSummaryReq"
  >;
  drafts: Pick<DraftsModel, "draftsSnapshotRef">;
  editDraft: Pick<EditDraftModel, "setDraftForThread">;
  alerts: Pick<AlertsModel, "showScheduleAlert" | "showSocialNotice">;
  scheduledItems: Pick<ScheduledItemsModel, "refreshSchedules">;
  groupDirectory: GroupDirectoryModel;
}

export function useAssistantEvents({
  popoutThreadId,
  environment: { isPopoutMode, tRef },
  account: { authed },
  feedback: { showError },
  lockState: { effectiveLockedRef },
  inbox: { selectedIdRef, threadsRef, openThreadByIdRef },
  replies: { setReplyFocusSeq },
  people: { setContactsOpen },
  assistant: { setAiChatOpen, setPendingAiApprovals, aiIsStreamingRef, activeAiSessionIdRef },
  webWindows: { setActiveWebAppId, setWebAppHubOpen },
  miniSessions: {
    setMiniAppSidePanelOpen, setMiniAppFullMode, setActiveMiniAppSession, setMiniAppSessionLoading,
    setMiniAppSessionError, setGroupDbUpdateForMiniApp, groupDbUpdateSeqRef, activeMiniAppSessionRef,
    setMiniAppPostSummaryReq,
  },
  drafts: { draftsSnapshotRef },
  editDraft: { setDraftForThread },
  alerts: { showScheduleAlert, showSocialNotice },
  scheduledItems: { refreshSchedules },
  groupDirectory: { refreshGroupMiniApps },
}: Inputs) {
  const handleJumpToPipMessageRef = useRef<(threadId: string, msgId: string, hint?: QuoteJumpHint) => void>(() => {});

  useEffect(() => {
    if (!authed) return;
    let disposed = false;
    const unsubs: (() => void)[] = [];

    const register = (promise: Promise<() => void>) => {
      void promise
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unsubs.push(fn);
          }
        })
        .catch(() => undefined);
    };

    register(
      bridge.onAiStreamDelta((ev) => {
        if (disposed) return;
        const sid = ev.session_id || "default";
        if (sid !== activeAiSessionIdRef.current || !aiIsStreamingRef.current) return;
        if (ev.delta) {
          aiStreamStore.appendStreamDelta(ev.delta);
        }
      }),
    );

    register(
      bridge.onAiSummaryDelta((ev) => {
        if (disposed || !ev.thread_id || !ev.delta) return;
        const cur = aiStreamStore.getSummary(ev.thread_id);
        if (!cur || !cur.loading) return;
        aiStreamStore.appendSummaryDelta(ev.thread_id, ev.delta);
      }),
    );

    register(
      bridge.onAiToolActivity((ev) => {
        if (disposed || !ev || !ev.tool_call_id) return;
        const sid = (ev.session_id || "").trim() || activeAiSessionIdRef.current || "default";
        aiStreamStore.pushToolActivity(sid, { ...ev, session_id: sid });
      }),
    );

    register(
      bridge.onAiToolApproval((ev) => {
        if (disposed || !ev || !ev.approval_id) return;
        setPendingAiApprovals((prev) => {
          const idx = prev.findIndex((item) => item.approval_id === ev.approval_id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = ev;
            return next;
          }
          return [...prev, ev];
        });
      }),
    );

    register(
      bridge.onAiToolApprovalResolved((ev) => {
        if (disposed || !ev || !ev.approval_id) return;
        setPendingAiApprovals((prev) => {
          if (!prev.some((item) => item.approval_id === ev.approval_id)) return prev;
          return prev.filter((item) => item.approval_id !== ev.approval_id);
        });
      }),
    );

    register(
      bridge.onAiComposeDraft((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.thread_id) return;
        const tid = ev.thread_id.trim();
        if (!tid) return;
        setDraftForThread(tid, typeof ev.text === "string" ? ev.text : "");
        if (!effectiveLockedRef.current) {
          if (ev.open_thread) {
            openThreadByIdRef.current(tid);
          }
          const targetThread = threadsRef.current.find((th) => th.id === tid);
          showSocialNotice(
            tRef.current("aiComposeDraftToast", { title: targetThread?.title || tid }),
            "info",
          );
        }
      }),
    );

    register(
      bridge.onAiOpenThread((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.thread_id) return;
        const tid = ev.thread_id.trim();
        if (!tid || effectiveLockedRef.current) return;
        openThreadByIdRef.current(tid);
      }),
    );

    register(
      bridge.onMiniAppPreviewDraft((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.draft_id || effectiveLockedRef.current) return;
        const targetTid = (ev.thread_id || selectedIdRef.current || "").trim() || null;
        setActiveWebAppId(null);
        setWebAppHubOpen(false);
        setAiChatOpen(false);
        setContactsOpen(false);
        setMiniAppFullMode(false);
        setMiniAppSidePanelOpen(true);
        setMiniAppSessionLoading(true);
        setMiniAppSessionError(null);
        const prevSession = activeMiniAppSessionRef.current;
        if (prevSession) {
          void bridge.miniappCloseSession(prevSession.session_id).catch(() => undefined);
        }
        void bridge
          .miniappOpenSession({
            appId: ev.app_id || `draft:${ev.draft_id}`,
            draftId: ev.draft_id,
            threadId: targetTid,
            groupId: ev.group_id ?? null,
            sandboxPreview: true,
          })
          .then((session) => {
            if (disposed) return;
            setActiveMiniAppSession(session);
            setMiniAppSessionLoading(false);
            showSocialNotice(
              tRef.current("miniAppPreviewDraftToast", {
                name: ev.name || session.manifest.name || ev.draft_id,
              }),
              "info",
            );
          })
          .catch((err) => {
            if (disposed) return;
            setMiniAppSessionLoading(false);
            setMiniAppSessionError(err instanceof Error ? err.message : String(err));
          });
      }),
    );

    register(
      bridge.onMiniAppComposerInsert((ev) => {
        if (disposed || !ev || typeof ev.text !== "string") return;
        const tid = (ev.thread_id || selectedIdRef.current || "").trim();
        if (!tid) return;
        if (isPopoutMode && tid !== popoutThreadId) return;
        const currentDraft = draftsSnapshotRef.current[tid] ?? "";
        const merged = mergeComposerInsertText(
          currentDraft,
          ev.text,
          ev.mode === "replace" ? "replace" : "append",
        );
        setDraftForThread(tid, merged);
        setReplyFocusSeq((n) => n + 1);
        if (!effectiveLockedRef.current) {
          showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
        }
      }),
    );

    register(
      bridge.onMiniAppJumpToMessage((ev) => {
        if (disposed || !ev || !ev.msg_id || effectiveLockedRef.current) return;
        const tid = (ev.thread_id || selectedIdRef.current || "").trim();
        if (!tid) return;
        if (isPopoutMode && tid !== popoutThreadId) return;
        handleJumpToPipMessageRef.current(tid, ev.msg_id);
      }),
    );

    register(
      bridge.onMiniAppChatPostSummaryRequest((ev) => {
        if (
          disposed ||
          isPopoutMode ||
          !ev ||
          (!ev.text && !ev.image_data_url) ||
          effectiveLockedRef.current
        ) {
          return;
        }
        setMiniAppPostSummaryReq(ev);
      }),
    );

    register(
      bridge.onMiniAppToast((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.message || effectiveLockedRef.current) return;
        if (ev.tone === "error") {
          showError(ev.message);
        } else {
          showSocialNotice(ev.message, ev.tone === "warn" ? "warn" : "info");
        }
      }),
    );

    register(
      bridge.onMiniAppGroupUpdated((ev) => {
        if (disposed || !ev || !ev.group_id) return;
        if (ev.group_id === selectedIdRef.current) {
          void refreshGroupMiniApps(ev.group_id);
        }
        groupDbUpdateSeqRef.current += 1;
        setGroupDbUpdateForMiniApp({
          seq: groupDbUpdateSeqRef.current,
          event: ev,
        });
      }),
    );

    register(
      bridge.onScheduleUpdated((ev) => {
        if (disposed) return;
        void refreshSchedules();
        if (ev && (ev.status === "missed" || ev.status === "failed")) {
          const targetTitle = ev.thread_title || ev.thread_id;
          const text =
            ev.status === "missed"
              ? tRef.current("schedMissedToast", { title: targetTitle })
              : tRef.current("schedFailedToast", {
                  title: targetTitle,
                  error: ev.last_error || tRef.current("schedFailedGenericReason"),
                });
          showScheduleAlert(text, ev.status === "failed" ? "error" : "warn");
        }
      }),
    );

    return () => {
      disposed = true;
      for (const fn of unsubs) {
        try {
          fn();
        } catch {
        }
      }
    };
  }, [authed, refreshSchedules, setDraftForThread, showScheduleAlert, showSocialNotice]);

  return {
    handleJumpToPipMessageRef,
  };
}

export type AssistantEventsModel = ReturnType<typeof useAssistantEvents>;
