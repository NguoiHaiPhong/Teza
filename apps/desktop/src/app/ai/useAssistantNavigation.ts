import { useAiProviders } from "../../features/ai";
import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import type { AiSessionDto } from "../../utils/automationHelpers";
import { aiStreamStore } from "../../stores/aiStreamStore";
import { markAiAutoProbeCompleted } from "../session/preferences";
import type { RepliesModel } from "../conversation/useReplies";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "./useAssistant";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";

interface Inputs {
  replies: Pick<RepliesModel, "setActiveThreadRootId">;
  details: Pick<DetailsModel, "setDrawerOpen">;
  people: Pick<PeopleModel, "setContactsOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  assistant: Pick<AssistantModel,
    | "setAiConfig" | "setAiChatOpen" | "setShowTezaAiCard" | "setAiSessions"
    | "setActiveAiSessionId" | "setAiUnreadCompletedCount" | "aiBackgroundNotice"
    | "setAiBackgroundNotice" | "activeAiSessionIdRef" | "aiSessionsRef" | "aiConfigRef"
    | "aiAutoProbeDoneRef" | "aiSessionsReqSeqRef"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
}

export function useAssistantNavigation({
  replies: { setActiveThreadRootId },
  details: { setDrawerOpen },
  people: { setContactsOpen },
  layoutState: { setMobilePane },
  assistant: {
    setAiConfig, setAiChatOpen, setShowTezaAiCard, setAiSessions, setActiveAiSessionId,
    setAiUnreadCompletedCount, aiBackgroundNotice, setAiBackgroundNotice, activeAiSessionIdRef,
    aiSessionsRef, aiConfigRef, aiAutoProbeDoneRef, aiSessionsReqSeqRef,
  },
  responsiveLayout: { leaveWebApps },
}: Inputs) {
  const handleToggleShowTezaAiCard = useCallback((show: boolean) => {
    setShowTezaAiCard(show);
    try {
      localStorage.setItem("teza.showAiCard", show ? "1" : "0");
    } catch {
    }
  }, []);

  const selectActiveAiSessionId = useCallback((sessionId: string) => {
    const nextId = (sessionId || "").trim() || "default";
    activeAiSessionIdRef.current = nextId;
    setActiveAiSessionId(nextId);
    try {
      localStorage.setItem("teza.aiActiveSessionId", nextId);
    } catch {
    }
  }, []);

  const handleOpenAiChat = useCallback(
    (targetSessionId?: string | unknown) => {
      const sid = typeof targetSessionId === "string" ? targetSessionId.trim() : "";
      if (sid && sid !== activeAiSessionIdRef.current) {
        selectActiveAiSessionId(sid);
      }
      leaveWebApps();
      setContactsOpen(false);
      setActiveThreadRootId(null);
      setDrawerOpen(false);
      setAiChatOpen(true);
      setAiUnreadCompletedCount(0);
      setAiBackgroundNotice(null);
      setMobilePane("chat");
    },
    [leaveWebApps, selectActiveAiSessionId],
  );

  const handleOpenContacts = useCallback(() => {
    leaveWebApps();
    setAiChatOpen(false);
    setActiveThreadRootId(null);
    setDrawerOpen(false);
    setContactsOpen(true);
    setMobilePane("chat");
  }, [leaveWebApps]);

  useEffect(() => {
    if (!aiBackgroundNotice) return;
    const timer = window.setTimeout(() => {
      setAiBackgroundNotice(null);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [aiBackgroundNotice]);

  const {
    handleAiQuickSwitchConfig, handleProbeAntigravity, handleInstallAntigravity,
    handleAntigravityLogin, handleSubscribeAntigravityProgress, handleAiListModels,
    handleAiInstallZeroClaw, handleSubscribeZeroClawProgress,
  } = useAiProviders({
    aiAutoProbeDoneRef, aiConfigRef, setAiConfig, markCompleted: markAiAutoProbeCompleted,
  });

  const refreshAiSessions = useCallback(async (): Promise<AiSessionDto[]> => {
    const seq = ++aiSessionsReqSeqRef.current;
    const list = await bridge.aiListSessions(100);
    if (seq === aiSessionsReqSeqRef.current) {
      aiSessionsRef.current = list;
      setAiSessions(list);
    }
    return list;
  }, []);

  const clearAiToolActivitiesForSession = useCallback((sessionId: string) => {
    const sid = (sessionId || "").trim() || "default";
    aiStreamStore.clearToolActivities(sid);
  }, []);

  return {
    handleToggleShowTezaAiCard, selectActiveAiSessionId, handleOpenAiChat, handleOpenContacts,
    handleAiInstallZeroClaw, handleAiListModels, handleAiQuickSwitchConfig, handleAntigravityLogin,
    handleInstallAntigravity, handleProbeAntigravity, handleSubscribeAntigravityProgress,
    handleSubscribeZeroClawProgress, refreshAiSessions, clearAiToolActivitiesForSession,
  };
}

export type AssistantNavigationModel = ReturnType<typeof useAssistantNavigation>;
