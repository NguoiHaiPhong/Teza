import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, ShieldAlert } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  MiniAppForwardedMessagePayload,
  MiniAppGroupUpdatedEvent,
  MiniAppPermissionDto,
  MiniAppRpcResponseDto,
  MiniAppSessionDto,
  ThemeMode,
  ThreadKind,
} from "../types";
import {
  MINIAPP_IFRAME_SANDBOX,
  assertSafeIframeSandbox,
  buildMiniAppDemoSrcDoc,
  buildMiniAppForwardedMessagePayload,
  buildMiniAppHostEvent,
  buildMiniAppRpcResponse,
  buildMiniAppThemePayload,
  buildMiniAppThreadContextPayload,
  generateUtf8BomCsv,
  isMiniAppPermissionDeclared,
  isMiniAppPermissionGranted,
  isTrustedMiniAppIframeSource,
  resolveMiniAppRpcThreadId,
  sanitizeCsvFilename,
  validateMiniAppRpcRequest,
  type MiniAppHostEventName,
} from "../utils/miniAppBridge";

export interface MiniAppActiveThreadContext {
  threadId: string;
  title: string;
  kind: ThreadKind;
}

export interface MiniAppForwardedEvent {
  seq: number;
  targetAppId?: string;
  targetGroupId?: string | null;
  message: MiniAppForwardedMessagePayload;
}

export interface MiniAppGroupDbPushEvent {
  seq: number;
  event: MiniAppGroupUpdatedEvent;
}

export interface MiniAppFrameProps {
  session: MiniAppSessionDto;
  theme: ThemeMode;
  activeThread: MiniAppActiveThreadContext | null;
  permissions?: MiniAppPermissionDto[];
  forwardedEvent?: MiniAppForwardedEvent | null;
  groupDbEvent?: MiniAppGroupDbPushEvent | null;
  isLocked?: boolean;
  onForwardedConsumed?: (seq: number) => void;
  onPermissionRequired?: (permission: string) => void;
  onRpcError?: (message: string) => void;
}

function matchesForwardedTarget(
  ev: MiniAppForwardedEvent,
  appId: string,
  groupId?: string | null,
): boolean {
  if (ev.targetAppId && ev.targetAppId !== appId) return false;
  if (ev.targetGroupId !== undefined && (ev.targetGroupId ?? null) !== (groupId ?? null)) {
    return false;
  }
  return true;
}

function readThemePalettePayload(theme: ThemeMode) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return buildMiniAppThemePayload(theme);
  }
  const style = window.getComputedStyle(document.documentElement);
  const readVar = (name: string) => style.getPropertyValue(name).trim();
  const colorMode: "light" | "dark" = theme === "light" ? "light" : "dark";
  const vars: Record<string, string> = {
    "--accent": readVar("--accent"),
    "--accent-soft": readVar("--accent-soft"),
    "--text-on-accent": readVar("--text-on-accent"),
    "--bg-stage": readVar("--bg-stage"),
    "--bg-sidebar": readVar("--bg-sidebar"),
    "--bg-surface": colorMode === "light" ? "#faf7f2" : readVar("--bg-surface"),
    "--text-primary": readVar("--text-primary"),
    "--text-secondary": readVar("--text-secondary"),
    "--border-subtle": readVar("--border-subtle"),
    "--danger-bg": readVar("--danger-bg"),
    "--danger-text": readVar("--danger-text"),
  };
  const extendedVars = [
    "--bg-elevated",
    "--bg-input",
    "--bg-hover",
    "--text-muted",
    "--status-success-text",
    "--status-warn-text",
    "--status-info-text",
    "--bg-panel-solid",
    "--bg-panel",
  ] as const;
  for (const name of extendedVars) {
    const val = readVar(name);
    if (val) vars[name] = val;
  }
  return buildMiniAppThemePayload(theme, vars);
}

function triggerClientUtf8BomCsvDownload(
  filename: string,
  headers: string[],
  rows: unknown[][],
): void {
  if (typeof document === "undefined") return;
  const csv = generateUtf8BomCsv(headers, rows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = sanitizeCsvFilename(filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function MiniAppFrame({
  session,
  theme,
  activeThread,
  permissions = [],
  forwardedEvent = null,
  groupDbEvent = null,
  isLocked = false,
  onForwardedConsumed,
  onPermissionRequired,
  onRpcError,
}: MiniAppFrameProps) {
  const { t } = useI18n();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const loadedRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const activeThreadRef = useRef(activeThread);
  activeThreadRef.current = activeThread;
  const onForwardedConsumedRef = useRef(onForwardedConsumed);
  onForwardedConsumedRef.current = onForwardedConsumed;
  const onPermissionRequiredRef = useRef(onPermissionRequired);
  onPermissionRequiredRef.current = onPermissionRequired;
  const onRpcErrorRef = useRef(onRpcError);
  onRpcErrorRef.current = onRpcError;
  const lastDeliveredForwardSeqRef = useRef<number>(0);
  const pendingForwardRef = useRef<MiniAppForwardedEvent | null>(null);
  const lastDeliveredGroupDbSeqRef = useRef<number>(0);
  const authorizedSessionIdRef = useRef<string>(session.session_id);
  const authorizedThreadIdsRef = useRef<Set<string>>(new Set());
  if (authorizedSessionIdRef.current !== session.session_id) {
    authorizedSessionIdRef.current = session.session_id;
    authorizedThreadIdsRef.current = new Set();
  }

  const isDemoMode = session.entry_url.startsWith("demo://");
  const demoSrcDoc = useMemo(
    () => (isDemoMode ? buildMiniAppDemoSrcDoc(session) : undefined),
    [isDemoMode, session],
  );

  const sandboxSafe = assertSafeIframeSandbox(MINIAPP_IFRAME_SANDBOX);

  const postHostEvent = useCallback((event: MiniAppHostEventName, payload: unknown) => {
    const win = iframeRef.current?.contentWindow;
    const currentSession = sessionRef.current;
    if (!win || !currentSession?.channel_token) return;
    // Sandboxed iframes without allow-same-origin have opaque origin "null";
    // authenticity is enforced via exact contentWindow identity + 256-bit channelToken.
    win.postMessage(buildMiniAppHostEvent(currentSession.channel_token, event, payload), "*");
  }, []);

  // Reset load status whenever session or lock state changes
  useEffect(() => {
    loadedRef.current = false;
    setIframeLoaded(false);
  }, [session.session_id, isLocked]);

  // Listen to strictly verified postMessage RPCs from the sandboxed iframe
  useEffect(() => {
    if (isLocked || !sandboxSafe) return;

    const handleMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow ?? null;
      if (!isTrustedMiniAppIframeSource(event.source, iframeWindow)) {
        return;
      }

      const activeSession = sessionRef.current;
      const validated = validateMiniAppRpcRequest(event.data, activeSession.channel_token);
      if (!validated.ok) {
        return;
      }

      const { requestId, method, params } = validated.request;
      const sessionId = activeSession.session_id;
      const channelToken = activeSession.channel_token;

      const reply = (response: MiniAppRpcResponseDto) => {
        if (sessionRef.current.session_id !== sessionId) return;
        const targetWin = iframeRef.current?.contentWindow;
        if (!targetWin) return;
        targetWin.postMessage(buildMiniAppRpcResponse(channelToken, requestId, response), "*");
      };

      // Handle theme.get directly with live CSS theme variables (theme:read is auto-granted basic)
      if (method === "theme.get" || method === "theme:get") {
        reply({ ok: true, result: readThemePalettePayload(themeRef.current) });
        return;
      }

      const resolvedThread = resolveMiniAppRpcThreadId(
        method,
        params,
        activeThreadRef.current?.threadId ?? "",
        activeSession.group_id ?? "",
        authorizedThreadIdsRef.current,
      );
      if (!resolvedThread.ok) {
        reply({
          ok: false,
          error: {
            code: resolvedThread.code,
            message: resolvedThread.message,
          },
        });
        return;
      }

      void bridge
        .miniappRpc(
          sessionId,
          method,
          params,
          channelToken,
          resolvedThread.threadId,
        )
        .then((res) => {
          if (
            !res.ok &&
            res.error &&
            (res.error.code === "PERMISSION_REQUIRED" || res.error.code === "PERMISSION_DENIED") &&
            res.error.permission
          ) {
            onPermissionRequiredRef.current?.(res.error.permission);
          }

          if (
            res.ok &&
            (method === "ui.exportCsv" || method === "ui:exportCsv" || method === "ui:export_csv") &&
            res.result &&
            typeof res.result === "object"
          ) {
            const payload = res.result as {
              downloadClientCsv?: boolean;
              filename?: string;
              headers?: unknown;
              rows?: unknown;
            };
            if (payload.downloadClientCsv) {
              const headers = Array.isArray(payload.headers)
                ? payload.headers.map((h) => String(h ?? ""))
                : [];
              const rows = Array.isArray(payload.rows)
                ? payload.rows.map((r) => (Array.isArray(r) ? r : [r]))
                : [];
              triggerClientUtf8BomCsvDownload(payload.filename || "export.csv", headers, rows);
            }
          }

          reply(res);
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          onRpcErrorRef.current?.(message);
          reply({
            ok: false,
            error: {
              code: "RPC_INTERNAL_ERROR",
              message,
            },
          });
        });
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [isLocked, sandboxSafe, session.session_id]);

  // Push theme updates into the sandboxed iframe
  useEffect(() => {
    if (!iframeLoaded || isLocked) return;
    if (
      typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-theme") !== theme &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      const rafId = window.requestAnimationFrame(() => {
        postHostEvent("theme:changed", readThemePalettePayload(theme));
      });
      return () => {
        window.cancelAnimationFrame(rafId);
      };
    }
    postHostEvent("theme:changed", readThemePalettePayload(theme));
  }, [iframeLoaded, isLocked, theme, postHostEvent]);

  const canPushThreadContext = useMemo(
    () =>
      isMiniAppPermissionGranted(
        session.manifest,
        permissions,
        "thread:context",
        activeThread?.threadId,
      ),
    [session.manifest, permissions, activeThread?.threadId],
  );
  const canPushThreadContextRef = useRef(canPushThreadContext);
  canPushThreadContextRef.current = canPushThreadContext;
  if (canPushThreadContext && activeThread?.threadId) {
    const cleanTid = activeThread.threadId.trim();
    if (cleanTid) {
      authorizedThreadIdsRef.current.add(cleanTid);
    }
  }

  // Immediately revoke cached per-thread authorization whenever permissions or manifest change
  useEffect(() => {
    for (const tid of [...authorizedThreadIdsRef.current]) {
      if (!isMiniAppPermissionGranted(session.manifest, permissions, "thread:context", tid)) {
        authorizedThreadIdsRef.current.delete(tid);
      }
    }
  }, [permissions, session.manifest]);

  const canReceiveForwardedMessages = useMemo(
    () => isMiniAppPermissionDeclared(session.manifest, "messages:selection"),
    [session.manifest],
  );
  const canReceiveForwardedMessagesRef = useRef(canReceiveForwardedMessages);
  canReceiveForwardedMessagesRef.current = canReceiveForwardedMessages;

  // Push active thread changes into the sandboxed iframe ONLY when thread:context is declared AND granted.
  // If declared but not granted on the newly selected thread, push `null` so the iframe clears stale data
  // from the previous thread instead of displaying another conversation's notes.
  useEffect(() => {
    if (!iframeLoaded || isLocked) return;
    if (canPushThreadContext) {
      postHostEvent("context:threadChanged", buildMiniAppThreadContextPayload(activeThread));
    } else if (isMiniAppPermissionDeclared(session.manifest, "thread:context")) {
      postHostEvent("context:threadChanged", null);
    }
  }, [
    iframeLoaded,
    isLocked,
    canPushThreadContext,
    session.manifest,
    activeThread?.threadId,
    activeThread?.title,
    activeThread?.kind,
    postHostEvent,
  ]);

  // Push forwarded message events ONLY when messages:selection is declared in manifest
  // and the event is targeted at the currently active Mini App session.
  useEffect(() => {
    if (!forwardedEvent || isLocked || !canReceiveForwardedMessages) return;
    if (!matchesForwardedTarget(forwardedEvent, session.app_id, session.group_id)) return;
    if (forwardedEvent.seq <= lastDeliveredForwardSeqRef.current) return;
    if (!loadedRef.current) {
      pendingForwardRef.current = forwardedEvent;
      return;
    }
    pendingForwardRef.current = null;
    lastDeliveredForwardSeqRef.current = forwardedEvent.seq;
    postHostEvent(
      "messages:forwarded",
      buildMiniAppForwardedMessagePayload(forwardedEvent.message),
    );
    onForwardedConsumedRef.current?.(forwardedEvent.seq);
  }, [
    forwardedEvent,
    isLocked,
    canReceiveForwardedMessages,
    session.session_id,
    session.app_id,
    session.group_id,
    postHostEvent,
  ]);

  // Push realtime groupDb:changed events from HubDriver ONLY for matching (group_id, app_id) when group:db is granted
  useEffect(() => {
    if (!groupDbEvent || !iframeLoaded || isLocked || session.is_sandbox_preview) return;
    if (groupDbEvent.seq <= lastDeliveredGroupDbSeqRef.current) return;
    const ev = groupDbEvent.event;
    const effectiveGroupId =
      session.group_id?.trim() ||
      (activeThreadRef.current?.kind === "group"
        ? activeThreadRef.current.threadId.trim()
        : "");
    if (!effectiveGroupId || effectiveGroupId !== ev.group_id) return;
    if (!isMiniAppPermissionGranted(session.manifest, permissions, "group:db", effectiveGroupId)) {
      return;
    }
    if (ev.app_id && ev.app_id !== session.app_id) return;
    lastDeliveredGroupDbSeqRef.current = groupDbEvent.seq;
    postHostEvent("groupDb:changed", {
      groupId: ev.group_id,
      appId: ev.app_id,
      collection: ev.collection ?? null,
      recordId: ev.record_id ?? null,
      op: ev.op ?? null,
      updatedAt: ev.updated_at,
    });
  }, [
    groupDbEvent,
    iframeLoaded,
    isLocked,
    session.is_sandbox_preview,
    session.manifest,
    session.group_id,
    session.app_id,
    permissions,
    postHostEvent,
  ]);

  const handleIframeLoad = useCallback(() => {
    loadedRef.current = true;
    setIframeLoaded(true);
    postHostEvent("theme:changed", readThemePalettePayload(themeRef.current));
    if (canPushThreadContextRef.current) {
      postHostEvent(
        "context:threadChanged",
        buildMiniAppThreadContextPayload(activeThreadRef.current),
      );
    }
    const pending = pendingForwardRef.current;
    if (pending) {
      const curSession = sessionRef.current;
      if (!matchesForwardedTarget(pending, curSession.app_id, curSession.group_id)) {
        pendingForwardRef.current = null;
      } else if (
        canReceiveForwardedMessagesRef.current &&
        pending.seq > lastDeliveredForwardSeqRef.current
      ) {
        pendingForwardRef.current = null;
        lastDeliveredForwardSeqRef.current = pending.seq;
        postHostEvent(
          "messages:forwarded",
          buildMiniAppForwardedMessagePayload(pending.message),
        );
        onForwardedConsumedRef.current?.(pending.seq);
      } else if (!canReceiveForwardedMessagesRef.current) {
        pendingForwardRef.current = null;
      }
    }
  }, [postHostEvent]);

  if (!sandboxSafe) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs"
        style={{ color: "var(--danger-text)" }}
      >
        <ShieldAlert className="h-6 w-6" />
        <span>{t("miniAppSandboxViolationError")}</span>
      </div>
    );
  }

  if (isLocked) {
    return (
      <div
        className="flex flex-1 items-center justify-center p-6 text-xs"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("miniAppLockedPlaceholder")}
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {!iframeLoaded && (
        <div
          className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 text-xs"
          style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("miniAppLoadingFrame")}</span>
        </div>
      )}
      <iframe
        key={session.session_id}
        ref={iframeRef}
        title={session.manifest.name}
        sandbox={MINIAPP_IFRAME_SANDBOX}
        referrerPolicy="no-referrer"
        allow=""
        src={isDemoMode ? undefined : session.entry_url}
        srcDoc={isDemoMode ? demoSrcDoc : undefined}
        onLoad={handleIframeLoad}
        className="h-full w-full flex-1 border-0 bg-transparent"
      />
    </div>
  );
}
