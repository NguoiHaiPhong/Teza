import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, ShieldAlert } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  MiniAppForwardedMessagePayload,
  MiniAppRpcResponseDto,
  MiniAppSessionDto,
  ThemeMode,
  ThreadKind,
} from "../types";
import {
  MINIAPP_IFRAME_SANDBOX,
  assertSafeIframeSandbox,
  buildMiniAppDemoSrcDoc,
  buildMiniAppHostEvent,
  buildMiniAppRpcResponse,
  generateUtf8BomCsv,
  isTrustedMiniAppIframeSource,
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
  message: MiniAppForwardedMessagePayload;
}

export interface MiniAppFrameProps {
  session: MiniAppSessionDto;
  theme: ThemeMode;
  activeThread: MiniAppActiveThreadContext | null;
  forwardedEvent?: MiniAppForwardedEvent | null;
  isLocked?: boolean;
  onPermissionRequired?: (permission: string) => void;
  onRpcError?: (message: string) => void;
}

function readThemePalettePayload(theme: ThemeMode) {
  const isDark = theme !== "light";
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { mode: theme, isDark };
  }
  const style = window.getComputedStyle(document.documentElement);
  const readVar = (name: string) => style.getPropertyValue(name).trim();
  return {
    mode: theme,
    isDark,
    tokens: {
      accent: readVar("--accent"),
      bgStage: readVar("--bg-stage"),
      bgSidebar: readVar("--bg-sidebar"),
      bgSurface: readVar("--bg-surface"),
      textPrimary: readVar("--text-primary"),
      textSecondary: readVar("--text-secondary"),
      borderSubtle: readVar("--border-subtle"),
      dangerBg: readVar("--danger-bg"),
      dangerText: readVar("--danger-text"),
    },
  };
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
  forwardedEvent = null,
  isLocked = false,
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
  const onPermissionRequiredRef = useRef(onPermissionRequired);
  onPermissionRequiredRef.current = onPermissionRequired;
  const onRpcErrorRef = useRef(onRpcError);
  onRpcErrorRef.current = onRpcError;
  const lastDeliveredForwardSeqRef = useRef<number>(0);
  const pendingForwardRef = useRef<MiniAppForwardedEvent | null>(null);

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

  // Reset load status whenever session changes
  useEffect(() => {
    loadedRef.current = false;
    setIframeLoaded(false);
  }, [session.session_id]);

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

      void bridge
        .miniappRpc(sessionId, method, params)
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
    postHostEvent("theme:changed", readThemePalettePayload(theme));
  }, [iframeLoaded, isLocked, theme, postHostEvent]);

  // Push active thread changes into the sandboxed iframe
  useEffect(() => {
    if (!iframeLoaded || isLocked) return;
    postHostEvent("context:threadChanged", activeThread);
  }, [
    iframeLoaded,
    isLocked,
    activeThread?.threadId,
    activeThread?.title,
    activeThread?.kind,
    postHostEvent,
  ]);

  // Push forwarded message events from MessageBubble context menu
  useEffect(() => {
    if (!forwardedEvent || isLocked) return;
    if (forwardedEvent.seq <= lastDeliveredForwardSeqRef.current) return;
    if (!loadedRef.current) {
      pendingForwardRef.current = forwardedEvent;
      return;
    }
    lastDeliveredForwardSeqRef.current = forwardedEvent.seq;
    postHostEvent("messages:forwarded", forwardedEvent.message);
  }, [forwardedEvent, isLocked, postHostEvent]);

  const handleIframeLoad = useCallback(() => {
    loadedRef.current = true;
    setIframeLoaded(true);
    postHostEvent("theme:changed", readThemePalettePayload(themeRef.current));
    postHostEvent("context:threadChanged", activeThreadRef.current);
    const pending = pendingForwardRef.current;
    if (pending && pending.seq > lastDeliveredForwardSeqRef.current) {
      pendingForwardRef.current = null;
      lastDeliveredForwardSeqRef.current = pending.seq;
      postHostEvent("messages:forwarded", pending.message);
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
