import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Blocks,
  FlaskConical,
  Globe,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Settings2,
  Shield,
  Users,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type {
  MiniAppGroupBindingDto,
  MiniAppInstallDto,
  MiniAppPermissionDecision,
  MiniAppPermissionDto,
  MiniAppSessionDto,
  ThemeMode,
} from "../types";
import {
  MINIAPP_SIDEPANEL_DEFAULT_WIDTH,
  MINIAPP_SIDEPANEL_WIDTH_KEY,
  clampMiniAppSidePanelWidth,
  filterPersonalMiniAppsForPanel,
  groupPermissionsByCategory,
  hasNetworkAccess,
  isSensitiveMiniAppPermission,
} from "../utils/miniAppBridge";
import {
  MiniAppFrame,
  type MiniAppActiveThreadContext,
  type MiniAppForwardedEvent,
  type MiniAppGroupDbPushEvent,
} from "./MiniAppFrame";
import { getMiniAppPermissionMeta } from "./MiniAppPermissionModal";

export interface MiniAppSidePanelProps {
  open: boolean;
  fullMode?: boolean;
  isLocked?: boolean;
  theme: ThemeMode;
  activeThread: MiniAppActiveThreadContext | null;
  personalApps: MiniAppInstallDto[];
  groupActiveApps: MiniAppGroupBindingDto[];
  session: MiniAppSessionDto | null;
  loading?: boolean;
  error?: string | null;
  permissions: MiniAppPermissionDto[];
  forwardedEvent?: MiniAppForwardedEvent | null;
  groupDbEvent?: MiniAppGroupDbPushEvent | null;
  onSelectApp: (appId: string, opts?: { groupId?: string | null }) => void;
  onReloadSession: () => void;
  onToggleFullMode: () => void;
  onOpenHub: () => void;
  onClose: () => void;
  onForwardedConsumed?: (seq: number) => void;
  onSetPermission: (
    appId: string,
    permission: string,
    decision: MiniAppPermissionDecision,
    threadId?: string | null,
  ) => Promise<void> | void;
  onPermissionRequired?: (permission: string) => void;
  onRpcError?: (message: string) => void;
}

function loadSavedSidePanelWidth(): number {
  try {
    if (typeof localStorage === "undefined") return MINIAPP_SIDEPANEL_DEFAULT_WIDTH;
    const raw = Number(localStorage.getItem(MINIAPP_SIDEPANEL_WIDTH_KEY));
    if (Number.isFinite(raw) && raw > 0) {
      return clampMiniAppSidePanelWidth(raw);
    }
  } catch {
    // ignore storage errors
  }
  return MINIAPP_SIDEPANEL_DEFAULT_WIDTH;
}

export function MiniAppSidePanel({
  open,
  fullMode = false,
  isLocked = false,
  theme,
  activeThread,
  personalApps,
  groupActiveApps,
  session,
  loading = false,
  error = null,
  permissions,
  forwardedEvent = null,
  groupDbEvent = null,
  onSelectApp,
  onReloadSession,
  onToggleFullMode,
  onOpenHub,
  onClose,
  onForwardedConsumed,
  onSetPermission,
  onPermissionRequired,
  onRpcError,
}: MiniAppSidePanelProps) {
  const { t, lang } = useI18n();
  const permCopy =
    lang === "en"
      ? {
          stateAsk: "Ask",
          scopeGlobal: "Global",
          scopeThread: "This chat",
        }
      : lang === "ko"
        ? {
            stateAsk: "사용 시 묻기",
            scopeGlobal: "전체",
            scopeThread: "이 대화",
          }
        : {
            stateAsk: "Hỏi khi dùng",
            scopeGlobal: "Toàn cục",
            scopeThread: "Hội thoại này",
          };
  const [panelWidth, setPanelWidth] = useState<number>(() => loadSavedSidePanelWidth());
  const [resizing, setResizing] = useState(false);
  const [permPopoverOpen, setPermPopoverOpen] = useState(false);
  const [savingPerm, setSavingPerm] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const enabledPersonalApps = useMemo(
    () => filterPersonalMiniAppsForPanel(personalApps, groupActiveApps),
    [personalApps, groupActiveApps],
  );

  // Close permission popover on outside click or session switch
  useEffect(() => {
    setPermPopoverOpen(false);
  }, [session?.session_id]);

  useEffect(() => {
    if (!permPopoverOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        setPermPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [permPopoverOpen]);

  // Drag resize handlers
  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (fullMode) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStartRef.current = { startX: e.clientX, startWidth: panelWidth };
      setResizing(true);
    },
    [fullMode, panelWidth],
  );

  const handleResizePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const delta = start.startX - e.clientX;
    setPanelWidth(clampMiniAppSidePanelWidth(start.startWidth + delta));
  }, []);

  const handleResizePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragStartRef.current) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      dragStartRef.current = null;
      setResizing(false);
      try {
        localStorage.setItem(MINIAPP_SIDEPANEL_WIDTH_KEY, String(panelWidth));
      } catch {
        // ignore storage quota errors
      }
    },
    [panelWidth],
  );

  if (!open) return null;

  const activeManifest = session?.manifest ?? null;
  const categorizedPerms = activeManifest
    ? groupPermissionsByCategory(activeManifest.permissions)
    : { basic: [], sensitive: [], network: [] };
  const activeHasNetwork = hasNetworkAccess(activeManifest);

  const findExactThreadPerm = (perm: string): MiniAppPermissionDto | undefined => {
    const tid = (activeThread?.threadId ?? "").trim();
    if (!tid) return undefined;
    const target = perm.trim().toLowerCase();
    const appId = session?.app_id ?? "";
    return permissions.find(
      (p) =>
        (!appId || !p.app_id || p.app_id === appId) &&
        p.permission.trim().toLowerCase() === target &&
        p.thread_id.trim() === tid,
    );
  };

  const resolvePermState = (
    perm: string,
  ): { decision: MiniAppPermissionDecision; scope: "thread" | "global" } => {
    if (!isSensitiveMiniAppPermission(perm)) {
      return { decision: "allow", scope: "global" };
    }
    const exact = findExactThreadPerm(perm);
    if (exact) {
      return { decision: exact.decision, scope: "thread" };
    }
    const target = perm.trim().toLowerCase();
    const appId = session?.app_id ?? "";
    const global = permissions.find(
      (p) =>
        (!appId || !p.app_id || p.app_id === appId) &&
        p.permission.trim().toLowerCase() === target &&
        p.thread_id.trim() === "",
    );
    return { decision: global?.decision ?? "prompt", scope: "global" };
  };

  const handleTogglePermission = async (perm: string) => {
    if (!session || savingPerm) return;
    const { decision: current, scope } = resolvePermState(perm);
    const next: MiniAppPermissionDecision = current === "allow" ? "deny" : "allow";
    const scopeThreadId =
      scope === "thread" && activeThread?.threadId?.trim()
        ? activeThread.threadId.trim()
        : null;
    setSavingPerm(perm);
    try {
      await onSetPermission(session.app_id, perm, next, scopeThreadId);
    } finally {
      setSavingPerm(null);
    }
  };

  const currentSelectValue = session
    ? session.group_id
      ? `group::${session.group_id}::${session.app_id}`
      : `personal::${session.app_id}`
    : "";

  return (
    <aside
      data-testid="miniapp-side-panel"
      className={
        fullMode
          ? "relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden"
          : "relative z-10 flex h-full shrink-0 flex-col overflow-hidden"
      }
      style={{
        width: fullMode ? undefined : `${panelWidth}px`,
        background: "var(--bg-stage)",
        borderLeft: "1px solid var(--border-subtle)",
      }}
    >
      {/* Left-edge drag resizer (side-panel mode only) */}
      {!fullMode && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("miniAppResizePanelAria")}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          className="absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition hover:bg-[var(--accent-soft)]"
          style={resizing ? { background: "var(--accent)" } : undefined}
        />
      )}

      {/* Header */}
      <header
        className="flex h-14 shrink-0 items-center justify-between gap-2 px-3"
        style={{
          background: "var(--bg-sidebar)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <Blocks className="h-4 w-4" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <select
                aria-label={t("miniAppSwitcherAria")}
                value={currentSelectValue}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (!raw) return;
                  if (raw.startsWith("group::")) {
                    const [, gid, appId] = raw.split("::");
                    if (appId) onSelectApp(appId, { groupId: gid || null });
                  } else if (raw.startsWith("personal::")) {
                    const appId = raw.slice("personal::".length);
                    if (appId) onSelectApp(appId, { groupId: null });
                  }
                }}
                className="min-w-0 max-w-full flex-1 truncate rounded-lg px-2 py-1 text-[13px] font-semibold outline-none"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {!session && <option value="">{t("miniAppChooseAppOption")}</option>}
                {session?.is_sandbox_preview && (
                  <option value={currentSelectValue}>
                    {session.manifest.name} ({t("miniAppSandboxPreviewBadge")})
                  </option>
                )}
                {groupActiveApps.length > 0 && (
                  <optgroup label={t("miniAppGroupAppsOptgroup")}>
                    {groupActiveApps.map((binding) => (
                      <option
                        key={`g-${binding.app_id}-${binding.version}`}
                        value={`group::${binding.group_id}::${binding.app_id}`}
                      >
                        {binding.manifest.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {enabledPersonalApps.length > 0 && (
                  <optgroup label={t("miniAppPersonalAppsOptgroup")}>
                    {enabledPersonalApps.map((app) => (
                      <option key={`p-${app.app_id}`} value={`personal::${app.app_id}`}>
                        {app.manifest.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {session?.is_sandbox_preview && (
                <span
                  data-testid="miniapp-sandbox-preview-badge"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold"
                  style={{
                    background: "rgba(245, 158, 11, 0.18)",
                    color: "var(--status-warn-text)",
                    border: "1px solid rgba(245, 158, 11, 0.45)",
                  }}
                >
                  <FlaskConical className="h-3 w-3 shrink-0" />
                  <span>{t("miniAppSandboxPreviewBadge")}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="relative flex shrink-0 items-center gap-1" ref={popoverRef}>
          {session && (
            <>
              <button
                type="button"
                onClick={onReloadSession}
                title={t("miniAppReloadTitle")}
                className="hover-menu rounded-lg p-1.5 transition"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>

              <button
                type="button"
                onClick={() => setPermPopoverOpen((v) => !v)}
                title={t("miniAppPermissionsTitle")}
                aria-expanded={permPopoverOpen}
                className="hover-menu rounded-lg p-1.5 transition"
                style={{
                  color: permPopoverOpen
                    ? "var(--accent)"
                    : activeHasNetwork
                      ? "var(--danger-text)"
                      : "var(--text-secondary)",
                  background: permPopoverOpen ? "var(--accent-soft)" : "transparent",
                }}
              >
                <Settings2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onToggleFullMode}
            title={fullMode ? t("miniAppDockSidePanelTitle") : t("miniAppExpandFullTitle")}
            className="hover-menu rounded-lg p-1.5 transition"
            style={{ color: "var(--text-secondary)" }}
          >
            {fullMode ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            title={t("close")}
            className="hover-menu rounded-lg p-1.5 transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>

          {/* Permission Gear Popover */}
          {permPopoverOpen && activeManifest && (
            <div
              data-teza-floating-popup="true"
              className="absolute right-0 top-full z-40 mt-2 w-80 max-w-[90vw] space-y-2.5 rounded-2xl p-3.5 shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Shield className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  <span>{t("miniAppPermissionsPopoverTitle")}</span>
                </div>
                <span className="font-mono text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                  v{activeManifest.version}
                </span>
              </div>

              {activeHasNetwork && (
                <div
                  className="space-y-1 rounded-xl p-2 text-[11px]"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                    border: "1px solid rgba(239, 68, 68, 0.45)",
                  }}
                >
                  <div className="flex items-center gap-1 font-bold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("miniAppPermNetworkWarningTitle")}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {activeManifest.networkAllowlist.map((d) => (
                      <span
                        key={d}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px]"
                        style={{ background: "var(--bg-hover)" }}
                      >
                        <Globe className="h-2.5 w-2.5" />
                        {d}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5 text-[11.5px]">
                {[...categorizedPerms.network, ...categorizedPerms.sensitive, ...categorizedPerms.basic].map(
                  (perm) => {
                    const meta = getMiniAppPermissionMeta(perm, t);
                    const { decision, scope } = resolvePermState(perm);
                    const isSensitive = meta.category !== "basic";
                    const allowed = decision === "allow";
                    const denied = decision === "deny";
                    const stateLabel = allowed
                      ? t("miniAppPermStateAllowed")
                      : denied
                        ? t("miniAppPermStateBlocked")
                        : permCopy.stateAsk;
                    const stateStyle = allowed
                      ? {
                          background: "rgba(34, 197, 94, 0.16)",
                          color: "var(--status-success-text)",
                        }
                      : denied
                        ? {
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }
                        : {
                            background: "rgba(245, 158, 11, 0.15)",
                            color: "var(--status-warn-text)",
                          };
                    return (
                      <div
                        key={perm}
                        className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-semibold">{meta.label}</span>
                            {isSensitive && (
                              <span
                                className="shrink-0 rounded-full px-1.5 py-0.2 text-[9.5px] font-semibold"
                                style={
                                  scope === "thread"
                                    ? {
                                        background: "var(--accent-soft)",
                                        color: "var(--accent)",
                                      }
                                    : {
                                        background: "var(--chip-bg)",
                                        color: "var(--text-secondary)",
                                      }
                                }
                              >
                                {scope === "thread" ? permCopy.scopeThread : permCopy.scopeGlobal}
                              </span>
                            )}
                          </div>
                          <div
                            className="truncate text-[10.5px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {perm}
                          </div>
                        </div>
                        {isSensitive ? (
                          <button
                            type="button"
                            disabled={savingPerm === perm}
                            onClick={() => void handleTogglePermission(perm)}
                            className="shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-semibold transition disabled:opacity-50"
                            style={stateStyle}
                          >
                            {stateLabel}
                          </button>
                        ) : (
                          <span
                            className="shrink-0 rounded-lg px-2 py-0.5 text-[10px] font-semibold"
                            style={{
                              background: "var(--chip-bg)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {t("miniAppPermBadgeBasic")}
                          </span>
                        )}
                      </div>
                    );
                  },
                )}
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      {loading && !session ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-xs"
          style={{ color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("miniAppLoadingFrame")}</span>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <div
            className="max-w-sm rounded-xl p-3 text-xs leading-relaxed"
            style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
          >
            {error}
          </div>
          <button
            type="button"
            onClick={onReloadSession}
            className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t("retry")}</span>
          </button>
        </div>
      ) : session ? (
        <div className={`flex min-h-0 flex-1 flex-col ${resizing ? "pointer-events-none select-none" : ""}`}>
          <MiniAppFrame
            session={session}
            theme={theme}
            activeThread={activeThread}
            permissions={permissions}
            forwardedEvent={forwardedEvent}
            groupDbEvent={groupDbEvent}
            isLocked={isLocked}
            onForwardedConsumed={onForwardedConsumed}
            onPermissionRequired={onPermissionRequired}
            onRpcError={onRpcError}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {groupActiveApps.length > 0 && (
            <div className="space-y-2">
              <div
                className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                <Users className="h-3.5 w-3.5" />
                <span>{t("miniAppGroupAppsOptgroup")}</span>
              </div>
              <div className="space-y-1.5">
                {groupActiveApps.map((binding) => (
                  <button
                    key={`${binding.app_id}-${binding.version}`}
                    type="button"
                    onClick={() => onSelectApp(binding.app_id, { groupId: binding.group_id })}
                    className="hover-surface flex w-full items-center gap-3 rounded-xl p-3 text-left transition"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      <Blocks className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold">
                        {binding.manifest.name}
                      </div>
                      <div
                        className="truncate text-[11.5px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {binding.manifest.description}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("miniAppPersonalAppsOptgroup")}
            </div>
            <div className="space-y-1.5">
              {enabledPersonalApps.map((app) => (
                <button
                  key={app.app_id}
                  type="button"
                  onClick={() => onSelectApp(app.app_id, { groupId: null })}
                  className="hover-surface flex w-full items-center gap-3 rounded-xl p-3 text-left transition"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <Blocks className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold">{app.manifest.name}</div>
                    <div
                      className="truncate text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {app.manifest.description}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenHub}
            className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px dashed var(--border-subtle)",
              color: "var(--accent)",
            }}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>{t("miniAppOpenHubBtn")}</span>
          </button>
        </div>
      )}
    </aside>
  );
}
