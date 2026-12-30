import { Suspense, lazy } from "react";
import {
    AlertTriangle, ArrowDownToLine, Bug, CheckCircle2, ExternalLink, Globe, History, Loader2, Monitor,
    Network, Plus, RefreshCw, SlidersHorizontal, Terminal,
    Trash2
} from "lucide-react";
import { bridge } from "../../bridge";
import { ErrorDiagnosticsCard } from "../../components/ErrorDiagnosticsCard";
import { P2pRelaySettingsSection } from "../../components/P2pRelaySettingsSection";
import { VersionHistoryPanel } from "../../components/VersionHistoryPanel";
import { useI18n } from "../../i18n";
import type {
    ApiClientDto
} from "../../types";
import {
    extractWebAppDomain,
    normalizeWebUrl,
    type WebAppItem
} from "../../utils/webApps";
import { WEBAPP_ICON_OPTIONS, renderWebAppIcon } from "../../components/WebAppWorkspace";

import type { SettingsModalProps, CanonicalSettingsTab, ConfirmAction } from "./types";
import { SubTabBar, ToggleRow } from "./Controls";
import type { useSystemSettings } from "./useSystemSettings";

const LocalApiPanel = lazy(() => import("../../components/LocalApiPanel"));

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  requestSubTabChange: (tab: CanonicalSettingsTab, subTab: string) => void;
  availableUpdate: SettingsModalProps["availableUpdate"];
  closeToTray: SettingsModalProps["closeToTray"];
  onCloseToTrayChange: SettingsModalProps["onCloseToTrayChange"];
  appVersion: SettingsModalProps["appVersion"];
  onClose: SettingsModalProps["onClose"];
  onOpenUpdateModal: SettingsModalProps["onOpenUpdateModal"];
  webAppsCfg: SettingsModalProps["webAppsCfg"];
  onWebAppsCfgChange: SettingsModalProps["onWebAppsCfgChange"];
  confirmAction: ConfirmAction;
  setConfirmAction: React.Dispatch<React.SetStateAction<ConfirmAction>>;
  onOpenWebApp: SettingsModalProps["onOpenWebApp"];
  relayCfg: SettingsModalProps["relayCfg"];
  threads: Exclude<SettingsModalProps["threads"], undefined>;
  authed: Exclude<SettingsModalProps["authed"], undefined>;
  mountedRef: React.RefObject<boolean>;
  state: ReturnType<typeof useSystemSettings>;
}

export function SystemPage({
  getSubTab, requestSubTabChange, availableUpdate, closeToTray, onCloseToTrayChange, appVersion,
  onClose, onOpenUpdateModal, webAppsCfg, onWebAppsCfgChange, confirmAction, setConfirmAction,
  onOpenWebApp, relayCfg, threads, authed, mountedRef, state,
}: Props) {
  const {
    localApiHasUnsavedSecretRef, localApiDirtyRef, setRelayFeedback, setWaEditingId, setWaName,
    setWaUrl, setWaIcon, setWaMode, setWaError, relaySectionRef, setRelayEnabled, setRelayMode,
    setRelayHost, setRelayPort, setRelayUser, setRelayPassword, setClearRelayPw, setRouteMedia,
    autoStartStatus, autoStartSaving, handleUpdateAutoStart, autoStartError, waEditingId, waName,
    waError, waUrl, waIcon, waMode, relayEnabled, relayMode, relayHost, relayPort, relayUser,
    clearRelayPw, relayPassword, routeMedia, relayFeedback, relayTesting, relaySaving,
    handleTestRelay, handleSaveRelay, localApiConfig, localApiStatus, localApiClients,
    localApiAuditLogs, localApiLoading, localApiAuditLimit, localApiAuditLimitRef,
    setLocalApiAuditLimit, setLocalApiAuditLogs, setLocalApiStatus, setLocalApiConfig,
    setLocalApiClients,
  } = state;
  const { t } = useI18n();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("system")}
        onSelect={(id) => requestSubTabChange("system", id)}
        items={[
          {
            id: "general",
            label: t("subTabSystemGeneral"),
            icon: SlidersHorizontal,
            dot: Boolean(availableUpdate),
          },
          { id: "webapps", label: t("tabWebApps"), icon: Globe },
          { id: "network", label: t("tabNetwork"), icon: Network },
          { id: "local-api", label: t("tabLocalApi"), icon: Terminal },
          { id: "history", label: t("subTabSystemHistory"), icon: History },
          { id: "diagnostics", label: t("subTabSystemDiagnostics"), icon: Bug },
        ]}
      />
      <div className="space-y-5 p-5">
        {getSubTab("system") === "general" && (
          <section data-setting-id="system-tray-update" className="space-y-2">
        <h4
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("systemTrayHeading")}
        </h4>
        <div className="space-y-2 rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
          {(autoStartStatus?.supported ?? true) && (
            <>
              <ToggleRow
                icon={<Monitor className="h-4 w-4" />}
                label={t("autoStartLabel")}
                desc={t("autoStartDesc")}
                checked={autoStartStatus?.enabled ?? true}
                disabled={autoStartSaving || !autoStartStatus}
                onChange={(enabled) =>
                  void handleUpdateAutoStart(
                    enabled,
                    autoStartStatus?.start_minimized ?? false,
                  )
                }
              />
              {(autoStartStatus?.enabled ?? false) && (
                <div className="pl-4">
                  <ToggleRow
                    icon={<ArrowDownToLine className="h-4 w-4" />}
                    label={t("autoStartMinimizedLabel")}
                    desc={t("autoStartMinimizedDesc")}
                    checked={autoStartStatus?.start_minimized ?? false}
                    disabled={autoStartSaving || !autoStartStatus}
                    onChange={(startMinimized) =>
                      void handleUpdateAutoStart(true, startMinimized)
                    }
                  />
                </div>
              )}
              {autoStartStatus?.disabled_by_os && (
                <div
                  className="mx-2 flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                  style={{
                    background: "rgba(245, 158, 11, 0.14)",
                    color: "var(--status-warn-text)",
                  }}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{t("autoStartDisabledByOsWarn")}</span>
                </div>
              )}
              {autoStartStatus?.is_dev_build && (
                <div
                  className="mx-2 rounded-lg px-2.5 py-1.5 text-[11px]"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {t("autoStartDevNote")}
                </div>
              )}
              {autoStartError && (
                <div
                  className="mx-2 rounded-lg px-2.5 py-1.5 text-[11.5px]"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }}
                >
                  {autoStartError}
                </div>
              )}
              <div
                className="border-t"
                style={{ borderColor: "var(--border-subtle)" }}
              />
            </>
          )}
          <ToggleRow
            icon={<ArrowDownToLine className="h-4 w-4" />}
            label={t("closeToTrayLabel")}
            desc={t("closeToTrayDesc")}
            checked={closeToTray}
            onChange={onCloseToTrayChange}
          />
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-[13.5px] font-medium">
                {t("appVersionTitle", { version: appVersion || "0.6.1" })}
              </div>
              <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {availableUpdate
                  ? t("appUpdateReady", { version: availableUpdate.version })
                  : t("appUpdateCheckDesc")}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => requestSubTabChange("system", "history")}
                className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <History className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                <span>{t("versionHistoryOpenBtn")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenUpdateModal();
                }}
                className="tf-btn rounded-lg px-3 py-1.5 text-xs font-semibold"
              >
                {availableUpdate ? t("updateNowBtn") : t("checkBtn")}
              </button>
            </div>
          </div>
        </div>
      </section>
        )}

        {getSubTab("system") === "history" && (
          <VersionHistoryPanel currentVersion={appVersion || "0.6.1"} />
        )}

        {getSubTab("system") === "diagnostics" && (
          <ErrorDiagnosticsCard standalone appVersion={appVersion || "0.6.1"} />
        )}

        {getSubTab("system") === "webapps" && (

    <section data-setting-id="webapps-hub" className="space-y-3">
      <h4
        className="text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("webappSectionHeading")}
      </h4>
      <div className="rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
        <ToggleRow
          icon={<Globe className="h-4 w-4" />}
          label={t("webappEnableLabel")}
          desc={t("webappEnableDesc")}
          checked={webAppsCfg.enabled}
          onChange={(enabled) => onWebAppsCfgChange({ ...webAppsCfg, enabled })}
        />
      </div>

      <div
        className="space-y-2.5 rounded-xl p-3.5"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="text-xs font-semibold">
          {waEditingId ? t("webappEditTitle") : t("webappAddTitle")}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            value={waName}
            onChange={(e) => {
              setWaName(e.target.value);
              if (waError) setWaError(null);
            }}
            placeholder={t("webappNamePlaceholder")}
            className="rounded-lg px-3 py-1.5 text-xs outline-none"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          />
          <input
            value={waUrl}
            onChange={(e) => {
              setWaUrl(e.target.value);
              if (waError) setWaError(null);
            }}
            placeholder={t("webappUrlPlaceholder")}
            className="rounded-lg px-3 py-1.5 text-xs outline-none"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {WEBAPP_ICON_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const picked = waIcon === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.label}
                  onClick={() => setWaIcon(opt.id)}
                  className="rounded-lg p-1.5 transition"
                  style={{
                    background: picked ? "var(--bg-active)" : "var(--bg-sidebar)",
                    color: picked ? "var(--text-on-active)" : "var(--text-secondary)",
                  }}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>
          <select
            value={waMode}
            onChange={(e) =>
              setWaMode(e.target.value === "external" ? "external" : "embedded")
            }
            className="rounded-lg px-2.5 py-1.5 text-xs outline-none"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <option value="embedded">{t("webappModeEmbedded")}</option>
            <option value="external">{t("webappModeExternal")}</option>
          </select>
        </div>
        {waError && (
          <div
            className="rounded-lg px-3 py-1.5 text-xs"
            style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
          >
            {waError}
          </div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const cleanName = waName.trim();
              const normUrl = normalizeWebUrl(waUrl);
              if (!cleanName) {
                setWaError(t("webappErrNoName"));
                return;
              }
              if (!normUrl) {
                setWaError(t("webappErrBadUrl"));
                return;
              }
              if (waEditingId) {
                onWebAppsCfgChange({
                  ...webAppsCfg,
                  items: webAppsCfg.items.map((it) =>
                    it.id === waEditingId
                      ? { ...it, name: cleanName, url: normUrl, icon: waIcon, openMode: waMode }
                      : it,
                  ),
                });
                setWaEditingId(null);
              } else {
                const nextItem: WebAppItem = {
                  id: `wa-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                  name: cleanName,
                  url: normUrl,
                  icon: waIcon,
                  openMode: waMode,
                };
                onWebAppsCfgChange({
                  ...webAppsCfg,
                  enabled: true,
                  items: [...webAppsCfg.items, nextItem],
                });
              }
              setWaName("");
              setWaUrl("");
              setWaIcon("globe");
              setWaMode("embedded");
              setWaError(null);
            }}
            className="tf-btn inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{waEditingId ? t("webappBtnUpdate") : t("webappBtnAdd")}</span>
          </button>
          {waEditingId && (
            <button
              type="button"
              onClick={() => {
                setWaEditingId(null);
                setWaName("");
                setWaUrl("");
                setWaIcon("globe");
                setWaMode("embedded");
                setWaError(null);
              }}
              className="rounded-lg px-3 py-1.5 text-xs font-medium opacity-80 hover:opacity-100"
              style={{ background: "var(--bg-sidebar)" }}
            >
              {t("cancel")}
            </button>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        {webAppsCfg.items.length === 0 ? (
          <div
            className="rounded-xl p-4 text-center text-xs"
            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
          >
            {t("webappEmpty")}
          </div>
        ) : (
          webAppsCfg.items.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-xl px-3 py-2"
              style={{ background: "var(--bg-surface)" }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span style={{ color: "var(--accent)" }}>
                  {renderWebAppIcon(item.icon, "h-4 w-4")}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold">{item.name}</div>
                  <div
                    className="truncate text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {extractWebAppDomain(item.url)} ·{" "}
                    {item.openMode === "external"
                      ? t("webappModeExternalShort")
                      : t("webappModeEmbeddedShort")}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {confirmAction?.kind === "delete_webapp" &&
                confirmAction.id === item.id ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmAction(null);
                        onWebAppsCfgChange({
                          ...webAppsCfg,
                          items: webAppsCfg.items.filter((x) => x.id !== item.id),
                        });
                        if (waEditingId === item.id) {
                          setWaEditingId(null);
                          setWaName("");
                          setWaUrl("");
                        }
                      }}
                      className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500"
                    >
                      {t("webappAccountsConfirmDelete")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAction(null)}
                      title={t("cancel")}
                      className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-sidebar)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {t("cancel")}
                    </button>
                  </>
                ) : (
                  <>
                    {onOpenWebApp && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenWebApp(item);
                        }}
                        title={t("webappOpenNowTitle")}
                        className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                        style={{ background: "var(--bg-sidebar)", color: "var(--accent)" }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmAction(null);
                        setWaEditingId(item.id);
                        setWaName(item.name);
                        setWaUrl(item.url);
                        setWaIcon(item.icon);
                        setWaMode(item.openMode);
                        setWaError(null);
                      }}
                      className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                      style={{ background: "var(--bg-sidebar)" }}
                    >
                      {t("edit")}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmAction({ kind: "delete_webapp", id: item.id })
                      }
                      title={t("delete")}
                      aria-label={t("delete")}
                      className="hover-menu rounded-lg p-1.5"
                      style={{ color: "var(--danger-text)" }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
        )}

        {getSubTab("system") === "network" && (

    <div ref={relaySectionRef} data-setting-id="network-relay" className="space-y-2.5">
      <h4
        className="text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("networkHeading")}
      </h4>
      <div className="space-y-3 rounded-xl p-3" style={{ background: "var(--bg-surface)" }}>
        <ToggleRow
          icon={<Network className="h-4 w-4" />}
          label={t("relayEnableLabel")}
          desc={t("relayEnableDesc")}
          checked={relayEnabled}
          onChange={(v) => {
            setRelayEnabled(v);
            setRelayFeedback(null);
          }}
        />

        <div className="space-y-2.5 border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
          <div>
            <div className="mb-1 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {t("relayProtocolLabel")}
            </div>
            <div
              className="grid grid-cols-2 gap-1 rounded-xl p-1"
              style={{ background: "var(--bg-sidebar)" }}
            >
              {(
                [
                  { id: "socks5", label: t("relaySocks5Label") },
                  { id: "http", label: t("relayHttpLabel") },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRelayMode(opt.id)}
                  className="rounded-lg py-1.5 text-xs font-medium transition"
                  style={{
                    background: relayMode === opt.id ? "var(--accent)" : "transparent",
                    color:
                      relayMode === opt.id
                        ? "var(--text-on-accent)"
                        : "var(--text-secondary)",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                {t("relayHostLabel")}
              </label>
              <input
                value={relayHost}
                onChange={(e) => setRelayHost(e.target.value)}
                placeholder="10.7.12.233"
                className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                {t("relayPortLabel")}
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={relayPort}
                onChange={(e) => setRelayPort(e.target.value)}
                placeholder="1088"
                className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                {t("relayUserLabel")}
              </label>
              <input
                value={relayUser}
                onChange={(e) => setRelayUser(e.target.value)}
                placeholder="teza"
                className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("relayPasswordLabel")}
                </label>
                {relayCfg?.has_password && !clearRelayPw && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearRelayPw(true);
                      setRelayPassword("");
                    }}
                    className="text-[11px] underline hover:opacity-80"
                    style={{ color: "var(--danger-text)" }}
                  >
                    {t("relayClearPwBtn")}
                  </button>
                )}
              </div>
              <input
                type="password"
                value={relayPassword}
                onChange={(e) => {
                  setRelayPassword(e.target.value);
                  if (e.target.value) setClearRelayPw(false);
                }}
                placeholder={
                  relayCfg?.has_password && !clearRelayPw
                    ? t("relayPwSavedPlaceholder")
                    : t("relayPwPlaceholder")
                }
                className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5 text-[13px]">
            <span style={{ color: "var(--text-secondary)" }}>
              {t("relayRouteMediaLabel")}
            </span>
            <input
              type="checkbox"
              checked={routeMedia}
              onChange={(e) => setRouteMedia(e.target.checked)}
              className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
            />
          </label>

          {relayFeedback && (
            <div
              className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
              style={{
                background: relayFeedback.ok ? "rgba(16,185,129,0.12)" : "var(--danger-bg)",
                color: relayFeedback.ok ? "var(--status-success-text)" : "var(--danger-text)",
              }}
            >
              {relayFeedback.ok && <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              <span>{relayFeedback.text}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={relayTesting || relaySaving || !relayHost.trim()}
              onClick={() => void handleTestRelay()}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {relayTesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{t("relayTestBtn")}</span>
            </button>
            <button
              type="button"
              disabled={relaySaving || relayTesting}
              onClick={() => void handleSaveRelay()}
              className="tf-btn flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              {relaySaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t("relaySaveBtn")}</span>
            </button>
          </div>
        </div>
      </div>
      <P2pRelaySettingsSection />
    </div>
        )}

        {getSubTab("system") === "local-api" && (

    <div data-setting-id="local-api-server">
    <Suspense
      fallback={
        <div
          className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("loadingPanelLabel")}</span>
        </div>
      }
    >
      <LocalApiPanel
        config={localApiConfig}
        status={localApiStatus}
        clients={localApiClients}
        auditLogs={localApiAuditLogs}
        threads={threads}
        loading={localApiLoading}
        unauthenticated={!authed}
        auditLimit={localApiAuditLimit}
        onAuditLimitChange={async (nextLimit) => {
          localApiAuditLimitRef.current = nextLimit;
          setLocalApiAuditLimit(nextLimit);
          const logs = await bridge.localApiListAuditLogs(nextLimit);
          if (mountedRef.current) setLocalApiAuditLogs(logs);
        }}
        onHasUnsavedSecretChange={(hasSecret) => {
          localApiHasUnsavedSecretRef.current = hasSecret;
        }}
        onDirtyChange={(dirty) => {
          localApiDirtyRef.current = dirty;
        }}
        onKillSwitch={async () => {
          const st = await bridge.localApiKillSwitch();
          if (mountedRef.current) {
            setLocalApiStatus(st);
            setLocalApiConfig((prev) => (prev ? { ...prev, enabled: false } : prev));
          }
          return st;
        }}
        onSaveConfig={async (nextCfg) => {
          try {
            const st = await bridge.localApiUpdateConfig(nextCfg);
            if (mountedRef.current) {
              setLocalApiConfig(nextCfg);
              setLocalApiStatus(st);
            }
            return st;
          } catch (err) {
            void bridge
              .localApiGetStatus()
              .then((st) => {
                if (mountedRef.current) setLocalApiStatus(st);
              })
              .catch(() => undefined);
            throw err;
          }
        }}
        onCreateClient={async (input) => {
          const created = await bridge.localApiCreateClient(input);
          setLocalApiClients((prev) => [created.client, ...prev]);
          void bridge
            .localApiGetStatus()
            .then((st) => {
              if (mountedRef.current) setLocalApiStatus(st);
            })
            .catch(() => undefined);
          return created;
        }}
        onUpdateClient={async (id, input) => {
          const updated = await bridge.localApiUpdateClient(id, input);
          if (updated) {
            setLocalApiClients((prev) =>
              prev.map((c) => (c.id === id ? updated : c)),
            );
          }
          void bridge
            .localApiGetStatus()
            .then((st) => {
              if (mountedRef.current) setLocalApiStatus(st);
            })
            .catch(() => undefined);
          return updated ?? undefined;
        }}
        onDeleteClient={async (id) => {
          await bridge.localApiDeleteClient(id);
          setLocalApiClients((prev) => prev.filter((c) => c.id !== id));
          void bridge
            .localApiGetStatus()
            .then((st) => {
              if (mountedRef.current) setLocalApiStatus(st);
            })
            .catch(() => undefined);
        }}
        onRefreshAudit={async () => {
          const [logs, st, clients] = await Promise.all([
            bridge.localApiListAuditLogs(localApiAuditLimitRef.current),
            bridge.localApiGetStatus(),
            authed ? bridge.localApiListClients() : Promise.resolve([] as ApiClientDto[]),
          ]);
          if (mountedRef.current) {
            setLocalApiAuditLogs(logs);
            setLocalApiStatus(st);
            setLocalApiClients(clients);
          }
        }}
        onClearAudit={async () => {
          await bridge.localApiClearAuditLogs();
          setLocalApiAuditLogs([]);
        }}
      />
    </Suspense>
    </div>
        )}
      </div>
    </>
  );
}
