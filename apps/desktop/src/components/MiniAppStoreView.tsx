import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpCircle,
  BadgeCheck,
  Blocks,
  Check,
  Download,
  Globe,
  KeyRound,
  Loader2,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  Store,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  MiniAppInstallDto,
  MiniAppStoreCatalogDto,
  MiniAppStoreCatalogItemDto,
  MiniAppStoreInstallResultDto,
  MiniAppStoreSourceDto,
} from "../types";
import {
  groupPermissionsByCategory,
  hasNetworkAccess,
  isValidMinisignPublicKey,
  normalizeStoreSourceUrl,
  shortSha256,
} from "../utils/miniAppBridge";
import { isImeComposingEvent, matchesSearchQuery } from "../utils/searchNormalize";
import { getMiniAppPermissionMeta } from "./MiniAppPermissionModal";

type StoreCategoryId = "all" | "personal" | "group" | "hr" | "business" | "utility";

export interface MiniAppStoreGroupTarget {
  id: string;
  title: string;
  isAdmin?: boolean | null;
}

export interface MiniAppStoreViewProps {
  installedApps: MiniAppInstallDto[];
  activeGroupId?: string | null;
  groupTargets?: MiniAppStoreGroupTarget[];
  onProbeGroupAdminRole?: (groupId: string) => Promise<boolean | null>;
  onInstalled?: (
    result: MiniAppStoreInstallResultDto,
    item: MiniAppStoreCatalogItemDto,
    targetGroupId: string | null,
  ) => Promise<void> | void;
  onLaunchMiniApp?: (appId: string, mode: "side-panel" | "full") => void;
  onCatalogCountChange?: (count: number) => void;
}

export function MiniAppStoreView({
  installedApps,
  activeGroupId = null,
  groupTargets = [],
  onProbeGroupAdminRole,
  onInstalled,
  onLaunchMiniApp,
  onCatalogCountChange,
}: MiniAppStoreViewProps) {
  const { t, lang } = useI18n();
  const deleteSourceConfirmPrompt =
    lang === "en"
      ? "Remove this custom store source?"
      : lang === "ko"
        ? "이 사용자 지정 스토어 소스를 삭제할까요?"
        : "Xóa nguồn Store tùy chỉnh này?";

  const [catalog, setCatalog] = useState<MiniAppStoreCatalogDto | null>(null);
  const [sources, setSources] = useState<MiniAppStoreSourceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<StoreCategoryId>("all");
  const [selectedSourceId, setSelectedSourceId] = useState<string>("all");

  // App detail modal state (derived by ID from catalog?.items so installs/updates refresh immediately)
  const [selectedItemId, setSelectedItemId] = useState<{
    sourceId: string;
    appId: string;
    fallback: MiniAppStoreCatalogItemDto;
  } | null>(null);
  const [targetGroupId, setTargetGroupId] = useState<string>(activeGroupId || "");
  const [probedAdminByGroup, setProbedAdminByGroup] = useState<Record<string, boolean | null>>({});
  const [escalationApproved, setEscalationApproved] = useState(false);
  const [installingTarget, setInstallingTarget] = useState<"personal" | "group" | null>(null);
  const [installNotice, setInstallNotice] = useState<{
    tone: "ok" | "warn" | "error";
    text: string;
  } | null>(null);

  // Manage Store Sources modal state
  const [sourcesModalOpen, setSourcesModalOpen] = useState(false);
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [confirmDeleteSourceId, setConfirmDeleteSourceId] = useState<string | null>(null);
  const [srcName, setSrcName] = useState("");
  const [srcUrl, setSrcUrl] = useState("");
  const [srcPubKey, setSrcPubKey] = useState("");
  const [srcFormError, setSrcFormError] = useState<string | null>(null);
  const [savingSources, setSavingSources] = useState(false);

  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const selectedItem = useMemo<MiniAppStoreCatalogItemDto | null>(() => {
    if (!selectedItemId) return null;
    const items = catalog?.items ?? [];
    return (
      items.find(
        (it) => it.source_id === selectedItemId.sourceId && it.app_id === selectedItemId.appId,
      ) ??
      items.find((it) => it.app_id === selectedItemId.appId) ??
      selectedItemId.fallback
    );
  }, [selectedItemId, catalog?.items]);

  const fetchCatalog = useCallback(
    async (sourceFilter?: string) => {
      const seq = ++fetchSeqRef.current;
      setLoading(true);
      setLoadError(null);
      try {
        const effSource = sourceFilter && sourceFilter !== "all" ? sourceFilter : null;
        const data = await bridge.miniappStoreFetchCatalog(effSource);
        if (!mountedRef.current || seq !== fetchSeqRef.current) return;
        setCatalog(data);
        setSources(data.sources);
        onCatalogCountChange?.(data.items.length);
      } catch (err) {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        try {
          const fallbackSources = await bridge.miniappStoreListSources();
          if (!mountedRef.current || seq !== fetchSeqRef.current) return;
          setSources(fallbackSources);
        } catch {
          // ignore secondary error
        }
      } finally {
        if (mountedRef.current && seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [onCatalogCountChange],
  );

  useEffect(() => {
    void fetchCatalog(selectedSourceId);
  }, [fetchCatalog, selectedSourceId]);

  // Keep Escape closing top-most modal (capture phase + IME/defaultPrevented guards)
  useEffect(() => {
    if (!selectedItem && !sourcesModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key !== "Escape") return;
      if (sourcesModalOpen && !savingSources) {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDeleteSourceId) {
          setConfirmDeleteSourceId(null);
        } else {
          setSourcesModalOpen(false);
        }
      } else if (selectedItem && !installingTarget) {
        e.preventDefault();
        e.stopPropagation();
        setSelectedItemId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectedItem, sourcesModalOpen, savingSources, installingTarget, confirmDeleteSourceId]);

  const groupTargetsRef = useRef(groupTargets);
  groupTargetsRef.current = groupTargets;
  const selectedItemKey = selectedItem
    ? `${selectedItem.source_id}::${selectedItem.app_id}@${selectedItem.version}`
    : "";

  // Default target group ONLY when switching to a different selected item
  useEffect(() => {
    if (!selectedItemKey) return;
    setEscalationApproved(false);
    setInstallNotice(null);
    const targets = groupTargetsRef.current;
    const defaultGid =
      (activeGroupId && targets.some((g) => g.id === activeGroupId)
        ? activeGroupId
        : targets.find((g) => g.isAdmin === true)?.id ?? targets[0]?.id) || "";
    setTargetGroupId(defaultGid);
  }, [selectedItemKey, activeGroupId]);

  // Probe admin role lazily when selecting a group whose admin role is not yet known
  useEffect(() => {
    if (!selectedItem || !targetGroupId || !onProbeGroupAdminRole) return;
    const target = groupTargets.find((g) => g.id === targetGroupId);
    if (target?.isAdmin !== null && target?.isAdmin !== undefined) return;
    if (Object.prototype.hasOwnProperty.call(probedAdminByGroup, targetGroupId)) return;
    let cancelled = false;
    void onProbeGroupAdminRole(targetGroupId)
      .then((isAdm) => {
        if (!cancelled) {
          setProbedAdminByGroup((prev) => ({ ...prev, [targetGroupId]: isAdm }));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedItem, targetGroupId, groupTargets, onProbeGroupAdminRole, probedAdminByGroup]);

  const installedById = useMemo(
    () => new Map(installedApps.map((app) => [app.app_id, app])),
    [installedApps],
  );

  const filteredItems = useMemo(() => {
    const items = catalog?.items ?? [];
    const q = query.trim();
    return items.filter((item) => {
      if (selectedSourceId !== "all" && item.source_id !== selectedSourceId) {
        return false;
      }
      if (category !== "all") {
        const catMatch =
          item.category === category ||
          (category === "personal" && (item.scope === "personal" || item.scope === "both")) ||
          (category === "group" && (item.scope === "group" || item.scope === "both"));
        if (!catMatch) return false;
      }
      if (!q) return true;
      return matchesSearchQuery(
        `${item.name}\n${item.app_id}\n${item.author}\n${item.description}\n${item.source_name}\n${item.category}`,
        q,
      );
    });
  }, [catalog?.items, selectedSourceId, category, query]);

  const scopeBadgeLabel = (scope: string): string => {
    if (scope === "group") return t("miniAppScopeGroup");
    if (scope === "both") return t("miniAppScopeBoth");
    return t("miniAppScopePersonal");
  };

  const resetSourceForm = () => {
    setEditingSourceId(null);
    setConfirmDeleteSourceId(null);
    setSrcName("");
    setSrcUrl("");
    setSrcPubKey("");
    setSrcFormError(null);
  };

  const handleEditSource = (src: MiniAppStoreSourceDto) => {
    setEditingSourceId(src.id);
    setConfirmDeleteSourceId(null);
    setSrcName(src.name);
    setSrcUrl(src.url);
    setSrcPubKey(src.public_key || "");
    setSrcFormError(null);
  };

  const persistSources = async (nextList: MiniAppStoreSourceDto[]): Promise<boolean> => {
    setSavingSources(true);
    setSrcFormError(null);
    try {
      const saved = await bridge.miniappStoreSaveSources(nextList);
      if (!mountedRef.current) return false;
      setSources(saved);
      const nextSourceId =
        selectedSourceId !== "all" &&
        !saved.some((s) => s.id === selectedSourceId && s.enabled)
          ? "all"
          : selectedSourceId;
      if (nextSourceId !== selectedSourceId) {
        // Let the `selectedSourceId` effect perform a single fetch for `"all"`
        // instead of double-fetching with the stale removed/disabled source ID.
        setSelectedSourceId(nextSourceId);
      } else {
        await fetchCatalog(nextSourceId);
      }
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setSrcFormError(err instanceof Error ? err.message : String(err));
      }
      return false;
    } finally {
      if (mountedRef.current) {
        setSavingSources(false);
      }
    }
  };

  const handleSaveSourceForm = async (e: FormEvent) => {
    e.preventDefault();
    if (savingSources) return;
    const cleanName = srcName.trim();
    const normalizedUrl = normalizeStoreSourceUrl(srcUrl);
    const cleanPubKey = srcPubKey.trim();

    if (!cleanName) {
      setSrcFormError(t("miniAppStoreSourceErrName"));
      return;
    }
    if (!normalizedUrl) {
      setSrcFormError(t("miniAppStoreUrlInvalid"));
      return;
    }
    if (!isValidMinisignPublicKey(cleanPubKey)) {
      setSrcFormError(t("miniAppStoreSourceErrPubKey"));
      return;
    }

    let nextList: MiniAppStoreSourceDto[];
    if (editingSourceId) {
      nextList = sources.map((s) =>
        s.id === editingSourceId
          ? { ...s, name: cleanName, url: normalizedUrl, public_key: cleanPubKey }
          : s,
      );
    } else {
      const newSrc: MiniAppStoreSourceDto = {
        id: `custom-${cleanName
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "store"}-${Date.now().toString(36)}`,
        name: cleanName,
        url: normalizedUrl,
        public_key: cleanPubKey,
        official: false,
        enabled: true,
      };
      nextList = [...sources, newSrc];
    }

    const ok = await persistSources(nextList);
    if (ok) {
      resetSourceForm();
    }
  };

  const handleToggleSourceEnabled = async (src: MiniAppStoreSourceDto) => {
    if (savingSources) return;
    const nextList = sources.map((s) =>
      s.id === src.id ? { ...s, enabled: !s.enabled } : s,
    );
    await persistSources(nextList);
  };

  const handleDeleteSource = async (src: MiniAppStoreSourceDto) => {
    if (savingSources || src.official) return;
    const nextList = sources.filter((s) => s.id !== src.id);
    if (editingSourceId === src.id) {
      resetSourceForm();
    }
    await persistSources(nextList);
  };

  const handleInstallItem = async (
    item: MiniAppStoreCatalogItemDto,
    mode: "personal" | "group",
  ) => {
    if (installingTarget) return;
    if (item.requires_permission_reapproval && !escalationApproved) {
      setInstallNotice({
        tone: "warn",
        text: t("miniAppStoreEscalationConfirmRequired"),
      });
      return;
    }
    const gid = mode === "group" ? targetGroupId.trim() : "";
    if (mode === "group" && !gid) {
      setInstallNotice({
        tone: "error",
        text: t("miniAppBuilderSelectGroupError"),
      });
      return;
    }

    setInstallingTarget(mode);
    setInstallNotice(null);
    try {
      const result = await bridge.miniappStoreInstall({
        sourceId: item.source_id,
        appId: item.app_id,
        version: item.version,
        targetGroupId: gid || null,
        approvePermissionEscalation: item.requires_permission_reapproval
          ? escalationApproved
          : undefined,
      });
      await onInstalled?.(result, item, gid || null);
      if (mode === "group") {
        const status = result.group_binding?.status;
        setInstallNotice({
          tone: status === "pending" ? "warn" : "ok",
          text:
            status === "pending"
              ? t("groupMiniAppSubmittedPendingNotice")
              : t("groupMiniAppActivatedNotice"),
        });
      } else {
        setInstallNotice({
          tone: "ok",
          text: t("miniAppInstalledToast", { name: item.name }),
        });
      }
      // Refresh catalog so derived selectedItem (installed_version & update_available) updates immediately
      await fetchCatalog(selectedSourceId);
    } catch (err) {
      setInstallNotice({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstallingTarget(null);
    }
  };

  const selectedGroupMeta = useMemo(() => {
    if (!targetGroupId) return null;
    const target = groupTargets.find((g) => g.id === targetGroupId);
    if (!target) return null;
    const isAdmin =
      target.isAdmin !== undefined && target.isAdmin !== null
        ? target.isAdmin
        : probedAdminByGroup[target.id] ?? null;
    return { ...target, isAdmin };
  }, [targetGroupId, groupTargets, probedAdminByGroup]);

  return (
    <div data-testid="miniapp-store-view" className="space-y-4">
      {/* Search, Source Filter & Manage Sources Bar */}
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
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("miniAppStoreSearchPlaceholder")}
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

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t("miniAppStoreSourceFilterLabel")}
            value={selectedSourceId}
            onChange={(e) => setSelectedSourceId(e.target.value)}
            className="rounded-xl px-3 py-2 text-xs font-semibold outline-none"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <option value="all">{t("miniAppStoreSourceAll")}</option>
            {sources
              .filter((s) => s.enabled)
              .map((src) => (
                <option key={src.id} value={src.id}>
                  {src.name}
                </option>
              ))}
          </select>

          <button
            type="button"
            data-testid="miniapp-store-manage-sources-btn"
            onClick={() => {
              resetSourceForm();
              setSourcesModalOpen(true);
            }}
            className="hover-surface inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <Settings2 className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("miniAppStoreManageSourcesBtn")}</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchCatalog(selectedSourceId)}
            title={t("miniAppReloadTitle")}
            className="hover-surface rounded-xl p-2 transition disabled:opacity-50"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Category Filter Pills */}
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
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              data-testid={`miniapp-store-cat-${cat.id}`}
              onClick={() => setCategory(cat.id)}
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

      {/* Partial fetch errors / Load error */}
      {loadError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs"
          style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">{loadError}</span>
        </div>
      )}

      {catalog && catalog.errors.length > 0 && (
        <div
          className="space-y-1 rounded-xl px-3.5 py-2.5 text-xs"
          style={{
            background: "rgba(245, 158, 11, 0.14)",
            border: "1px solid rgba(245, 158, 11, 0.35)",
            color: "var(--status-warn-text)",
          }}
        >
          <div className="font-semibold">{t("miniAppStorePartialErrorHeading")}</div>
          {catalog.errors.map((errMsg, idx) => (
            <div key={idx} className="text-[11.5px] opacity-90">
              • {errMsg}
            </div>
          ))}
        </div>
      )}

      {/* Catalog Grid */}
      {loading && !catalog ? (
        <div
          className="flex flex-col items-center justify-center gap-2 rounded-2xl py-16 text-xs"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("miniAppStoreLoading")}</span>
        </div>
      ) : filteredItems.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center rounded-2xl px-6 py-16 text-center"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px dashed var(--border-subtle)",
          }}
        >
          <Store className="mb-2 h-8 w-8" style={{ color: "var(--text-secondary)" }} />
          <div className="text-sm font-semibold">{t("miniAppStoreEmptyTitle")}</div>
          <p className="mt-1 max-w-md text-xs" style={{ color: "var(--text-secondary)" }}>
            {t("miniAppStoreEmptyDesc")}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredItems.map((item) => {
            const localInstall = installedById.get(item.app_id);
            const effectiveInstalledVersion = item.installed_version || localInstall?.version || null;
            const hasNet =
              hasNetworkAccess(item.manifest) || item.network_allowlist.length > 0;
            return (
              <div
                key={`${item.source_id}::${item.app_id}@${item.version}`}
                data-testid={`miniapp-store-card-${item.app_id}`}
                className="flex flex-col justify-between gap-3 rounded-2xl p-4 transition"
                style={{
                  background: "var(--bg-sidebar)",
                  border: item.update_available
                    ? "1px solid var(--accent)"
                    : "1px solid var(--border-subtle)",
                }}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                        style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                      >
                        {item.scope === "group" ? (
                          <Users className="h-5 w-5" />
                        ) : (
                          <Blocks className="h-5 w-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[14.5px] font-semibold">{item.name}</span>
                          {item.official && (
                            <span title={t("miniAppStoreOfficialBadge")}>
                              <BadgeCheck
                                className="h-4 w-4 shrink-0"
                                style={{ color: "var(--accent)" }}
                              />
                            </span>
                          )}
                        </div>
                        <div
                          className="truncate text-[11.5px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {item.author} · v{item.version} · {scopeBadgeLabel(item.scope)}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {item.update_available ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold"
                          style={{
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          <ArrowUpCircle className="h-3 w-3" />
                          {t("miniAppStoreUpdateBadge", { version: item.version })}
                        </span>
                      ) : effectiveInstalledVersion ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold"
                          style={{
                            background: "rgba(34, 197, 94, 0.16)",
                            color: "var(--status-success-text)",
                          }}
                        >
                          <Check className="h-3 w-3" />
                          {t("miniAppStoreInstalledBadge")}
                        </span>
                      ) : null}
                      {item.requires_permission_reapproval && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold"
                          style={{
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }}
                        >
                          <ShieldAlert className="h-3 w-3" />
                          {t("miniAppStoreNewPermsBadge")}
                        </span>
                      )}
                    </div>
                  </div>

                  <p
                    className="line-clamp-2 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {item.description}
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                    <span
                      className="rounded-md px-1.5 py-0.5 font-semibold"
                      style={{
                        background: "var(--bg-surface)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {item.source_name}
                    </span>
                    {item.signed && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-semibold"
                        style={{
                          background: "rgba(34, 197, 94, 0.14)",
                          color: "var(--status-success-text)",
                        }}
                      >
                        <Shield className="h-2.5 w-2.5" />
                        {t("miniAppStoreSignedBadge")}
                      </span>
                    )}
                    {hasNet && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-semibold"
                        style={{
                          background: "var(--danger-bg)",
                          color: "var(--danger-text)",
                        }}
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {t("miniAppPermBadgeNetwork")}
                      </span>
                    )}
                    {item.permissions.slice(0, 4).map((perm) => (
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
                    {item.permissions.length > 4 && (
                      <span
                        className="rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                        style={{
                          background: "var(--bg-surface)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        +{item.permissions.length - 4}
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <button
                    type="button"
                    data-testid={`miniapp-store-details-btn-${item.app_id}`}
                    onClick={() =>
                      setSelectedItemId({
                        sourceId: item.source_id,
                        appId: item.app_id,
                        fallback: item,
                      })
                    }
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <Shield className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>{t("miniAppStoreInspectInstallBtn")}</span>
                  </button>

                  {effectiveInstalledVersion && !item.update_available && onLaunchMiniApp && (
                    <button
                      type="button"
                      onClick={() => onLaunchMiniApp(item.app_id, "side-panel")}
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
      )}

      {/* ==================== APP DETAIL & INSTALL MODAL ==================== */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          onClick={() => !installingTarget && setSelectedItemId(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={selectedItem.name}
            data-testid="miniapp-store-detail-modal"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {/* Header */}
            <div
              className="flex shrink-0 items-start justify-between gap-3 px-5 py-4"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  {selectedItem.scope === "group" ? (
                    <Users className="h-5 w-5" />
                  ) : (
                    <Blocks className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h3 className="truncate text-[16px] font-bold">{selectedItem.name}</h3>
                    {selectedItem.official && (
                      <BadgeCheck
                        className="h-4 w-4 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                    )}
                  </div>
                  <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                    {selectedItem.author} · v{selectedItem.version} · {selectedItem.source_name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(installingTarget)}
                onClick={() => setSelectedItemId(null)}
                className="hover-menu rounded-lg p-1.5"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-xs">
              <p className="leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {selectedItem.description}
              </p>

              <div
                className="flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[11px]"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <span className="font-mono font-semibold">{selectedItem.app_id}</span>
                <span
                  className="rounded-full px-2 py-0.5 font-semibold"
                  style={{ background: "var(--chip-bg)", color: "var(--text-secondary)" }}
                >
                  {scopeBadgeLabel(selectedItem.scope)}
                </span>
                {(selectedItem.installed_version || installedById.get(selectedItem.app_id)?.version) &&
                  !selectedItem.update_available && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold"
                      style={{
                        background: "rgba(34, 197, 94, 0.16)",
                        color: "var(--status-success-text)",
                      }}
                    >
                      <Check className="h-3 w-3" />
                      {t("miniAppStoreInstalledBadge")}
                    </span>
                  )}
                {selectedItem.sha256 && (
                  <span
                    className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px]"
                    style={{ background: "var(--chip-bg)", color: "var(--text-secondary)" }}
                    title={selectedItem.sha256}
                  >
                    SHA-256: {shortSha256(selectedItem.sha256, 12)}
                  </span>
                )}
                {selectedItem.signed && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold"
                    style={{
                      background: "rgba(34, 197, 94, 0.14)",
                      color: "var(--status-success-text)",
                    }}
                  >
                    <Shield className="h-3 w-3" />
                    {t("miniAppStoreSignedBadge")}
                  </span>
                )}
              </div>

              {/* Update / Permission Escalation Re-Approval Banner */}
              {(selectedItem.update_available || selectedItem.requires_permission_reapproval) && (
                <div
                  className="space-y-2 rounded-xl p-3"
                  style={
                    selectedItem.requires_permission_reapproval
                      ? {
                          background: "var(--danger-bg)",
                          border: "1px solid rgba(239, 68, 68, 0.5)",
                          color: "var(--danger-text)",
                        }
                      : {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent)",
                          color: "var(--accent)",
                        }
                  }
                >
                  <div className="flex items-center gap-1.5 font-bold">
                    {selectedItem.requires_permission_reapproval ? (
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                    ) : (
                      <ArrowUpCircle className="h-4 w-4 shrink-0" />
                    )}
                    <span>
                      {t("miniAppStoreUpdateAvailableTitle", {
                        from: selectedItem.installed_version || "?",
                        to: selectedItem.version,
                      })}
                    </span>
                  </div>

                  {selectedItem.requires_permission_reapproval && (
                    <>
                      <p className="text-[11.5px] leading-relaxed">
                        {t("miniAppStoreEscalationWarningBody")}
                      </p>
                      {selectedItem.added_permissions.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {selectedItem.added_permissions.map((perm) => (
                            <span
                              key={perm}
                              className="rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
                              style={{ background: "var(--bg-hover)" }}
                            >
                              + {perm}
                            </span>
                          ))}
                        </div>
                      )}
                      {selectedItem.added_network_allowlist.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {selectedItem.added_network_allowlist.map((dom) => (
                            <span
                              key={dom}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
                              style={{ background: "var(--bg-hover)" }}
                            >
                              <Globe className="h-3 w-3" />+ {dom}
                            </span>
                          ))}
                        </div>
                      )}
                      <label className="flex cursor-pointer items-start gap-2 pt-1 text-[11.5px] font-semibold">
                        <input
                          type="checkbox"
                          data-testid="miniapp-store-escalation-checkbox"
                          checked={escalationApproved}
                          onChange={(e) => {
                            setEscalationApproved(e.target.checked);
                            if (installNotice?.tone === "warn") setInstallNotice(null);
                          }}
                          className="mt-0.5"
                        />
                        <span>{t("miniAppStoreEscalationConfirmLabel")}</span>
                      </label>
                    </>
                  )}
                </div>
              )}

              {/* Red Network Allowlist Warning */}
              {(hasNetworkAccess(selectedItem.manifest) ||
                selectedItem.network_allowlist.length > 0) && (
                <div
                  data-testid="miniapp-store-network-warning"
                  className="space-y-1.5 rounded-xl p-3"
                  style={{
                    background: "var(--danger-bg)",
                    border: "1px solid rgba(239, 68, 68, 0.5)",
                    color: "var(--danger-text)",
                  }}
                >
                  <div className="flex items-center gap-1.5 font-bold">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>{t("miniAppPermNetworkWarningTitle")}</span>
                  </div>
                  <p className="text-[11.5px] leading-relaxed">
                    {t("miniAppPermNetworkWarningBody")}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {(selectedItem.network_allowlist.length > 0
                      ? selectedItem.network_allowlist
                      : selectedItem.manifest.networkAllowlist
                    ).map((domain) => (
                      <span
                        key={domain}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold"
                        style={{ background: "var(--bg-hover)" }}
                      >
                        <Globe className="h-3 w-3 shrink-0" />
                        <span className="break-all">{domain}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Full Permission Breakdown */}
              {(() => {
                const grouped = groupPermissionsByCategory(selectedItem.permissions);
                const ordered = [...grouped.network, ...grouped.sensitive, ...grouped.basic];
                return (
                  <div className="space-y-1.5">
                    <div
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("miniAppPermRequestedHeading")} ({ordered.length})
                    </div>
                    <div className="space-y-1.5">
                      {ordered.map((perm) => {
                        const meta = getMiniAppPermissionMeta(perm, t);
                        const isNet = meta.category === "network";
                        const isSens = meta.category === "sensitive";
                        return (
                          <div
                            key={perm}
                            className="rounded-xl px-3 py-2"
                            style={{
                              background: "var(--bg-surface)",
                              border: isNet
                                ? "1px solid rgba(239, 68, 68, 0.4)"
                                : isSens
                                  ? "1px solid rgba(245, 158, 11, 0.35)"
                                  : "1px solid var(--border-subtle)",
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold">{meta.label}</span>
                              <span
                                className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                                style={
                                  isNet
                                    ? {
                                        background: "var(--danger-bg)",
                                        color: "var(--danger-text)",
                                      }
                                    : isSens
                                      ? {
                                          background: "rgba(245, 158, 11, 0.16)",
                                          color: "var(--status-warn-text)",
                                        }
                                      : {
                                          background: "var(--chip-bg)",
                                          color: "var(--text-secondary)",
                                        }
                                }
                              >
                                {isNet
                                  ? t("miniAppPermBadgeNetwork")
                                  : isSens
                                    ? t("miniAppPermBadgeSensitive")
                                    : t("miniAppPermBadgeBasic")}
                              </span>
                            </div>
                            <p
                              className="mt-0.5 text-[11px] leading-snug"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {meta.desc}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* Target Group Selector for Group / Both scope */}
              {(selectedItem.scope === "group" || selectedItem.scope === "both") && (
                <div
                  className="space-y-2 rounded-xl p-3"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Users className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>{t("miniAppStoreInstallGroupSectionTitle")}</span>
                  </div>
                  {groupTargets.length === 0 ? (
                    <div className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      {t("miniAppBuilderNoGroupsAvailable")}
                    </div>
                  ) : (
                    <>
                      <select
                        data-testid="miniapp-store-group-select"
                        value={targetGroupId}
                        onChange={(e) => {
                          setTargetGroupId(e.target.value);
                          setInstallNotice(null);
                        }}
                        className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {groupTargets.map((grp) => (
                          <option key={grp.id} value={grp.id}>
                            {grp.title}
                            {grp.isAdmin === true ? ` (${t("miniAppStoreGroupAdminTag")})` : ""}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {selectedGroupMeta?.isAdmin === false
                          ? t("miniAppStoreGroupProposeHint")
                          : t("miniAppStoreGroupInstallHint")}
                      </p>
                    </>
                  )}
                </div>
              )}

              {installNotice && (
                <div
                  role={installNotice.tone === "error" ? "alert" : "status"}
                  className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
                  style={
                    installNotice.tone === "error"
                      ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
                      : installNotice.tone === "warn"
                        ? {
                            background: "rgba(245, 158, 11, 0.16)",
                            color: "var(--status-warn-text)",
                          }
                        : {
                            background: "rgba(34, 197, 94, 0.16)",
                            color: "var(--status-success-text)",
                          }
                  }
                >
                  {installNotice.tone === "error" ? (
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{installNotice.text}</span>
                </div>
              )}
            </div>

            {/* Footer: 2 Clear Actions */}
            <div
              className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 py-3.5"
              style={{ borderTop: "1px solid var(--border-subtle)" }}
            >
              <button
                type="button"
                disabled={Boolean(installingTarget)}
                onClick={() => setSelectedItemId(null)}
                className="hover-menu rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("close")}
              </button>

              {(selectedItem.scope === "personal" || selectedItem.scope === "both") && (
                <button
                  type="button"
                  data-testid="miniapp-store-install-personal-btn"
                  disabled={
                    Boolean(installingTarget) ||
                    (selectedItem.requires_permission_reapproval && !escalationApproved)
                  }
                  onClick={() => void handleInstallItem(selectedItem, "personal")}
                  className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {installingTarget === "personal" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <User className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {selectedItem.update_available
                      ? t("miniAppStoreUpdatePersonalBtn")
                      : t("miniAppStoreInstallPersonalBtn")}
                  </span>
                </button>
              )}

              {(selectedItem.scope === "group" || selectedItem.scope === "both") &&
                groupTargets.length > 0 && (
                  <button
                    type="button"
                    data-testid="miniapp-store-install-group-btn"
                    disabled={
                      Boolean(installingTarget) ||
                      !targetGroupId.trim() ||
                      (selectedItem.requires_permission_reapproval && !escalationApproved)
                    }
                    onClick={() => void handleInstallItem(selectedItem, "group")}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                    style={{
                      background:
                        selectedItem.scope === "group" ? "var(--accent)" : "var(--accent-soft)",
                      color:
                        selectedItem.scope === "group"
                          ? "var(--text-on-accent)"
                          : "var(--accent)",
                    }}
                  >
                    {installingTarget === "group" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {selectedGroupMeta?.isAdmin === false
                        ? t("miniAppStoreProposeToGroupBtn")
                        : t("miniAppStoreInstallManagedGroupBtn")}
                    </span>
                  </button>
                )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== MANAGE STORE SOURCES MODAL ==================== */}
      {sourcesModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (savingSources) return;
            setConfirmDeleteSourceId(null);
            setSourcesModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t("miniAppStoreManageSourcesTitle")}
            data-testid="miniapp-store-sources-modal"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <div
              className="flex shrink-0 items-center justify-between gap-3 px-5 py-4"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <div className="flex items-center gap-2.5">
                <Store className="h-5 w-5" style={{ color: "var(--accent)" }} />
                <div>
                  <h3 className="text-[15px] font-bold">{t("miniAppStoreManageSourcesTitle")}</h3>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {t("miniAppStoreManageSourcesSubtitle")}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={savingSources}
                onClick={() => {
                  setConfirmDeleteSourceId(null);
                  setSourcesModalOpen(false);
                }}
                className="hover-menu rounded-lg p-1.5"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              {/* Existing Sources */}
              <div className="space-y-2">
                {sources.map((src) => {
                  const isConfirmingDel = confirmDeleteSourceId === src.id;
                  return (
                    <div
                      key={src.id}
                      className="space-y-2 rounded-xl p-3"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        opacity: src.enabled ? 1 : 0.65,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-semibold">{src.name}</span>
                            {src.official && (
                              <span
                                className="rounded-full px-1.5 py-0.5 text-[10px] font-bold"
                                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                              >
                                {t("miniAppStoreOfficialBadge")}
                              </span>
                            )}
                            {src.public_key && (
                              <span
                                className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  background: "rgba(34, 197, 94, 0.14)",
                                  color: "var(--status-success-text)",
                                }}
                              >
                                <KeyRound className="h-2.5 w-2.5" />
                                Minisign
                              </span>
                            )}
                          </div>
                          <div
                            className="truncate font-mono text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                            title={src.url}
                          >
                            {src.url}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={src.enabled}
                            disabled={savingSources}
                            onClick={() => void handleToggleSourceEnabled(src)}
                            className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50"
                            style={{
                              background: src.enabled ? "var(--accent)" : "var(--chip-bg)",
                            }}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                                src.enabled ? "translate-x-[18px]" : "translate-x-[3px]"
                              }`}
                            />
                          </button>
                          {!src.official && (
                            <>
                              <button
                                type="button"
                                disabled={savingSources}
                                onClick={() => handleEditSource(src)}
                                title={t("edit")}
                                className="hover-menu rounded-lg p-1.5"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={savingSources}
                                onClick={() =>
                                  setConfirmDeleteSourceId(isConfirmingDel ? null : src.id)
                                }
                                title={t("delete")}
                                className="hover-menu rounded-lg p-1.5"
                                style={{ color: "var(--danger-text)" }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {isConfirmingDel && !src.official && (
                        <div
                          data-testid={`miniapp-store-source-delete-confirm-${src.id}`}
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px]"
                          style={{
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }}
                        >
                          <span className="font-medium">{deleteSourceConfirmPrompt}</span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={savingSources}
                              onClick={() => setConfirmDeleteSourceId(null)}
                              className="rounded-md px-2 py-0.5 text-[11px] font-medium disabled:opacity-50"
                              style={{
                                background: "var(--bg-surface)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {t("cancel")}
                            </button>
                            <button
                              type="button"
                              disabled={savingSources}
                              onClick={() => {
                                setConfirmDeleteSourceId(null);
                                void handleDeleteSource(src);
                              }}
                              className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                            >
                              {savingSources && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                              <span>{t("delete")}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Add / Edit Custom Source Form */}
              <form
                onSubmit={(e) => void handleSaveSourceForm(e)}
                className="space-y-2.5 rounded-xl p-3.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold">
                    {editingSourceId
                      ? t("miniAppStoreEditSourceHeading")
                      : t("miniAppStoreAddSourceHeading")}
                  </span>
                  {editingSourceId && (
                    <button
                      type="button"
                      onClick={resetSourceForm}
                      className="text-[11px] font-semibold"
                      style={{ color: "var(--accent)" }}
                    >
                      {t("cancel")}
                    </button>
                  )}
                </div>

                <input
                  type="text"
                  value={srcName}
                  onChange={(e) => {
                    setSrcName(e.target.value);
                    setSrcFormError(null);
                  }}
                  placeholder={t("miniAppStoreSourceNamePlaceholder")}
                  className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                />
                <input
                  type="text"
                  value={srcUrl}
                  onChange={(e) => {
                    setSrcUrl(e.target.value);
                    setSrcFormError(null);
                  }}
                  placeholder={t("miniAppStoreCustomUrlPlaceholder")}
                  className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                />
                <input
                  type="text"
                  value={srcPubKey}
                  onChange={(e) => {
                    setSrcPubKey(e.target.value);
                    setSrcFormError(null);
                  }}
                  placeholder={t("miniAppStoreSourcePubKeyPlaceholder")}
                  className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                />

                {srcFormError && (
                  <div
                    role="alert"
                    className="rounded-lg px-2.5 py-1.5 text-[11.5px]"
                    style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                  >
                    {srcFormError}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingSources}
                    className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    {savingSources ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {editingSourceId
                        ? t("miniAppStoreUpdateSourceBtn")
                        : t("miniAppStoreAddSourceBtn")}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MiniAppStoreView;
