import { useCallback } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";

interface Inputs {
  popoutThreadId: string | null;
  environment: Pick<EnvironmentModel, "popoutAlwaysOnTop" | "setPopoutAlwaysOnTop">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "activeThread">;
}

export function usePopout({
  popoutThreadId,
  environment: { popoutAlwaysOnTop, setPopoutAlwaysOnTop },
  feedback: { showError },
  inbox: { activeThread },
}: Inputs) {
  const handleOpenChatPopout = useCallback(
    (target: { id: string; title?: string }) => {
      if (!target.id) return;
      void bridge.openChatPopoutWindow(target.id, target.title).catch(showError);
    },
    [showError],
  );

  const handleTogglePopoutAlwaysOnTop = useCallback(() => {
    if (!isTauri()) return;
    const next = !popoutAlwaysOnTop;
    void getCurrentWindow()
      .setAlwaysOnTop(next)
      .then(() => setPopoutAlwaysOnTop(next))
      .catch(showError);
  }, [popoutAlwaysOnTop, showError]);

  const handleFocusPopoutInMain = useCallback(() => {
    const tid = activeThread?.id || popoutThreadId;
    if (!tid) return;
    void bridge.focusMainWindowThread(tid).catch(showError);
  }, [activeThread?.id, popoutThreadId, showError]);

  return {
    handleOpenChatPopout, handleTogglePopoutAlwaysOnTop, handleFocusPopoutInMain,
  };
}

export type PopoutModel = ReturnType<typeof usePopout>;
