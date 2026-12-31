import { useEffect, useMemo, useRef, useState } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type {
    NotificationPrefs
} from "../../types";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import { searchSettingsEntries } from "../../utils/settingsSearch";

import type { SettingsModalProps, SettingsTab, CanonicalSettingsTab, ConfirmAction } from "./types";
import { useCallsSettings } from "./useCallsSettings";
import { useStorageSettings } from "./useStorageSettings";
import { useSecuritySettings } from "./useSecuritySettings";
import { useShortcutsSettings } from "./useShortcutsSettings";
import { useSystemSettings } from "./useSystemSettings";
import { useAiSettings } from "./useAiSettings";
import { NotificationsPage } from "./NotificationsPage";
import { AppearancePage } from "./AppearancePage";
import { FoldersPage } from "./FoldersPage";
import { CallsPage } from "./CallsPage";
import { AiPage } from "./AiPage";
import { StoragePage } from "./StoragePage";
import { SyncPage } from "./SyncPage";
import { AccountPage } from "./AccountPage";
import { SecurityPage } from "./SecurityPage";
import { SystemPage } from "./SystemPage";
import { ShortcutsPage } from "./ShortcutsPage";
export type { SettingsModalProps, SettingsTab, CanonicalSettingsTab, DensityMode, FontSizeScale } from "./types";

import {
  resolveCanonicalSettingsTarget,
  resolveSettingsJumpSubTab,
  NAV_GROUPS,
  NAV_TABS,
  DEFAULT_SUB_TABS,
  SETTING_SUBTAB_MAP,
} from "./navigation";

export function SettingsModal({
  open,
  authed = true,
  isLocked = false,
  initialTab = "notifications",
  myProfile,
  connStatus,
  initialPhoneSyncStatus = null,
  initialPhoneRelinkProgress = null,
  onOpenMyProfile,
  onLogout,
  theme,
  systemTheme,
  onFollowSystemChange,
  onThemeChange,
  fontSize,
  onFontSizeChange,
  density,
  onDensityChange,
  standaloneMediaViewer = true,
  onStandaloneMediaViewerChange,
  showBirthdayReminders = true,
  onShowBirthdayRemindersChange,
  sendOnEnter,
  onSendOnEnterChange,
  stickerSuggestEnabled,
  onStickerSuggestEnabledChange,
  blockedStickersConfig,
  onBlockedStickerModeChange,
  onUnblockStickerRule,
  onClearBlockedStickers,
  recalledDisplayMode = "show",
  onRecalledDisplayModeChange,
  notifyPrefs,
  onNotifyPrefsChange,
  onTestNotification,
  onTestInAppNotification,
  onTestSound,
  closeToTray,
  onCloseToTrayChange,
  customFoldersCount,
  customFolders = [],
  onTtsConfigChange,
  hiddenBuiltInFolders,
  onToggleBuiltInFolder,
  railDisplayMode,
  onRailDisplayModeChange,
  onOpenFoldersModal,
  quickMessagesCount = 0,
  onOpenQuickMessages,
  webAppsCfg,
  onWebAppsCfgChange,
  onOpenWebApp,
  passcodeCfg,
  onUpdatePasscode,
  onLockNow,
  hasHiddenPin = false,
  hiddenThreadsCount = 0,
  onOpenHiddenChats,
  onOpenSetupHiddenPin,
  onOpenChangeHiddenPin,
  onResetHiddenPin,
  translateCfg,
  onOpenTranslateModal,
  threads = [],
  aiConfig = null,
  onAiConfigChange,
  onOpenAiChat,
  onProbeAntigravity,
  onInstallAntigravity,
  onAntigravityLogin,
  onSubscribeAntigravityInstallProgress,
  emergencyStopping = false,
  onEmergencyStop,
  showTezaAiCard,
  onToggleShowTezaAiCard,
  relayCfg,
  onRelaySaved,
  focusRelay = false,
  focusPasscode = false,
  callDevices,
  callDevicesLoading,
  onRefreshCallDevices,
  onSelectCallDevices,
  appVersion,
  availableUpdate,
  onOpenUpdateModal,
  onOpenLocalHistoryBackup,
  onOpenMediaHub,
  sendTyping = true,
  showTyping = true,
  onToggleTyping,
  shareTezaPresence = true,
  onToggleShareTezaPresence,
  onClose,
}: SettingsModalProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<CanonicalSettingsTab>(
    () => resolveCanonicalSettingsTarget(initialTab).tab,
  );
  const [subTabs, setSubTabs] = useState<Record<string, string>>(DEFAULT_SUB_TABS);
  const getSubTab = (tab: CanonicalSettingsTab): string => subTabs[tab] ?? DEFAULT_SUB_TABS[tab] ?? "";
  const selectSubTab = (tab: CanonicalSettingsTab, subTab: string) => {
    setSubTabs((prev) => (prev[tab] === subTab ? prev : { ...prev, [tab]: subTab }));
    rightPanelRef.current?.scrollTo({ top: 0 });
  };
  const applySubTabForSetting = (settingId?: string) => {
    if (!settingId) return;
    const mapped = SETTING_SUBTAB_MAP[settingId];
    if (!mapped) return;
    setSubTabs((prev) =>
      prev[mapped.tab] === mapped.subTab ? prev : { ...prev, [mapped.tab]: mapped.subTab },
    );
  };
  const [pendingLeaveAction, setPendingLeaveAction] = useState<
    | { kind: "close"; reason?: "dirty" | "unsaved_local_api_token" }
    | { kind: "open-ai-chat"; reason?: "dirty" | "unsaved_local_api_token" }
    | {
        kind: "tab";
        tab: CanonicalSettingsTab;
        subTab?: string;
        settingId?: string;
        reason?: "dirty" | "unsaved_local_api_token";
      }
    | {
        kind: "subtab";
        tab: CanonicalSettingsTab;
        subTab: string;
        settingId?: string;
        reason?: "dirty" | "unsaved_local_api_token";
      }
    | null
  >(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [settingsQuery, setSettingsQuery] = useState("");
  const [settingsSearchIdx, setSettingsSearchIdx] = useState(0);
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const tabBtnRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const rightPanelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const aiSubTabActive = activeTab === "ai" && (subTabs.ai ?? DEFAULT_SUB_TABS.ai) === "assistant";
  const localApiSubTabActive = activeTab === "system" && (subTabs.system ?? DEFAULT_SUB_TABS.system) === "local-api";
  const zaloPrivacySubTabActive = activeTab === "security" && (subTabs.security ?? DEFAULT_SUB_TABS.security) === "zalo";
  const calls = useCallsSettings({
    callDevices, open, activeTab, onRefreshCallDevices,
  });
  const storage = useStorageSettings({
    open, activeTab, mountedRef,
  });
  const security = useSecuritySettings({
    authed, mountedRef, open, zaloPrivacySubTabActive,
  });
  const shortcuts = useShortcutsSettings({
    open, activeTab, mountedRef,
  });
  const system = useSystemSettings({
    open, relayCfg, activeTab, mountedRef, localApiSubTabActive, authed, onRelaySaved,
  });
  const ai = useAiSettings({
    aiConfig, onAiConfigChange, mountedRef, open, aiSubTabActive,
  });
  const {
    setCallDevicesSaved, setCallAudioTesting, setCallAudioTestResult,
  } = calls;
  const {
    storageReqSeqRef, setStorageLoading, setStorageFeedback,
  } = storage;
  const {
    setCurrentPin, setNewPin, setConfirmPin, setPinFeedback,
  } = security;
  const {
    setRecordingCaptureKey, setCaptureHotkeyError,
  } = shortcuts;
  const {
    localApiHasUnsavedSecretRef, localApiDirtyRef, setRelayFeedback, setWaEditingId, setWaName,
    setWaUrl, setWaIcon, setWaMode, setWaError, relaySectionRef, isRelayDirty, setRelayEnabled,
    setRelayMode, setRelayHost, setRelayPort, setRelayUser, setRelayPassword, setClearRelayPw,
    setRouteMedia,
  } = system;
  const {
    aiMcpReqSeqRef, aiDirtyRef,
  } = ai;
  const settingsSearchResults = useMemo(
    () => searchSettingsEntries(settingsQuery, t),
    [settingsQuery, t],
  );

  useEffect(() => {
    setSettingsSearchIdx(0);
  }, [settingsQuery]);

  useEffect(() => {
    if (!open) {
      setSettingsQuery("");
      setHighlightedSettingId(null);
      return;
    }
    tabBtnRefs.current[activeTab]?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [open, activeTab]);

  useEffect(() => {
    if (!open || !highlightedSettingId) return;
    let cancelled = false;
    let clearTimer: number | null = null;
    let retryTimer: number | null = null;
    let attempts = 0;

    const tryFocusTarget = () => {
      if (cancelled) return;
      const container = rightPanelRef.current;
      const target = container?.querySelector<HTMLElement>(
        `[data-setting-id="${highlightedSettingId}"]`,
      );
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.remove("teza-setting-highlight");
        void target.offsetWidth;
        target.classList.add("teza-setting-highlight");
        clearTimer = window.setTimeout(() => {
          target.classList.remove("teza-setting-highlight");
          if (!cancelled) setHighlightedSettingId(null);
        }, 1850);
        return;
      }
      if (attempts < 10) {
        attempts += 1;
        retryTimer = window.setTimeout(tryFocusTarget, 50);
      } else if (!cancelled) {
        setHighlightedSettingId(null);
      }
    };

    const raf = window.requestAnimationFrame(tryFocusTarget);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [open, activeTab, subTabs, highlightedSettingId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      storageReqSeqRef.current += 1;
      aiMcpReqSeqRef.current += 1;
      localApiHasUnsavedSecretRef.current = false;
      aiDirtyRef.current = false;
      localApiDirtyRef.current = false;
      setPendingLeaveAction(null);
      setConfirmAction(null);
      setStorageLoading(false);
      return;
    }
    setConfirmAction(null);
    const resolved = focusRelay
      ? { tab: "system" as CanonicalSettingsTab, subTab: "network" }
      : focusPasscode
        ? { tab: "security" as CanonicalSettingsTab, subTab: "passcode" }
        : resolveCanonicalSettingsTarget(initialTab);
    setSubTabs(
      resolved.subTab
        ? { ...DEFAULT_SUB_TABS, [resolved.tab]: resolved.subTab }
        : DEFAULT_SUB_TABS,
    );
    setActiveTab(resolved.tab);
    setCallDevicesSaved(false);
    setCallAudioTesting(false);
    setCallAudioTestResult(null);
    setRelayFeedback(null);
    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setPinFeedback(null);
    setWaEditingId(null);
    setWaName("");
    setWaUrl("");
    setWaIcon("globe");
    setWaMode("embedded");
    setWaError(null);
    setStorageFeedback(null);
    setRecordingCaptureKey(null);
    setCaptureHotkeyError(null);
    if (focusRelay) {
      setHighlightedSettingId("network-relay");
      const timer = window.setTimeout(() => {
        relaySectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 40);
      return () => window.clearTimeout(timer);
    }
    if (focusPasscode) {
      applySubTabForSetting("system-passcode");
      setHighlightedSettingId("system-passcode");
    }
  }, [open, focusRelay, focusPasscode, initialTab]);

  const isActiveTabDirty = (): boolean => {
    if (activeTab === "ai" && getSubTab("ai") === "assistant") return aiDirtyRef.current;
    if (activeTab === "system" && getSubTab("system") === "local-api") return localApiDirtyRef.current;
    if (activeTab === "system" && getSubTab("system") === "network") return isRelayDirty;
    return false;
  };

  const requestSubTabChange = (
    tab: CanonicalSettingsTab,
    nextSubTab: string,
    targetSettingId?: string,
  ) => {
    const curSub = getSubTab(tab);
    if (curSub === nextSubTab) {
      if (targetSettingId) {
        setHighlightedSettingId(null);
        window.requestAnimationFrame(() => setHighlightedSettingId(targetSettingId));
      }
      return;
    }
    if (tab === "system" && curSub === "local-api" && localApiHasUnsavedSecretRef.current) {
      setPendingLeaveAction({
        kind: "subtab",
        tab,
        subTab: nextSubTab,
        settingId: targetSettingId,
        reason: "unsaved_local_api_token",
      });
      return;
    }
    if (isActiveTabDirty()) {
      setPendingLeaveAction({
        kind: "subtab",
        tab,
        subTab: nextSubTab,
        settingId: targetSettingId,
        reason: "dirty",
      });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    selectSubTab(tab, nextSubTab);
    if (targetSettingId) {
      setHighlightedSettingId(null);
      window.requestAnimationFrame(() => setHighlightedSettingId(targetSettingId));
    } else {
      rightPanelRef.current?.scrollTo({ top: 0 });
    }
  };

  const requestClose = () => {
    if (localApiHasUnsavedSecretRef.current) {
      setPendingLeaveAction({ kind: "close", reason: "unsaved_local_api_token" });
      return;
    }
    if (isActiveTabDirty()) {
      setPendingLeaveAction({ kind: "close", reason: "dirty" });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    onClose();
  };

  const requestOpenAiChat = () => {
    if (!onOpenAiChat) return;
    if (localApiHasUnsavedSecretRef.current) {
      setPendingLeaveAction({ kind: "open-ai-chat", reason: "unsaved_local_api_token" });
      return;
    }
    if (aiDirtyRef.current || isActiveTabDirty()) {
      setPendingLeaveAction({ kind: "open-ai-chat", reason: "dirty" });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    onClose();
    onOpenAiChat();
  };

  const requestTabChange = (nextTabRaw: SettingsTab, targetSettingId?: string) => {
    const resolved = resolveCanonicalSettingsTarget(nextTabRaw);
    const nextTab = resolved.tab;
    const targetSubTab = resolveSettingsJumpSubTab(nextTab, targetSettingId, resolved.subTab);
    if (nextTab === activeTab) {
      if (targetSubTab) {
        requestSubTabChange(nextTab, targetSubTab, targetSettingId);
      } else if (targetSettingId) {
        setHighlightedSettingId(null);
        window.requestAnimationFrame(() => setHighlightedSettingId(targetSettingId));
      } else {
        rightPanelRef.current?.scrollTo({ top: 0 });
      }
      return;
    }
    if (
      activeTab === "system" &&
      getSubTab("system") === "local-api" &&
      localApiHasUnsavedSecretRef.current
    ) {
      setPendingLeaveAction({
        kind: "tab",
        tab: nextTab,
        subTab: resolved.subTab,
        settingId: targetSettingId,
        reason: "unsaved_local_api_token",
      });
      return;
    }
    if (isActiveTabDirty()) {
      setPendingLeaveAction({
        kind: "tab",
        tab: nextTab,
        subTab: resolved.subTab,
        settingId: targetSettingId,
        reason: "dirty",
      });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    setActiveTab(nextTab);
    if (targetSettingId) {
      applySubTabForSetting(targetSettingId);
      setHighlightedSettingId(targetSettingId);
    } else if (resolved.subTab) {
      selectSubTab(nextTab, resolved.subTab);
      rightPanelRef.current?.scrollTo({ top: 0 });
    } else {
      rightPanelRef.current?.scrollTo({ top: 0 });
    }
  };

  const handleSelectSearchEntry = (tab: SettingsTab, settingId: string) => {
    setSettingsQuery("");
    setSettingsSearchIdx(0);
    requestTabChange(tab, settingId);
  };

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (settingsQuery.trim()) {
        setSettingsQuery("");
        return;
      }
      if (confirmAction) {
        setConfirmAction(null);
        return;
      }
      if (pendingLeaveAction) {
        setPendingLeaveAction(null);
        return;
      }
      if (localApiHasUnsavedSecretRef.current) {
        setPendingLeaveAction({ kind: "close", reason: "unsaved_local_api_token" });
        return;
      }
      if (
        (activeTab === "ai" && getSubTab("ai") === "assistant" && aiDirtyRef.current) ||
        (activeTab === "system" && getSubTab("system") === "local-api" && localApiDirtyRef.current) ||
        (activeTab === "system" && getSubTab("system") === "network" && isRelayDirty)
      ) {
        setPendingLeaveAction({ kind: "close", reason: "dirty" });
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    open,
    isLocked,
    activeTab,
    subTabs,
    isRelayDirty,
    confirmAction,
    pendingLeaveAction,
    settingsQuery,
    onClose,
  ]);

  if (!open) return null;

  const patchNotify = (patch: Partial<NotificationPrefs>) => {
    onNotifyPrefsChange({ ...notifyPrefs, ...patch });
  };

  const activeTitleKey = NAV_TABS.find((tab) => tab.id === activeTab)?.labelKey;
  const activeTitle = activeTitleKey ? t(activeTitleKey) : t("settingsTeza");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("settingsTeza")}
        className="@container/settings flex h-[min(86vh,100%)] max-h-[780px] w-full max-w-4xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between px-5 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SlidersHorizontal className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
            <h3 className="shrink-0 text-[16px] font-semibold">{t("settingsTeza")}</h3>
            <span className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
              · {activeTitle}
            </span>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="hover-menu shrink-0 rounded-lg p-1.5"
            title={`${t("close")} (Esc)`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="relative shrink-0 px-4 py-2"
          style={{
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-stage)",
          }}
        >
          <div
            className="flex items-center gap-2 rounded-xl px-3 py-1.5"
            style={{
              background: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
            <input
              ref={searchInputRef}
              type="text"
              value={settingsQuery}
              onChange={(e) => setSettingsQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e)) return;
                if (e.key === "ArrowDown" && settingsSearchResults.length > 0) {
                  e.preventDefault();
                  setSettingsSearchIdx((prev) => (prev + 1) % settingsSearchResults.length);
                } else if (e.key === "ArrowUp" && settingsSearchResults.length > 0) {
                  e.preventDefault();
                  setSettingsSearchIdx(
                    (prev) =>
                      (prev - 1 + settingsSearchResults.length) % settingsSearchResults.length,
                  );
                } else if (e.key === "Enter" && settingsSearchResults.length > 0) {
                  e.preventDefault();
                  const hit = settingsSearchResults[settingsSearchIdx] ?? settingsSearchResults[0];
                  if (hit) handleSelectSearchEntry(hit.entry.tab, hit.entry.id);
                } else if (e.key === "Escape" && settingsQuery.trim()) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSettingsQuery("");
                }
              }}
              placeholder={t("settingsSearchPlaceholder")}
              aria-label={t("settingsSearchPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              style={{ color: "var(--text-primary)" }}
            />
            {settingsQuery.trim() && (
              <button
                type="button"
                onClick={() => {
                  setSettingsQuery("");
                  searchInputRef.current?.focus();
                }}
                title={t("settingsSearchClear")}
                aria-label={t("settingsSearchClear")}
                className="hover-menu rounded-md p-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {settingsQuery.trim().length > 0 && (
            <div
              className="teza-anim-pop absolute left-4 right-4 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-xl p-1.5 shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {settingsSearchResults.length === 0 ? (
                <div
                  className="px-3 py-2.5 text-center text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("settingsSearchEmpty")}
                </div>
              ) : (
                settingsSearchResults.map((hit, idx) => {
                  const selected = idx === settingsSearchIdx;
                  return (
                    <button
                      key={hit.entry.id}
                      type="button"
                      onMouseEnter={() => setSettingsSearchIdx(idx)}
                      onClick={() => handleSelectSearchEntry(hit.entry.tab, hit.entry.id)}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition"
                      style={{
                        background: selected ? "var(--accent-soft)" : "transparent",
                        color: "var(--text-primary)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold">{hit.title}</div>
                        {hit.desc && (
                          <div
                            className="truncate text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {hit.desc}
                          </div>
                        )}
                      </div>
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          color: selected ? "var(--accent)" : "var(--text-secondary)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {hit.tabLabel}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {pendingLeaveAction && (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-2 text-xs"
            style={{
              background: "rgba(245, 158, 11, 0.14)",
              borderBottom: "1px solid rgba(245, 158, 11, 0.35)",
              color: "var(--text-primary)",
            }}
          >
            <span className="font-medium" style={{ color: "var(--status-warn-text)" }}>
              {pendingLeaveAction.reason === "unsaved_local_api_token"
                ? t("localApiUnsavedTokenConfirm")
                : t("settingsUnsavedChangesPrompt")}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPendingLeaveAction(null)}
                className="hover-menu rounded-lg px-2.5 py-1 text-xs font-medium"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("settingsStayBtn")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingLeaveAction;
                  setPendingLeaveAction(null);
                  setConfirmAction(null);
                  aiDirtyRef.current = false;
                  localApiDirtyRef.current = false;
                  localApiHasUnsavedSecretRef.current = false;
                  setRelayEnabled(relayCfg?.enabled ?? false);
                  setRelayMode(relayCfg?.mode ?? "socks5");
                  setRelayHost(relayCfg?.host ?? "");
                  setRelayPort(String(relayCfg?.port || 1088));
                  setRelayUser(relayCfg?.username ?? "");
                  setRelayPassword("");
                  setClearRelayPw(false);
                  setRouteMedia(relayCfg?.route_webview_media ?? true);
                  if (action.kind === "close") {
                    onClose();
                  } else if (action.kind === "open-ai-chat") {
                    onClose();
                    onOpenAiChat?.();
                  } else if (action.kind === "subtab") {
                    selectSubTab(action.tab, action.subTab);
                    if (action.settingId) {
                      setHighlightedSettingId(null);
                      window.requestAnimationFrame(() =>
                        setHighlightedSettingId(action.settingId ?? null),
                      );
                    } else {
                      rightPanelRef.current?.scrollTo({ top: 0 });
                    }
                  } else {
                    setActiveTab(action.tab);
                    const targetSubTab = resolveSettingsJumpSubTab(
                      action.tab,
                      action.settingId,
                      action.subTab,
                    );
                    if (targetSubTab) {
                      selectSubTab(action.tab, targetSubTab);
                    }
                    if (action.settingId) {
                      setHighlightedSettingId(action.settingId);
                    } else {
                      rightPanelRef.current?.scrollTo({ top: 0 });
                    }
                  }
                }}
                className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-rose-500"
              >
                {t("settingsDiscardLeaveBtn")}
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col @min-[734px]/settings:flex-row">
          <nav
            className="scrollbar-none flex shrink-0 gap-1 overflow-x-auto p-2.5 @min-[734px]/settings:w-56 @min-[734px]/settings:flex-col @min-[734px]/settings:gap-2.5 @min-[734px]/settings:overflow-y-auto"
            style={{
              borderBottom: "1px solid var(--border-subtle)",
              borderRight: "1px solid var(--border-subtle)",
              background: "var(--bg-stage)",
            }}
          >
            {NAV_GROUPS.map((group, groupIdx) => (
              <div key={group.id} className="contents @min-[734px]/settings:block @min-[734px]/settings:space-y-0.5">
                <div
                  className={`hidden px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider @min-[734px]/settings:block ${
                    groupIdx === 0 ? "pt-0.5" : "pt-1"
                  }`}
                  style={{ color: "var(--text-secondary)", opacity: 0.78 }}
                >
                  {t(group.labelKey)}
                </div>
                {group.tabs.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        tabBtnRefs.current[tab.id] = el;
                      }}
                      type="button"
                      onClick={() => requestTabChange(tab.id)}
                      className="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-[13px] font-medium transition @min-[734px]/settings:w-full"
                      style={{
                        background: active ? "var(--accent-soft)" : "transparent",
                        color: active ? "var(--control-active-text)" : "var(--text-secondary)",
                      }}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{t(tab.labelKey)}</span>
                      {tab.id === "system" && availableUpdate && (
                        <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div ref={rightPanelRef} className="@container/panel min-h-0 min-w-0 flex-1 overflow-y-auto">
            {activeTab === "notifications" && (
              <NotificationsPage
                getSubTab={getSubTab}
                selectSubTab={selectSubTab}
                notifyPrefs={notifyPrefs}
                patchNotify={patchNotify}
                onTestInAppNotification={onTestInAppNotification}
                onTestSound={onTestSound}
                setActiveTab={setActiveTab}
                onTestNotification={onTestNotification}
              />
            )}

            {activeTab === "appearance" && (
              <AppearancePage
                getSubTab={getSubTab}
                selectSubTab={selectSubTab}
                blockedStickersConfig={blockedStickersConfig}
                theme={theme}
                systemTheme={systemTheme}
                onThemeChange={onThemeChange}
                onFollowSystemChange={onFollowSystemChange}
                onFontSizeChange={onFontSizeChange}
                fontSize={fontSize}
                onDensityChange={onDensityChange}
                density={density}
                onStandaloneMediaViewerChange={onStandaloneMediaViewerChange}
                standaloneMediaViewer={standaloneMediaViewer}
                onShowBirthdayRemindersChange={onShowBirthdayRemindersChange}
                showBirthdayReminders={showBirthdayReminders}
                sendOnEnter={sendOnEnter}
                onSendOnEnterChange={onSendOnEnterChange}
                stickerSuggestEnabled={stickerSuggestEnabled}
                onStickerSuggestEnabledChange={onStickerSuggestEnabledChange}
                onOpenQuickMessages={onOpenQuickMessages}
                quickMessagesCount={quickMessagesCount}
                authed={authed}
                onClose={onClose}
                onClearBlockedStickers={onClearBlockedStickers}
                confirmAction={confirmAction}
                setConfirmAction={setConfirmAction}
                onBlockedStickerModeChange={onBlockedStickerModeChange}
                threads={threads}
                onUnblockStickerRule={onUnblockStickerRule}
              />
            )}

            {activeTab === "folders" && (
              <FoldersPage
                customFoldersCount={customFoldersCount}
                onClose={onClose}
                onOpenFoldersModal={onOpenFoldersModal}
                railDisplayMode={railDisplayMode}
                onRailDisplayModeChange={onRailDisplayModeChange}
                hiddenBuiltInFolders={hiddenBuiltInFolders}
                onToggleBuiltInFolder={onToggleBuiltInFolder}
              />
            )}

            {activeTab === "calls" && (
              <CallsPage
                relayCfg={relayCfg}
                setActiveTab={setActiveTab}
                selectSubTab={selectSubTab}
                rightPanelRef={rightPanelRef}
                callDevicesLoading={callDevicesLoading}
                onRefreshCallDevices={onRefreshCallDevices}
                callDevices={callDevices}
                onSelectCallDevices={onSelectCallDevices}
                myProfile={myProfile}
                requestSubTabChange={requestSubTabChange}
                state={calls}
              />
            )}

            {activeTab === "ai" && (
              <AiPage
                getSubTab={getSubTab}
                requestSubTabChange={requestSubTabChange}
                onToggleShowTezaAiCard={onToggleShowTezaAiCard}
                showTezaAiCard={showTezaAiCard}
                relayCfg={relayCfg}
                threads={threads}
                emergencyStopping={emergencyStopping}
                onAiConfigChange={onAiConfigChange}
                onProbeAntigravity={onProbeAntigravity}
                onInstallAntigravity={onInstallAntigravity}
                onAntigravityLogin={onAntigravityLogin}
                onSubscribeAntigravityInstallProgress={onSubscribeAntigravityInstallProgress}
                onOpenAiChat={onOpenAiChat}
                requestOpenAiChat={requestOpenAiChat}
                onEmergencyStop={onEmergencyStop}
                translateCfg={translateCfg}
                aiConfig={aiConfig}
                onClose={onClose}
                onOpenTranslateModal={onOpenTranslateModal}
                customFolders={customFolders}
                onTtsConfigChange={onTtsConfigChange}
                state={ai}
              />
            )}

            {activeTab === "storage" && (
              <StoragePage
                getSubTab={getSubTab}
                selectSubTab={selectSubTab}
                mountedRef={mountedRef}
                onRecalledDisplayModeChange={onRecalledDisplayModeChange}
                recalledDisplayMode={recalledDisplayMode}
                setConfirmAction={setConfirmAction}
                confirmAction={confirmAction}
                onOpenMediaHub={onOpenMediaHub}
                onClose={onClose}
                state={storage}
              />
            )}

            {activeTab === "sync-backup" && (
              <SyncPage
                getSubTab={getSubTab}
                selectSubTab={selectSubTab}
                relayCfg={relayCfg}
                requestTabChange={requestTabChange}
                connStatus={connStatus}
                initialPhoneSyncStatus={initialPhoneSyncStatus}
                initialPhoneRelinkProgress={initialPhoneRelinkProgress}
                onOpenLocalHistoryBackup={onOpenLocalHistoryBackup}
                handleRefreshStorageStats={storage.handleRefreshStorageStats}
              />
            )}

            {activeTab === "account" && (
              <AccountPage
                myProfile={myProfile}
                connStatus={connStatus}
                onClose={onClose}
                onOpenMyProfile={onOpenMyProfile}
                onLogout={onLogout}
              />
            )}

            {activeTab === "security" && (
              <SecurityPage
                getSubTab={getSubTab}
                requestSubTabChange={requestSubTabChange}
                passcodeCfg={passcodeCfg}
                onUpdatePasscode={onUpdatePasscode}
                requestClose={requestClose}
                onLockNow={onLockNow}
                hasHiddenPin={hasHiddenPin}
                hiddenThreadsCount={hiddenThreadsCount}
                onOpenSetupHiddenPin={onOpenSetupHiddenPin}
                onOpenHiddenChats={onOpenHiddenChats}
                onClose={onClose}
                onOpenChangeHiddenPin={onOpenChangeHiddenPin}
                onResetHiddenPin={onResetHiddenPin}
                requestTabChange={requestTabChange}
                onToggleTyping={onToggleTyping}
                sendTyping={sendTyping}
                showTyping={showTyping}
                onToggleShareTezaPresence={onToggleShareTezaPresence}
                shareTezaPresence={shareTezaPresence}
                authed={authed}
                state={security}
              />
            )}

            {activeTab === "system" && (
              <SystemPage
                getSubTab={getSubTab}
                requestSubTabChange={requestSubTabChange}
                availableUpdate={availableUpdate}
                closeToTray={closeToTray}
                onCloseToTrayChange={onCloseToTrayChange}
                appVersion={appVersion}
                onClose={onClose}
                onOpenUpdateModal={onOpenUpdateModal}
                webAppsCfg={webAppsCfg}
                onWebAppsCfgChange={onWebAppsCfgChange}
                confirmAction={confirmAction}
                setConfirmAction={setConfirmAction}
                onOpenWebApp={onOpenWebApp}
                relayCfg={relayCfg}
                threads={threads}
                authed={authed}
                mountedRef={mountedRef}
                state={system}
              />
            )}

            {activeTab === "shortcuts" && (
              <ShortcutsPage
                sendOnEnter={sendOnEnter}
                state={shortcuts}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
