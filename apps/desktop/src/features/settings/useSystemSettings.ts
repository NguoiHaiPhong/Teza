import { useEffect, useRef, useState } from "react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import type {
    ApiAuditLogDto,
    ApiClientDto, AutoStartStatusDto, LocalApiConfigDto,
    LocalApiStatusDto, RelayMode
} from "../../types";
import { DEFAULT_LOCAL_API_AUDIT_LIMIT } from "../../utils/automationHelpers";
import {
    type WebAppOpenMode
} from "../../utils/webApps";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";

interface Options {
  open: SettingsModalProps["open"];
  relayCfg: SettingsModalProps["relayCfg"];
  activeTab: CanonicalSettingsTab;
  mountedRef: React.RefObject<boolean>;
  localApiSubTabActive: boolean;
  authed: Exclude<SettingsModalProps["authed"], undefined>;
  onRelaySaved: SettingsModalProps["onRelaySaved"];
}

export function useSystemSettings({
  open, relayCfg, activeTab, mountedRef, localApiSubTabActive, authed, onRelaySaved,
}: Options) {
  const { t } = useI18n();
  const [relayEnabled, setRelayEnabled] = useState(false);
  const [relayMode, setRelayMode] = useState<RelayMode>("socks5");
  const [relayHost, setRelayHost] = useState("");
  const [relayPort, setRelayPort] = useState("1088");
  const [relayUser, setRelayUser] = useState("");
  const [relayPassword, setRelayPassword] = useState("");
  const [clearRelayPw, setClearRelayPw] = useState(false);
  const [routeMedia, setRouteMedia] = useState(true);
  const [relayTesting, setRelayTesting] = useState(false);
  const [relaySaving, setRelaySaving] = useState(false);
  const [relayFeedback, setRelayFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const relaySectionRef = useRef<HTMLDivElement | null>(null);

  const [waEditingId, setWaEditingId] = useState<string | null>(null);
  const [waName, setWaName] = useState("");
  const [waUrl, setWaUrl] = useState("");
  const [waIcon, setWaIcon] = useState("globe");
  const [waMode, setWaMode] = useState<WebAppOpenMode>("embedded");
  const [waError, setWaError] = useState<string | null>(null);

  const [autoStartStatus, setAutoStartStatus] = useState<AutoStartStatusDto | null>(null);
  const [autoStartSaving, setAutoStartSaving] = useState(false);
  const [autoStartError, setAutoStartError] = useState<string | null>(null);

  const [localApiConfig, setLocalApiConfig] = useState<LocalApiConfigDto | null>(null);
  const [localApiStatus, setLocalApiStatus] = useState<LocalApiStatusDto | null>(null);
  const [localApiClients, setLocalApiClients] = useState<ApiClientDto[]>([]);
  const [localApiAuditLogs, setLocalApiAuditLogs] = useState<ApiAuditLogDto[]>([]);
  const [localApiAuditLimit, setLocalApiAuditLimit] = useState<number>(DEFAULT_LOCAL_API_AUDIT_LIMIT);
  const [localApiLoading, setLocalApiLoading] = useState(false);
  const localApiAuditLimitRef = useRef<number>(DEFAULT_LOCAL_API_AUDIT_LIMIT);
  localApiAuditLimitRef.current = localApiAuditLimit;
  const localApiHasUnsavedSecretRef = useRef(false);

  const localApiDirtyRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setRelayEnabled(relayCfg?.enabled ?? false);
    setRelayMode(relayCfg?.mode ?? "socks5");
    setRelayHost(relayCfg?.host ?? "");
    setRelayPort(String(relayCfg?.port || 1088));
    setRelayUser(relayCfg?.username ?? "");
    setRelayPassword("");
    setClearRelayPw(false);
    setRouteMedia(relayCfg?.route_webview_media ?? true);
  }, [open, relayCfg]);

  useEffect(() => {
    if (!open || activeTab !== "system") return;
    let cancelled = false;
    setAutoStartError(null);
    void bridge
      .getAutoStartConfig()
      .then((status) => {
        if (!cancelled && mountedRef.current) {
          setAutoStartStatus(status);
        }
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current) {
          setAutoStartError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeTab]);

  useEffect(() => {
    if (!open || !localApiSubTabActive) {
      localApiHasUnsavedSecretRef.current = false;
      return;
    }
    let cancelled = false;
    let unlistenAudit: (() => void) | null = null;
    setLocalApiLoading(true);
    void Promise.all([
      bridge.localApiGetConfig(),
      bridge.localApiGetStatus(),
      authed ? bridge.localApiListClients() : Promise.resolve([] as ApiClientDto[]),
      bridge.localApiListAuditLogs(localApiAuditLimitRef.current),
    ])
      .then(([cfg, st, clients, logs]) => {
        if (cancelled || !mountedRef.current) return;
        setLocalApiConfig(cfg);
        setLocalApiStatus(st);
        setLocalApiClients(clients);
        setLocalApiAuditLogs(logs);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled && mountedRef.current) setLocalApiLoading(false);
      });

    void bridge
      .onLocalApiAudit((entry) => {
        if (cancelled || !mountedRef.current) return;
        const limit = localApiAuditLimitRef.current;
        setLocalApiAuditLogs((prev) => {
          if (prev.some((row) => row.id === entry.id)) return prev;
          return [entry, ...prev].slice(0, limit);
        });
        if (authed && entry.client_id && entry.client_id.trim()) {
          void bridge
            .localApiListClients()
            .then((clients) => {
              if (!cancelled && mountedRef.current) setLocalApiClients(clients);
            })
            .catch(() => undefined);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenAudit = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      setLocalApiLoading(false);
      unlistenAudit?.();
    };
  }, [open, localApiSubTabActive, authed]);

  const isRelayDirty = Boolean(
    relayEnabled !== (relayCfg?.enabled ?? false) ||
      relayMode !== (relayCfg?.mode ?? "socks5") ||
      relayHost.trim() !== (relayCfg?.host ?? "").trim() ||
      relayPort.trim() !== String(relayCfg?.port || 1088) ||
      relayUser.trim() !== (relayCfg?.username ?? "").trim() ||
      relayPassword.length > 0 ||
      clearRelayPw ||
      routeMedia !== (relayCfg?.route_webview_media ?? true),
  );

  const buildRelayPayload = () => {
    const parsedPort = Number(relayPort.trim());
    const safePort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 0;
    return {
      enabled: relayEnabled,
      mode: relayMode,
      host: relayHost.trim(),
      port: safePort,
      username: relayUser.trim(),
      password: relayPassword || undefined,
      clear_password: clearRelayPw,
      route_webview_media: routeMedia,
    };
  };

  const handleTestRelay = async () => {
    setRelayTesting(true);
    setRelayFeedback(null);
    try {
      const payload = { ...buildRelayPayload(), enabled: true };
      const res = await bridge.testRelayConnection(payload);
      setRelayFeedback({
        ok: true,
        text: t("relayTestSuccess", { host: payload.host, port: payload.port, ms: res.latency_ms }),
      });
    } catch (err) {
      setRelayFeedback({ ok: false, text: String(err) });
    } finally {
      setRelayTesting(false);
    }
  };

  const handleSaveRelay = async () => {
    setRelaySaving(true);
    setRelayFeedback(null);
    try {
      const saved = await bridge.saveRelayConfig(buildRelayPayload());
      onRelaySaved(saved);
      setRelayPassword("");
      setClearRelayPw(false);
      setRelayFeedback({
        ok: true,
        text: saved.enabled
          ? t("relaySaveOnMsg", { mode: saved.mode.toUpperCase(), host: saved.host, port: saved.port })
          : t("relaySaveOffMsg"),
      });
    } catch (err) {
      setRelayFeedback({ ok: false, text: String(err) });
    } finally {
      setRelaySaving(false);
    }
  };

  const handleUpdateAutoStart = async (enabled: boolean, startMinimized: boolean) => {
    setAutoStartSaving(true);
    setAutoStartError(null);
    try {
      const updated = await bridge.setAutoStartConfig(enabled, startMinimized);
      if (mountedRef.current) {
        setAutoStartStatus(updated);
      }
    } catch (err) {
      if (mountedRef.current) {
        setAutoStartError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setAutoStartSaving(false);
      }
    }
  };

  return {
    localApiHasUnsavedSecretRef, localApiDirtyRef, setRelayFeedback, setWaEditingId, setWaName,
    setWaUrl, setWaIcon, setWaMode, setWaError, relaySectionRef, isRelayDirty, setRelayEnabled,
    setRelayMode, setRelayHost, setRelayPort, setRelayUser, setRelayPassword, setClearRelayPw,
    setRouteMedia, autoStartStatus, autoStartSaving, handleUpdateAutoStart, autoStartError,
    waEditingId, waName, waError, waUrl, waIcon, waMode, relayEnabled, relayMode, relayHost,
    relayPort, relayUser, clearRelayPw, relayPassword, routeMedia, relayFeedback, relayTesting,
    relaySaving, handleTestRelay, handleSaveRelay, localApiConfig, localApiStatus,
    localApiClients, localApiAuditLogs, localApiLoading, localApiAuditLimit,
    localApiAuditLimitRef, setLocalApiAuditLimit, setLocalApiAuditLogs, setLocalApiStatus,
    setLocalApiConfig, setLocalApiClients,
  };
}
