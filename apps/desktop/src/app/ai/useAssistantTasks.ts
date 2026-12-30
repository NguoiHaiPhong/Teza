import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { AiCommandResultDto } from "../../utils/automationHelpers";
import { stripAntigravityAuthMarker } from "../../utils/antigravity";
import { aiStreamStore } from "../../stores/aiStreamStore";
import { normalizeShareFileLimits, removeUploadProgress } from "../../utils/uploadLimits";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { TransfersModel } from "../media/useTransfers";
import type { AssistantModel } from "./useAssistant";
import type { AlertsModel } from "../notifications/useAlerts";
import type { AssistantNavigationModel } from "./useAssistantNavigation";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  transfers: Pick<TransfersModel,
    | "setShareFileLimits" | "setActiveUploads" | "cancelledUploadIdsRef"
  >;
  assistant: Pick<AssistantModel,
    | "setAiIsStreaming" | "setAiError" | "setPendingAiApprovals" | "setAiEmergencyStopping"
    | "aiIsStreamingRef" | "aiSendSeqRef" | "activeAiSessionIdRef" | "aiCancelRequestedRef"
    | "aiEmergencyStoppingRef"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  assistantNavigation: Pick<AssistantNavigationModel, "refreshAiSessions">;
}

export function useAssistantTasks({
  environment: { tRef },
  feedback: { showError },
  transfers: { setShareFileLimits, setActiveUploads, cancelledUploadIdsRef },
  assistant: {
    setAiIsStreaming, setAiError, setPendingAiApprovals, setAiEmergencyStopping, aiIsStreamingRef,
    aiSendSeqRef, activeAiSessionIdRef, aiCancelRequestedRef, aiEmergencyStoppingRef,
  },
  alerts: { showSocialNotice },
  assistantNavigation: { refreshAiSessions },
}: Inputs) {
  const handleAiEmergencyStop = useCallback(async () => {
    if (aiEmergencyStoppingRef.current) return;
    aiEmergencyStoppingRef.current = true;
    setAiEmergencyStopping(true);
    aiCancelRequestedRef.current = true;
    aiSendSeqRef.current += 1;
    aiIsStreamingRef.current = false;
    setAiIsStreaming(false);
    try {
      const res = await bridge.aiEmergencyStop();
      setPendingAiApprovals([]);
      aiStreamStore.clearAllToolActivities();
      aiStreamStore.setStreamingText("");
      aiIsStreamingRef.current = false;
      setAiIsStreaming(false);
      setAiError(null);
      showSocialNotice(
        tRef.current("aiEstopDoneToast", {
          approvals: res?.cancelled_approvals ?? 0,
          processes: res?.killed_processes ?? 0,
        }),
        "warn",
      );
    } catch (err) {
      showError(err);
    } finally {
      aiEmergencyStoppingRef.current = false;
      setAiEmergencyStopping(false);
    }
  }, [showError, showSocialNotice]);

  const handleAiRunZeroClawCommand = useCallback(
    async (command: "memory" | "memory_clear" | "skills" | "status"): Promise<AiCommandResultDto> => {
      const targetSid = activeAiSessionIdRef.current || "default";
      const result = await bridge.aiRunZeroClawCommand(command, targetSid);
      if (command === "memory_clear") {
        void refreshAiSessions().catch(() => undefined);
      }
      return result;
    },
    [refreshAiSessions],
  );

  const handleSummarizeUnread = useCallback(async (threadId: string) => {
    if (!threadId) return;
    aiStreamStore.setSummary(threadId, {
      loading: true,
      streamingText: "",
      result: null,
      error: null,
    });
    try {
      const summary = await bridge.aiSummarizeUnread(threadId);
      aiStreamStore.setSummary(threadId, {
        loading: false,
        streamingText: "",
        result: summary,
        error: null,
      });
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      const cleanErr = stripAntigravityAuthMarker(rawErr) || rawErr;
      aiStreamStore.setSummary(threadId, {
        loading: false,
        streamingText: "",
        result: null,
        error: cleanErr,
      });
    }
  }, []);

  const handleDismissSummary = useCallback((threadId: string) => {
    aiStreamStore.deleteSummary(threadId);
  }, []);

  const refreshShareFileLimits = useCallback(() => {
    void bridge
      .getAttachmentLimits()
      .then((limits) => setShareFileLimits(normalizeShareFileLimits(limits)))
      .catch(() => undefined);
  }, []);

  const handleCancelUpload = useCallback((uploadId: string) => {
    if (!uploadId) return;
    cancelledUploadIdsRef.current.add(uploadId);
    setActiveUploads((prev) => removeUploadProgress(prev, uploadId));
    void bridge.cancelAttachmentUpload(uploadId).catch(() => undefined);
  }, []);

  return {
    handleAiEmergencyStop, handleAiRunZeroClawCommand, handleSummarizeUnread, handleDismissSummary,
    refreshShareFileLimits, handleCancelUpload,
  };
}

export type AssistantTasksModel = ReturnType<typeof useAssistantTasks>;
