import { bridge } from "../../bridge";
import { isValidHiddenPin } from "../../utils/threadState";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "./useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AlertsModel } from "../notifications/useAlerts";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel,
    | "hasHiddenPin" | "setHasHiddenPin" | "setHiddenPinSearchMatched"
    | "setHiddenListUnlocked" | "hiddenPinModal" | "setHiddenPinModal"
  >;
  inbox: Pick<InboxModel, "setThreads" | "setSelectedId" | "selectedIdRef" | "threadsRef">;
  sidebarState: Pick<SidebarStateModel, "filterText" | "setFilterText">;
  replies: Pick<RepliesModel, "setActiveThreadRootId">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  threadFilters: Pick<ThreadFiltersModel, "isHiddenListVisible">;
}

export function useHiddenChats({
  environment: { lang, tRef },
  feedback: { showError },
  lockState: {
    hasHiddenPin, setHasHiddenPin, setHiddenPinSearchMatched, setHiddenListUnlocked, hiddenPinModal,
    setHiddenPinModal,
  },
  inbox: { setThreads, setSelectedId, selectedIdRef, threadsRef },
  sidebarState: { filterText, setFilterText },
  replies: { setActiveThreadRootId },
  layoutState: { setMobilePane },
  responsiveLayout: { layout },
  alerts: { showSocialNotice },
  openThread: { selectAndRevealThread },
  threadFilters: { isHiddenListVisible },
}: Inputs) {
  const handleToggleHidden = async (target: ThreadDto, hidden: boolean) => {
    try {
      await bridge.toggleHidden(target.id, hidden);
      setThreads((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, is_hidden: hidden } : t)),
      );
      if (hidden && selectedIdRef.current === target.id) {
        setSelectedId(null);
        setActiveThreadRootId(null);
        setMobilePane("list");
      }
      const notice = hidden
        ? lang === "en"
          ? `Hidden "${target.title}". Reopen via search (name or 4-digit PIN) or the Hidden Chats lock button.`
          : lang === "ko"
            ? `"${target.title}" 대화를 숨겼습니다. 검색창(이름 또는 4자리 PIN)이나 잠금 버튼으로 다시 열 수 있습니다.`
            : `Đã ẩn "${target.title}". Mở lại bằng cách gõ tên/mã PIN 4 số vào ô tìm kiếm hoặc nhấn nút khóa Trò chuyện ẩn.`
        : tRef.current("threadUnhiddenToast", { name: target.title });
      showSocialNotice(notice, "info");
    } catch (err) {
      showError(err);
    }
  };

  const handleRequestHideThread = (target: ThreadDto) => {
    if (target.is_hidden) {
      void handleToggleHidden(target, false);
      return;
    }
    if (!hasHiddenPin) {
      setHiddenPinModal({ mode: "setup", targetThread: target });
      return;
    }
    void handleToggleHidden(target, true);
  };

  const handleRequestOpenHiddenThread = (target: ThreadDto) => {
    if (isHiddenListVisible || !hasHiddenPin) {
      selectAndRevealThread(target.id);
      if (layout.mode === "single") setMobilePane("chat");
      return;
    }
    setHiddenPinModal({ mode: "unlock", targetThread: target });
  };

  const handleLockHiddenChatsAgain = () => {
    setHiddenListUnlocked(false);
    setHiddenPinSearchMatched(false);
    if (isValidHiddenPin(filterText.trim())) {
      setFilterText("");
    }
    const curTid = selectedIdRef.current;
    if (curTid && threadsRef.current.some((t) => t.id === curTid && t.is_hidden)) {
      setSelectedId(null);
      setActiveThreadRootId(null);
      setMobilePane("list");
    }
  };

  const handleSubmitSetupHiddenPin = async (pin: string) => {
    await bridge.setHiddenPin(pin);
    setHasHiddenPin(true);
    const pendingThread = hiddenPinModal?.targetThread;
    if (pendingThread) {
      await handleToggleHidden(pendingThread, true);
    } else {
      showSocialNotice(tRef.current("hiddenPinSavedToast"), "success");
    }
  };

  const handleSubmitChangeHiddenPin = async (currentPin: string, newPin: string) => {
    const ok = await bridge.changeHiddenPin(currentPin, newPin);
    if (ok) {
      setHasHiddenPin(true);
      showSocialNotice(tRef.current("hiddenPinChangedToast"), "success");
    }
    return ok;
  };

  const handleSubmitUnlockHiddenPin = async (pin: string) => {
    const ok = await bridge.verifyHiddenPin(pin);
    if (!ok) return false;
    const pendingThread = hiddenPinModal?.targetThread;
    if (pendingThread) {
      setFilterText("");
      selectAndRevealThread(pendingThread.id);
      if (layout.mode === "single") setMobilePane("chat");
    } else {
      setHiddenListUnlocked(true);
      setFilterText("");
    }
    return true;
  };

  const handleResetHiddenPin = async () => {
    try {
      const unhiddenIds = await bridge.resetHiddenPin();
      setHasHiddenPin(false);
      setHiddenPinSearchMatched(false);
      setHiddenListUnlocked(false);
      if (unhiddenIds.length > 0) {
        const unhiddenSet = new Set(unhiddenIds);
        setThreads((prev) =>
          prev.map((t) => (unhiddenSet.has(t.id) ? { ...t, is_hidden: false } : t)),
        );
      }
      showSocialNotice(tRef.current("hiddenPinResetToast"), "info");
    } catch (err) {
      showError(err);
    }
  };

  return {
    handleToggleHidden, handleRequestHideThread, handleRequestOpenHiddenThread,
    handleLockHiddenChatsAgain, handleSubmitSetupHiddenPin, handleSubmitChangeHiddenPin,
    handleSubmitUnlockHiddenPin, handleResetHiddenPin,
  };
}

export type HiddenChatsModel = ReturnType<typeof useHiddenChats>;
