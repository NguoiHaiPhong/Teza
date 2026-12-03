import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Lock,
  Shield,
  Upload,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  LocalHistoryExportResultDto,
  LocalHistoryImportResultDto,
} from "../types";
import {
  formatBackupFileSize,
  MIN_BACKUP_PASSPHRASE_LEN,
  validateBackupPassphrase,
} from "../utils/historyRestore";
import { isImeComposingEvent } from "../utils/searchNormalize";

export type LocalHistoryBackupTab = "export" | "import";

export interface LocalHistoryBackupModalProps {
  open: boolean;
  isLocked?: boolean;
  initialTab?: LocalHistoryBackupTab;
  activeThread?: { id: string; title: string } | null;
  onClose: () => void;
  onImportCompleted?: (result: LocalHistoryImportResultDto) => void;
}

export function LocalHistoryBackupModal({
  open,
  isLocked = false,
  initialTab = "export",
  activeThread = null,
  onClose,
  onImportCompleted,
}: LocalHistoryBackupModalProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<LocalHistoryBackupTab>(initialTab);
  const [scope, setScope] = useState<"all" | "thread">("all");
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelledNotice, setCancelledNotice] = useState(false);
  const [exportResult, setExportResult] = useState<LocalHistoryExportResultDto | null>(null);
  const [importResult, setImportResult] = useState<LocalHistoryImportResultDto | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset form and clear any sensitive passphrase state whenever modal opens/closes.
  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setScope("all");
    }
    setPassphrase("");
    setConfirmPassphrase("");
    setShowPassphrase(false);
    setBusy(false);
    setError(null);
    setCancelledNotice(false);
    setExportResult(null);
    setImportResult(null);
  }, [open, initialTab]);

  // If the active thread disappears while open, fall back to full account scope.
  useEffect(() => {
    if (!activeThread && scope === "thread") {
      setScope("all");
    }
  }, [activeThread, scope]);

  // Capture-phase Escape so closing this modal over SettingsModal does not dismiss SettingsModal.
  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, isLocked, busy, onClose]);

  if (!open || isLocked) return null;

  const switchTab = (next: LocalHistoryBackupTab) => {
    if (busy || next === activeTab) return;
    setActiveTab(next);
    setPassphrase("");
    setConfirmPassphrase("");
    setShowPassphrase(false);
    setError(null);
    setCancelledNotice(false);
    setExportResult(null);
    setImportResult(null);
  };

  const mapValidationError = (
    code: ReturnType<typeof validateBackupPassphrase>,
  ): string | null => {
    if (code === "empty") return t("localBackupErrPassphraseEmpty");
    if (code === "too_short") {
      return t("localBackupErrPassphraseTooShort", { min: MIN_BACKUP_PASSPHRASE_LEN });
    }
    if (code === "mismatch") return t("localBackupErrPassphraseMismatch");
    return null;
  };

  const handleSubmitExport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setCancelledNotice(false);
    setExportResult(null);

    const validationErr = mapValidationError(
      validateBackupPassphrase(passphrase, confirmPassphrase, true),
    );
    if (validationErr) {
      setError(validationErr);
      return;
    }

    const secret = passphrase;
    const targetThreadId = scope === "thread" ? (activeThread?.id ?? null) : null;
    setBusy(true);
    try {
      const res = await bridge.historyExportLocalEncrypted(secret, targetThreadId);
      if (!mountedRef.current) return;
      if (res.cancelled) {
        setCancelledNotice(true);
      } else {
        setExportResult(res);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setPassphrase("");
        setConfirmPassphrase("");
        setBusy(false);
      }
    }
  };

  const handleSubmitImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setCancelledNotice(false);
    setImportResult(null);

    const validationErr = mapValidationError(
      validateBackupPassphrase(passphrase, undefined, false),
    );
    if (validationErr) {
      setError(validationErr);
      return;
    }

    const secret = passphrase;
    setBusy(true);
    try {
      const res = await bridge.historyImportLocalEncrypted(secret);
      if (!mountedRef.current) return;
      if (res.cancelled) {
        setCancelledNotice(true);
      } else {
        setImportResult(res);
        onImportCompleted?.(res);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setPassphrase("");
        setConfirmPassphrase("");
        setBusy(false);
      }
    }
  };

  return (
    <div
      data-testid="local-history-backup-modal"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("localBackupModalTitle")}
        className="flex max-h-[88vh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-5 py-4"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-start gap-3">
            <div
              className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <ArchiveRestore className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold leading-snug">
                {t("localBackupModalTitle")}
              </h3>
              <p
                className="mt-0.5 text-xs leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("localBackupModalSubtitle")}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={t("close")}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition hover:opacity-80 disabled:opacity-40"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div
          className="grid grid-cols-2 gap-1.5 px-5 pt-3.5"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "export"}
            disabled={busy}
            onClick={() => switchTab("export")}
            className="flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-60"
            style={{
              background: activeTab === "export" ? "var(--accent)" : "var(--bg-surface)",
              color: activeTab === "export" ? "var(--text-on-accent)" : "var(--text-secondary)",
              border:
                activeTab === "export"
                  ? "1px solid transparent"
                  : "1px solid var(--border-subtle)",
            }}
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t("localBackupTabExport")}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "import"}
            disabled={busy}
            onClick={() => switchTab("import")}
            className="flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-60"
            style={{
              background: activeTab === "import" ? "var(--accent)" : "var(--bg-surface)",
              color: activeTab === "import" ? "var(--text-on-accent)" : "var(--text-secondary)",
              border:
                activeTab === "import"
                  ? "1px solid transparent"
                  : "1px solid var(--border-subtle)",
            }}
          >
            <Upload className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t("localBackupTabImport")}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Cryptographic Security Badge */}
          <div
            className="rounded-xl px-3.5 py-2.5"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <Shield className="h-3 w-3" />
                {t("localBackupSecurityBadge")}
              </span>
            </div>
            <p
              className="mt-1.5 text-[11.5px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("localBackupSecurityNote")}
            </p>
          </div>

          {activeTab === "export" ? (
            <form onSubmit={(e) => void handleSubmitExport(e)} className="space-y-3.5">
              {/* Optional Scope Selector when an active conversation is available */}
              {activeThread && (
                <div className="space-y-1.5">
                  <div
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("localBackupScopeLabel")}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setScope("all")}
                      className="rounded-xl p-3 text-left transition"
                      style={{
                        background:
                          scope === "all" ? "var(--accent-soft)" : "var(--bg-surface)",
                        border:
                          scope === "all"
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="text-xs font-semibold">{t("localBackupScopeAll")}</div>
                      <div
                        className="mt-0.5 text-[11px] leading-snug"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("localBackupScopeAllDesc")}
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setScope("thread")}
                      className="rounded-xl p-3 text-left transition"
                      style={{
                        background:
                          scope === "thread" ? "var(--accent-soft)" : "var(--bg-surface)",
                        border:
                          scope === "thread"
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="truncate text-xs font-semibold">
                        {t("localBackupScopeThread")}
                      </div>
                      <div
                        className="mt-0.5 line-clamp-2 text-[11px] leading-snug"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("localBackupScopeThreadDesc", { title: activeThread.title })}
                      </div>
                    </button>
                  </div>
                </div>
              )}

              {/* Passphrase */}
              <div className="space-y-1.5">
                <label
                  htmlFor="local-backup-export-passphrase"
                  className="flex items-center gap-1.5 text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t("localBackupPassphraseLabel")}</span>
                </label>
                <div className="relative">
                  <input
                    id="local-backup-export-passphrase"
                    type={showPassphrase ? "text" : "password"}
                    value={passphrase}
                    disabled={busy}
                    autoComplete="new-password"
                    onChange={(e) => {
                      setPassphrase(e.target.value);
                      if (error) setError(null);
                      if (cancelledNotice) setCancelledNotice(false);
                    }}
                    placeholder={t("localBackupPassphrasePlaceholder")}
                    className="w-full rounded-xl py-2 pl-3 pr-10 text-[13px] outline-none transition"
                    style={{
                      background: "var(--bg-input)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassphrase((v) => !v)}
                    title={
                      showPassphrase
                        ? t("localBackupHidePassphrase")
                        : t("localBackupShowPassphrase")
                    }
                    aria-label={
                      showPassphrase
                        ? t("localBackupHidePassphrase")
                        : t("localBackupShowPassphrase")
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 transition hover:opacity-80"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {showPassphrase ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Confirm Passphrase */}
              <div className="space-y-1.5">
                <label
                  htmlFor="local-backup-export-confirm"
                  className="flex items-center gap-1.5 text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{t("localBackupConfirmPassphraseLabel")}</span>
                </label>
                <input
                  id="local-backup-export-confirm"
                  type={showPassphrase ? "text" : "password"}
                  value={confirmPassphrase}
                  disabled={busy}
                  autoComplete="new-password"
                  onChange={(e) => {
                    setConfirmPassphrase(e.target.value);
                    if (error) setError(null);
                    if (cancelledNotice) setCancelledNotice(false);
                  }}
                  placeholder={t("localBackupConfirmPassphrasePlaceholder")}
                  className="w-full rounded-xl px-3 py-2 text-[13px] outline-none transition"
                  style={{
                    background: "var(--bg-input)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                />
              </div>

              {/* Feedback */}
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }}
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="leading-relaxed">{error}</span>
                </div>
              )}

              {cancelledNotice && (
                <div
                  className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Info className="h-3.5 w-3.5 shrink-0" />
                  <span>{t("localBackupCancelledInfo")}</span>
                </div>
              )}

              {exportResult && !exportResult.cancelled && (
                <div
                  className="space-y-1.5 rounded-xl px-3.5 py-3 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--status-success-text)",
                  }}
                >
                  <div
                    className="flex items-center gap-1.5 font-semibold"
                    style={{ color: "var(--status-success-text)" }}
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{t("localBackupExportSuccessTitle")}</span>
                  </div>
                  <div style={{ color: "var(--text-primary)" }}>
                    {t("localBackupExportSuccessDetail", {
                      threads: exportResult.thread_count,
                      messages: exportResult.message_count,
                      size: formatBackupFileSize(exportResult.bytes_written),
                    })}
                  </div>
                  {exportResult.path && (
                    <div
                      className="break-all rounded-lg px-2 py-1 font-mono text-[11px]"
                      style={{
                        background: "var(--bg-input)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {exportResult.path}
                    </div>
                  )}
                </div>
              )}

              {/* Submit */}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="rounded-xl px-3.5 py-2 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {t("close")}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold shadow-xs transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>{busy ? t("localBackupExportingBtn") : t("localBackupExportBtn")}</span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={(e) => void handleSubmitImport(e)} className="space-y-3.5">
              {/* Idempotent merge & account check info */}
              <div
                className="flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-xs"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Info
                  className="mt-0.5 h-4 w-4 shrink-0"
                  style={{ color: "var(--status-info-text)" }}
                />
                <div className="space-y-0.5">
                  <div className="font-semibold">{t("localBackupImportInfoTitle")}</div>
                  <p
                    className="text-[11.5px] leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("localBackupImportInfoDesc")}
                  </p>
                </div>
              </div>

              {/* Passphrase */}
              <div className="space-y-1.5">
                <label
                  htmlFor="local-backup-import-passphrase"
                  className="flex items-center gap-1.5 text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t("localBackupImportPassphraseLabel")}</span>
                </label>
                <div className="relative">
                  <input
                    id="local-backup-import-passphrase"
                    type={showPassphrase ? "text" : "password"}
                    value={passphrase}
                    disabled={busy}
                    autoComplete="current-password"
                    onChange={(e) => {
                      setPassphrase(e.target.value);
                      if (error) setError(null);
                      if (cancelledNotice) setCancelledNotice(false);
                    }}
                    placeholder={t("localBackupPassphrasePlaceholder")}
                    className="w-full rounded-xl py-2 pl-3 pr-10 text-[13px] outline-none transition"
                    style={{
                      background: "var(--bg-input)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassphrase((v) => !v)}
                    title={
                      showPassphrase
                        ? t("localBackupHidePassphrase")
                        : t("localBackupShowPassphrase")
                    }
                    aria-label={
                      showPassphrase
                        ? t("localBackupHidePassphrase")
                        : t("localBackupShowPassphrase")
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 transition hover:opacity-80"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {showPassphrase ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Feedback */}
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }}
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="leading-relaxed">{error}</span>
                </div>
              )}

              {cancelledNotice && (
                <div
                  className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Info className="h-3.5 w-3.5 shrink-0" />
                  <span>{t("localBackupCancelledInfo")}</span>
                </div>
              )}

              {importResult && !importResult.cancelled && (
                <div
                  className="space-y-1.5 rounded-xl px-3.5 py-3 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--status-success-text)",
                  }}
                >
                  <div
                    className="flex items-center gap-1.5 font-semibold"
                    style={{ color: "var(--status-success-text)" }}
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{t("localBackupImportSuccessTitle")}</span>
                  </div>
                  <div style={{ color: "var(--text-primary)" }}>
                    {t("localBackupImportSuccessDetail", {
                      threads: importResult.imported_threads,
                      messages: importResult.imported_messages,
                      skipped: importResult.skipped_messages,
                    })}
                  </div>
                  {importResult.path && (
                    <div
                      className="break-all rounded-lg px-2 py-1 font-mono text-[11px]"
                      style={{
                        background: "var(--bg-input)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {importResult.path}
                    </div>
                  )}
                </div>
              )}

              {/* Submit */}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="rounded-xl px-3.5 py-2 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {t("close")}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold shadow-xs transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>{busy ? t("localBackupImportingBtn") : t("localBackupImportBtn")}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
