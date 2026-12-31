import { useCallback } from "react";
import { bridge } from "../../bridge";
import { ttsPlayer } from "../../utils/ttsPlayer";
import { sanitizeTextForSpeech } from "../../utils/ttsText";
import { stripAntigravityAuthMarker } from "../../utils/antigravity";
import { aiStreamStore } from "../../stores/aiStreamStore";
import type { AiStoredMessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LockStateModel } from "../security/useLockState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "./useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { AssistantNavigationModel } from "./useAssistantNavigation";

interface Inputs {
  environment: Pick<EnvironmentModel, "uiLangRef">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  preferences: Pick<PreferencesModel, "ttsConfigRef">;
  assistant: Pick<AssistantModel,
    | "setAiMessages" | "setAiIsStreaming" | "setAiError" | "setAiUnreadCompletedCount"
    | "setAiBackgroundNotice" | "aiIsStreamingRef" | "aiSendSeqRef" | "activeAiSessionIdRef"
    | "aiCancelRequestedRef" | "aiChatOpenRef" | "aiConfigRef" | "aiEmergencyStoppingRef"
    | "aiMsgFetchSeqRef"
  >;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  assistantNavigation: Pick<AssistantNavigationModel,
    | "refreshAiSessions" | "clearAiToolActivitiesForSession"
  >;
}

export function useSendPrompt({
  environment: { uiLangRef },
  lockState: { isLockedRef },
  preferences: { ttsConfigRef },
  assistant: {
    setAiMessages, setAiIsStreaming, setAiError, setAiUnreadCompletedCount, setAiBackgroundNotice,
    aiIsStreamingRef, aiSendSeqRef, activeAiSessionIdRef, aiCancelRequestedRef, aiChatOpenRef,
    aiConfigRef, aiEmergencyStoppingRef, aiMsgFetchSeqRef,
  },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  assistantNavigation: { refreshAiSessions, clearAiToolActivitiesForSession },
}: Inputs) {
  const handleAiSend = useCallback(
    async (rawPrompt: string) => {
      const trimmed = rawPrompt.trim();
      if (!trimmed || aiIsStreamingRef.current || aiEmergencyStoppingRef.current) return;
      const turnSeq = ++aiSendSeqRef.current;
      aiIsStreamingRef.current = true;
      const targetSid = activeAiSessionIdRef.current || "default";
      const activeCfg = aiConfigRef.current;
      const tempUserId = `tmp-ai-user-${Date.now()}`;
      const optimisticUser: AiStoredMessageDto = {
        id: tempUserId,
        session_id: targetSid,
        role: "user",
        content: trimmed,
        model: activeCfg?.model || "",
        backend: activeCfg?.backend || "zeroclaw",
        ts: Date.now(),
      };
      aiCancelRequestedRef.current = false;
      aiMsgFetchSeqRef.current += 1;
      clearAiToolActivitiesForSession(targetSid);
      setAiError(null);
      aiStreamStore.setStreamingText("");
      setAiIsStreaming(true);
      setAiMessages((prev) => [...prev, optimisticUser]);
      try {
        const reply = await bridge.aiChatSend(trimmed, targetSid);
        if (aiSendSeqRef.current !== turnSeq) return;
        const msgReqSeq = ++aiMsgFetchSeqRef.current;
        try {
          const synced = await bridge.aiListMessages(targetSid, 100);
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages(synced);
          }
        } catch {
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages((prev) => [...prev, reply]);
          }
        }
        if (aiSendSeqRef.current !== turnSeq) return;
        void refreshAiSessions().catch(() => undefined);
        aiStreamStore.setStreamingText("");
        if (ttsConfigRef.current?.ai_auto_read_replies && !isLockedRef.current) {
          const spoken = sanitizeTextForSpeech(reply.content || "", 2400, uiLangRef.current);
          if (spoken) {
            ttsPlayer.enqueue({
              text: spoken,
              label: "Teza AI",
              sourceKey: `ai-msg:${reply.id}`,
              priority: "high",
            });
          }
        }
        const isAiHidden =
          !aiChatOpenRef.current || hasActiveWebAppRef.current || webAppHubOpenRef.current;
        if (isAiHidden) {
          const singleLine = (reply.content || "").replace(/\s+/g, " ").trim();
          const preview =
            singleLine.length > 96 ? `${singleLine.slice(0, 93)}...` : singleLine;
          setAiUnreadCompletedCount((c) => c + 1);
          setAiBackgroundNotice({
            tone: "done",
            preview,
            sessionId: targetSid,
          });
        }
      } catch (err) {
        if (aiSendSeqRef.current !== turnSeq) return;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (activeAiSessionIdRef.current === targetSid && !aiCancelRequestedRef.current) {
          setAiError(errMsg);
        }
        const isAiHidden =
          !aiChatOpenRef.current || hasActiveWebAppRef.current || webAppHubOpenRef.current;
        if (isAiHidden && !aiCancelRequestedRef.current) {
          const cleanErrPreview = stripAntigravityAuthMarker(errMsg) || errMsg;
          setAiUnreadCompletedCount((c) => c + 1);
          setAiBackgroundNotice({
            tone: "error",
            preview:
              cleanErrPreview.length > 100
                ? `${cleanErrPreview.slice(0, 97)}...`
                : cleanErrPreview,
            sessionId: targetSid,
          });
        }
        aiStreamStore.setStreamingText("");
        const msgReqSeq = ++aiMsgFetchSeqRef.current;
        try {
          const synced = await bridge.aiListMessages(targetSid, 100);
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages(synced);
          }
        } catch {
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages((prev) => prev.filter((m) => m.id !== tempUserId));
          }
        }
        if (aiSendSeqRef.current !== turnSeq) return;
        void refreshAiSessions().catch(() => undefined);
      } finally {
        if (aiSendSeqRef.current === turnSeq) {
          aiCancelRequestedRef.current = false;
          aiIsStreamingRef.current = false;
          setAiIsStreaming(false);
        }
      }
    },
    [refreshAiSessions, clearAiToolActivitiesForSession],
  );

  return {
    handleAiSend,
  };
}

export type SendPromptModel = ReturnType<typeof useSendPrompt>;
