import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { AiSessionDto } from "../../utils/automationHelpers";
import { aiStreamStore } from "../../stores/aiStreamStore";
import type { AiApprovalDecision } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { AssistantModel } from "./useAssistant";
import type { AlertsModel } from "../notifications/useAlerts";
import type { AssistantNavigationModel } from "./useAssistantNavigation";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  assistant: Pick<AssistantModel,
    | "setAiMessages" | "setAiSessions" | "setAiIsStreaming" | "setAiError"
    | "setPendingAiApprovals" | "setAiDraftBySession" | "aiIsStreamingRef" | "aiSendSeqRef"
    | "activeAiSessionIdRef" | "aiSessionsRef" | "aiCancelRequestedRef" | "aiMsgFetchSeqRef"
    | "aiSessionsReqSeqRef"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  assistantNavigation: Pick<AssistantNavigationModel,
    | "selectActiveAiSessionId" | "refreshAiSessions" | "clearAiToolActivitiesForSession"
  >;
}

export function useSessionActions({
  environment: { tRef },
  feedback: { showError },
  assistant: {
    setAiMessages, setAiSessions, setAiIsStreaming, setAiError, setPendingAiApprovals,
    setAiDraftBySession, aiIsStreamingRef, aiSendSeqRef, activeAiSessionIdRef, aiSessionsRef,
    aiCancelRequestedRef, aiMsgFetchSeqRef, aiSessionsReqSeqRef,
  },
  alerts: { showSocialNotice },
  assistantNavigation: {
    selectActiveAiSessionId, refreshAiSessions, clearAiToolActivitiesForSession,
  },
}: Inputs) {
  const handleAiSelectSession = useCallback(
    async (sessionId: string) => {
      const targetSid = (sessionId || "").trim() || "default";
      if (aiIsStreamingRef.current) return;
      if (targetSid === activeAiSessionIdRef.current) return;
      const prevSid = activeAiSessionIdRef.current;
      clearAiToolActivitiesForSession(prevSid);
      clearAiToolActivitiesForSession(targetSid);
      selectActiveAiSessionId(targetSid);
      setAiError(null);
      aiStreamStore.setStreamingText("");
      setAiMessages([]);
      const msgReqSeq = ++aiMsgFetchSeqRef.current;
      try {
        const list = await bridge.aiListMessages(targetSid, 100);
        if (
          msgReqSeq === aiMsgFetchSeqRef.current &&
          activeAiSessionIdRef.current === targetSid
        ) {
          setAiMessages(list);
        }
      } catch (err) {
        if (
          msgReqSeq === aiMsgFetchSeqRef.current &&
          activeAiSessionIdRef.current === targetSid
        ) {
          setAiError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [selectActiveAiSessionId, clearAiToolActivitiesForSession],
  );

  const handleAiCreateSession = useCallback(async () => {
    if (aiIsStreamingRef.current) return;
    try {
      const created = await bridge.aiCreateSession();
      aiSessionsReqSeqRef.current += 1;
      aiMsgFetchSeqRef.current += 1;
      clearAiToolActivitiesForSession(activeAiSessionIdRef.current);
      selectActiveAiSessionId(created.id);
      setAiMessages([]);
      aiStreamStore.setStreamingText("");
      setAiError(null);
      try {
        await refreshAiSessions();
      } catch {
        const nextList = [created, ...aiSessionsRef.current.filter((s) => s.id !== created.id)];
        aiSessionsRef.current = nextList;
        setAiSessions(nextList);
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }, [selectActiveAiSessionId, refreshAiSessions, clearAiToolActivitiesForSession]);

  const handleAiRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      const updated = await bridge.aiRenameSession(sessionId, title);
      try {
        await refreshAiSessions();
      } catch {
        setAiSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
    },
    [refreshAiSessions],
  );

  const handleAiDeleteSession = useCallback(
    async (sessionId: string) => {
      if (aiIsStreamingRef.current && sessionId === activeAiSessionIdRef.current) return;
      await bridge.aiDeleteSession(sessionId);
      clearAiToolActivitiesForSession(sessionId);
      setAiDraftBySession((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      let remaining: AiSessionDto[];
      try {
        remaining = await refreshAiSessions();
      } catch {
        remaining = aiSessionsRef.current.filter((s) => s.id !== sessionId);
        aiSessionsRef.current = remaining;
        setAiSessions(remaining);
      }
      if (activeAiSessionIdRef.current === sessionId) {
        const nextSid = remaining[0]?.id || "default";
        clearAiToolActivitiesForSession(nextSid);
        selectActiveAiSessionId(nextSid);
        setAiError(null);
        aiStreamStore.setStreamingText("");
        const msgReqSeq = ++aiMsgFetchSeqRef.current;
        try {
          const list = await bridge.aiListMessages(nextSid, 100);
          if (
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === nextSid
          ) {
            setAiMessages(list);
          }
        } catch {
          if (
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === nextSid
          ) {
            setAiMessages([]);
          }
        }
      }
    },
    [refreshAiSessions, selectActiveAiSessionId, clearAiToolActivitiesForSession],
  );

  const handleAiClearHistory = useCallback(async () => {
    const targetSid = activeAiSessionIdRef.current || "default";
    aiMsgFetchSeqRef.current += 1;
    try {
      await bridge.aiClearMessages(targetSid);
      aiMsgFetchSeqRef.current += 1;
      clearAiToolActivitiesForSession(targetSid);
      if (activeAiSessionIdRef.current === targetSid) {
        aiSendSeqRef.current += 1;
        aiIsStreamingRef.current = false;
        setAiIsStreaming(false);
        setAiMessages([]);
        aiStreamStore.setStreamingText("");
        setAiError(null);
      }
      void refreshAiSessions().catch(() => undefined);
    } catch (err) {
      if (activeAiSessionIdRef.current === targetSid) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [refreshAiSessions, clearAiToolActivitiesForSession]);

  const handleAiCancelStream = useCallback(() => {
    if (!aiIsStreamingRef.current) return;
    aiCancelRequestedRef.current = true;
    void bridge.aiChatCancel(activeAiSessionIdRef.current || "default").catch(() => undefined);
  }, []);

  const handleResolveAiApproval = useCallback(
    async (approvalId: string, decision: AiApprovalDecision) => {
      if (!approvalId) return;
      try {
        const resolved = await bridge.aiResolveToolApproval(approvalId, decision);
        setPendingAiApprovals((prev) => prev.filter((item) => item.approval_id !== approvalId));
        if (!resolved) {
          showSocialNotice(tRef.current("aiApprovalAlreadyExpired"), "warn");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showError(tRef.current("aiApprovalResolveFailed", { error: msg }));
        throw err;
      }
    },
    [showError, showSocialNotice],
  );

  return {
    handleAiSelectSession, handleAiCreateSession, handleAiRenameSession, handleAiDeleteSession,
    handleAiClearHistory, handleAiCancelStream, handleResolveAiApproval,
  };
}

export type SessionActionsModel = ReturnType<typeof useSessionActions>;
