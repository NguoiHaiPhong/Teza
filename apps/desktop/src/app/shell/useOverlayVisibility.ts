import { useEffect } from "react";
import { bridge } from "../../bridge";
import type { EnvironmentModel } from "./useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { ResponsiveLayoutModel } from "./useResponsiveLayout";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { WebAppSelectionModel } from "../webapps/useWebAppSelection";
import type { GuideActionsModel } from "../guide/useGuideActions";

interface Inputs {
  parallelOpen: boolean;
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "isLocked">;
  inbox: Pick<InboxModel, "selectedId" | "threadsRef">;
  viewport: Pick<ViewportModel, "pendingMarkReadRef">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  webWindows: Pick<WebWindowsModel, "webAppHubOpen">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "chatPaneVisible">;
  directorySync: Pick<DirectorySyncModel, "canReadHere">;
  readReceipts: Pick<ReadReceiptsModel, "tryAutoMarkReadActiveThread">;
  webAppSelection: Pick<WebAppSelectionModel, "activeWebApp" | "miniAppFullVisible">;
  guideActions: Pick<GuideActionsModel, "prevChatObscuredRef">;
}

export function useOverlayVisibility({
  parallelOpen,
  environment: { isPopoutMode },
  account: { authed },
  lockState: { isLocked },
  inbox: { selectedId, threadsRef },
  viewport: { pendingMarkReadRef },
  assistant: { aiChatOpen },
  webWindows: { webAppHubOpen },
  responsiveLayout: { chatPaneVisible },
  directorySync: { canReadHere },
  readReceipts: { tryAutoMarkReadActiveThread },
  webAppSelection: { activeWebApp, miniAppFullVisible },
  guideActions: { prevChatObscuredRef },
}: Inputs) {
  useEffect(() => {
    const obscured = Boolean(
      parallelOpen || isLocked ||
        activeWebApp ||
        webAppHubOpen ||
        miniAppFullVisible ||
        aiChatOpen ||
        !chatPaneVisible,
    );
    const wasObscured = prevChatObscuredRef.current;
    prevChatObscuredRef.current = obscured;

    if (!authed || !selectedId || obscured) {
      if (!isPopoutMode) void bridge.setActiveThread(null);
      return;
    }

    if (!wasObscured) return;

    const activeThreadUnread =
      threadsRef.current.find((t) => t.id === selectedId)?.unread_count ?? 0;
    if (pendingMarkReadRef.current !== selectedId && activeThreadUnread === 0) {
      if (!isPopoutMode && canReadHere()) void bridge.setActiveThread(selectedId);
      return;
    }

    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        tryAutoMarkReadActiveThread();
      });
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [
    authed,
    selectedId,
    parallelOpen,
    isLocked,
    activeWebApp,
    webAppHubOpen,
    miniAppFullVisible,
    aiChatOpen,
    chatPaneVisible,
    tryAutoMarkReadActiveThread,
  ]);
}
