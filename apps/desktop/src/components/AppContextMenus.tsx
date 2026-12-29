import { drawerMediaSource } from "../utils/drawerMedia";
import type { ReactNode, RefObject } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowDownCircle,
  ArrowUpCircle,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderPlus,
  Forward,
  HardDrive,
  LogOut,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Timer,
  Trash2,
  X,
} from "lucide-react";
import { isTauri } from "../bridge";
import { useI18n } from "../i18n";
import type { ChatFolderDto, MessageDto, ThreadDto } from "../types";
import { classifyDrawerFileAction, normalizeMediaRequestUrl } from "../utils/mediaCache";
import { isThreadCurrentlyMuted } from "../utils/notifyPrefs";
import { formatTtlLabel, TTL_PRESETS } from "../utils/ttl";
import { extractFirstUrl } from "../utils/threadState";
import { buildJumpHintFromMessage, type QuoteJumpHint } from "../utils/quoteJump";

export interface ThreadContextMenuState {
  thread: ThreadDto;
  x: number;
  y: number;
}

export interface FolderContextMenuState {
  folder: ChatFolderDto;
  x: number;
  y: number;
}

export interface DrawerItemContextMenuState {
  x: number;
  y: number;
  item: MessageDto;
  tab: "media" | "files" | "links";
}

export interface AppContextMenusProps {
  threadMenu: ThreadContextMenuState | null;
  threadMenuTop: number | null;
  threadMenuRef: RefObject<HTMLDivElement | null>;
  threadMenuTtlExpanded: boolean;
  threadMenuFoldersExpanded: boolean;
  threadTtlSavingId: string | null;
  muteTickNow: number;
  customFolders: ChatFolderDto[];
  renderFolderIcon: (iconId: string, className?: string) => ReactNode;
  formatMuteUntil: (ts?: number) => string;
  onCloseThreadMenu: () => void;
  onToggleThreadMenuTtlExpanded: () => void;
  onToggleThreadMenuFoldersExpanded: () => void;
  onOpenChatPopout: (thread: ThreadDto) => void;
  onOpenEditAlias: (thread: ThreadDto) => void;
  onTogglePin: (thread: ThreadDto) => Promise<void> | void;
  onMarkRead: (thread: ThreadDto) => Promise<void> | void;
  onMarkUnread: (thread: ThreadDto) => Promise<void> | void;
  onToggleMute: (thread: ThreadDto, secs?: number) => Promise<void> | void;
  onToggleLowPriority: (thread: ThreadDto, lowPriority: boolean) => Promise<void> | void;
  onRequestHideThread: (thread: ThreadDto) => void;
  onToggleArchive: (thread: ThreadDto, archive: boolean) => Promise<void> | void;
  onStartThreadBatchSelect?: (thread: ThreadDto) => void;
  onSetThreadTtl: (threadId: string, ttlMs: number) => Promise<void> | void;
  onToggleThreadInFolder: (cf: ChatFolderDto, threadId: string) => Promise<void> | void;
  onOpenManageFolders: () => void;
  onOpenDeleteThreadDialog: (thread: ThreadDto) => void;
  onOpenLeaveGroupDialog: (thread: ThreadDto) => void;

  folderMenu: FolderContextMenuState | null;
  folderMenuRef: RefObject<HTMLDivElement | null>;
  folderMenuConfirmDelete: boolean;
  onCloseFolderMenu: () => void;
  onMarkFolderRead: (folderKey: string) => Promise<void> | void;
  onEditFolder: (folder: ChatFolderDto) => void;
  onSetFolderMenuConfirmDelete: (val: boolean) => void;
  onConfirmDeleteFolder: (folderId: string) => void;

  drawerContextMenu: DrawerItemContextMenuState | null;
  onCloseDrawerContextMenu: () => void;
  onJumpToActiveThreadMsg: (msgId: string, hint?: QuoteJumpHint) => void;
  onOpenExternalUrl: (url: string) => void;
  onSaveRemoteFile: (
    url: string,
    fileName: string,
    meta?: { threadId?: string; msgId?: string; previewOnly?: boolean },
  ) => void;
  onForwardSingleMessage: (msg: MessageDto) => void;
  onEvictDrawerItemLocal: (msg: MessageDto) => Promise<void> | void;
  onDeleteDrawerItemForMe: (msg: MessageDto) => Promise<void> | void;

  leaveGroupTarget: ThreadDto | null;
  leaveGroupSilent: boolean;
  leaveGroupBusy: boolean;
  leaveGroupError: string | null;
  onSetLeaveGroupSilent: (silent: boolean) => void;
  onCloseLeaveGroupDialog: () => void;
  onConfirmLeaveGroup: () => Promise<void> | void;

  deleteForEveryoneOpen: boolean;
  deleteForEveryoneBusy: boolean;
  onCloseDeleteForEveryone: () => void;
  onConfirmDeleteForEveryone: () => Promise<void> | void;

  deleteThreadTarget: ThreadDto | null;
  deleteThreadBusy: boolean;
  deleteThreadError: string | null;
  onCloseDeleteThreadDialog: () => void;
  onConfirmDeleteThreadHistory: () => Promise<void> | void;
}

export function AppContextMenus({
  threadMenu,
  threadMenuTop,
  threadMenuRef,
  threadMenuTtlExpanded,
  threadMenuFoldersExpanded,
  threadTtlSavingId,
  muteTickNow,
  customFolders,
  renderFolderIcon,
  formatMuteUntil,
  onCloseThreadMenu,
  onToggleThreadMenuTtlExpanded,
  onToggleThreadMenuFoldersExpanded,
  onOpenChatPopout,
  onOpenEditAlias,
  onTogglePin,
  onMarkRead,
  onMarkUnread,
  onToggleMute,
  onToggleLowPriority,
  onRequestHideThread,
  onToggleArchive,
  onStartThreadBatchSelect,
  onSetThreadTtl,
  onToggleThreadInFolder,
  onOpenManageFolders,
  onOpenDeleteThreadDialog,
  onOpenLeaveGroupDialog,
  folderMenu,
  folderMenuRef,
  folderMenuConfirmDelete,
  onCloseFolderMenu,
  onMarkFolderRead,
  onEditFolder,
  onSetFolderMenuConfirmDelete,
  onConfirmDeleteFolder,
  drawerContextMenu,
  onCloseDrawerContextMenu,
  onJumpToActiveThreadMsg,
  onOpenExternalUrl,
  onSaveRemoteFile,
  onForwardSingleMessage,
  onEvictDrawerItemLocal,
  onDeleteDrawerItemForMe,
  leaveGroupTarget,
  leaveGroupSilent,
  leaveGroupBusy,
  leaveGroupError,
  onSetLeaveGroupSilent,
  onCloseLeaveGroupDialog,
  onConfirmLeaveGroup,
  deleteForEveryoneOpen,
  deleteForEveryoneBusy,
  onCloseDeleteForEveryone,
  onConfirmDeleteForEveryone,
  deleteThreadTarget,
  deleteThreadBusy,
  deleteThreadError,
  onCloseDeleteThreadDialog,
  onConfirmDeleteThreadHistory,
}: AppContextMenusProps) {
  const { lang, t } = useI18n();

  return (
    <>
      {threadMenu &&
        (() => {
          const clampedTop =
            threadMenuTop !== null
              ? threadMenuTop
              : Math.max(8, Math.min(threadMenu.y, window.innerHeight - 260));
          const clampedMaxHeight = Math.max(160, window.innerHeight - clampedTop - 8);
          return (
            <div
              ref={threadMenuRef}
              className="teza-anim-pop fixed z-50 w-56 overflow-y-auto rounded-xl py-1 shadow-2xl"
              style={{
                left: Math.max(8, Math.min(threadMenu.x, window.innerWidth - 232)),
                top: clampedTop,
                maxHeight: clampedMaxHeight,
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {isTauri() && (
                <>
                  <button
                    type="button"
                    data-testid="thread-menu-open-popout-btn"
                    onClick={() => {
                      const target = threadMenu.thread;
                      onCloseThreadMenu();
                      onOpenChatPopout(target);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> {t("openInNewWindow")}
                  </button>
                  <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
                </>
              )}
              {threadMenu.thread.kind === "direct" && (
                <button
                  type="button"
                  data-testid="thread-menu-edit-alias-btn"
                  onClick={() => {
                    const target = threadMenu.thread;
                    onCloseThreadMenu();
                    onOpenEditAlias(target);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                >
                  <Pencil className="h-3.5 w-3.5" /> {t("contactAliasEditBtn")}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void onTogglePin(threadMenu.thread);
                  onCloseThreadMenu();
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              >
                {threadMenu.thread.is_pinned ? (
                  <>
                    <PinOff className="h-3.5 w-3.5" /> {t("unpinThread")}
                  </>
                ) : (
                  <>
                    <Pin className="h-3.5 w-3.5" /> {t("pinThread")}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  void (threadMenu.thread.unread_count > 0
                    ? onMarkRead(threadMenu.thread)
                    : onMarkUnread(threadMenu.thread));
                  onCloseThreadMenu();
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              >
                {threadMenu.thread.unread_count > 0 ? (
                  <>
                    <CheckCheck className="h-3.5 w-3.5" /> {t("markAsRead")}
                  </>
                ) : (
                  <>
                    <MessageSquare className="h-3.5 w-3.5" /> {t("markAsUnread")}
                  </>
                )}
              </button>
              {threadMenu.thread.kind !== "cloud" && (
                <>
                  {isThreadCurrentlyMuted(threadMenu.thread, muteTickNow) ? (
                    <button
                      type="button"
                      onClick={() => {
                        void onToggleMute(threadMenu.thread);
                        onCloseThreadMenu();
                      }}
                      className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                    >
                      <Bell className="h-3.5 w-3.5" />
                      <span>
                        {formatMuteUntil(threadMenu.thread.muted_until_ts)
                          ? t("unmuteUntil", {
                              time: formatMuteUntil(threadMenu.thread.muted_until_ts) ?? "",
                            })
                          : t("unmuteThread")}
                      </span>
                    </button>
                  ) : (
                    <div className="px-3 py-1.5">
                      <div
                        className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <BellOff className="h-3.5 w-3.5" />
                        <span>{t("muteTitle")}</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {[
                          { label: "1h", secs: 3600 },
                          { label: "4h", secs: 14400 },
                          { label: "8h", secs: 28800 },
                          { label: "24h", secs: 86400 },
                          { label: t("muteForever"), secs: undefined },
                        ].map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => {
                              void onToggleMute(threadMenu.thread, opt.secs);
                              onCloseThreadMenu();
                            }}
                            className="hover-menu rounded-md px-2 py-1 text-[11px] font-medium transition"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
                  {!threadMenu.thread.is_archived && !threadMenu.thread.is_hidden && (
                    <button
                      type="button"
                      onClick={() => {
                        void onToggleLowPriority(
                          threadMenu.thread,
                          !threadMenu.thread.is_low_priority,
                        );
                        onCloseThreadMenu();
                      }}
                      className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                    >
                      {threadMenu.thread.is_low_priority ? (
                        <>
                          <ArrowUpCircle className="h-3.5 w-3.5" /> {t("moveToPriorityThread")}
                        </>
                      ) : (
                        <>
                          <ArrowDownCircle className="h-3.5 w-3.5" />{" "}
                          {t("moveToLowPriorityThread")}
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const target = threadMenu.thread;
                      onCloseThreadMenu();
                      onRequestHideThread(target);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                  >
                    {threadMenu.thread.is_hidden ? (
                      <>
                        <Eye className="h-3.5 w-3.5" /> {t("unhideThread")}
                      </>
                    ) : (
                      <>
                        <EyeOff className="h-3.5 w-3.5" /> {t("hideThread")}
                      </>
                    )}
                  </button>
                </>
              )}
              {(threadMenu.thread.kind !== "cloud" || threadMenu.thread.is_archived) && (
                <button
                  type="button"
                  onClick={() => {
                    void onToggleArchive(threadMenu.thread, !threadMenu.thread.is_archived);
                    onCloseThreadMenu();
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                >
                  {threadMenu.thread.is_archived ? (
                    <>
                      <ArchiveRestore className="h-3.5 w-3.5" /> {t("unarchiveThread")}
                    </>
                  ) : (
                    <>
                      <Archive className="h-3.5 w-3.5" /> {t("archiveThread")}
                    </>
                  )}
                </button>
              )}
              {onStartThreadBatchSelect &&
                !threadMenu.thread.is_hidden &&
                (threadMenu.thread.kind !== "cloud" || threadMenu.thread.is_archived) && (
                  <button
                    type="button"
                    data-testid="thread-menu-batch-select"
                    onClick={() => {
                      const target = threadMenu.thread;
                      onCloseThreadMenu();
                      onStartThreadBatchSelect(target);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                  >
                    <CheckSquare className="h-3.5 w-3.5" /> {t("selectMultipleThreads")}
                  </button>
                )}
              {threadMenu.thread.kind !== "cloud" && (
                <div>
                  <button
                    type="button"
                    data-testid="thread-menu-ttl-toggle"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleThreadMenuTtlExpanded();
                    }}
                    className="hover-menu flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13.5px]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Timer
                        className="h-3.5 w-3.5 shrink-0"
                        style={{
                          color:
                            (threadMenu.thread.ttl_ms ?? 0) > 0 ? "var(--accent)" : undefined,
                        }}
                      />
                      <span className="truncate">{t("ttlContextMenuLabel")}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <span
                        className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                        style={{
                          background:
                            (threadMenu.thread.ttl_ms ?? 0) > 0
                              ? "var(--accent-soft)"
                              : "var(--bg-surface)",
                          color:
                            (threadMenu.thread.ttl_ms ?? 0) > 0
                              ? "var(--accent)"
                              : "var(--text-secondary)",
                        }}
                      >
                        {formatTtlLabel(threadMenu.thread.ttl_ms ?? 0, lang, true)}
                      </span>
                      {threadMenuTtlExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5 opacity-70" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                      )}
                    </span>
                  </button>
                  {threadMenuTtlExpanded && (
                    <div className="flex flex-wrap gap-1 px-3 pb-2 pt-0.5">
                      {TTL_PRESETS.map((preset) => {
                        const currentTtl = threadMenu.thread.ttl_ms ?? 0;
                        const isSelected = currentTtl === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            data-testid={`thread-menu-ttl-${preset}`}
                            disabled={threadTtlSavingId === threadMenu.thread.id}
                            onClick={() => {
                              const targetId = threadMenu.thread.id;
                              onCloseThreadMenu();
                              void onSetThreadTtl(targetId, preset);
                            }}
                            className="hover-menu inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-50"
                            style={{
                              background: isSelected ? "var(--accent)" : "var(--bg-surface)",
                              color: isSelected
                                ? "var(--text-on-accent)"
                                : "var(--text-primary)",
                            }}
                          >
                            {isSelected && <Check className="h-3 w-3 shrink-0" />}
                            <span>{formatTtlLabel(preset, lang, true)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
              {customFolders.length > 3 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleThreadMenuFoldersExpanded();
                  }}
                  className="hover-menu flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>{t("addToFolderCount", { count: customFolders.length })}</span>
                  {threadMenuFoldersExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                </button>
              )}
              {(customFolders.length <= 3 || threadMenuFoldersExpanded) &&
                customFolders.map((cf) => {
                  const added = cf.thread_ids.includes(threadMenu.thread.id);
                  return (
                    <button
                      key={cf.id}
                      type="button"
                      onClick={() => {
                        void onToggleThreadInFolder(cf, threadMenu.thread.id);
                        onCloseThreadMenu();
                      }}
                      className="hover-menu flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {renderFolderIcon(cf.icon, "h-3.5 w-3.5 shrink-0")}
                        <span className="truncate">{cf.name}</span>
                      </span>
                      {added && (
                        <Check
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: "var(--accent)" }}
                        />
                      )}
                    </button>
                  );
                })}
              <button
                type="button"
                onClick={() => {
                  onOpenManageFolders();
                  onCloseThreadMenu();
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13px]"
                style={{ color: "var(--accent)" }}
              >
                <FolderPlus className="h-3.5 w-3.5" /> {t("manageFoldersEllipsis")}
              </button>
              {threadMenu.thread.kind !== "cloud" && (
                <>
                  <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
                  <button
                    type="button"
                    onClick={() => {
                      const target = threadMenu.thread;
                      onCloseThreadMenu();
                      onOpenDeleteThreadDialog(target);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                    style={{ color: "var(--danger-text)" }}
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" /> {t("deleteThreadHistoryMenu")}
                  </button>
                  {threadMenu.thread.kind === "group" && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = threadMenu.thread;
                        onCloseThreadMenu();
                        onOpenLeaveGroupDialog(target);
                      }}
                      className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                      style={{ color: "var(--danger-text)" }}
                    >
                      <LogOut className="h-3.5 w-3.5 shrink-0" /> {t("groupLeaveBtn")}
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })()}

      {folderMenu && (
        <div
          ref={folderMenuRef}
          className="teza-anim-pop fixed z-50 w-52 overflow-y-auto rounded-xl py-1 shadow-2xl"
          style={{
            left: Math.max(8, Math.min(folderMenu.x, window.innerWidth - 220)),
            top: Math.max(8, Math.min(folderMenu.y, window.innerHeight - 150)),
            maxHeight: Math.max(120, window.innerHeight - 16),
            background: "var(--bg-panel-solid)",
            border: "1px solid var(--border-subtle)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              void onMarkFolderRead(`custom:${folderMenu.folder.id}`);
              onCloseFolderMenu();
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
          >
            <CheckCheck className="h-3.5 w-3.5" /> {t("markFolderAllRead")}
          </button>
          <button
            type="button"
            onClick={() => {
              onEditFolder(folderMenu.folder);
              onCloseFolderMenu();
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
          >
            <FolderPlus className="h-3.5 w-3.5" /> {t("editFolder")}
          </button>
          {folderMenuConfirmDelete ? (
            <div className="flex items-center justify-between gap-1.5 px-3 py-1.5">
              <button
                type="button"
                onClick={() => {
                  const fid = folderMenu.folder.id;
                  onCloseFolderMenu();
                  onSetFolderMenuConfirmDelete(false);
                  onConfirmDeleteFolder(fid);
                }}
                className="flex-1 rounded-lg bg-rose-600 px-2.5 py-1 text-center text-xs font-semibold text-white transition hover:bg-rose-500"
              >
                {t("deleteFolder")}?
              </button>
              <button
                type="button"
                onClick={() => onSetFolderMenuConfirmDelete(false)}
                className="hover-menu rounded-lg px-2 py-1 text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("cancel")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onSetFolderMenuConfirmDelete(true)}
              className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              style={{ color: "var(--danger-text)" }}
            >
              <Trash2 className="h-3.5 w-3.5" /> {t("deleteFolder")}
            </button>
          )}
        </div>
      )}

      {drawerContextMenu && (
        <div
          data-teza-floating-popup="true"
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[70] w-56 rounded-xl py-1 shadow-2xl"
          style={{
            left: `${drawerContextMenu.x}px`,
            top: `${drawerContextMenu.y}px`,
            background: "var(--bg-panel-solid)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              const target = drawerContextMenu.item;
              onCloseDrawerContextMenu();
              onJumpToActiveThreadMsg(target.msg_id, buildJumpHintFromMessage(target));
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
          >
            <CornerUpLeft className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("drawerCtxJumpToMsg")}</span>
          </button>

          {drawerContextMenu.tab === "links"
            ? (() => {
                const it = drawerContextMenu.item;
                const url =
                  extractFirstUrl(it.text) ||
                  extractFirstUrl(it.attachment_url || "") ||
                  extractFirstUrl(it.attachment_name || "");
                return url ? (
                  <button
                    type="button"
                    onClick={() => {
                      onCloseDrawerContextMenu();
                      onOpenExternalUrl(url);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>{t("drawerCtxOpenLink")}</span>
                  </button>
                ) : null;
              })()
            : (() => {
                const it = drawerContextMenu.item;
                const { url, previewOnly } = drawerContextMenu.tab === "media"
                  ? drawerMediaSource(it)
                  : { url: it.attachment_url, previewOnly: false };
                const normalizedUrl = normalizeMediaRequestUrl(url);
                const isExt =
                  drawerContextMenu.tab === "files" &&
                  classifyDrawerFileAction(it) === "open_external";
                if (!normalizedUrl) return null;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      onCloseDrawerContextMenu();
                      if (isExt) {
                        onOpenExternalUrl(normalizedUrl);
                      } else {
                        const name = previewOnly ? "teza-preview" : it.attachment_name || "attachment";
                        onSaveRemoteFile(normalizedUrl, name, {
                          threadId: it.thread_id,
                          msgId: it.msg_id,
                          previewOnly,
                        });
                      }
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                  >
                    {isExt ? (
                      <ExternalLink className="h-3.5 w-3.5" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>{isExt ? t("drawerCtxOpenLink") : t(previewOnly ? "drawerSavePreview" : "drawerCtxSaveFile")}</span>
                  </button>
                );
              })()}

          <button
            type="button"
            onClick={() => {
              const target = drawerContextMenu.item;
              onCloseDrawerContextMenu();
              onForwardSingleMessage(target);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
          >
            <Forward className="h-3.5 w-3.5" />
            <span>{t("drawerCtxForward")}</span>
          </button>

          {drawerContextMenu.tab !== "links" && (
            <button
              type="button"
              onClick={() => {
                const target = drawerContextMenu.item;
                onCloseDrawerContextMenu();
                void onEvictDrawerItemLocal(target);
              }}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
            >
              <HardDrive className="h-3.5 w-3.5 text-amber-400" />
              <span>{t("drawerCtxEvictLocal")}</span>
            </button>
          )}

          <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />
          <button
            type="button"
            onClick={() => {
              const target = drawerContextMenu.item;
              onCloseDrawerContextMenu();
              void onDeleteDrawerItemForMe(target);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
            style={{ color: "var(--danger-text)" }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t("drawerCtxDeleteForMe")}</span>
          </button>
        </div>
      )}

      {leaveGroupTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!leaveGroupBusy) onCloseLeaveGroupDialog();
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <LogOut className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="truncate text-[15px]">{t("groupLeaveConfirmTitle")}</span>
              </div>
              <button
                type="button"
                disabled={leaveGroupBusy}
                onClick={onCloseLeaveGroupDialog}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p
              className="mt-3 text-[13px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("groupLeaveConfirmDesc", { name: leaveGroupTarget.title })}
            </p>

            <label
              className="mt-3.5 flex cursor-pointer items-start gap-2.5 rounded-xl p-3 text-left transition"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
            >
              <input
                type="checkbox"
                checked={leaveGroupSilent}
                disabled={leaveGroupBusy}
                onChange={(e) => onSetLeaveGroupSilent(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-rose-500"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">
                  {t("groupLeaveSilentLabel")}
                </span>
                <span
                  className="mt-0.5 block text-[11.5px] leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("groupLeaveSilentHint")}
                </span>
              </span>
            </label>

            {leaveGroupError && (
              <div
                role="alert"
                className="mt-3 rounded-xl px-3 py-2 text-xs leading-snug"
                style={{
                  background: "var(--danger-bg)",
                  color: "var(--danger-text)",
                  border: "1px solid rgba(244, 63, 94, 0.35)",
                }}
              >
                {leaveGroupError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={leaveGroupBusy}
                onClick={onCloseLeaveGroupDialog}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("socialCancelBtn")}
              </button>
              <button
                type="button"
                disabled={leaveGroupBusy}
                onClick={() => void onConfirmLeaveGroup()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {leaveGroupBusy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogOut className="h-3.5 w-3.5" />
                )}
                <span>{t("groupLeaveBtn")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteForEveryoneOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!deleteForEveryoneBusy) onCloseDeleteForEveryone();
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <Trash2 className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="truncate text-[15px]">{t("deleteForEveryone")}</span>
              </div>
              <button
                type="button"
                disabled={deleteForEveryoneBusy}
                onClick={onCloseDeleteForEveryone}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p
              className="mt-3 text-[13px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("deleteForEveryoneConfirm")}
            </p>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleteForEveryoneBusy}
                onClick={onCloseDeleteForEveryone}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("socialCancelBtn")}
              </button>
              <button
                type="button"
                disabled={deleteForEveryoneBusy}
                onClick={() => void onConfirmDeleteForEveryone()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {deleteForEveryoneBusy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {deleteForEveryoneBusy ? t("deleteThreadDeletingBtn") : t("deleteForEveryone")}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteThreadTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!deleteThreadBusy) onCloseDeleteThreadDialog();
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <Trash2 className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="truncate text-[15px]">{t("deleteThreadConfirmTitle")}</span>
              </div>
              <button
                type="button"
                disabled={deleteThreadBusy}
                onClick={onCloseDeleteThreadDialog}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p
              className="mt-3 text-[13px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("deleteThreadConfirmDesc", { title: deleteThreadTarget.title })}
            </p>

            {deleteThreadError && (
              <div
                role="alert"
                className="mt-3 rounded-xl px-3 py-2 text-xs leading-snug"
                style={{
                  background: "var(--danger-bg)",
                  color: "var(--danger-text)",
                  border: "1px solid rgba(244, 63, 94, 0.35)",
                }}
              >
                {deleteThreadError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleteThreadBusy}
                onClick={onCloseDeleteThreadDialog}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("socialCancelBtn")}
              </button>
              <button
                type="button"
                disabled={deleteThreadBusy}
                onClick={() => void onConfirmDeleteThreadHistory()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {deleteThreadBusy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {deleteThreadBusy ? t("deleteThreadDeletingBtn") : t("deleteThreadConfirmBtn")}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
