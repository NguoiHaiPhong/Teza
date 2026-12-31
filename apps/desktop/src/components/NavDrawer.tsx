import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  Bell,
  BookUser,
  Bookmark,
  Bot,
  CalendarClock,
  ChevronRight,
  Compass,
  FolderKanban,
  HardDrive,
  Inbox,
  Lock,
  LogOut,
  Moon,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
  UserCheck,
  UserPlus,
  UsersRound,
  Wifi,
  X,
} from "lucide-react";
import { openInbox } from "./parallel/launcher";
import { unified } from "../domain/merged";
import { useI18n } from "../i18n";
import type { AccountProfile, AppUpdateInfo, ConnectionStatus, ThemeMode } from "../types";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { THEMES } from "../utils/theme";
import type { SettingsTab } from "../features/settings";
import { ThreadAvatar } from "./ThreadAvatar";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function getVisibleFocusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

export interface NavDrawerProps {
  open: boolean;
  isLocked?: boolean;
  isNarrowMode?: boolean;
  tourShowcase?: boolean;
  onClose: () => void;
  myProfile: AccountProfile | null;
  connStatus: ConnectionStatus;
  theme: ThemeMode;
  appVersion: string;
  availableUpdate: AppUpdateInfo | null;
  archivedCount: number;
  hasPasscode: boolean;
  pendingFriendRequestsCount?: number;
  pendingGroupInvitesCount?: number;
  aiEnabled?: boolean;
  pendingSchedulesCount?: number;
  attentionScheduleCount?: number;
  onOpenMyProfile: () => void;
  onOpenSavedMessages: () => void;
  onOpenMediaHub?: () => void;
  onOpenContacts?: () => void;
  onOpenAiChat?: () => void;
  onOpenScheduledMessages?: () => void;
  onOpenArchived: () => void;
  onOpenFindUser: () => void;
  onOpenFriendRequests?: () => void;
  onOpenFolders: () => void;
  syncing?: boolean;
  onSyncThreads?: () => void;
  onOpenPhoneSync?: () => void;
  phoneSyncActive?: boolean;
  phoneSyncHasFastKey?: boolean;
  onOpenLanShare?: () => void;
  lanShareActiveCount?: number;
  onLockApp: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onOpenFeatureGuide?: () => void;
  onCycleTheme: () => void;
  notifyMaxVisible?: number;
  onNotifyMaxVisibleChange?: (count: number) => void;
  onOpenUpdateModal: () => void;
  onLogout: () => void;
}

export function NavDrawer({
  open,
  isLocked = false,
  isNarrowMode = false,
  tourShowcase = false,
  onClose,
  myProfile,
  connStatus,
  theme,
  appVersion,
  availableUpdate,
  archivedCount,
  hasPasscode,
  pendingFriendRequestsCount = 0,
  pendingGroupInvitesCount = 0,
  aiEnabled = false,
  pendingSchedulesCount = 0,
  attentionScheduleCount = 0,
  onOpenMyProfile,
  onOpenSavedMessages,
  onOpenMediaHub,
  onOpenContacts,
  onOpenAiChat,
  onOpenScheduledMessages,
  onOpenArchived,
  onOpenFindUser,
  onOpenFriendRequests,
  onOpenFolders,
  syncing = false,
  onSyncThreads,
  onOpenPhoneSync,
  phoneSyncActive = false,
  phoneSyncHasFastKey = false,
  onOpenLanShare,
  lanShareActiveCount = 0,
  onLockApp,
  onOpenSettings,
  onOpenFeatureGuide,
  onCycleTheme,
  notifyMaxVisible = 3,
  onNotifyMaxVisibleChange,
  onOpenUpdateModal,
  onLogout,
}: NavDrawerProps) {
  const { lang, t } = useI18n();
  const contactsBadgeCount = pendingFriendRequestsCount + pendingGroupInvitesCount;
  const contactsLabel = lang === "en" ? "Contacts" : lang === "ko" ? "연락처" : "Danh bạ";
  const [confirmLogout, setConfirmLogout] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const logoutConfirmRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmLogout(false);
      return;
    }
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => {
      const root = drawerRef.current;
      if (!root) return;
      const focusables = getVisibleFocusables(root);
      (focusables[0] ?? root).focus();
    }, 20);
    return () => {
      window.clearTimeout(focusTimer);
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (confirmLogout) {
      logoutConfirmRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [confirmLogout]);

  useEffect(() => {
    if (!open || isLocked || tourShowcase) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || drawerRef.current?.querySelector("dialog[open]")) return;
      if (e.key === "Tab") {
        const root = drawerRef.current;
        if (!root) return;
        const focusables = getVisibleFocusables(root);
        if (focusables.length === 0) {
          e.preventDefault();
          root.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!active || !root.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (confirmLogout) {
          setConfirmLogout(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, tourShowcase, confirmLogout, onClose]);

  if (!open) return null;

  const statusText =
    connStatus === "connected"
      ? t("statusOnline")
      : connStatus === "connecting"
        ? t("statusConnecting")
        : t("statusReconnecting");
  const statusColor =
    connStatus === "connected"
      ? "#10b981"
      : connStatus === "connecting"
        ? "#f59e0b"
        : "#ef4444";

  return (
    <div
      className={`fixed inset-x-0 top-9 bottom-0 z-50 flex ${
        tourShowcase ? "pointer-events-none bg-transparent" : "bg-black/50 backdrop-blur-[1px]"
      }`}
      onClick={tourShowcase ? undefined : onClose}
    >
      <aside
        ref={drawerRef}
        data-tour="nav-drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("menuMainSettings")}
        tabIndex={-1}
        className="flex h-full w-72 max-w-[85vw] flex-col shadow-2xl outline-none"
        style={{
          background: "var(--bg-panel-solid)",
          borderRight: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="relative px-4 pb-4 pt-5"
          style={{
            background: "linear-gradient(135deg, var(--accent-soft), transparent)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <button
            type="button"
            onClick={onClose}
            title={t("close")}
            className="hover-menu absolute right-3 top-3 rounded-lg p-1.5"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenMyProfile();
              onClose();
            }}
            className="flex w-full items-center gap-3 text-left transition hover:opacity-90"
            title={t("myProfileMenu")}
          >
            <ThreadAvatar
              avatar={myProfile?.avatar || ""}
              title={myProfile?.display_name || "Teza"}
              kind="direct"
              size="lg"
            />
            <div className="min-w-0 flex-1 pr-4">
              <div className="truncate text-[15px] font-bold">
                {myProfile?.display_name || t("accountFallbackName")}
              </div>
              {myProfile?.uid && (
                <div className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                  UID: {myProfile.uid}
                </div>
              )}
              <div className="mt-1 flex items-center gap-1.5 text-[11.5px] font-medium">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: statusColor }}
                />
                <span style={{ color: statusColor }}>{statusText}</span>
              </div>
            </div>
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-2.5 text-[13.5px]">
          <div data-tour="nav-group-quick" className="space-y-0.5">
          <div
            className="px-3 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            {lang === "en" ? "Quick tools" : lang === "ko" ? "빠른 도구" : "Tiện ích nhanh"}
          </div>

          {onOpenScheduledMessages && (
            <button
              type="button"
              onClick={() => {
                onOpenScheduledMessages();
                onClose();
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <span className="flex items-center gap-3">
                <CalendarClock className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{t("navScheduledMessagesMenu")}</span>
              </span>
              {(attentionScheduleCount > 0 || pendingSchedulesCount > 0) && (
                <span className="flex shrink-0 items-center gap-1">
                  {attentionScheduleCount > 0 && (
                    <span
                      title={t("navSchedulesAttentionTitle", { count: attentionScheduleCount })}
                      className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] font-bold"
                      style={{
                        border: "1px solid rgba(245, 158, 11, 0.45)",
                        color: "var(--status-warn-text)",
                      }}
                    >
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>{attentionScheduleCount > 99 ? "99+" : attentionScheduleCount}</span>
                    </span>
                  )}
                  {pendingSchedulesCount > 0 && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                      style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                    >
                      {pendingSchedulesCount > 99 ? "99+" : pendingSchedulesCount}
                    </span>
                  )}
                </span>
              )}
            </button>
          )}

          {onOpenLanShare && !isLocked && (
            <button
              type="button"
              data-testid="drawer-lan-share-btn"
              onClick={() => {
                onOpenLanShare();
                onClose();
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <span className="flex min-w-0 items-center gap-3">
                <Wifi className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span className="truncate">{t("navLanShareMenu")}</span>
              </span>
              {lanShareActiveCount > 0 && (
                <span
                  className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  {t("navLanShareActiveBadge", { count: lanShareActiveCount })}
                </span>
              )}
            </button>
          )}

          <div data-tour="nav-drawer-media-sync" className="space-y-0.5">
          {onOpenMediaHub && (
            <button
              type="button"
              onClick={() => {
                onOpenMediaHub();
                onClose();
              }}
              className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <HardDrive className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("navMediaHubMenu")}</span>
            </button>
          )}

          {onOpenPhoneSync && (
            <button
              type="button"
              onClick={() => {
                onOpenPhoneSync();
                onClose();
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <span className="flex min-w-0 items-center gap-3">
                <Smartphone
                  className={`h-4 w-4 shrink-0 ${phoneSyncActive ? "animate-pulse" : ""}`}
                  style={{ color: "var(--accent)" }}
                />
                <span className="truncate">{t("navPhoneSyncMenu")}</span>
              </span>
              {phoneSyncActive ? (
                <span
                  className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  {t("navPhoneSyncRunningBadge")}
                </span>
              ) : (
                phoneSyncHasFastKey && (
                  <span
                    className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold"
                    style={{ color: "var(--status-success-text, #34d399)" }}
                  >
                    {t("navPhoneSyncFastBadge")}
                  </span>
                )
              )}
            </button>
          )}
          </div>
          </div>

          <div className="my-2 h-px" style={{ background: "var(--border-subtle)" }} />
          <div data-tour="nav-group-chats" className="space-y-0.5">
          <div
            className="px-3 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            {lang === "en" ? "Conversations" : lang === "ko" ? "대화 관리" : "Quản lý hội thoại"}
          </div>

          {isNarrowMode && (
            <button
              type="button"
              onClick={() => {
                onOpenSavedMessages();
                onClose();
              }}
              className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <Bookmark className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("savedMessages")}</span>
            </button>
          )}

          {isNarrowMode && onOpenContacts && (
            <button
              type="button"
              onClick={() => {
                onOpenContacts();
                onClose();
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <span className="flex items-center gap-3">
                <BookUser className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{contactsLabel}</span>
              </span>
              {contactsBadgeCount > 0 && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  {contactsBadgeCount > 99 ? "99+" : contactsBadgeCount}
                </span>
              )}
            </button>
          )}

          {isNarrowMode && onOpenAiChat && (
            <button
              type="button"
              onClick={() => {
                onOpenAiChat();
                onClose();
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <span className="flex items-center gap-3">
                <Bot className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{t("navAiAssistantMenu")}</span>
              </span>
              {aiEnabled ? (
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" title="AI" />
              ) : (
                <span
                  className="rounded-lg px-2 py-0.5 text-[10.5px]"
                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                >
                  {t("navAiOptionalBadge")}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onOpenFolders();
              onClose();
            }}
            className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <FolderKanban className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{t("manageFoldersMenu")}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenArchived();
              onClose();
            }}
            className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <span className="flex items-center gap-3">
              <Archive className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("archivedChatsMenu")}</span>
            </span>
            {archivedCount > 0 && (
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
              >
                {archivedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenFindUser();
              onClose();
            }}
            className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <UserPlus className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{t("findNewFriendMenu")}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenFriendRequests?.();
              onClose();
            }}
            className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <span className="flex items-center gap-3">
              <UserCheck className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("friendRequestsMenu")}</span>
            </span>
            {pendingFriendRequestsCount > 0 && (
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                {pendingFriendRequestsCount > 99 ? "99+" : pendingFriendRequestsCount}
              </span>
            )}
          </button>

          {isNarrowMode && onSyncThreads && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => {
                onSyncThreads();
                onClose();
              }}
              className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 shrink-0 ${syncing ? "animate-spin" : ""}`}
                style={{ color: "var(--accent)" }}
              />
              <span>{t("syncThreadsTitle")}</span>
            </button>
          )}

          </div>

          <div className="my-2 h-px" style={{ background: "var(--border-subtle)" }} />
          <div data-tour="nav-group-system" className="space-y-0.5">
          <div
            className="px-3 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            {lang === "en" ? "System & Help" : lang === "ko" ? "시스템 및 도움말" : "Hệ thống & Hỗ trợ"}
          </div>

          <button
            type="button"
            onClick={() => {
              onOpenSettings("appearance");
              onClose();
            }}
            className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <Settings className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{t("settingsMenu")}</span>
          </button>

          <button
            type="button"
            onClick={onCycleTheme}
            className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <span className="flex min-w-0 items-center gap-3">
              {THEMES[theme].mode === "light" ? (
                <Sun className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              ) : (
                <Moon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              )}
              <span className="truncate whitespace-nowrap">{t("themeModeMenu")}</span>
            </span>
            <span
              className="shrink-0 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11px]"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              {t(THEMES[theme].labelKey)}
            </span>
          </button>

          {onNotifyMaxVisibleChange && (
            <div
              data-testid="drawer-notify-max-visible"
              className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 font-medium"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Bell className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span className="truncate whitespace-nowrap">{t("notifyMaxVisibleShort")}</span>
              </span>
              <div
                role="group"
                aria-label={t("notifyMaxVisibleLabel")}
                className="flex shrink-0 items-center gap-0.5 rounded-lg p-0.5"
                style={{ background: "var(--bg-surface)" }}
              >
                {([1, 2, 3, 4, 5] as const).map((count) => {
                  const active = notifyMaxVisible === count;
                  return (
                    <button
                      key={count}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onNotifyMaxVisibleChange(count)}
                      className="h-[22px] w-[22px] rounded-md text-[11px] font-semibold transition"
                      style={{
                        background: active ? "var(--accent)" : "transparent",
                        color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                      }}
                    >
                      {count}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {onOpenFeatureGuide && (
            <button
              type="button"
              data-testid="drawer-feature-guide-btn"
              onClick={() => {
                onOpenFeatureGuide();
                onClose();
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
            >
              <span className="flex items-center gap-3">
                <Compass className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>
                  {lang === "en"
                    ? "Feature Guide"
                    : lang === "ko"
                      ? "기능 가이드"
                      : "Hướng dẫn & Khám phá"}
                </span>
              </span>
              <span className="text-[11px] opacity-65">F1</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onOpenUpdateModal();
              onClose();
            }}
            className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <span className="flex items-center gap-3">
              <ArrowDownToLine className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("checkUpdatesMenu")}</span>
            </span>
            {availableUpdate && (
              <span
                className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10.5px] font-bold"
                style={{ color: "var(--status-success-text)" }}
              >
                v{availableUpdate.version}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="drawer-lock-app-btn"
            onClick={() => {
              onLockApp();
              onClose();
            }}
            className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left font-medium transition"
          >
            <span className="flex items-center gap-3">
              <Lock className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("lockApp")}</span>
            </span>
            {hasPasscode ? (
              <span className="text-[11px] opacity-65">Ctrl+L</span>
            ) : (
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                {t("lockAppSetupShort")}
              </span>
            )}
          </button>
          </div>

          <div className="my-2 h-px" style={{ background: "var(--border-subtle)" }} />

          {!isLocked && (
            <div className="space-y-0.5">
              <div
                className="px-3 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {lang === "en" ? "Multi-account" : lang === "ko" ? "다중 계정" : "Đa tài khoản"}
              </div>
              <button
                type="button"
                data-testid="nav-parallel-inbox"
                onClick={() => {
                  onClose();
                  openInbox({ key: unified });
                }}
                className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
                style={{ color: "var(--text-primary)" }}
              >
                <Inbox className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{t("parallelAll")}</span>
                <ChevronRight className="ml-auto h-4 w-4 opacity-70" />
              </button>
              <button
                type="button"
                data-testid="profiles-open"
                onClick={() => {
                  onClose();
                  openInbox({ manage: true });
                }}
                className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
                style={{ color: "var(--text-primary)" }}
              >
                <UsersRound className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{t("parallelManageAccounts")}</span>
                <ChevronRight className="ml-auto h-4 w-4 opacity-70" />
              </button>
              <button
                type="button"
                data-testid="nav-bot-studio"
                onClick={() => {
                  onClose();
                  openInbox({ botStudio: true });
                }}
                className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left font-medium transition"
                style={{ color: "var(--text-primary)" }}
              >
                <Bot className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{lang === "en" ? "Multi-Role Bot AI" : lang === "ko" ? "다중 역할 봇 AI" : "Trợ lý Bot tự động"}</span>
                <ChevronRight className="ml-auto h-4 w-4 opacity-70" />
              </button>
            </div>
          )}
          {!confirmLogout ? (
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              className="hover-menu flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left font-medium transition"
              style={{ color: "var(--danger-text)" }}
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span>{t("logoutMenu")}</span>
            </button>
          ) : (
            <div
              ref={logoutConfirmRef}
              className="space-y-2 rounded-xl p-3 text-xs"
              style={{
                background: "var(--danger-bg)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
              }}
            >
              <div className="font-semibold" style={{ color: "var(--danger-text)" }}>
                {t("lockScreenConfirmLogout")}
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmLogout(false)}
                  className="hover-menu rounded-lg px-2.5 py-1.5 font-medium"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-primary)",
                  }}
                >
                  {t("cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmLogout(false);
                    onClose();
                    onLogout();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 font-semibold text-white transition hover:bg-rose-500"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t("logoutMenu")}</span>
                </button>
              </div>
            </div>
          )}
        </nav>

        <div
          className="px-4 py-2.5 text-xs"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          Teza v{appVersion || "0.6.1"}
        </div>
      </aside>
    </div>
  );
}
