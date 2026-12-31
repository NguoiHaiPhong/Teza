import { useMessageJump } from "../../features/conversation";
import { useCallback } from "react";
import { type QuoteJumpHint } from "../../utils/quoteJump.ts";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewportModel } from "./useViewport";
import type { PreferencesModel } from "../settings/usePreferences";
import type { PreferenceSyncModel } from "../settings/usePreferenceSync";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ScrollControlsModel } from "./useScrollControls";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory" | "selectedIdRef"
    | "messagesRef" | "serverClockOffsetMsRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "stickToBottomRef" | "lastProgrammaticScrollAtRef"
    | "cancelOlderHistoryRef"
  >;
  preferences: Pick<PreferencesModel, "recalledDisplayModeRef">;
  preferenceSync: PreferenceSyncModel;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  scrollControls: Pick<ScrollControlsModel, "scrollVirtualToMsgId">;
}

export function useMessageNavigation({
  environment: { tRef },
  feedback: { showError },
  inbox: {
    setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef, messagesRef,
    serverClockOffsetMsRef,
  },
  outbox: { outboxByThreadRef },
  viewport: {
    setShowScrollDown, stickToBottomRef, lastProgrammaticScrollAtRef, cancelOlderHistoryRef,
  },
  preferences: { recalledDisplayModeRef },
  preferenceSync: { handleRecalledDisplayModeChange },
  alerts: { showSocialNotice },
  scrollControls: { scrollVirtualToMsgId },
}: Inputs) {
  const { jumpToMsg, deferJump, cancelJump, cancelSearchJump, highlightedId } = useMessageJump({
    selectedIdRef, messagesRef, outboxByThreadRef, serverClockOffsetMsRef,
    stickToBottomRef, lastProgrammaticScrollAtRef, cancelOlderHistoryRef,
    recalledDisplayModeRef, tRef,
    scrollVirtualToMsgId, handleRecalledDisplayModeChange, showSocialNotice, showError,
    setMessages, setHasMoreHistory, setHasNewerHistory, setShowScrollDown,
  });

  const handleJumpToMsgVoid = useCallback(
    (msgId: string, hint?: QuoteJumpHint) => {
      void jumpToMsg(msgId, false, hint);
    },
    [jumpToMsg],
  );

  return {
    cancelJump, cancelSearchJump, deferJump, highlightedId, jumpToMsg, handleJumpToMsgVoid,
  };
}

export type MessageNavigationModel = ReturnType<typeof useMessageNavigation>;
