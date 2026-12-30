import { useCallback } from "react";
import { type QuoteJumpHint } from "../../utils/quoteJump.ts";
import { bridge } from "../../bridge";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AssistantEventsModel } from "../ai/useAssistantEvents";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { MessageNavigationModel } from "../conversation/useMessageNavigation";

interface Inputs {
  inbox: Pick<InboxModel, "selectedIdRef">;
  replies: Pick<RepliesModel, "setActiveThreadRootId" | "activeThreadRootIdRef">;
  people: Pick<PeopleModel, "setContactsOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  viewport: Pick<ViewportModel, "pendingJumpRef">;
  assistant: Pick<AssistantModel, "setAiChatOpen" | "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel,
    | "setActiveWebAppId" | "setWebAppHubOpen" | "hasActiveWebAppRef" | "webAppHubOpenRef"
  >;
  miniSessions: Pick<MiniSessionsModel, "setMiniAppFullMode">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  assistantEvents: AssistantEventsModel;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  messageNavigation: Pick<MessageNavigationModel, "deferJump" | "jumpToMsg">;
}

export function useVideoPip({
  inbox: { selectedIdRef },
  replies: { setActiveThreadRootId, activeThreadRootIdRef },
  people: { setContactsOpen },
  layoutState: { setMobilePane },
  viewport: { pendingJumpRef },
  assistant: { setAiChatOpen, aiChatOpenRef },
  webWindows: { setActiveWebAppId, setWebAppHubOpen, hasActiveWebAppRef, webAppHubOpenRef },
  miniSessions: { setMiniAppFullMode },
  responsiveLayout: { leaveWebApps },
  assistantEvents: { handleJumpToPipMessageRef },
  openThread: { selectAndRevealThread },
  messageNavigation: { deferJump, jumpToMsg },
}: Inputs) {
  const jumpToActiveThreadMsg = useCallback(
    (msgId: string, hint?: QuoteJumpHint) => {
      if (!msgId && !hint?.cliMsgId && !hint?.attachmentUrl && !hint?.thumbUrl && !hint?.textHint) {
        return;
      }
      const hadBlockingPane = Boolean(
        activeThreadRootIdRef.current !== null ||
          aiChatOpenRef.current ||
          webAppHubOpenRef.current ||
          hasActiveWebAppRef.current,
      );
      setActiveThreadRootId(null);
      setAiChatOpen(false);
      setActiveWebAppId(null);
      setWebAppHubOpen(false);
      setMiniAppFullMode(false);
      if (hasActiveWebAppRef.current || webAppHubOpenRef.current) {
        void bridge.webappHideAll();
      }
      setMobilePane("chat");
      if (hadBlockingPane) {
        deferJump(msgId, 60, hint);
      } else {
        void jumpToMsg(msgId, false, hint);
      }
    },
    [jumpToMsg, deferJump],
  );

  const handleJumpToPipMessage = useCallback(
    (threadId: string, msgId: string, hint?: QuoteJumpHint) => {
      if (!threadId || (!msgId && !hint?.attachmentUrl && !hint?.thumbUrl && !hint?.textHint)) {
        return;
      }
      if (selectedIdRef.current !== threadId) {
        leaveWebApps();
        setAiChatOpen(false);
        setActiveThreadRootId(null);
        setContactsOpen(false);
        setMobilePane("chat");
        pendingJumpRef.current = {
          threadId,
          msgId,
          ts: hint?.targetTs ?? undefined,
          hint,
        };
        selectAndRevealThread(threadId, { forceScroll: true });
      } else {
        setContactsOpen(false);
        jumpToActiveThreadMsg(msgId, hint);
      }
    },
    [jumpToActiveThreadMsg, leaveWebApps, selectAndRevealThread],
  );

  handleJumpToPipMessageRef.current = handleJumpToPipMessage;

  return {
    jumpToActiveThreadMsg, handleJumpToPipMessage,
  };
}

export type VideoPipModel = ReturnType<typeof useVideoPip>;
