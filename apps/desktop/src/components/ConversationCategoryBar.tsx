import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownCircle,
  Bookmark,
  Check,
  ChevronDown,
  Filter,
  FolderPlus,
  MessagesSquare,
  Pencil,
  Search,
  Star,
  Tag,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { BuiltInRailFolderId, ChatFolderDto, ThreadDto } from "../types";
import {
  filterCustomFoldersByQuery,
  resolveActiveDropdownCategory,
  resolvePrimarySidebarTabs,
  summarizeCustomFoldersUnread,
  type PrimarySidebarTabId,
} from "../utils/folderCategoryBar";
import { countFolderUnread } from "../utils/threadState";

interface Props {
  compact?: boolean;
  folder: string;
  folderUnreadOnly: boolean;
  canFilterCurrentFolderUnread: boolean;
  activeFolderUnreadCount: number;
  hiddenBuiltInFolders: BuiltInRailFolderId[];
  customFolders: ChatFolderDto[];
  threads: ThreadDto[];
  muteTickNow: number;
  dropdownOpen: boolean;
  onDropdownOpenChange: (open: boolean) => void;
  renderFolderIcon: (icon: string, className?: string) => ReactNode;
  onSelectFolder: (targetKey: string) => void;
  onClearCategory: () => void;
  onToggleUnreadOnly: () => void;
  onOpenFolderManager: (editing?: ChatFolderDto | null) => void;
  onOpenFolderContextMenu: (folder: ChatFolderDto, x: number, y: number) => void;
}

export default function ConversationCategoryBar({
  compact = false,
  folder,
  folderUnreadOnly,
  canFilterCurrentFolderUnread,
  activeFolderUnreadCount,
  hiddenBuiltInFolders,
  customFolders,
  threads,
  muteTickNow,
  dropdownOpen,
  onDropdownOpenChange,
  renderFolderIcon,
  onSelectFolder,
  onClearCategory,
  onToggleUnreadOnly,
  onOpenFolderManager,
  onOpenFolderContextMenu,
}: Props) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (!dropdownOpen) {
      setSearchQuery("");
      return;
    }
    if (customFolders.length >= 6) {
      window.setTimeout(() => searchInputRef.current?.focus(), 0);
    }
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      onDropdownOpenChange(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onDropdownOpenChange(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [dropdownOpen, customFolders.length, onDropdownOpenChange]);

  const primaryTabs = useMemo(
    () => resolvePrimarySidebarTabs(hiddenBuiltInFolders),
    [hiddenBuiltInFolders],
  );

  const activeDropdownCategory = useMemo(
    () => resolveActiveDropdownCategory(folder, customFolders, primaryTabs),
    [folder, customFolders, primaryTabs],
  );

  const priorityUnread = useMemo(
    () => countFolderUnread(threads, "priority", customFolders, muteTickNow),
    [threads, customFolders, muteTickNow],
  );
  const lowPriorityUnread = useMemo(
    () => countFolderUnread(threads, "low_priority", customFolders, muteTickNow),
    [threads, customFolders, muteTickNow],
  );
  const allUnread = useMemo(
    () => countFolderUnread(threads, "all", customFolders, muteTickNow),
    [threads, customFolders, muteTickNow],
  );
  const customUnreadSummary = useMemo(
    () => summarizeCustomFoldersUnread(threads, customFolders, muteTickNow),
    [threads, customFolders, muteTickNow],
  );

  const filteredCustomFolders = useMemo(
    () => filterCustomFoldersByQuery(customFolders, searchQuery),
    [customFolders, searchQuery],
  );

  const getTabMeta = (id: PrimarySidebarTabId) => {
    if (id === "priority") {
      return {
        label: t("folderPriority"),
        fullLabel: t("folderPriority"),
        badge: priorityUnread,
      };
    }
    if (id === "low_priority") {
      return {
        label: t("folderLowPriorityShort"),
        fullLabel: t("folderLowPriority"),
        badge: lowPriorityUnread,
      };
    }
    return {
      label: t("folderAll"),
      fullLabel: t("folderAll"),
      badge: allUnread,
    };
  };

  const renderDropdownMenu = () => {
    if (!dropdownOpen) return null;
    const showAllInMenu = !hiddenBuiltInFolders.includes("all");
    const showLowPriorityInMenu = !hiddenBuiltInFolders.includes("low_priority");
    const showCloudInMenu = !hiddenBuiltInFolders.includes("cloud");
    const builtInItems: {
      key: string;
      label: string;
      icon: ReactNode;
      badge: number;
      show: boolean;
    }[] = [
      {
        key: "all",
        label: t("folderAll"),
        icon: <MessagesSquare className="h-3.5 w-3.5 shrink-0" />,
        badge: allUnread,
        show: showAllInMenu,
      },
      {
        key: "priority",
        label: t("folderPriority"),
        icon: <Star className="h-3.5 w-3.5 shrink-0" />,
        badge: priorityUnread,
        show: true,
      },
      {
        key: "low_priority",
        label: t("folderLowPriority"),
        icon: <ArrowDownCircle className="h-3.5 w-3.5 shrink-0" />,
        badge: lowPriorityUnread,
        show: showLowPriorityInMenu,
      },
      {
        key: "cloud",
        label: t("folderCloud"),
        icon: <Bookmark className="h-3.5 w-3.5 shrink-0" />,
        badge: 0,
        show: showCloudInMenu,
      },
    ];

    return (
      <div
        data-teza-floating-popup="1"
        data-testid="category-dropdown-menu"
        className={`teza-anim-pop absolute top-full z-40 mt-1.5 flex w-64 flex-col overflow-hidden rounded-xl shadow-2xl ${
          compact ? "left-0" : "right-0"
        }`}
        style={{
          maxHeight: "min(440px, calc(100vh - 170px))",
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {customFolders.length >= 6 && (
          <div className="p-2 pb-1.5" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
            <div
              className="flex items-center gap-1.5 rounded-lg px-2 py-1"
              style={{ background: "var(--bg-surface)" }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("categoryDropdownSearchPlaceholder")}
                className="w-full min-w-0 bg-transparent text-xs outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="shrink-0 rounded p-0.5 hover:opacity-80"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {!searchQuery.trim() && (
            <>
              <div
                className="px-3 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("categoryDropdownQuickViewsHeading")}
              </div>
              {builtInItems
                .filter((item) => item.show)
                .map((item) => {
                  const isActive = folder === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-testid={`category-option-${item.key}`}
                      onClick={() => {
                        onSelectFolder(item.key);
                        onDropdownOpenChange(false);
                      }}
                      className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] transition"
                      style={{
                        background: isActive ? "var(--accent-soft)" : undefined,
                        color: isActive ? "var(--accent)" : "var(--text-primary)",
                        fontWeight: isActive ? 600 : 400,
                      }}
                    >
                      {item.icon}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.badge > 0 && (
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                          style={{
                            background: isActive ? "var(--accent)" : "var(--bg-surface)",
                            color: isActive ? "var(--text-on-accent)" : "var(--text-secondary)",
                          }}
                        >
                          {item.badge > 99 ? "99+" : item.badge}
                        </span>
                      )}
                      {isActive && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}

              {canFilterCurrentFolderUnread && (
                <button
                  type="button"
                  data-testid="category-dropdown-unread-toggle"
                  onClick={() => {
                    onToggleUnreadOnly();
                    onDropdownOpenChange(false);
                  }}
                  className="hover-menu mt-0.5 flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] transition"
                  style={{
                    color: folderUnreadOnly ? "var(--accent)" : "var(--text-secondary)",
                    fontWeight: folderUnreadOnly ? 600 : 500,
                  }}
                >
                  <Filter className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{t("categoryDropdownUnreadOnly")}</span>
                  {activeFolderUnreadCount > 0 && (
                    <span
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      {activeFolderUnreadCount > 99 ? "99+" : activeFolderUnreadCount}
                    </span>
                  )}
                  {folderUnreadOnly && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
              )}

              <div className="my-1.5 h-px w-full" style={{ background: "var(--border-subtle)" }} />
            </>
          )}

          <div className="flex items-center justify-between px-3 pb-1 pt-0.5">
            <span
              className="text-[10.5px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("categoryDropdownCustomHeading")}
            </span>
            {customFolders.length > 0 && (
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
              >
                {customFolders.length}
              </span>
            )}
          </div>

          {customFolders.length === 0 ? (
            <div className="px-3 py-2 text-xs italic" style={{ color: "var(--text-secondary)" }}>
              {t("categoryDropdownEmpty")}
            </div>
          ) : filteredCustomFolders.length === 0 ? (
            <div className="px-3 py-2 text-xs italic" style={{ color: "var(--text-secondary)" }}>
              {t("categoryDropdownNoSearchMatch")}
            </div>
          ) : (
            filteredCustomFolders.map((cf) => {
              const sel = `custom:${cf.id}`;
              const isActive = folder === sel;
              const badge = customUnreadSummary.perFolder[cf.id] ?? 0;
              return (
                <div
                  key={cf.id}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onDropdownOpenChange(false);
                    onOpenFolderContextMenu(cf, e.clientX, e.clientY);
                  }}
                  className="group hover-menu flex w-full items-center gap-1.5 px-2 py-1 transition"
                  style={{
                    background: isActive ? "var(--accent-soft)" : undefined,
                    color: isActive ? "var(--accent)" : "var(--text-primary)",
                  }}
                >
                  <button
                    type="button"
                    data-testid={`category-option-custom-${cf.id}`}
                    title={`${cf.name} (${t("folderRightClickHint")})`}
                    onClick={() => {
                      onSelectFolder(sel);
                      onDropdownOpenChange(false);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 px-1 py-0.5 text-left text-[13px]"
                    style={{ fontWeight: isActive ? 600 : 400 }}
                  >
                    {renderFolderIcon(cf.icon, "h-3.5 w-3.5 shrink-0")}
                    <span className="min-w-0 flex-1 truncate">{cf.name}</span>
                    {badge > 0 && (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                        style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                      >
                        {badge > 99 ? "99+" : badge}
                      </span>
                    )}
                    {isActive && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                  <button
                    type="button"
                    title={t("editFolder")}
                    aria-label={t("editFolder")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDropdownOpenChange(false);
                      onOpenFolderManager(cf);
                    }}
                    className="shrink-0 rounded-md p-1 opacity-0 transition hover:opacity-100 group-hover:opacity-75 focus:opacity-100"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="p-1.5" style={{ borderTop: "1px solid var(--border-subtle)" }}>
          <button
            type="button"
            data-testid="category-manage-btn"
            onClick={() => {
              onDropdownOpenChange(false);
              onOpenFolderManager(null);
            }}
            className="hover-menu flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition"
            style={{ color: "var(--accent)" }}
          >
            <FolderPlus className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t("categoryDropdownManageBtn")}</span>
          </button>
        </div>
      </div>
    );
  };

  if (compact) {
    const hasActiveCategory = activeDropdownCategory !== null;
    const badgeCount = customUnreadSummary.uniqueUnreadMessages;
    return (
      <div ref={rootRef} className="relative flex justify-center">
        <button
          type="button"
          data-testid="category-dropdown-trigger-compact"
          onClick={() => onDropdownOpenChange(!dropdownOpen)}
          title={
            activeDropdownCategory?.kind === "custom"
              ? activeDropdownCategory.folder.name
              : t("categoryDropdownLabel")
          }
          aria-label={t("categoryDropdownLabel")}
          className="hover-menu relative flex h-9 w-9 items-center justify-center rounded-xl transition"
          style={{
            background: hasActiveCategory || dropdownOpen ? "var(--accent-soft)" : "var(--bg-surface)",
            color: hasActiveCategory || dropdownOpen ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          {activeDropdownCategory?.kind === "custom" ? (
            renderFolderIcon(activeDropdownCategory.folder.icon, "h-4 w-4")
          ) : (
            <Tag className="h-4 w-4" />
          )}
          {!hasActiveCategory && badgeCount > 0 && (
            <span
              className="absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
            >
              {badgeCount > 99 ? "99+" : badgeCount}
            </span>
          )}
        </button>
        {renderDropdownMenu()}
      </div>
    );
  }

  const activeCategoryLabel =
    activeDropdownCategory?.kind === "custom"
      ? activeDropdownCategory.folder.name
      : activeDropdownCategory?.kind === "all"
        ? t("folderAll")
        : activeDropdownCategory?.kind === "cloud"
          ? t("folderCloud")
          : null;

  const activeCategoryIcon =
    activeDropdownCategory?.kind === "custom" ? (
      renderFolderIcon(activeDropdownCategory.folder.icon, "h-3 w-3 shrink-0")
    ) : activeDropdownCategory?.kind === "all" ? (
      <MessagesSquare className="h-3 w-3 shrink-0" />
    ) : activeDropdownCategory?.kind === "cloud" ? (
      <Bookmark className="h-3 w-3 shrink-0" />
    ) : null;

  return (
    <div
      ref={rootRef}
      data-testid="conversation-category-bar"
      className="relative mt-2 flex items-center justify-between gap-1.5 pb-1.5"
      style={{ borderBottom: "1px solid var(--border-subtle)" }}
    >
      {/* Left: 1-click primary tabs (`Ưu tiên` · `Khác`) */}
      <div className="flex min-w-0 items-center gap-1">
        {primaryTabs.map((tabId) => {
          const meta = getTabMeta(tabId);
          const isActive = folder === tabId;
          const isUnreadFiltered = isActive && folderUnreadOnly;
          const tooltip = isActive
            ? isUnreadFiltered
              ? t("railUnreadHintActive", { label: meta.fullLabel })
              : t("railUnreadHintClickToFilter", { label: meta.fullLabel })
            : meta.fullLabel;
          return (
            <button
              key={tabId}
              type="button"
              data-testid={`primary-folder-tab-${tabId}`}
              title={tooltip}
              onClick={() => {
                onDropdownOpenChange(false);
                onSelectFolder(tabId);
              }}
              className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] transition"
              style={{
                background: isActive ? "var(--accent-soft)" : "transparent",
                color: isActive ? "var(--accent)" : "var(--text-secondary)",
                fontWeight: isActive ? 600 : 500,
                boxShadow: isUnreadFiltered ? "inset 0 0 0 1px var(--accent)" : undefined,
              }}
            >
              <span className="truncate">{meta.label}</span>
              {isUnreadFiltered && <Filter className="h-2.5 w-2.5 shrink-0" />}
              {meta.badge > 0 && (
                <span
                  className="min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                  style={{
                    background: isActive ? "var(--accent)" : "var(--bg-surface)",
                    color: isActive ? "var(--text-on-accent)" : "var(--text-secondary)",
                  }}
                >
                  {meta.badge > 99 ? "99+" : meta.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Right: `Phân loại ▾` dropdown trigger or active `[Icon] Tên thẻ ×` pill */}
      <div className="flex min-w-0 shrink-0 items-center">
        {activeCategoryLabel ? (
          <div
            className="inline-flex max-w-[148px] items-center overflow-hidden rounded-lg text-[12px] font-semibold"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
              border: "1px solid var(--accent)",
            }}
          >
            <button
              type="button"
              data-testid="category-dropdown-trigger"
              title={activeCategoryLabel}
              onClick={() => onDropdownOpenChange(!dropdownOpen)}
              className="inline-flex min-w-0 items-center gap-1 py-0.5 pl-2 pr-1 transition hover:opacity-85"
            >
              {activeCategoryIcon}
              <span className="truncate">{activeCategoryLabel}</span>
              <ChevronDown
                className={`h-3 w-3 shrink-0 transition-transform ${dropdownOpen ? "rotate-180" : ""}`}
              />
            </button>
            <button
              type="button"
              data-testid="category-clear-btn"
              title={t("categoryClearFilterTitle")}
              aria-label={t("categoryClearFilterTitle")}
              onClick={(e) => {
                e.stopPropagation();
                onDropdownOpenChange(false);
                onClearCategory();
              }}
              className="inline-flex shrink-0 items-center justify-center px-1.5 py-1 transition hover:opacity-75"
              style={{ borderLeft: "1px solid var(--border-subtle)" }}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-testid="category-dropdown-trigger"
            title={t("categoryDropdownTooltip")}
            onClick={() => onDropdownOpenChange(!dropdownOpen)}
            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium transition"
            style={{
              background: dropdownOpen ? "var(--accent-soft)" : "var(--bg-surface)",
              color: dropdownOpen ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            <Tag className="h-3 w-3 shrink-0" />
            <span>{t("categoryDropdownLabel")}</span>
            {customUnreadSummary.uniqueUnreadMessages > 0 && (
              <span
                className="min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                {customUnreadSummary.uniqueUnreadMessages > 99
                  ? "99+"
                  : customUnreadSummary.uniqueUnreadMessages}
              </span>
            )}
            <ChevronDown
              className={`h-3 w-3 shrink-0 transition-transform ${dropdownOpen ? "rotate-180" : ""}`}
            />
          </button>
        )}
      </div>

      {renderDropdownMenu()}
    </div>
  );
}
