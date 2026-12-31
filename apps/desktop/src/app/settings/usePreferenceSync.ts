import { useCallback, useEffect, useMemo } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import { saveBlockedStickersConfig } from "../../utils/blockedStickers";
import { stickerExclusions } from "../../utils/stickerLibrary";
import { clearStickerDetailCache } from "../../utils/stickerCache";
import { sharedStickerSuggestCache } from "../../utils/stickerSuggest";
import {
  RECALLED_DISPLAY_MODE_KEY, normalizeRecalledDisplayMode, saveRecalledDisplayMode,
  type RecalledMessageDisplayMode,
} from "../../utils/recalledDisplay";
import { computeTotalUnreadBadge, saveNotifyPrefs } from "../../utils/notifyPrefs";
import { formatPopoutWindowTitle } from "../../utils/popoutWindow";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { PreferencesModel } from "./usePreferences";
import type { ToastsModel } from "../notifications/useToasts";
import { useSharedUiPrefsSync } from "./useSharedUiPrefsSync";

interface Inputs {
  popoutThreadId: string | null;
  popoutTitleHint: string;
  environment: Pick<EnvironmentModel, "isPopoutMode" | "theme" | "systemTheme" | "lang">;
  account: Pick<AccountModel, "authed" | "myProfile">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads">;
  sidebarState: Pick<SidebarStateModel, "muteTickNow" | "setMuteTickNow">;
  preferences: Pick<PreferencesModel,
    | "fontSize" | "setFontSize" | "density" | "setDensity" | "blockedStickersCfg"
    | "setRecalledDisplayMode" | "sendOnEnter"
    | "stickerSuggestEnabled" | "closeToTray" | "blockedStickersCfgRef"
    | "recalledDisplayModeRef"
  >;
  toasts: Pick<ToastsModel, "notifyPrefs">;
}

export function usePreferenceSync({
  popoutThreadId, popoutTitleHint,
  environment: { isPopoutMode, theme, systemTheme, lang },
  account: { authed, myProfile },
  lockState: { effectiveLocked },
  inbox: { threads },
  sidebarState: { muteTickNow, setMuteTickNow },
  preferences: {
    fontSize, setFontSize, density, setDensity, blockedStickersCfg, setRecalledDisplayMode, sendOnEnter,
    stickerSuggestEnabled, closeToTray, blockedStickersCfgRef, recalledDisplayModeRef,
  },
  toasts: { notifyPrefs },
}: Inputs) {
  useSharedUiPrefsSync({
    isPopoutMode,
    fontSize,
    setFontSize,
    density,
    setDensity,
    theme,
    systemTheme,
    lang,
  });

  const hasTimedMute = useMemo(
    () => threads.some((th) => th.is_muted && (th.muted_until_ts ?? 0) > muteTickNow),
    [threads, muteTickNow],
  );

  useEffect(() => {
    if (!hasTimedMute) return;
    const timer = window.setInterval(() => {
      setMuteTickNow(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [hasTimedMute]);

  useEffect(() => {
    document.documentElement.setAttribute("data-font-size", fontSize);
    localStorage.setItem("litechat.fontSize", fontSize);
  }, [fontSize]);

  useEffect(() => {
    document.documentElement.setAttribute("data-density", density);
    localStorage.setItem("litechat.density", density);
  }, [density]);

  useEffect(() => {
    saveNotifyPrefs(notifyPrefs);
  }, [notifyPrefs]);

  useEffect(() => {
    saveBlockedStickersConfig(blockedStickersCfg);
  }, [blockedStickersCfg]);

  useEffect(() => {
    clearStickerDetailCache();
    sharedStickerSuggestCache.clear();
  }, [authed, myProfile?.uid]);

  useEffect(() => {
    const uid = myProfile?.uid?.trim();
    if (!authed || effectiveLocked || !uid || !isTauri()) return;
    let disposed = false;
    let idle: number | undefined;
    let unlisten: (() => void) | undefined;
    const refresh = (pickerOpened = false) => {
      if (disposed) return;
      const blocked = stickerExclusions(blockedStickersCfgRef.current.rules);
      void bridge.refreshStickerLibrary(uid, [...blocked.stickers], [...blocked.packs], pickerOpened).catch(() => undefined);
    };
    const sync = () => refresh(false);
    const openPicker = () => refresh(true);
    const timer = isPopoutMode ? undefined : window.setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") {
        idle = window.requestIdleCallback(sync, { timeout: 5000 });
      } else refresh();
    }, 2500);
    if (!isPopoutMode) {
      void bridge.onStickersSynced(sync).then((off) => {
        if (disposed) off();
        else unlisten = off;
      }).catch(() => undefined);
    }
    window.addEventListener("teza:sticker-picker-opened", openPicker);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      window.removeEventListener("teza:sticker-picker-opened", openPicker);
      unlisten?.();
    };
  }, [authed, effectiveLocked, isPopoutMode, myProfile?.uid]);

  const handleRecalledDisplayModeChange = useCallback((nextMode: RecalledMessageDisplayMode) => {
    const normalized = normalizeRecalledDisplayMode(nextMode);
    recalledDisplayModeRef.current = normalized;
    setRecalledDisplayMode(normalized);
    saveRecalledDisplayMode(normalized);
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === RECALLED_DISPLAY_MODE_KEY) {
        const synced = normalizeRecalledDisplayMode(e.newValue);
        recalledDisplayModeRef.current = synced;
        setRecalledDisplayMode(synced);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    localStorage.setItem("teza.sendOnEnter", sendOnEnter ? "1" : "0");
  }, [sendOnEnter]);

  useEffect(() => {
    localStorage.setItem("teza.stickerSuggestEnabled", stickerSuggestEnabled ? "1" : "0");
  }, [stickerSuggestEnabled]);

  useEffect(() => {
    if (isPopoutMode) return;
    localStorage.setItem("litechat.closeToTray", closeToTray ? "1" : "0");
    void bridge.setCloseToTray(closeToTray);
  }, [closeToTray, isPopoutMode]);

  useEffect(() => {
    const popThread = isPopoutMode ? threads.find((th) => th.id === popoutThreadId) : null;
    const totalUnread = authed ? computeTotalUnreadBadge(threads, notifyPrefs) : 0;
    const windowUnread = !authed
      ? 0
      : isPopoutMode
        ? Math.max(0, popThread?.unread_count ?? 0)
        : totalUnread;
    const title = isPopoutMode
      ? formatPopoutWindowTitle(
          popThread?.title || popoutTitleHint || "Teza",
          popThread?.unread_count ?? 0,
        )
      : totalUnread > 0
        ? `(${totalUnread}) Teza`
        : "Teza";
    document.title = title;
    if (isTauri()) {
      void getCurrentWindow()
        .setTitle(title)
        .catch(() => undefined);
      void bridge
        .setUnreadBadge(windowUnread, isPopoutMode ? null : totalUnread, effectiveLocked)
        .catch(() => undefined);
    }
  }, [
    authed,
    effectiveLocked,
    threads,
    notifyPrefs,
    muteTickNow,
    isPopoutMode,
    popoutThreadId,
    popoutTitleHint,
  ]);

  return {
    handleRecalledDisplayModeChange,
  };
}

export type PreferenceSyncModel = ReturnType<typeof usePreferenceSync>;
