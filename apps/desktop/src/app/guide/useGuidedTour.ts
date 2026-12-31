import { useCallback, useEffect, useMemo } from "react";
import type { ActiveGuidedTour } from "../../components/GuidedTourOverlay";
import {
  getTourSceneById, markGuidedTourSeen, markTourSceneCompleted, tourSceneRequiresChatPane,
  tourStepRequiresChatPane, type FeatureGuideItem, type TourSceneId, type TourStage,
} from "../../utils/guidedTour";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { TourStateModel } from "./useTourState";
import type { AssistantModel } from "../ai/useAssistant";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { OpenThreadModel } from "../conversation/useOpenThread";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang">;
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads" | "selectedIdRef">;
  sidebarState: Pick<SidebarStateModel, "visibleThreadsRef">;
  people: Pick<PeopleModel, "setContactsOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  tourState: Pick<TourStateModel,
    | "setFeatureGuideOpen" | "activeTour" | "setActiveTour" | "setCompletedTourScenes"
  >;
  assistant: Pick<AssistantModel, "setAiChatOpen">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps" | "layout">;
  openThread: Pick<OpenThreadModel, "openThreadById">;
}

export function useGuidedTour({
  environment: { lang },
  account: { authed },
  lockState: { effectiveLocked },
  inbox: { threads, selectedIdRef },
  sidebarState: { visibleThreadsRef },
  people: { setContactsOpen },
  layoutState: { setMobilePane },
  tourState: { setFeatureGuideOpen, activeTour, setActiveTour, setCompletedTourScenes },
  assistant: { setAiChatOpen },
  responsiveLayout: { leaveWebApps, layout },
  openThread: { openThreadById },
}: Inputs) {
  const ensureTourVisible = useCallback(
    (needsChatPane: boolean, anchor?: string) => {
      if (needsChatPane) {
        leaveWebApps();
        setContactsOpen(false);
        setAiChatOpen(false);
        if (!selectedIdRef.current) {
          const fallbackThread = visibleThreadsRef.current[0] ?? threads[0];
          if (fallbackThread) {
            openThreadById(fallbackThread.id);
          }
        }
        if (layout.mode === "single") setMobilePane("chat");
      } else if (anchor === "sidebar-tools" && layout.mode === "single") {
        setMobilePane("list");
      }
    },
    [layout.mode, leaveWebApps, openThreadById, threads],
  );

  const activeTourStage: TourStage = useMemo(() => {
    if (!activeTour || !authed || effectiveLocked) return "none";
    if (activeTour.mode === "scene") {
      const scene = getTourSceneById(activeTour.sceneId);
      return scene.stage ?? "none";
    }
    return activeTour.stage ?? "none";
  }, [activeTour, authed, effectiveLocked]);

  const activeTourNeedsChatPane = useMemo(() => {
    if (!activeTour || !authed || effectiveLocked) return false;
    if (activeTour.mode === "scene") {
      return tourSceneRequiresChatPane(getTourSceneById(activeTour.sceneId));
    }
    return tourStepRequiresChatPane(activeTour.anchor, activeTour.stage);
  }, [activeTour, authed, effectiveLocked]);

  const activeTourSingleAnchor =
    activeTour && authed && !effectiveLocked && activeTour.mode === "single"
      ? activeTour.anchor
      : undefined;

  const tourNavDrawerOpen = activeTourStage === "nav-drawer";
  const composerTourShowcase: "actions" | "gif" | "screenshot" | "attach" | null =
    activeTourStage === "composer-actions"
      ? "actions"
      : activeTourStage === "composer-gif"
        ? "gif"
        : activeTourStage === "composer-screenshot"
          ? "screenshot"
          : activeTourStage === "composer-attach"
            ? "attach"
            : null;

  useEffect(() => {
    if (!activeTour || !authed || effectiveLocked) return;
    ensureTourVisible(activeTourNeedsChatPane, activeTourSingleAnchor);
  }, [
    activeTour,
    authed,
    effectiveLocked,
    activeTourNeedsChatPane,
    activeTourSingleAnchor,
    ensureTourVisible,
  ]);

  useEffect(() => {
    if (activeTourStage !== "message-context") return;
    const timer = window.setTimeout(() => {
      const container = document.querySelector<HTMLElement>('[data-tour="chat-timeline"]');
      if (!container) return;
      const tlRect = container.getBoundingClientRect();
      const visTop = Math.max(40, tlRect.top + 8);
      const visBottom = Math.min(window.innerHeight - 60, tlRect.bottom - 8);
      const candidates = Array.from(
        container.querySelectorAll<HTMLElement>('[data-tour-meme-bubble="true"]'),
      );
      let pickedPhoto: { el: HTMLElement; rect: DOMRect } | null = null;
      let pickedAny: { el: HTMLElement; rect: DOMRect } | null = null;
      for (const el of candidates) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 4 || rect.height <= 4) continue;
        const interTop = Math.max(rect.top, visTop);
        const interBottom = Math.min(rect.bottom, visBottom);
        const visH = interBottom - interTop;
        if (visH < Math.min(28, rect.height * 0.5)) continue;
        pickedAny = { el, rect };
        if (el.dataset.tourHasPhoto === "true") {
          pickedPhoto = { el, rect };
        }
      }
      const target = pickedPhoto ?? pickedAny;
      if (!target) return;
      const clampedY = Math.max(
        visTop + 12,
        Math.min(target.rect.top + Math.min(32, target.rect.height / 2), visBottom - 12),
      );
      const clientX = Math.max(
        24,
        Math.min(target.rect.left + target.rect.width / 2, window.innerWidth - 260),
      );
      const clientY = Math.max(60, Math.min(clampedY, window.innerHeight - 360));
      target.el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
        }),
      );
    }, 150);
    return () => {
      window.clearTimeout(timer);
      window.dispatchEvent(new CustomEvent("teza:close-msg-popups", { detail: "__tour_close__" }));
    };
  }, [activeTourStage, activeTour]);

  const handleCloseGuidedTour = useCallback(() => {
    setActiveTour((prev) => {
      if (prev?.mode === "scene") {
        markGuidedTourSeen();
      }
      return null;
    });
  }, []);

  const handleCompleteTourScene = useCallback((sceneId: TourSceneId) => {
    markGuidedTourSeen();
    setCompletedTourScenes(markTourSceneCompleted(sceneId));
  }, []);

  const handleChangeGuidedTour = useCallback(
    (next: ActiveGuidedTour) => {
      if (next.mode === "scene") {
        const scene = getTourSceneById(next.sceneId);
        ensureTourVisible(tourSceneRequiresChatPane(scene));
      } else {
        ensureTourVisible(tourStepRequiresChatPane(next.anchor, next.stage), next.anchor);
      }
      setActiveTour(next);
    },
    [ensureTourVisible],
  );

  const handleStartTourScene = useCallback(
    (sceneId: TourSceneId) => {
      setFeatureGuideOpen(false);
      const scene = getTourSceneById(sceneId);
      ensureTourVisible(tourSceneRequiresChatPane(scene));
      setActiveTour({ mode: "scene", sceneId });
    },
    [ensureTourVisible],
  );

  const handleSpotlightFeatureGuide = useCallback(
    (item: FeatureGuideItem) => {
      if (!item.spotlightAnchor) return;
      setFeatureGuideOpen(false);
      ensureTourVisible(
        tourStepRequiresChatPane(item.spotlightAnchor, item.spotlightStage),
        item.spotlightAnchor,
      );
      setActiveTour({
        mode: "single",
        anchor: item.spotlightAnchor,
        stage: item.spotlightStage,
        title: item.title[lang],
        desc: item.desc[lang],
        tip: item.spotlightTip?.[lang],
      });
    },
    [ensureTourVisible, lang],
  );

  return {
    tourNavDrawerOpen, composerTourShowcase, handleCloseGuidedTour, handleCompleteTourScene,
    handleChangeGuidedTour, handleStartTourScene, handleSpotlightFeatureGuide,
  };
}

export type GuidedTourModel = ReturnType<typeof useGuidedTour>;
