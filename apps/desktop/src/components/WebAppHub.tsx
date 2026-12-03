import { useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Blocks,
  Check,
  Download,
  ExternalLink,
  FileCode2,
  FolderUp,
  Globe,
  Maximize2,
  MonitorSmartphone,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Shield,
  Sparkles,
  Store,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useI18n, type TranslationKey } from "../i18n";
import type { MiniAppInstallDto, MiniAppManifestDto } from "../types";
import {
  hasNetworkAccess,
  loadCustomMiniAppStoreUrl,
  saveCustomMiniAppStoreUrl,
} from "../utils/miniAppBridge";
import { matchesSearchQuery } from "../utils/searchNormalize";
import {
  extractWebAppDomain,
  normalizeWebUrl,
  type WebAppItem,
  type WebAppOpenMode,
  type WebAppsConfig,
} from "../utils/webApps";
import { WEBAPP_ICON_OPTIONS, renderWebAppIcon } from "./WebAppWorkspace";

export type MiniAppsHubTab = "miniapps" | "store" | "webapps";
type StoreCategoryId = "all" | "personal" | "group" | "hr" | "business" | "utility";

interface StoreCatalogEntry {
  id: string;
  name: string;
  author: string;
  version: string;
  category: Exclude<StoreCategoryId, "all">;
  scope: "personal" | "group" | "both";
  descriptionKey: TranslationKey;
  permissions: string[];
  builtin: boolean;
}

const STORE_CATALOG_ENTRIES: readonly StoreCatalogEntry[] = [
  {
    id: "vn.teza.thread-notes",
    name: "Ghi chú & Việc cần làm",
    author: "Teza Official",
    version: "1.0.0",
    category: "personal",
    scope: "personal",
    descriptionKey: "miniAppStoreDescThreadNotes",
    permissions: ["theme:read", "storage:local", "thread:context", "messages:selection", "composer:insert"],
    builtin: true,
  },
  {
    id: "vn.teza.quick-quote",
    name: "Mẫu trả lời nhanh & Báo giá",
    author: "Teza Official",
    version: "1.0.0",
    category: "business",
    scope: "personal",
    descriptionKey: "miniAppStoreDescQuickQuote",
    permissions: ["theme:read", "storage:local", "composer:insert"],
    builtin: true,
  },
  {
    id: "vn.teza.bill-split",
    name: "Chia tiền & Tính nhanh",
    author: "Teza Official",
    version: "1.0.0",
    category: "utility",
    scope: "personal",
    descriptionKey: "miniAppStoreDescBillSplit",
    permissions: ["theme:read", "storage:local", "composer:insert"],
    builtin: true,
  },
  {
    id: "vn.teza.overtime-register",
    name: "Đăng ký tăng ca",
    author: "Teza Official",
    version: "1.0.0",
    category: "hr",
    scope: "group",
    descriptionKey: "miniAppStoreDescOvertime",
    permissions: ["theme:read", "group:info", "group:db", "composer:insert", "chat:post_summary", "ui:export_csv"],
    builtin: true,
  },
];

interface Props {
  config: WebAppsConfig;
  lastActiveId?: string | null;
  topSlot?: ReactNode;
  initialTab?: MiniAppsHubTab;
  miniApps?: MiniAppInstallDto[];
  miniAppsLoading?: boolean;
  activeMiniAppId?: string | null;
  activeGroupId?: string | null;
  activeGroupTitle?: string | null;
  canBuildWithAi?: boolean;
  onChangeConfig: (next: WebAppsConfig) => void;
  onLaunch: (item: WebAppItem) => void;
  onOpenExternal: (url: string) => void;
  onCloseToChat: () => void;
  onRefreshMiniApps?: () => void;
  onLaunchMiniApp?: (appId: string, mode: "side-panel" | "full") => void;
  onToggleMiniAppEnabled?: (appId: string, enabled: boolean) => Promise<void> | void;
  onUninstallMiniApp?: (appId: string) => Promise<void> | void;
  onInstallLocalMiniApp?: () => Promise<void> | void;
  onExportSkillMd?: () => Promise<void> | void;
  onInspectMiniAppPermissions?: (manifest: MiniAppManifestDto, sha256?: string) => void;
  onInstallStoreAppToGroup?: (appId: string) => Promise<void> | void;
  onBuildMiniAppWithAi?: () => void;
}

export function WebAppHub({
  config,
  lastActiveId = null,
  topSlot,
  initialTab = "miniapps",
  miniApps = [],
  miniAppsLoading = false,
  activeMiniAppId = null,
  activeGroupId = null,
  activeGroupTitle = null,
  canBuildWithAi = false,
  onChangeConfig,
  onLaunch,
  onOpenExternal,
  onCloseToChat,
  onRefreshMiniApps,
  onLaunchMiniApp,
  onToggleMiniAppEnabled,
  onUninstallMiniApp,
  onInstallLocalMiniApp,
  onExportSkillMd,
  onInspectMiniAppPermissions,
  onInstallStoreAppToGroup,
  onBuildMiniAppWithAi,
}: Props) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<MiniAppsHubTab>(initialTab);

  // Mini Apps tab state
  const [miniAppQuery, setMiniAppQuery] = useState("");
  const [busyMiniAppId, setBusyMiniAppId] = useState<string | null>(null);
  const [installingLocal, setInstallingLocal] = useState(false);
  const [exportingSkill, setExportingSkill] = useState(false);

  // Store tab state
  const [storeQuery, setStoreQuery] = useState("");
  const [storeCategory, setStoreCategory] = useState<StoreCategoryId>("all");
  const [customStoreUrl, setCustomStoreUrl] = useState<string>(() => loadCustomMiniAppStoreUrl());
  const [storeUrlFeedback, setStoreUrlFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  // Legacy Web Apps tab state (100% preserved)
  const [query, setQuery] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [icon, setIcon] = useState("globe");
  const [openMode, setOpenMode] = useState<WebAppOpenMode>("embedded");
  const [formError, setFormError] = useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setUrl("");
    setIcon("globe");
    setOpenMode("embedded");
    setFormError(null);
    setFormOpen(false);
  };

  const openAddForm = () => {
    setEditingId(null);
    setName("");
    setUrl("");
    setIcon("globe");
    setOpenMode("embedded");
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (item: WebAppItem) => {
    setEditingId(item.id);
    setName(item.name);
    setUrl(item.url);
    setIcon(item.icon || "globe");
    setOpenMode(item.openMode);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const normalizedUrl = normalizeWebUrl(url);
    if (!cleanName) {
      setFormError(t("webappErrNoName"));
      return;
    }
    if (!normalizedUrl) {
      setFormError(t("webappErrBadUrl"));
      return;
    }

    if (editingId) {
      const nextItems = config.items.map((x) =>
        x.id === editingId
          ? { ...x, name: cleanName, url: normalizedUrl, icon, openMode }
          : x,
      );
      onChangeConfig({ ...config, items: nextItems });
    } else {
      const nextItem: WebAppItem = {
        id: `wa-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        url: normalizedUrl,
        icon,
        openMode,
      };
      onChangeConfig({ ...config, enabled: true, items: [...config.items, nextItem] });
    }
    resetForm();
  };

  const handleDelete = (item: WebAppItem) => {
    onChangeConfig({
      ...config,
      items: config.items.filter((x) => x.id !== item.id),
    });
    if (editingId === item.id) {
      resetForm();
    }
  };

  const handleInstallLocalClick = async () => {
    if (!onInstallLocalMiniApp || installingLocal) return;
    setInstallingLocal(true);
    try {
      await onInstallLocalMiniApp();
    } finally {
      setInstallingLocal(false);
    }
  };

  const handleExportSkillClick = async () => {
    if (!onExportSkillMd || exportingSkill) return;
    setExportingSkill(true);
    try {
      await onExportSkillMd();
    } finally {
      setExportingSkill(false);
    }
  };

  const handleToggleEnabledClick = async (app: MiniAppInstallDto) => {
    if (!onToggleMiniAppEnabled || busyMiniAppId) return;
    setBusyMiniAppId(app.app_id);
    try {
      await onToggleMiniAppEnabled(app.app_id, !app.enabled);
    } finally {
      setBusyMiniAppId(null);
    }
  };

  const handleUninstallClick = async (app: MiniAppInstallDto) => {
    if (!onUninstallMiniApp || busyMiniAppId) return;
    setBusyMiniAppId(app.app_id);
    try {
      await onUninstallMiniApp(app.app_id);
    } finally {
      setBusyMiniAppId(null);
    }
  };

  const handleSaveCustomStoreUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = customStoreUrl.trim();
    if (!raw) {
      saveCustomMiniAppStoreUrl("");
      setStoreUrlFeedback({ tone: "ok", text: t("miniAppStoreUrlCleared") });
      return;
    }
    const normalized = normalizeWebUrl(raw);
    if (!normalized) {
      setStoreUrlFeedback({ tone: "error", text: t("miniAppStoreUrlInvalid") });
      return;
    }
    setCustomStoreUrl(normalized);
    saveCustomMiniAppStoreUrl(normalized);
    setStoreUrlFeedback({ tone: "ok", text: t("miniAppStoreUrlSaved") });
  };

  const filteredMiniApps = useMemo(() => {
    const q = miniAppQuery.trim();
    if (!q) return miniApps;
    return miniApps.filter((app) =>
      matchesSearchQuery(
        `${app.manifest.name}\n${app.app_id}\n${app.manifest.author}\n${app.manifest.description}`,
        q,
      ),
    );
  }, [miniApps, miniAppQuery]);

  const installedIds = useMemo(() => new Set(miniApps.map((m) => m.app_id)), [miniApps]);

  const filteredStoreEntries = useMemo(() => {
    const q = storeQuery.trim();
    return STORE_CATALOG_ENTRIES.filter((entry) => {
      if (storeCategory !== "all" && entry.category !== storeCategory) {
        if (!(storeCategory === "group" && entry.scope === "group")) {
          return false;
        }
      }
      if (!q) return true;
      return matchesSearchQuery(
        `${entry.name}\n${entry.id}\n${entry.author}\n${t(entry.descriptionKey)}`,
        q,
      );
    });
  }, [storeCategory, storeQuery, t]);

  const filteredWebApps = useMemo(() => {
    const q = query.trim();
    if (!q) return config.items;
    return config.items.filter((item) =>
      matchesSearchQuery(`${item.name}\n${item.url}\n${extractWebAppDomain(item.url)}`, q),
    );
  }, [config.items, query]);

  const scopeBadgeLabel = (scope: string): string => {
    if (scope === "group") return t("miniAppScopeGroup");
    if (scope === "both") return t("miniAppScopeBoth");
    return t("miniAppScopePersonal");
  };

  return (
    <div
      className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-stage)" }}
    >
      {topSlot}
      <header
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3.5"
        style={{
          background: "var(--bg-sidebar)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <Blocks className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[16px] font-bold">{t("miniAppsHubTitle")}</h1>
            <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("miniAppsHubSubtitle", {
                miniCount: miniApps.length,
                webCount: config.items.length,
              })}
            </p>
          </div>
        </div>

        {/* 3 Unified Hub Tabs */}
        <div
          role="tablist"
          aria-label={t("miniAppsHubTitle")}
          className="flex items-center gap-1 rounded-xl p-1 text-xs font-semibold"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {(
            [
              { id: "miniapps", label: t("miniAppsTabInstalled"), icon: Blocks, count: miniApps.length },
              { id: "store", label: t("miniAppsTabStore"), icon: Store, count: STORE_CATALOG_ENTRIES.length },
              { id: "webapps", label: t("miniAppsTabWebApps"), icon: Globe, count: config.items.length },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`miniapps-hub-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition"
                style={{
                  background: active ? "var(--accent)" : "transparent",
                  color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                }}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tab.label}</span>
                <span
                  className="rounded-full px-1.5 py-0.5 text-[10px] leading-none"
                  style={{
                    background: active ? "rgba(0,0,0,0.18)" : "var(--chip-bg)",
                    color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                  }}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {activeTab === "webapps" && (
            <button
              type="button"
              onClick={() => (formOpen && !editingId ? resetForm() : openAddForm())}
              className="tf-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <Plus className="h-4 w-4" />
              <span>{t("webappAddTitle")}</span>
            </button>
          )}
          {activeTab === "miniapps" && onRefreshMiniApps && (
            <button
              type="button"
              onClick={onRefreshMiniApps}
              title={t("miniAppReloadTitle")}
              className="hover-surface rounded-xl p-2 transition"
              style={{ color: "var(--text-secondary)", background: "var(--bg-surface)" }}
            >
              <RefreshCw className={`h-4 w-4 ${miniAppsLoading ? "animate-spin" : ""}`} />
            </button>
          )}
          <button
            type="button"
            onClick={onCloseToChat}
            title={t("returnToChat")}
            className="hover-surface rounded-xl p-2 transition"
            style={{ color: "var(--text-secondary)", background: "var(--bg-surface)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-5xl space-y-5">
          {/* ==================== TAB 1: MINI APPS ==================== */}
          {activeTab === "miniapps" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div
                  className="flex min-w-[220px] flex-1 items-center gap-2.5 rounded-xl px-3.5 py-2"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  <input
                    value={miniAppQuery}
                    onChange={(e) => setMiniAppQuery(e.target.value)}
                    placeholder={t("miniAppsSearchPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                  {miniAppQuery && (
                    <button
                      type="button"
                      onClick={() => setMiniAppQuery("")}
                      className="hover-menu rounded p-1"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onInstallLocalMiniApp && (
                    <button
                      type="button"
                      disabled={installingLocal}
                      onClick={() => void handleInstallLocalClick()}
                      className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      <FolderUp className="h-3.5 w-3.5" />
                      <span>{t("miniAppInstallLocalBtn")}</span>
                    </button>
                  )}
                  {onExportSkillMd && (
                    <button
                      type="button"
                      disabled={exportingSkill}
                      onClick={() => void handleExportSkillClick()}
                      className="hover-surface inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <FileCode2 className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                      <span>{t("miniAppExportSkillBtn")}</span>
                    </button>
                  )}
                  {canBuildWithAi && onBuildMiniAppWithAi && (
                    <button
                      type="button"
                      onClick={onBuildMiniAppWithAi}
                      className="hover-surface inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{t("miniAppBuildWithAiBtn")}</span>
                    </button>
                  )}
                </div>
              </div>

              {filteredMiniApps.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center rounded-2xl px-6 py-16 text-center"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px dashed var(--border-subtle)",
                  }}
                >
                  <div
                    className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <Blocks className="h-7 w-7" />
                  </div>
                  <div className="text-base font-semibold">{t("miniAppsEmptyTitle")}</div>
                  <p
                    className="mt-1 max-w-md text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("miniAppsEmptySubtitle")}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {filteredMiniApps.map((app) => {
                    const isRunning = activeMiniAppId === app.app_id;
                    const isBuiltin = Boolean(app.is_builtin || app.source === "builtin");
                    const hasNet = hasNetworkAccess(app.manifest);
                    const isBusy = busyMiniAppId === app.app_id;
                    return (
                      <div
                        key={app.app_id}
                        className="group relative flex flex-col justify-between gap-3 rounded-2xl p-4 text-left transition"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: isRunning
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                          opacity: app.enabled ? 1 : 0.72,
                        }}
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-3">
                              <div
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                              >
                                {app.scope === "group" ? (
                                  <Users className="h-5 w-5" />
                                ) : (
                                  <Blocks className="h-5 w-5" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[14.5px] font-semibold">
                                    {app.manifest.name}
                                  </span>
                                  {isRunning && (
                                    <span
                                      className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold"
                                      style={{
                                        background: "var(--accent-soft)",
                                        color: "var(--accent)",
                                      }}
                                    >
                                      {t("webappRunningBadge")}
                                    </span>
                                  )}
                                </div>
                                <div
                                  className="truncate text-[11.5px]"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  v{app.version} · {app.manifest.author}
                                </div>
                              </div>
                            </div>

                            {/* Enable / disable switch */}
                            {onToggleMiniAppEnabled && (
                              <button
                                type="button"
                                role="switch"
                                aria-checked={app.enabled}
                                disabled={isBusy}
                                onClick={() => void handleToggleEnabledClick(app)}
                                title={
                                  app.enabled
                                    ? t("miniAppDisableTitle")
                                    : t("miniAppEnableTitle")
                                }
                                className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50"
                                style={{
                                  background: app.enabled ? "var(--accent)" : "var(--chip-bg)",
                                }}
                              >
                                <span
                                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                                    app.enabled ? "translate-x-[18px]" : "translate-x-[3px]"
                                  }`}
                                />
                              </button>
                            )}
                          </div>

                          <p
                            className="line-clamp-2 text-xs leading-relaxed"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {app.manifest.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-semibold">
                            <span
                              className="rounded-full px-2 py-0.5"
                              style={{
                                background: "var(--bg-surface)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {scopeBadgeLabel(app.scope)}
                            </span>
                            <span
                              className="rounded-full px-2 py-0.5"
                              style={{
                                background: isBuiltin ? "var(--accent-soft)" : "var(--chip-bg)",
                                color: isBuiltin ? "var(--accent)" : "var(--text-secondary)",
                              }}
                            >
                              {isBuiltin ? t("miniAppSourceBuiltin") : t("miniAppSourceLocal")}
                            </span>
                            {hasNet && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  background: "var(--danger-bg)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                <AlertTriangle className="h-3 w-3" />
                                {t("miniAppPermBadgeNetwork")}
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          <div className="flex items-center gap-1">
                            {onInspectMiniAppPermissions && (
                              <button
                                type="button"
                                onClick={() =>
                                  onInspectMiniAppPermissions(app.manifest, app.sha256)
                                }
                                title={t("miniAppPermissionsTitle")}
                                className="hover-menu rounded-lg p-1.5"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                <Shield className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {!isBuiltin && onUninstallMiniApp && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUninstallClick(app)}
                                title={t("miniAppUninstallBtn")}
                                className="hover-menu rounded-lg p-1.5 disabled:opacity-50"
                                style={{ color: "var(--danger-text)" }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {onLaunchMiniApp && (
                              <>
                                <button
                                  type="button"
                                  disabled={!app.enabled}
                                  onClick={() => onLaunchMiniApp(app.app_id, "side-panel")}
                                  className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-40"
                                  style={{
                                    background: "var(--accent-soft)",
                                    color: "var(--accent)",
                                  }}
                                >
                                  <PanelRightOpen className="h-3.5 w-3.5" />
                                  <span>{t("miniAppLaunchSidePanelBtn")}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={!app.enabled}
                                  onClick={() => onLaunchMiniApp(app.app_id, "full")}
                                  title={t("miniAppLaunchFullBtn")}
                                  className="hover-menu inline-flex items-center justify-center rounded-lg p-1.5 disabled:opacity-40"
                                  style={{
                                    background: "var(--bg-surface)",
                                    color: "var(--text-secondary)",
                                  }}
                                >
                                  <Maximize2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ==================== TAB 2: KHO ỨNG DỤNG (STORE SCAFFOLD) ==================== */}
          {activeTab === "store" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div
                  className="flex min-w-[220px] flex-1 items-center gap-2.5 rounded-xl px-3.5 py-2"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  <input
                    value={storeQuery}
                    onChange={(e) => setStoreQuery(e.target.value)}
                    placeholder={t("miniAppStoreSearchPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                  {storeQuery && (
                    <button
                      type="button"
                      onClick={() => setStoreQuery("")}
                      className="hover-menu rounded p-1"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: "all", label: t("miniAppStoreCatAll") },
                      { id: "personal", label: t("miniAppStoreCatPersonal") },
                      { id: "group", label: t("miniAppStoreCatGroup") },
                      { id: "hr", label: t("miniAppStoreCatHr") },
                      { id: "business", label: t("miniAppStoreCatBusiness") },
                      { id: "utility", label: t("miniAppStoreCatUtility") },
                    ] as const
                  ).map((cat) => {
                    const active = storeCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setStoreCategory(cat.id)}
                        className="rounded-full px-3 py-1 text-xs font-semibold transition"
                        style={{
                          background: active ? "var(--accent)" : "var(--bg-sidebar)",
                          color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {cat.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Built-in & Official Catalog Grid */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredStoreEntries.map((entry) => {
                  const installed = installedIds.has(entry.id);
                  return (
                    <div
                      key={entry.id}
                      className="flex flex-col justify-between gap-3 rounded-2xl p-4"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-3">
                            <div
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                            >
                              {entry.scope === "group" ? (
                                <Users className="h-5 w-5" />
                              ) : (
                                <Blocks className="h-5 w-5" />
                              )}
                            </div>
                            <div>
                              <div className="text-[14.5px] font-semibold">{entry.name}</div>
                              <div
                                className="text-[11.5px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {entry.author} · v{entry.version} · {scopeBadgeLabel(entry.scope)}
                              </div>
                            </div>
                          </div>
                          {installed && (
                            <span
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold"
                              style={{
                                background: "rgba(34, 197, 94, 0.16)",
                                color: "var(--status-success-text)",
                              }}
                            >
                              <Check className="h-3 w-3" />
                              {t("miniAppStoreInstalledBadge")}
                            </span>
                          )}
                        </div>

                        <p
                          className="text-xs leading-relaxed"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t(entry.descriptionKey)}
                        </p>

                        <div className="flex flex-wrap gap-1">
                          {entry.permissions.map((perm) => (
                            <span
                              key={perm}
                              className="rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                              style={{
                                background: "var(--bg-surface)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {perm}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div
                        className="flex flex-wrap items-center justify-end gap-2 border-t pt-2.5"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        {entry.scope === "group" && activeGroupId && onInstallStoreAppToGroup && (
                          <button
                            type="button"
                            onClick={() => void onInstallStoreAppToGroup(entry.id)}
                            className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--text-primary)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            <Download className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                            <span>
                              {t("miniAppStoreInstallToGroupBtn", {
                                group: activeGroupTitle || activeGroupId,
                              })}
                            </span>
                          </button>
                        )}
                        {onLaunchMiniApp && (
                          <button
                            type="button"
                            onClick={() => onLaunchMiniApp(entry.id, "side-panel")}
                            className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold"
                          >
                            <PanelRightOpen className="h-3.5 w-3.5" />
                            <span>{t("miniAppLaunchSidePanelBtn")}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Custom Enterprise / Internal Store Registry URL Slot (Phase 3 ready) */}
              <form
                onSubmit={handleSaveCustomStoreUrl}
                className="space-y-2.5 rounded-2xl p-4"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Store className="h-4 w-4" style={{ color: "var(--accent)" }} />
                    <span>{t("miniAppStoreCustomUrlTitle")}</span>
                  </div>
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    {t("miniAppStorePhase3Badge")}
                  </span>
                </div>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {t("miniAppStoreCustomUrlDesc")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={customStoreUrl}
                    onChange={(e) => {
                      setCustomStoreUrl(e.target.value);
                      setStoreUrlFeedback(null);
                    }}
                    placeholder={t("miniAppStoreCustomUrlPlaceholder")}
                    className="min-w-[220px] flex-1 rounded-xl px-3 py-2 font-mono text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <button
                    type="submit"
                    className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{t("save")}</span>
                  </button>
                </div>
                {storeUrlFeedback && (
                  <div
                    className="rounded-xl px-3 py-1.5 text-xs"
                    style={
                      storeUrlFeedback.tone === "error"
                        ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
                        : { background: "var(--accent-soft)", color: "var(--accent)" }
                    }
                  >
                    {storeUrlFeedback.text}
                  </div>
                )}
              </form>
            </>
          )}

          {/* ==================== TAB 3: WEB APPS (100% PRESERVED) ==================== */}
          {activeTab === "webapps" && (
            <>
              {formOpen && (
                <form
                  onSubmit={handleSubmitForm}
                  className="space-y-3 rounded-2xl p-4 shadow-lg"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-semibold">
                      {editingId ? t("webappEditTitle") : t("webappAddTitle")}
                    </div>
                    <button
                      type="button"
                      onClick={resetForm}
                      className="hover-menu rounded-lg p-1"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t("webappNamePlaceholder")}
                      className="rounded-xl px-3 py-2 text-sm outline-none"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                    <input
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder={t("webappUrlPlaceholder")}
                      className="rounded-xl px-3 py-2 text-sm outline-none"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap gap-1">
                      {WEBAPP_ICON_OPTIONS.map((opt) => {
                        const active = icon === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.label}
                            onClick={() => setIcon(opt.id)}
                            className="rounded-lg p-2 transition"
                            style={{
                              background: active ? "var(--accent)" : "var(--bg-surface)",
                              color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                            }}
                          >
                            <opt.icon className="h-4 w-4" />
                          </button>
                        );
                      })}
                    </div>

                    <div
                      className="flex items-center gap-1 rounded-xl p-1 text-xs font-medium"
                      style={{ background: "var(--bg-surface)" }}
                    >
                      {(
                        [
                          { id: "embedded", label: t("webappModeEmbeddedShort") },
                          { id: "external", label: t("webappModeExternalShort") },
                        ] as const
                      ).map((modeOpt) => {
                        const active = openMode === modeOpt.id;
                        return (
                          <button
                            key={modeOpt.id}
                            type="button"
                            onClick={() => setOpenMode(modeOpt.id)}
                            className="rounded-lg px-2.5 py-1 transition"
                            style={{
                              background: active ? "var(--accent)" : "transparent",
                              color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                            }}
                          >
                            {modeOpt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {formError && (
                    <div
                      className="rounded-xl px-3 py-2 text-xs"
                      style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                    >
                      {formError}
                    </div>
                  )}

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={resetForm}
                      className="hover-surface rounded-xl px-3.5 py-1.5 text-xs font-medium"
                      style={{ background: "var(--bg-surface)" }}
                    >
                      {t("cancel")}
                    </button>
                    <button
                      type="submit"
                      className="tf-btn rounded-xl px-4 py-1.5 text-xs font-semibold"
                    >
                      {editingId ? t("webappBtnUpdate") : t("webappBtnAdd")}
                    </button>
                  </div>
                </form>
              )}

              {config.items.length > 0 && (
                <div
                  className="flex items-center gap-2.5 rounded-xl px-3.5 py-2"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("webappSearchPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="hover-menu rounded p-1"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}

              {config.items.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center rounded-2xl px-6 py-16 text-center"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px dashed var(--border-subtle)",
                  }}
                >
                  <div
                    className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <Globe className="h-7 w-7" />
                  </div>
                  <div className="text-base font-semibold">{t("webappHubTitle")}</div>
                  <p
                    className="mt-1 max-w-md text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("webappHubSubtitle")}
                  </p>
                  <button
                    type="button"
                    onClick={openAddForm}
                    className="tf-btn mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{t("webappAddFirstBtn")}</span>
                  </button>
                </div>
              ) : filteredWebApps.length === 0 ? (
                <div
                  className="rounded-2xl py-12 text-center text-sm"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {t("webappNoMatch")}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {filteredWebApps.map((item) => {
                    const domain = extractWebAppDomain(item.url);
                    const isLastActive = lastActiveId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="group relative flex flex-col justify-between gap-3 rounded-2xl p-4 text-left transition hover:-translate-y-0.5"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: isLastActive
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onLaunch(item)}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          >
                            <div
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                            >
                              {renderWebAppIcon(item.icon, "h-5 w-5")}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[14.5px] font-semibold">
                                  {item.name}
                                </span>
                                {isLastActive && (
                                  <span
                                    className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold"
                                    style={{
                                      background: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    {t("webappRunningBadge")}
                                  </span>
                                )}
                              </div>
                              <div
                                className="truncate text-xs"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {domain}
                              </div>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5 opacity-75 transition group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={() => onOpenExternal(item.url)}
                              title={t("openExternalBrowser")}
                              className="hover-menu rounded-lg p-1.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditForm(item)}
                              title={t("edit")}
                              className="hover-menu rounded-lg p-1.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(item)}
                              title={t("delete")}
                              className="hover-menu rounded-lg p-1.5"
                              style={{ color: "var(--danger-text)" }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => onLaunch(item)}
                          className="flex w-full items-center justify-between gap-2 border-t pt-2.5 text-left text-xs"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          <span
                            className="inline-flex items-center gap-1 font-medium"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {item.openMode === "external" ? (
                              <ExternalLink className="h-3.5 w-3.5" />
                            ) : (
                              <MonitorSmartphone
                                className="h-3.5 w-3.5"
                                style={{ color: "var(--accent)" }}
                              />
                            )}
                            <span>
                              {item.openMode === "external"
                                ? t("webappModeExternalShort")
                                : t("webappModeEmbeddedShort")}
                            </span>
                          </span>
                          <span className="font-semibold" style={{ color: "var(--accent)" }}>
                            {item.openMode === "external"
                              ? t("openExternalBrowser")
                              : t("webappOpenEmbedded")}{" "}
                            →
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
