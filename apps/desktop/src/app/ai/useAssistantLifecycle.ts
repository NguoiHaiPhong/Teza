import { useEffect } from "react";
import { bridge } from "../../bridge";
import {
  isTerminalUploadStage, removeUploadProgress, upsertUploadProgress,
} from "../../utils/uploadLimits";
import { hasCompletedAiAutoProbe, markAiAutoProbeCompleted } from "../session/preferences";
import type { AccountModel } from "../session/useAccount";
import type { TransfersModel } from "../media/useTransfers";
import type { AssistantModel } from "./useAssistant";
import type { RelayStateModel } from "../session/useRelayState";
import type { CallStateModel } from "../calls/useCallState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { DevicesModel } from "../calls/useDevices";
import type { ScheduledItemsModel } from "../schedule/useScheduledItems";
import type { AssistantNavigationModel } from "./useAssistantNavigation";
import type { UploadControlsModel } from "../media/useUploadControls";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  transfers: Pick<TransfersModel, "setActiveUploads" | "cancelledUploadIdsRef">;
  assistant: Pick<AssistantModel,
    | "aiConfig" | "setAiConfig" | "aiChatOpen" | "setAiMessages" | "setAiSessions"
    | "aiIsStreamingRef" | "activeAiSessionIdRef" | "aiSessionsRef" | "aiConfigRef"
    | "aiAutoProbeDoneRef" | "aiMsgFetchSeqRef" | "aiSessionsReqSeqRef"
  >;
  relayState: Pick<RelayStateModel, "relayCfg" | "relayCfgLoaded">;
  callState: Pick<CallStateModel, "setCallState">;
  languageTools: Pick<LanguageToolsModel, "setTranslateCfg">;
  devices: Pick<DevicesModel, "refreshCallDevices">;
  scheduledItems: Pick<ScheduledItemsModel, "refreshSchedules">;
  assistantNavigation: Pick<AssistantNavigationModel, "selectActiveAiSessionId">;
  uploadControls: Pick<UploadControlsModel, "refreshShareFileLimits">;
}

export function useAssistantLifecycle({
  account: { authed },
  transfers: { setActiveUploads, cancelledUploadIdsRef },
  assistant: {
    aiConfig, setAiConfig, aiChatOpen, setAiMessages, setAiSessions, aiIsStreamingRef,
    activeAiSessionIdRef, aiSessionsRef, aiConfigRef, aiAutoProbeDoneRef, aiMsgFetchSeqRef,
    aiSessionsReqSeqRef,
  },
  relayState: { relayCfg, relayCfgLoaded },
  callState: { setCallState },
  languageTools: { setTranslateCfg },
  devices: { refreshCallDevices },
  scheduledItems: { refreshSchedules },
  assistantNavigation: { selectActiveAiSessionId },
  uploadControls: { refreshShareFileLimits },
}: Inputs) {
  useEffect(() => {
    if (!authed) {
      setActiveUploads([]);
      return;
    }
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void bridge
      .onUploadProgress((payload) => {
        if (cancelled) return;
        if (isTerminalUploadStage(payload.stage)) {
          cancelledUploadIdsRef.current.delete(payload.upload_id);
          setActiveUploads((prev) => removeUploadProgress(prev, payload.upload_id));
          return;
        }
        if (cancelledUploadIdsRef.current.has(payload.upload_id)) return;
        setActiveUploads((prev) => upsertUploadProgress(prev, payload));
      })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    refreshShareFileLimits();
    void bridge
      .getTranslateConfig()
      .then(setTranslateCfg)
      .catch(() => undefined);
    void bridge
      .aiGetConfig()
      .then(setAiConfig)
      .catch(() => undefined);
    void refreshSchedules();
    void bridge
      .callGetState()
      .then(setCallState)
      .catch(() => undefined);
    refreshCallDevices();
  }, [authed, refreshCallDevices, refreshSchedules, refreshShareFileLimits]);

  useEffect(() => {
    if (!authed || !relayCfgLoaded || !aiConfig || aiAutoProbeDoneRef.current) return;
    if (hasCompletedAiAutoProbe()) {
      aiAutoProbeDoneRef.current = true;
      return;
    }
    if (aiConfig.enabled || aiConfig.has_api_key) {
      aiAutoProbeDoneRef.current = true;
      markAiAutoProbeCompleted();
      return;
    }
    if (relayCfg?.enabled) return;
    aiAutoProbeDoneRef.current = true;
    markAiAutoProbeCompleted();
    let cancelled = false;
    void bridge
      .aiProbeCli()
      .then(async (probe) => {
        if (cancelled || !probe.available) return;
        const latest = aiConfigRef.current;
        if (latest?.enabled || latest?.has_api_key) return;
        const updated = await bridge.aiUpdateConfig({
          enabled: true,
          backend: "zeroclaw",
        });
        if (!cancelled) {
          aiConfigRef.current = updated;
          setAiConfig(updated);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authed, relayCfgLoaded, aiConfig, relayCfg?.enabled]);

  useEffect(() => {
    if (!authed || !aiChatOpen) return;
    let cancelled = false;
    void bridge
      .aiGetConfig()
      .then((cfg) => {
        if (!cancelled) {
          aiConfigRef.current = cfg;
          setAiConfig(cfg);
        }
      })
      .catch(() => undefined);

    const requestedSid = activeAiSessionIdRef.current || "default";
    const sessionsReqSeq = ++aiSessionsReqSeqRef.current;
    void (async () => {
      let targetSid = requestedSid;
      try {
        const sessions = await bridge.aiListSessions(100);
        if (cancelled || sessionsReqSeq !== aiSessionsReqSeqRef.current) return;
        aiSessionsRef.current = sessions;
        setAiSessions(sessions);
        const exists = sessions.some((s) => s.id === targetSid);
        if (!exists && sessions.length > 0 && targetSid !== "default") {
          targetSid = sessions[0].id || "default";
          selectActiveAiSessionId(targetSid);
        }
      } catch {
      }
      if (cancelled || sessionsReqSeq !== aiSessionsReqSeqRef.current) return;
      const msgReqSeq = ++aiMsgFetchSeqRef.current;
      try {
        const list = await bridge.aiListMessages(targetSid, 100);
        if (
          !cancelled &&
          msgReqSeq === aiMsgFetchSeqRef.current &&
          activeAiSessionIdRef.current === targetSid
        ) {
          setAiMessages((prev) => {
            if (!aiIsStreamingRef.current) return list;
            const optimistic = prev.filter(
              (m) =>
                m.id.startsWith("tmp-ai-user-") &&
                m.session_id === targetSid &&
                !list.some(
                  (saved) => saved.role === "user" && saved.content.trim() === m.content.trim(),
                ),
            );
            return optimistic.length > 0 ? [...list, ...optimistic] : list;
          });
        }
      } catch {
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authed, aiChatOpen, selectActiveAiSessionId]);
}
