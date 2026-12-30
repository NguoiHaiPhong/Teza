import { useEffect } from "react";
import { ttsPlayer } from "../../utils/ttsPlayer";
import { findNextUnreadThreadId } from "../../utils/threadState";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import { popDrawerFrame } from "../../utils/drawerStack";
import { matchesCaptureHotkeyEvent } from "../../utils/captureHotkeys";
import { FOLDERS } from "../sidebar/folders";
import type { EnvironmentModel } from "./useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { PinsModel } from "../conversation/usePins";
import type { LayoutStateModel } from "./useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { TourStateModel } from "../guide/useTourState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { RelayStateModel } from "../session/useRelayState";
import type { CallStateModel } from "../calls/useCallState";
import type { ResponsiveLayoutModel } from "./useResponsiveLayout";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authedRef">;
  foldersState: Pick<FoldersStateModel,
    | "setFolder" | "setFolderMenu" | "setCategoryDropdownOpen" | "customFoldersRef"
    | "hiddenBuiltInFoldersRef"
  >;
  lockState: Pick<LockStateModel,
    | "setIsLocked" | "setFocusPasscodeSettings" | "isLockedRef" | "passcodeEnabledRef"
  >;
  inbox: Pick<InboxModel, "setSelectedId" | "selectedIdRef" | "threadsRef" | "openThreadByIdRef">;
  sidebarState: Pick<SidebarStateModel,
    | "setQuickSearchOpen" | "setThreadMenu" | "visibleThreadsRef" | "sidebarSearchInputRef"
    | "quickSearchOpenRef"
  >;
  replies: Pick<RepliesModel, "setReplyTo" | "setActiveThreadRootId" | "activeThreadRootIdRef">;
  details: Pick<DetailsModel,
    | "setDrawerOpen" | "setDrawerStack" | "setDrawerContextMenu" | "setDrawerMuteOpen"
  >;
  people: Pick<PeopleModel, "setContactsOpen" | "contactsOpenRef">;
  captureState: Pick<CaptureStateModel,
    | "captureHotkeysRef" | "capturingScreenRef" | "screenshotEditorRef"
    | "handleCaptureScreenRef"
  >;
  pins: Pick<PinsModel, "setPinnedListOpen">;
  layoutState: Pick<LayoutStateModel,
    | "setMobilePane" | "hasBlockingOverlayRef" | "progressiveEscStateRef"
  >;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  tourState: Pick<TourStateModel, "setFeatureGuideOpen" | "setActiveTour">;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  messageQuery: Pick<MessageQueryModel,
    | "setInChatSearchOpen" | "setInChatSearchQuery" | "inChatSearchInputRef"
  >;
  relayState: Pick<RelayStateModel, "setFocusRelaySettings">;
  callState: Pick<CallStateModel, "callState" | "isInActiveCallRef">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps" | "layoutModeRef">;
}

export function useKeyboardShortcuts({
  environment: { isPopoutMode },
  account: { authedRef },
  foldersState: {
    setFolder, setFolderMenu, setCategoryDropdownOpen, customFoldersRef, hiddenBuiltInFoldersRef,
  },
  lockState: { setIsLocked, setFocusPasscodeSettings, isLockedRef, passcodeEnabledRef },
  inbox: { setSelectedId, selectedIdRef, threadsRef, openThreadByIdRef },
  sidebarState: {
    setQuickSearchOpen, setThreadMenu, visibleThreadsRef, sidebarSearchInputRef, quickSearchOpenRef,
  },
  replies: { setReplyTo, setActiveThreadRootId, activeThreadRootIdRef },
  details: { setDrawerOpen, setDrawerStack, setDrawerContextMenu, setDrawerMuteOpen },
  people: { setContactsOpen, contactsOpenRef },
  captureState: {
    captureHotkeysRef, capturingScreenRef, screenshotEditorRef, handleCaptureScreenRef,
  },
  pins: { setPinnedListOpen },
  layoutState: { setMobilePane, hasBlockingOverlayRef, progressiveEscStateRef },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  tourState: { setFeatureGuideOpen, setActiveTour },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  messageQuery: { setInChatSearchOpen, setInChatSearchQuery, inChatSearchInputRef },
  relayState: { setFocusRelaySettings },
  callState: { callState, isInActiveCallRef },
  responsiveLayout: { leaveWebApps, layoutModeRef },
}: Inputs) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      const keyLower = e.key.toLowerCase();
      const isCodeOrKey = (code: string, key: string) => e.code === code || keyLower === key;
      const isHideScreenshotShortcut = matchesCaptureHotkeyEvent(
        e,
        captureHotkeysRef.current.hide_hotkey,
      );
      const isIncludeScreenshotShortcut = matchesCaptureHotkeyEvent(
        e,
        captureHotkeysRef.current.include_hotkey,
      );
      if (isHideScreenshotShortcut || isIncludeScreenshotShortcut) {
        e.preventDefault();
        const registered = isHideScreenshotShortcut
          ? captureHotkeysRef.current.hide_registered
          : captureHotkeysRef.current.include_registered;
        if (!registered && !e.repeat && !capturingScreenRef.current && !screenshotEditorRef.current) {
          handleCaptureScreenRef.current({ hideWindow: isHideScreenshotShortcut });
        }
        return;
      }
      if (isLockedRef.current) return;
      if (e.key === "F1" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!authedRef.current || isPopoutMode) return;
        e.preventDefault();
        setActiveTour(null);
        setFeatureGuideOpen((v) => !v);
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "," || e.code === "Comma")
      ) {
        if (!authedRef.current || isPopoutMode || hasBlockingOverlayRef.current) return;
        e.preventDefault();
        setFocusRelaySettings(false);
        setFocusPasscodeSettings(false);
        setSettingsOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyL", "l")) {
        e.preventDefault();
        if (passcodeEnabledRef.current) {
          setIsLocked(true);
        } else if (!hasBlockingOverlayRef.current) {
          setFocusRelaySettings(false);
          setSettingsInitialTab("security");
          setFocusPasscodeSettings(true);
          setSettingsOpen(true);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyK", "k")) {
        if (hasBlockingOverlayRef.current && !quickSearchOpenRef.current) return;
        e.preventDefault();
        if (quickSearchOpenRef.current) {
          setQuickSearchOpen(false);
          return;
        }
        const canFocusSidebarSearch =
          !isPopoutMode &&
          layoutModeRef.current !== "compact" &&
          !hasActiveWebAppRef.current &&
          !webAppHubOpenRef.current &&
          !contactsOpenRef.current;
        if (canFocusSidebarSearch) {
          if (layoutModeRef.current === "single") {
            setMobilePane("list");
          }
          window.requestAnimationFrame(() => {
            const input = sidebarSearchInputRef.current;
            if (input) {
              input.focus();
              input.select();
            } else {
              setQuickSearchOpen(true);
            }
          });
        } else {
          setQuickSearchOpen((v) => !v);
        }
      } else if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyF", "f")) {
        if (hasBlockingOverlayRef.current) return;
        if (
          selectedIdRef.current &&
          !activeThreadRootIdRef.current &&
          !hasActiveWebAppRef.current &&
          !webAppHubOpenRef.current &&
          !aiChatOpenRef.current
        ) {
          e.preventDefault();
          setInChatSearchOpen(true);
          setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key >= "1" &&
        e.key <= "9"
      ) {
        if (hasBlockingOverlayRef.current) return;
        const railIds: string[] = [
          ...FOLDERS.filter(
            (item) => item.id === "priority" || !hiddenBuiltInFoldersRef.current.includes(item.id),
          ).map((item) => item.id),
          ...customFoldersRef.current.map((cf) => `custom:${cf.id}`),
        ];
        const targetFolder = railIds[Number(e.key) - 1];
        if (targetFolder) {
          e.preventDefault();
          leaveWebApps();
          setContactsOpen(false);
          setFolder(targetFolder);
        }
      } else if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        if (hasBlockingOverlayRef.current || aiChatOpenRef.current || contactsOpenRef.current) return;
        const delta: 1 | -1 = e.key === "ArrowDown" ? 1 : -1;
        if (e.shiftKey) {
          if (!authedRef.current) return;
          const nextUnreadId =
            findNextUnreadThreadId(visibleThreadsRef.current, selectedIdRef.current, delta) ??
            findNextUnreadThreadId(threadsRef.current, selectedIdRef.current, delta);
          if (nextUnreadId) {
            e.preventDefault();
            openThreadByIdRef.current(nextUnreadId);
          }
          return;
        }
        const list = visibleThreadsRef.current;
        if (list.length === 0) return;
        e.preventDefault();
        const curIdx = list.findIndex((t) => t.id === selectedIdRef.current);
        const nextIdx =
          curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length;
        setSelectedId(list[nextIdx].id);
      } else if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        const esc = progressiveEscStateRef.current;
        if (esc.hasOverlay) {
          return;
        }
        if (document.querySelector("[data-teza-floating-popup]")) {
          return;
        }
        if (esc.hasMenu) {
          e.preventDefault();
          setThreadMenu(null);
          setFolderMenu(null);
          setCategoryDropdownOpen(false);
          setDrawerMuteOpen(false);
          setPinnedListOpen(false);
          setDrawerContextMenu(null);
        } else if (esc.inChatSearch) {
          e.preventDefault();
          setInChatSearchOpen(false);
          setInChatSearchQuery("");
        } else if (esc.hasDrawerStack) {
          e.preventDefault();
          setDrawerStack((prev) => popDrawerFrame(prev));
        } else if (esc.hasCompactDrawer) {
          e.preventDefault();
          setDrawerOpen(false);
        } else if (esc.hasThreadPanel) {
          e.preventDefault();
          setActiveThreadRootId(null);
        } else if (esc.hasReply) {
          e.preventDefault();
          setReplyTo(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [leaveWebApps]);

  const isInActiveCall = callState.phase !== "idle";
  isInActiveCallRef.current = isInActiveCall;
  useEffect(() => {
    ttsPlayer.setInActiveCall(isInActiveCall);
  }, [isInActiveCall]);

  return {
    isInActiveCall,
  };
}

export type KeyboardShortcutsModel = ReturnType<typeof useKeyboardShortcuts>;
