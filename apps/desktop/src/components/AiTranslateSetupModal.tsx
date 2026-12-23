import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  KeyRound,
  Languages,
  Loader2,
  LogIn,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { useI18n, type TranslationKey } from "../i18n";
import type {
  AiConfigDto,
  AiConfigUpdateDto,
  AiInstallAntigravityResponseDto,
  AntigravityInstallProgressDto,
  AntigravityProbeDto,
} from "../types";
import {
  DEFAULT_ANTIGRAVITY_PATH,
  deriveAntigravityReadiness,
  describeAntigravityInstallProgress,
  pickDefaultAntigravityAuthMethod,
  stripAntigravityAuthMarker,
  type AntigravityInstallProgressLabels,
} from "../utils/antigravity";
import { isImeComposingEvent } from "../utils/searchNormalize";

export interface AiTranslateSetupModalProps {
  open: boolean;
  isLocked?: boolean;
  aiConfig: AiConfigDto | null;
  relayEnabled?: boolean;
  onProbeAntigravity: (cliPath?: string) => Promise<AntigravityProbeDto>;
  onInstallAntigravity: () => Promise<AiInstallAntigravityResponseDto>;
  onAntigravityLogin: (methodId?: string) => Promise<AntigravityProbeDto>;
  onSubscribeAntigravityInstallProgress?: (
    handler: (ev: AntigravityInstallProgressDto) => void,
  ) => Promise<() => void>;
  onEnableAiConfig: (update: AiConfigUpdateDto) => Promise<AiConfigDto | void>;
  onReady: () => void;
  onOpenDeepLSettings: () => void;
  onOpenFullAiSettings: () => void;
  onClose: () => void;
}

export function AiTranslateSetupModal({
  open,
  isLocked = false,
  aiConfig,
  relayEnabled = false,
  onProbeAntigravity,
  onInstallAntigravity,
  onAntigravityLogin,
  onSubscribeAntigravityInstallProgress,
  onEnableAiConfig,
  onReady,
  onOpenDeepLSettings,
  onOpenFullAiSettings,
  onClose,
}: AiTranslateSetupModalProps) {
  const { t } = useI18n();
  const tr = useCallback(
    (key: string, fallback: string, vars?: Record<string, string | number>): string => {
      const translated = t(key as TranslationKey, vars);
      if (translated !== key) return translated;
      if (!vars) return fallback;
      let text = fallback;
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
      return text;
    },
    [t],
  );

  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<AntigravityProbeDto | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installProgress, setInstallProgress] = useState<AntigravityInstallProgressDto | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const probeSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runProbe = useCallback(
    async (cliPath?: string): Promise<AntigravityProbeDto | null> => {
      if (relayEnabled) return null;
      const seq = ++probeSeqRef.current;
      setProbing(true);
      setError(null);
      try {
        const res = await onProbeAntigravity(cliPath || aiConfig?.antigravity_path || DEFAULT_ANTIGRAVITY_PATH);
        if (!mountedRef.current || seq !== probeSeqRef.current) return null;
        setProbe(res);
        return res;
      } catch (err) {
        if (!mountedRef.current || seq !== probeSeqRef.current) return null;
        const raw = err instanceof Error ? err.message : String(err);
        setError(stripAntigravityAuthMarker(raw) || raw);
        return null;
      } finally {
        if (mountedRef.current && seq === probeSeqRef.current) {
          setProbing(false);
        }
      }
    },
    [relayEnabled, onProbeAntigravity, aiConfig?.antigravity_path],
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInstallProgress(null);
    if (!relayEnabled) {
      void runProbe();
    }
  }, [open, relayEnabled, runProbe]);

  useEffect(() => {
    if (!open || !onSubscribeAntigravityInstallProgress) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void onSubscribeAntigravityInstallProgress((ev) => {
      if (active) setInstallProgress(ev);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [open, onSubscribeAntigravityInstallProgress]);

  const busy = installing || loggingIn || enabling;

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, busy, onClose]);

  if (!open) return null;

  const readiness = deriveAntigravityReadiness(probe);
  const canEnableSavedCloudApi =
    !relayEnabled &&
    aiConfig?.backend === "cloud_api" &&
    Boolean(aiConfig.has_api_key) &&
    !aiConfig.enabled;

  const progressLabels: Partial<AntigravityInstallProgressLabels> = {
    preparing: tr("aiAgyProgPreparing", "Đang chuẩn bị cài đặt Antigravity CLI..."),
    checking: tr("aiAgyProgChecking", "Đang tìm phiên bản Antigravity CLI mới nhất..."),
    downloadingPrefix: tr("aiAgyProgDownloading", "Đang tải Antigravity CLI"),
    verifying: tr("aiAgyProgVerifying", "Đang kiểm tra chữ ký SHA-512 của tệp tải về..."),
    installing: tr("aiAgyProgInstalling", "Đang cài đặt Antigravity CLI vào máy..."),
    ready: tr("aiAgyProgReady", "Cài đặt Antigravity CLI hoàn tất!"),
    fallback: tr("aiAgyProgFallback", "Đang cài đặt Antigravity CLI..."),
  };

  const progressPct =
    installProgress?.stage === "downloading" &&
    installProgress.total_bytes &&
    installProgress.total_bytes > 0
      ? Math.min(100, Math.round((installProgress.downloaded_bytes / installProgress.total_bytes) * 100))
      : installProgress?.stage === "verifying"
        ? 92
        : installProgress?.stage === "installing"
          ? 96
          : installProgress?.stage === "ready"
            ? 100
            : null;

  const completeAndResume = async (backend: "antigravity" | "cloud_api") => {
    setEnabling(true);
    setError(null);
    try {
      await onEnableAiConfig({ enabled: true, backend });
      if (!mountedRef.current) return;
      onReady();
    } catch (err) {
      if (!mountedRef.current) return;
      const raw = err instanceof Error ? err.message : String(err);
      setError(stripAntigravityAuthMarker(raw) || raw);
    } finally {
      if (mountedRef.current) setEnabling(false);
    }
  };

  const handleGoogleLoginOnly = async (methodsOverride?: AntigravityProbeDto["auth_methods"]) => {
    if (busy || relayEnabled) return;
    setLoggingIn(true);
    setError(null);
    try {
      const methodId = pickDefaultAntigravityAuthMethod(methodsOverride ?? probe?.auth_methods);
      const loginRes = await onAntigravityLogin(methodId);
      if (!mountedRef.current) return;
      setProbe(loginRes);
      setLoggingIn(false);
      if (loginRes.authenticated) {
        await completeAndResume("antigravity");
      } else {
        setError(
          stripAntigravityAuthMarker(loginRes.error || "") ||
            t("aiTranslateSetupLoginIncomplete"),
        );
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const raw = err instanceof Error ? err.message : String(err);
      setError(stripAntigravityAuthMarker(raw) || raw);
      setLoggingIn(false);
    }
  };

  const handleInstallAndGoogleLogin = async () => {
    if (busy || relayEnabled) return;
    setInstalling(true);
    setError(null);
    setInstallProgress({
      stage: "checking",
      downloaded_bytes: 0,
      total_bytes: null,
      version: null,
    });
    let installedPath: string | undefined;
    try {
      const res = await onInstallAntigravity();
      if (!mountedRef.current) return;
      installedPath =
        res.install.installed_path || res.config.antigravity_path || DEFAULT_ANTIGRAVITY_PATH;
    } catch (err) {
      if (!mountedRef.current) return;
      const raw = err instanceof Error ? err.message : String(err);
      setError(stripAntigravityAuthMarker(raw) || raw);
      setInstalling(false);
      setInstallProgress(null);
      return;
    }
    setInstalling(false);
    setInstallProgress(null);

    const fresh = await runProbe(installedPath);
    if (!mountedRef.current || !fresh) return;
    if (fresh.authenticated) {
      await completeAndResume("antigravity");
      return;
    }
    if (fresh.available && fresh.supports_acp && !fresh.needs_update) {
      await handleGoogleLoginOnly(fresh.auth_methods);
    }
  };

  const handleRequestClose = () => {
    if (busy) return;
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onClick={handleRequestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("aiTranslateSetupTitle")}
        data-testid="ai-translate-setup-modal"
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border)" }}
        >
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Languages className="h-4 w-4" />
            </span>
            <h3 className="text-[15.5px] font-semibold">{t("aiTranslateSetupTitle")}</h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleRequestClose}
            className="rounded-lg p-1.5 hover:bg-black/10 disabled:cursor-not-allowed disabled:opacity-40"
            title={t("close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          <p className="text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("aiTranslateSetupSubtitle")}
          </p>

          {relayEnabled ? (
            <div
              className="space-y-3 rounded-xl p-3.5"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
              }}
            >
              <div className="flex items-start gap-2 text-xs leading-relaxed">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t("translateAiRelayBlocked")}</span>
              </div>
              <button
                type="button"
                onClick={onOpenDeepLSettings}
                className="tf-btn inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
              >
                <KeyRound className="h-4 w-4" />
                <span>{t("aiTranslateSetupUseDeeplBtn")}</span>
              </button>
            </div>
          ) : (
            <div
              className="space-y-3 rounded-xl p-4"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                  <Sparkles className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>{t("aiTranslateSetupGoogleCardTitle")}</span>
                </span>
                {probing ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                    style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t("aiTranslateSetupChecking")}
                  </span>
                ) : readiness === "ready" ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold"
                    style={{ color: "var(--status-success-text)" }}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    {t("aiTranslateSetupStatusReady")}
                  </span>
                ) : null}
              </div>

              {probing && !probe ? (
                <div
                  className="flex items-center justify-center gap-2 py-3 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{t("aiTranslateSetupCheckingDesc")}</span>
                </div>
              ) : readiness === "ready" ? (
                <>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {t("aiTranslateSetupReadyDesc")}
                  </p>
                  <button
                    type="button"
                    data-testid="ai-translate-setup-enable-btn"
                    disabled={busy}
                    onClick={() => void completeAndResume("antigravity")}
                    className="tf-btn inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {enabling ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    <span>{t("aiTranslateSetupEnableNowBtn")}</span>
                  </button>
                </>
              ) : readiness === "needs_login" ? (
                <>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {t("aiTranslateSetupNeedsLoginDesc")}
                  </p>
                  <button
                    type="button"
                    data-testid="ai-translate-setup-login-btn"
                    disabled={busy}
                    onClick={() => void handleGoogleLoginOnly()}
                    className="tf-btn inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {loggingIn || enabling ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <LogIn className="h-4 w-4" />
                    )}
                    <span>
                      {loggingIn
                        ? t("aiTranslateSetupLoggingInBusy")
                        : enabling
                          ? t("aiTranslateSetupEnablingBusy")
                          : t("aiTranslateSetupGoogleLoginBtn")}
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {readiness === "needs_update"
                      ? t("aiTranslateSetupNeedsUpdateDesc")
                      : t("aiTranslateSetupNotInstalledDesc")}
                  </p>
                  <button
                    type="button"
                    data-testid="ai-translate-setup-install-login-btn"
                    disabled={busy}
                    onClick={() => void handleInstallAndGoogleLogin()}
                    className="tf-btn inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {installing || loggingIn || enabling ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    <span>
                      {installing
                        ? t("aiTranslateSetupInstallingBusy")
                        : loggingIn
                          ? t("aiTranslateSetupLoggingInBusy")
                          : enabling
                            ? t("aiTranslateSetupEnablingBusy")
                            : readiness === "needs_update"
                              ? t("aiTranslateSetupUpdateAndLoginBtn")
                              : t("aiTranslateSetupInstallAndLoginBtn")}
                    </span>
                  </button>
                </>
              )}

              {installing && (
                <div className="space-y-1.5 pt-1">
                  <div
                    className="text-[11.5px] leading-snug"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {describeAntigravityInstallProgress(installProgress, progressLabels)}
                  </div>
                  {progressPct !== null && (
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ background: "var(--bg-sidebar)" }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-200"
                        style={{ width: `${progressPct}%`, background: "var(--accent)" }}
                      />
                    </div>
                  )}
                </div>
              )}

              {canEnableSavedCloudApi && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void completeAndResume("cloud_api")}
                  className="hover-menu inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-55"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <Sparkles className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  <span>{t("aiTranslateSetupEnableCloudApiBtn")}</span>
                </button>
              )}

              {!busy && (
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void runProbe()}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium hover:underline disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <RefreshCw className={`h-3 w-3 ${probing ? "animate-spin" : ""}`} />
                    <span>{t("aiTranslateSetupRecheckBtn")}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs leading-relaxed"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
              }}
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{error}</span>
            </div>
          )}

          <div
            className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs"
            style={{ borderTop: "1px solid var(--border-subtle)" }}
          >
            <button
              type="button"
              disabled={busy}
              onClick={onOpenDeepLSettings}
              className="inline-flex items-center gap-1 font-medium hover:underline disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{t("aiTranslateSetupUseDeeplBtn")}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onOpenFullAiSettings}
              className="inline-flex items-center gap-1 font-medium hover:underline disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <Settings className="h-3.5 w-3.5" />
              <span>{t("aiTranslateSetupOpenAiSettingsBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
