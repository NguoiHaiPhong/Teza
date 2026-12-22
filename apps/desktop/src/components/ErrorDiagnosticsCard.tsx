import { useCallback, useEffect, useMemo, useState } from "react";
import { Bug, Check, ChevronDown, ChevronUp, Copy, ExternalLink, Trash2 } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { ErrorLogEntryDto } from "../types";
import {
  buildGitHubIssueUrl,
  isReportableErrorEntry,
  summarizeErrorEntries,
} from "../utils/errorLog";

interface Props {
  appVersion: string;
  standalone?: boolean;
}

export function ErrorDiagnosticsCard({ appVersion, standalone = false }: Props) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<ErrorLogEntryDto[]>([]);
  const [loggingEnabled, setLoggingEnabled] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [cfg, list] = await Promise.all([
        bridge.getLocalErrorLogConfig(),
        bridge.listLocalErrorLogs(),
      ]);
      setLoggingEnabled(Boolean(cfg.enabled));
      setEntries(list);
    } catch {
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleToggleLogging = async (checked: boolean) => {
    setBusy(true);
    try {
      const saved = await bridge.setLocalErrorLogConfig(checked);
      setLoggingEnabled(Boolean(saved.enabled));
      if (saved.enabled) {
        const list = await bridge.listLocalErrorLogs();
        setEntries(list);
      }
    } catch {
    } finally {
      setBusy(false);
    }
  };

  const summary = useMemo(() => summarizeErrorEntries(entries), [entries]);

  const handleCopyReport = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const report = await bridge.buildLocalErrorReport();
      await navigator.clipboard.writeText(report);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
    } finally {
      setBusy(false);
    }
  };

  const handleOpenGitHub = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const report = await bridge.buildLocalErrorReport();
      try {
        await navigator.clipboard.writeText(report);
      } catch {
      }
      const url = buildGitHubIssueUrl(report, appVersion);
      await bridge.openExternalUrl(url);
    } catch {
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await bridge.clearLocalErrorLogs();
      setEntries([]);
    } catch {
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-setting-id="system-diagnostics"
      data-testid="error-diagnostics-card"
      className={standalone ? "space-y-2.5 rounded-xl p-3.5" : "space-y-2.5 border-t px-3 py-3"}
      style={
        standalone
          ? { background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }
          : { borderColor: "var(--border-subtle)" }
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium">
            <Bug className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{t("diagErrorLogTitle")}</span>
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {t("diagErrorLogTesterBadge")}
            </span>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: "var(--text-primary)" }}>
            <input
              type="checkbox"
              data-testid="error-log-enable-toggle"
              checked={loggingEnabled}
              disabled={busy}
              onChange={(e) => void handleToggleLogging(e.target.checked)}
              className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
            />
            <span>{t("diagErrorLogEnableLabel")}</span>
          </label>
          <div className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("diagErrorLogTesterHint")}
          </div>
          <div className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {!loggingEnabled && summary.totalEntries === 0
              ? t("diagErrorLogDisabledStatus")
              : summary.totalEntries === 0
                ? t("diagErrorLogEmpty")
                : t("diagErrorLogSummary", {
                    bugs: summary.bugCount + summary.protocolCount,
                    env: summary.envCount,
                    total: summary.totalOccurrences,
                  })}
          </div>
        </div>
        {entries.length > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition hover:opacity-85"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{expanded ? t("diagErrorLogHideBtn") : t("diagErrorLogShowBtn")}</span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || entries.length === 0}
          onClick={() => void handleCopyReport()}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-45"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-500" />
          ) : (
            <Copy className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          )}
          <span>{copied ? t("diagErrorLogCopiedBtn") : t("diagErrorLogCopyBtn")}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleOpenGitHub()}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-45"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <ExternalLink className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          <span>{t("diagErrorLogReportBtn")}</span>
        </button>
        {entries.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-45"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t("diagErrorLogClearBtn")}</span>
          </button>
        )}
      </div>

      {expanded && entries.length > 0 && (
        <div
          className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg p-2.5 text-[11.5px]"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {entries.slice(0, 30).map((entry) => {
            const isBug = isReportableErrorEntry(entry);
            return (
              <div
                key={entry.fingerprint}
                className="space-y-0.5 rounded-md p-2"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                    <span
                      className="rounded px-1.5 py-0.5 font-semibold"
                      style={
                        isBug
                          ? {
                              background: "var(--danger-bg)",
                              color: "var(--danger-text)",
                            }
                          : {
                              background: "rgba(245, 158, 11, 0.14)",
                              color: "var(--status-warn-text, #f59e0b)",
                            }
                      }
                    >
                      {entry.error_class}
                    </span>
                    <span style={{ color: "var(--text-primary)" }}>{entry.component}</span>
                    <span style={{ color: "var(--text-secondary)" }}>{entry.error_code}</span>
                  </div>
                  <span className="font-mono text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                    x{entry.count}
                  </span>
                </div>
                <div className="break-words text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {entry.message}
                </div>
                {entry.location && (
                  <div className="font-mono text-[10px]" style={{ color: "var(--text-secondary)" }}>
                    {entry.location}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
