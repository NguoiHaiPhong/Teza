import type { ComponentType } from "react";
import {
  ArrowDownToLine,
  Blocks,
  BookUser,
  Compass,
  Filter,
  Loader2,
  Lock,
  Menu,
  MessagesSquare as InboxIcon,
  Settings,
  Sparkles,
} from "lucide-react";
import { openInbox } from "./parallel/launcher";
import { useI18n, type TranslationKey } from "../i18n";
import type { ChatFolderDto, MiniAppInstallDto, RailDisplayMode, ThreadDto } from "../types";
import { countFolderUnread, type LayoutMode } from "../utils/threadState";
import { supportsFolderKeyUnreadFilter } from "../utils/folderUnreadFilter";

export interface AppRailBuiltInFolder {
  id: string;
  labelKey: TranslationKey;
  icon: ComponentType<{ className?: string }>;
}

export interface AppRailProps {
  layoutMode: LayoutMode;
  mobilePane: "list" | "chat";
  contactsOpen: boolean;
  railDisplayMode: RailDisplayMode;
  attentionScheduleCount: number;
  availableUpdate: boolean;
  availableUpdateVersion: string | null;
  availableUpdateTag: string | null;
  visibleBuiltInFolders: AppRailBuiltInFolder[];
  activeWebApp: boolean;
  webAppHubVisible: boolean;
  webAppHubOpen: boolean;
  miniAppFullVisible: boolean;
  aiChatOpen: boolean;
  folder: string;
  folderUnreadOnly: boolean;
  isCloudThreadActive?: boolean;
  threads: ThreadDto[];
  customFolders: ChatFolderDto[];
  muteTickNow: number;
  pendingFriendRequestsCount: number;
  pendingGroupInvitesCount: number;
  showTezaAiCard: boolean;
  pendingAiApprovalsCount: number;
  aiIsStreaming: boolean;
  aiUnreadCompletedCount: number;
  miniApps: MiniAppInstallDto[];
  webAppsEnabled: boolean;
  webAppsCount: number;
  passcodeEnabled: boolean;
  onOpenNavDrawer: () => void;
  onSelectFolder: (folderId: string) => void;
  onOpenContacts: () => void;
  onOpenAiChat: () => void;
  onOpenAppsHub: () => void;
  onLockApp: () => void;
  onOpenFeatureGuide?: () => void;
  onOpenUpdateModal: () => void;
  onOpenSettings: () => void;
}

export function AppRail({
  layoutMode,
  mobilePane,
  contactsOpen,
  railDisplayMode,
  attentionScheduleCount,
  availableUpdate,
  availableUpdateVersion,
  availableUpdateTag,
  visibleBuiltInFolders,
  activeWebApp,
  webAppHubVisible,
  webAppHubOpen,
  miniAppFullVisible,
  aiChatOpen,
  folder,
  folderUnreadOnly,
  isCloudThreadActive = false,
  threads,
  customFolders,
  muteTickNow,
  pendingFriendRequestsCount,
  pendingGroupInvitesCount,
  showTezaAiCard,
  pendingAiApprovalsCount,
  aiIsStreaming,
  aiUnreadCompletedCount,
  miniApps,
  webAppsEnabled,
  webAppsCount,
  passcodeEnabled,
  onOpenNavDrawer,
  onSelectFolder,
  onOpenContacts,
  onOpenAiChat,
  onOpenAppsHub,
  onLockApp,
  onOpenFeatureGuide,
  onOpenUpdateModal,
  onOpenSettings,
}: AppRailProps) {
  const { lang, t } = useI18n();
  const isTextOnly = railDisplayMode === "text-only";
  const enabledMiniAppsCount = miniApps.filter((m) => m.enabled).length;
  const totalApps = enabledMiniAppsCount + (webAppsEnabled ? webAppsCount : 0);
  const contactsActive = contactsOpen && !activeWebApp && !webAppHubOpen && !miniAppFullVisible;
  const contactsBadge = pendingFriendRequestsCount + pendingGroupInvitesCount;
  const contactsLabel = lang === "en" ? "Contacts" : lang === "ko" ? "연락처" : "Danh bạ";
  const aiActive = aiChatOpen && !activeWebApp && !webAppHubOpen && !contactsOpen;
  const bgStreaming = aiIsStreaming && !aiActive;
  const bgUnread = !aiActive ? aiUnreadCompletedCount : 0;
  const appsActive = webAppHubOpen || activeWebApp || miniAppFullVisible;

  return (
    <aside
      data-tour="app-rail"
      className={`tf-rail relative z-10 shrink-0 flex-col overflow-hidden ${
        layoutMode === "single"
          ? mobilePane === "chat" && !contactsOpen
            ? "hidden"
            : railDisplayMode === "icon-only"
              ? "flex w-[52px]"
              : railDisplayMode === "text-only"
                ? "flex w-[96px]"
                : "flex w-[64px]"
          : railDisplayMode === "icon-only"
            ? "flex w-[56px]"
            : railDisplayMode === "text-only"
              ? "flex w-[104px]"
              : "flex w-[78px]"
      }`}
      style={{ borderRight: "1px solid var(--border-subtle)" }}
    >
      <div className="flex w-full shrink-0 flex-col items-center px-1.5 pb-1 pt-2.5">
        <button
          type="button"
          data-tour="nav-menu"
          onClick={onOpenNavDrawer}
          title={
            attentionScheduleCount > 0
              ? `${t("menuMainSettings")} · ${t("navSchedulesAttentionTitle", { count: attentionScheduleCount })}`
              : t("menuMainSettings")
          }
          className="tf-rail-btn relative flex w-full items-center justify-center rounded-xl py-2"
          style={{ color: "var(--rail-text)" }}
        >
          <Menu className="h-5 w-5" />
          {attentionScheduleCount > 0 ? (
            <span className="absolute right-3 top-1.5 h-2 w-2 rounded-full bg-amber-400" />
          ) : (
            availableUpdate && (
              <span className="absolute right-3 top-1.5 h-2 w-2 rounded-full bg-emerald-400" />
            )
          )}
        </button>
        <button type="button" data-testid="parallel-inbox" title={t("parallelInbox") + " (Ctrl+Tab)"}
          className="tf-rail-btn flex w-full items-center justify-center rounded-xl py-2"
          style={{ color: "var(--rail-text)" }} onClick={() => openInbox()}>
          <InboxIcon className="h-5 w-5" />
        </button>
        <div className="mt-1.5 h-px w-8" style={{ background: "var(--border-subtle)" }} />
      </div>

      <div
        data-tour="rail-main-nav"
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1.5 py-1.5"
      >
        {visibleBuiltInFolders.map((item) => {
          const Icon = item.icon;
          const isCloudItem = item.id === "cloud";
          const noOverlayCoveringChat =
            !activeWebApp &&
            !webAppHubVisible &&
            !miniAppFullVisible &&
            !contactsOpen &&
            !aiChatOpen;
          const active =
            noOverlayCoveringChat &&
            (isCloudItem ? Boolean(isCloudThreadActive) : folder === item.id);
          const supportsUnread = supportsFolderKeyUnreadFilter(item.id);
          const unreadFilterActive = active && folderUnreadOnly && supportsUnread;
          const badge =
            item.id === "all" || isCloudItem
              ? 0
              : countFolderUnread(threads, item.id, customFolders, muteTickNow);
          const itemLabel = t(item.labelKey);
          const itemTitle = isCloudItem
            ? t("myCloudShort")
            : active && supportsUnread
              ? unreadFilterActive
                ? t("railUnreadHintActive", { label: itemLabel })
                : t("railUnreadHintClickToFilter", { label: itemLabel })
              : itemLabel;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`rail-folder-${item.id}`}
              onClick={() => onSelectFolder(item.id)}
              title={itemTitle}
              className={`tf-rail-btn ${active ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
                railDisplayMode === "icon-only"
                  ? "flex-col items-center justify-center py-2.5"
                  : isTextOnly
                    ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                    : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
              }`}
              style={{
                background: active ? "var(--rail-active-bg)" : undefined,
                color: active ? "var(--rail-text-active)" : "var(--rail-text)",
                boxShadow: unreadFilterActive ? "inset 0 0 0 1.5px var(--accent)" : undefined,
              }}
            >
              {!isTextOnly && <Icon className="h-5 w-5 shrink-0" />}
              {railDisplayMode !== "icon-only" && (
                <span
                  className={
                    isTextOnly
                      ? "min-w-0 flex-1 truncate text-left leading-tight"
                      : "line-clamp-2 max-w-full px-0.5 text-center text-[11px] leading-[1.15]"
                  }
                >
                  {itemLabel}
                </span>
              )}
              {unreadFilterActive && (
                <span
                  aria-hidden="true"
                  className={
                    isTextOnly
                      ? "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                      : "absolute bottom-1 right-1 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full"
                  }
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  <Filter className="h-2 w-2" />
                </span>
              )}
              {badge > 0 && (
                <span
                  className={
                    isTextOnly
                      ? "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                      : "absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                  }
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  {badge > 99 ? "99+" : badge}
                </span>
              )}
            </button>
          );
        })}

        <div className="my-1 h-px w-8 shrink-0" style={{ background: "var(--border-subtle)" }} />
        <button
          type="button"
          data-testid="rail-contacts-btn"
          title={contactsLabel}
          onClick={onOpenContacts}
          className={`tf-rail-btn ${contactsActive ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
            railDisplayMode === "icon-only"
              ? "flex-col items-center justify-center py-2.5"
              : isTextOnly
                ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
          }`}
          style={{
            background: contactsActive ? "var(--rail-active-bg)" : undefined,
            color: contactsActive ? "var(--rail-text-active)" : "var(--rail-text)",
          }}
        >
          {!isTextOnly && <BookUser className="h-5 w-5 shrink-0" />}
          {railDisplayMode !== "icon-only" && (
            <span
              className={
                isTextOnly
                  ? "min-w-0 flex-1 truncate text-left leading-tight"
                  : "max-w-full truncate px-0.5"
              }
            >
              {contactsLabel}
            </span>
          )}
          {contactsBadge > 0 && (
            <span
              className={
                isTextOnly
                  ? "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                  : "absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
              }
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
            >
              {contactsBadge > 99 ? "99+" : contactsBadge}
            </span>
          )}
        </button>

        {(showTezaAiCard ||
          pendingAiApprovalsCount > 0 ||
          aiIsStreaming ||
          aiUnreadCompletedCount > 0) && (
          <>
            <div className="my-1 h-px w-8 shrink-0" style={{ background: "var(--border-subtle)" }} />
            <button
              type="button"
              data-tour="rail-ai"
              title={
                pendingAiApprovalsCount > 0
                  ? t("aiRailPendingApprovalTooltip", { count: pendingAiApprovalsCount })
                  : bgStreaming
                    ? t("aiRailBackgroundRunningTooltip")
                    : bgUnread > 0
                      ? t("aiRailBackgroundDoneTooltip", { count: bgUnread })
                      : "Teza AI"
              }
              onClick={onOpenAiChat}
              className={`tf-rail-btn ${aiActive ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
                railDisplayMode === "icon-only"
                  ? "flex-col items-center justify-center py-2.5"
                  : isTextOnly
                    ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                    : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
              }`}
              style={{
                background: aiActive ? "var(--rail-active-bg)" : undefined,
                color: aiActive ? "var(--rail-text-active)" : "var(--rail-text)",
              }}
            >
              {!isTextOnly &&
                (bgStreaming && pendingAiApprovalsCount === 0 ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                ) : (
                  <Sparkles className="h-5 w-5 shrink-0" />
                ))}
              {railDisplayMode !== "icon-only" && (
                <span
                  className={
                    isTextOnly
                      ? "min-w-0 flex-1 truncate text-left leading-tight"
                      : "max-w-full truncate px-0.5"
                  }
                >
                  Teza AI
                </span>
              )}
              {pendingAiApprovalsCount > 0 ? (
                <span
                  aria-label={t("aiRailPendingApprovalTooltip", { count: pendingAiApprovalsCount })}
                  className={
                    isTextOnly
                      ? "animate-pulse shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                      : "animate-pulse absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none shadow-sm"
                  }
                  style={{
                    background: "#f59e0b",
                    color: "#1c1917",
                    boxShadow: "0 0 0 2px var(--bg-rail, rgba(245,158,11,0.35))",
                  }}
                >
                  {pendingAiApprovalsCount > 9 ? "9+" : pendingAiApprovalsCount}
                </span>
              ) : bgStreaming ? (
                <span
                  aria-label={t("aiRailBackgroundRunningTooltip")}
                  className={
                    isTextOnly
                      ? "inline-flex shrink-0 items-center justify-center rounded-full p-0.5"
                      : "absolute right-1.5 top-1.5 h-2.5 w-2.5 animate-pulse rounded-full shadow-sm"
                  }
                  style={{
                    background: "var(--rail-text-active)",
                    color: "var(--bg-rail)",
                    boxShadow: "0 0 0 2px var(--bg-rail, rgba(56,189,248,0.35))",
                  }}
                >
                  {isTextOnly && <Loader2 className="h-3 w-3 animate-spin" />}
                </span>
              ) : bgUnread > 0 ? (
                <span
                  aria-label={t("aiRailBackgroundDoneTooltip", { count: bgUnread })}
                  className={
                    isTextOnly
                      ? "shrink-0 min-w-[18px] rounded-full bg-emerald-500 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white"
                      : "absolute right-1 top-1 min-w-[16px] rounded-full bg-emerald-500 px-1 py-0.5 text-center text-[10px] font-bold leading-none text-white shadow-sm"
                  }
                >
                  {bgUnread > 9 ? "9+" : bgUnread}
                </span>
              ) : null}
            </button>
          </>
        )}

        <div className="my-1 h-px w-8 shrink-0" style={{ background: "var(--border-subtle)" }} />
        <button
          type="button"
          data-testid="rail-miniapps-btn"
          data-tour="rail-miniapps"
          title={t("miniAppsHubTitle")}
          onClick={onOpenAppsHub}
          className={`tf-rail-btn ${appsActive ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
            railDisplayMode === "icon-only"
              ? "flex-col items-center justify-center py-2.5"
              : isTextOnly
                ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
          }`}
          style={{
            background: appsActive ? "var(--rail-active-bg)" : undefined,
            color: appsActive ? "var(--rail-text-active)" : "var(--rail-text)",
          }}
        >
          {!isTextOnly && <Blocks className="h-5 w-5 shrink-0" />}
          {railDisplayMode !== "icon-only" && (
            <span
              className={
                isTextOnly
                  ? "min-w-0 flex-1 truncate text-left leading-tight"
                  : "max-w-full truncate px-0.5"
              }
            >
              {t("webappMenuLabel")}
            </span>
          )}
          {totalApps > 0 && (
            <span
              className={
                isTextOnly
                  ? "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                  : "absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
              }
              style={{
                background: "var(--rail-badge-bg)",
                color: "var(--rail-badge-text)",
              }}
            >
              {totalApps}
            </span>
          )}
        </button>
      </div>

      <div
        data-tour="rail-bottom-tools"
        className="flex w-full shrink-0 flex-col items-center gap-1.5 px-1.5 py-2.5"
        style={{ borderTop: "1px solid var(--border-subtle)" }}
      >
        <button
          type="button"
          data-testid="rail-lock-app-btn"
          data-tour="rail-lock"
          onClick={onLockApp}
          title={passcodeEnabled ? t("lockAppShortcut") : t("lockAppSetupTitle")}
          aria-label={passcodeEnabled ? t("lockAppShortcut") : t("lockAppSetupTitle")}
          className={`tf-rail-btn flex w-full items-center justify-center rounded-lg py-2 transition ${
            passcodeEnabled ? "" : "opacity-65 hover:opacity-100"
          }`}
          style={{ color: passcodeEnabled ? "var(--rail-text-active)" : "var(--rail-text)" }}
        >
          <Lock className="h-5 w-5" />
        </button>
        {availableUpdate && availableUpdateVersion && (
          <button
            type="button"
            onClick={onOpenUpdateModal}
            title={t("railUpdateTooltip", { version: availableUpdateVersion })}
            aria-label={t("railUpdateTooltip", { version: availableUpdateVersion })}
            className={`tf-rail-btn relative flex w-full shrink-0 rounded-xl ${
              railDisplayMode === "icon-only"
                ? "flex-col items-center justify-center py-2"
                : railDisplayMode === "text-only"
                  ? "flex-col items-start justify-center gap-0.5 px-2 py-1.5 text-left"
                  : "flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-center"
            }`}
            style={{
              background: "var(--rail-active-bg)",
              color: "var(--rail-text-active)",
              border: "1px solid currentColor",
            }}
          >
            {railDisplayMode !== "text-only" && (
              <>
                <ArrowDownToLine className="h-4 w-4 shrink-0" />
                <span
                  className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
              </>
            )}
            {railDisplayMode === "text-only" && (
              <span className="flex w-full items-center justify-between gap-1 text-[11.5px] font-semibold leading-tight">
                <span className="min-w-0 truncate">{t("railUpdateLabel")}</span>
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
              </span>
            )}
            {railDisplayMode === "icon-text" && (
              <span className="max-w-full truncate text-[10.5px] font-semibold leading-tight">
                {t("railUpdateLabel")}
              </span>
            )}
            {railDisplayMode !== "icon-only" && availableUpdateTag && (
              <span className="max-w-full truncate font-mono text-[9.5px] font-semibold leading-none opacity-85">
                {availableUpdateTag}
              </span>
            )}
          </button>
        )}
        {onOpenFeatureGuide && (
          <button
            type="button"
            data-testid="rail-feature-guide-btn"
            data-tour="rail-guide"
            onClick={onOpenFeatureGuide}
            title={
              lang === "en"
                ? "Feature Guide & Discovery (F1)"
                : lang === "ko"
                  ? "기능 가이드 및 탐색 (F1)"
                  : "Hướng dẫn & Khám phá (F1)"
            }
            aria-label={
              lang === "en"
                ? "Feature Guide & Discovery (F1)"
                : lang === "ko"
                  ? "기능 가이드 및 탐색 (F1)"
                  : "Hướng dẫn & Khám phá (F1)"
            }
            className="tf-rail-btn relative flex w-full items-center justify-center rounded-lg py-2"
            style={{ color: "var(--rail-text)" }}
          >
            <Compass className="h-5 w-5" />
          </button>
        )}
        <button
          type="button"
          data-tour="rail-settings"
          onClick={onOpenSettings}
          title={t("settingsTeza")}
          className="tf-rail-btn relative flex w-full items-center justify-center rounded-lg py-2"
          style={{ color: "var(--rail-text)" }}
        >
          <Settings className="h-5 w-5" />
        </button>
      </div>
    </aside>
  );
}
