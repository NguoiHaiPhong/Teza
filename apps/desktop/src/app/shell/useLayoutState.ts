import { useRef, useState } from "react";
import type { EnvironmentModel } from "./useEnvironment";
import type { InboxModel } from "../conversation/useInbox";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  inbox: Pick<InboxModel, "selectedId">;
}

export function useLayoutState({
  environment: { isPopoutMode },
  inbox: { selectedId },
}: Inputs) {
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [mobilePane, setMobilePane] = useState<"list" | "chat">(() =>
    isPopoutMode || Boolean(selectedId) ? "chat" : "list",
  );

  const [dragHover, setDragHover] = useState(false);

  const [navDrawerOpen, setNavDrawerOpen] = useState(false);

  const appShellRef = useRef<HTMLDivElement | null>(null);

  const chatPaneVisibleRef = useRef<boolean>(true);
  const hasBlockingOverlayRef = useRef<boolean>(false);

  const progressiveEscStateRef = useRef({
    hasOverlay: false,
    hasMenu: false,
    hasDrawerStack: false,
    hasCompactDrawer: false,
    inChatSearch: false,
    hasThreadPanel: false,
    hasReply: false,
  });

  const [mainRtfModalOpen, setMainRtfModalOpen] = useState(false);
  const [threadRtfModalOpen, setThreadRtfModalOpen] = useState(false);
  const rtfComposerModalOpen = mainRtfModalOpen || threadRtfModalOpen;

  return {
    setWindowWidth, windowWidth, mobilePane, setMobilePane, dragHover, setDragHover, navDrawerOpen,
    setNavDrawerOpen, appShellRef, chatPaneVisibleRef, hasBlockingOverlayRef, progressiveEscStateRef,
    setMainRtfModalOpen, setThreadRtfModalOpen, rtfComposerModalOpen,
  };
}

export type LayoutStateModel = ReturnType<typeof useLayoutState>;
