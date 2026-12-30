import { useRef, useState } from "react";
import type { AiSessionDto } from "../../utils/automationHelpers";
import type { AiConfigDto, AiStoredMessageDto, AiToolApprovalRequest } from "../../types";

export function useAssistant() {
  const [aiConfig, setAiConfig] = useState<AiConfigDto | null>(null);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [showTezaAiCard, setShowTezaAiCard] = useState<boolean>(
    () => localStorage.getItem("teza.showAiCard") !== "0",
  );
  const [aiMessages, setAiMessages] = useState<AiStoredMessageDto[]>([]);
  const [aiSessions, setAiSessions] = useState<AiSessionDto[]>([]);
  const [activeAiSessionId, setActiveAiSessionId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem("teza.aiActiveSessionId");
      return saved && saved.trim() ? saved.trim() : "default";
    } catch {
      return "default";
    }
  });
  const [aiIsStreaming, setAiIsStreaming] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [pendingAiApprovals, setPendingAiApprovals] = useState<AiToolApprovalRequest[]>([]);
  const [aiEmergencyStopping, setAiEmergencyStopping] = useState(false);
  const [aiDraftBySession, setAiDraftBySession] = useState<Record<string, string>>({});
  const [aiUnreadCompletedCount, setAiUnreadCompletedCount] = useState(0);
  const [aiBackgroundNotice, setAiBackgroundNotice] = useState<{
    tone: "done" | "error";
    preview: string;
    sessionId?: string;
  } | null>(null);
  const [quickApprovalBusyId, setQuickApprovalBusyId] = useState<string | null>(null);
  const [quickApprovalNow, setQuickApprovalNow] = useState<number>(() => Date.now());

  const aiIsStreamingRef = useRef(false);
  const aiSendSeqRef = useRef(0);
  const activeAiSessionIdRef = useRef(activeAiSessionId);
  activeAiSessionIdRef.current = activeAiSessionId;
  const aiSessionsRef = useRef<AiSessionDto[]>(aiSessions);
  aiSessionsRef.current = aiSessions;
  const aiCancelRequestedRef = useRef(false);

  const aiChatOpenRef = useRef(aiChatOpen);

  const aiConfigRef = useRef<AiConfigDto | null>(aiConfig);
  const aiEmergencyStoppingRef = useRef(false);

  const aiAutoProbeDoneRef = useRef(false);
  const aiMsgFetchSeqRef = useRef(0);
  const aiSessionsReqSeqRef = useRef(0);

  aiChatOpenRef.current = aiChatOpen;

  aiConfigRef.current = aiConfig;

  return {
    aiConfig, setAiConfig, aiChatOpen, setAiChatOpen, setShowTezaAiCard, showTezaAiCard, aiMessages,
    setAiMessages, aiSessions, setAiSessions, activeAiSessionId, setActiveAiSessionId, aiIsStreaming,
    setAiIsStreaming, aiError, setAiError, pendingAiApprovals, setPendingAiApprovals,
    aiEmergencyStopping, setAiEmergencyStopping, aiDraftBySession, setAiDraftBySession,
    aiUnreadCompletedCount, setAiUnreadCompletedCount, aiBackgroundNotice, setAiBackgroundNotice,
    quickApprovalBusyId, setQuickApprovalBusyId, quickApprovalNow, setQuickApprovalNow,
    aiIsStreamingRef, aiSendSeqRef, activeAiSessionIdRef, aiSessionsRef, aiCancelRequestedRef,
    aiChatOpenRef, aiConfigRef, aiEmergencyStoppingRef, aiAutoProbeDoneRef, aiMsgFetchSeqRef,
    aiSessionsReqSeqRef,
  };
}

export type AssistantModel = ReturnType<typeof useAssistant>;
