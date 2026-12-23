import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FolderOpen,
  Globe,
  Lock,
  ShieldCheck,
  Square,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { P2pDownloadProgressDto } from "../types";
import { copyTextReliable } from "../utils/clipboard";
import {
  formatP2pTransportLabel,
  type ParsedInternetP2pCard,
} from "../utils/internetP2pCard";
import { formatLanBytes } from "../utils/lanShareCard";

interface InternetP2pMessageCardProps {
  card: ParsedInternetP2pCard;
  msgKey: string;
  disabled?: boolean;
}

export function InternetP2pMessageCard({
  card,
  msgKey,
  disabled = false,
}: InternetP2pMessageCardProps) {
  const { lang, t } = useI18n();
  const mountedRef = useRef(true);
  const downloadIdRef = useRef<string>(`p2p-${msgKey}-${Date.now().toString(36)}`);

  const [pin, setPin] = useState("");
  const [needsPinPrompt, setNeedsPinPrompt] = useState(card.hasPin);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<P2pDownloadProgressDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    let unlisten: (() => void) | null = null;
    void bridge
      .onP2pDownloadProgress((ev) => {
        if (!mountedRef.current) return;
        if (ev.download_id !== downloadIdRef.current) return;
        setProgress(ev);
        if (ev.done) {
          setDownloading(false);
        }
      })
      .then((fn) => {
        if (mountedRef.current) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => undefined);

    return () => {
      mountedRef.current = false;
      unlisten?.();
    };
  }, []);

  const handleDownload = async () => {
    if (disabled || downloading) return;
    if (needsPinPrompt && !pin.trim()) {
      setErrorMsg(t("lanShareCardPinRequiredError"));
      return;
    }
    const dlId = `p2p-${msgKey}-${Date.now().toString(36)}`;
    downloadIdRef.current = dlId;
    setDownloading(true);
    setErrorMsg(null);
    setProgress(null);
    try {
      const res = await bridge.p2pDownloadFromTicket(dlId, card.ticket, pin.trim() || null);
      if (mountedRef.current) {
        setProgress(res);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes("PIN_REQUIRED")) {
        setNeedsPinPrompt(true);
        setErrorMsg(t("lanShareCardPinRequiredError"));
      } else {
        setErrorMsg(raw.replace(/^Error:\s*/i, "").trim());
      }
    } finally {
      if (mountedRef.current) {
        setDownloading(false);
      }
    }
  };

  const handleCancel = () => {
    if (!downloading) return;
    void bridge.p2pCancelDownload(downloadIdRef.current).catch(() => undefined);
  };

  const handleCopyTicket = () => {
    void copyTextReliable(card.ticket)
      .then(() => {
        if (!mountedRef.current) return;
        setCopied(true);
        window.setTimeout(() => {
          if (mountedRef.current) setCopied(false);
        }, 1500);
      })
      .catch(() => undefined);
  };

  const pct =
    progress && progress.total_bytes > 0
      ? Math.min(100, Math.round((progress.bytes_downloaded / progress.total_bytes) * 100))
      : 0;
  const speedMb =
    progress && progress.speed_bps > 0
      ? `${(progress.speed_bps / (1024 * 1024)).toFixed(1)} MB/s`
      : "";
  const transportLabel =
    progress && progress.transport !== "unknown"
      ? formatP2pTransportLabel(progress.transport, lang)
      : null;

  return (
    <div
      data-testid="internet-p2p-message-card"
      onClick={(e) => e.stopPropagation()}
      className="my-0.5 w-full min-w-[244px] max-w-[348px] space-y-2 rounded-xl border p-2.5"
      style={{
        background: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <Globe className="h-3 w-3" />
          <span>{t("p2pCardBadge")}</span>
        </span>
        <span
          className="inline-flex items-center gap-1 text-[10.5px] font-medium"
          style={{ color: "var(--status-success-text, #34d399)" }}
        >
          <ShieldCheck className="h-3 w-3" />
          <span>{transportLabel ?? "E2EE"}</span>
        </span>
      </div>

      <div className="space-y-0.5">
        <div className="break-words text-[13px] font-semibold leading-snug">{card.title}</div>
        <div
          className="flex flex-wrap items-center gap-1.5 text-[11px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {card.sizeLabel && <span>{card.sizeLabel}</span>}
          {card.fileCount && card.fileCount > 1 && (
            <span>
              • {card.fileCount} {lang === "en" ? "files" : lang === "ko" ? "파일" : "tệp"}
            </span>
          )}
          {needsPinPrompt && (
            <span
              className="inline-flex items-center gap-0.5 font-medium"
              style={{ color: "var(--status-warn-text, #f59e0b)" }}
            >
              <Lock className="h-3 w-3" />
              <span>{t("lanShareCardPinProtected")}</span>
            </span>
          )}
        </div>
      </div>

      {needsPinPrompt && !progress?.done && (
        <input
          type="password"
          inputMode="numeric"
          maxLength={6}
          disabled={downloading || disabled}
          value={pin}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, "").slice(0, 6));
            if (errorMsg) setErrorMsg(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleDownload();
            }
          }}
          placeholder={t("lanShareCardPinPlaceholder")}
          className="w-full rounded-lg px-2.5 py-1 text-xs outline-none"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        />
      )}

      {downloading && (
        <div className="space-y-1">
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ background: "var(--bg-sidebar)" }}
          >
            <div
              className="h-full rounded-full transition-all duration-150"
              style={{ width: `${Math.max(4, pct)}%`, background: "var(--accent)" }}
            />
          </div>
          <div
            className="flex items-center justify-between gap-2 text-[11px]"
            style={{ color: "var(--text-secondary)" }}
          >
            <span className="truncate">
              {progress?.phase === "connecting"
                ? t("p2pCardConnecting")
                : `${t("lanShareCardDownloading", {
                    pct,
                    downloaded: formatLanBytes(progress?.bytes_downloaded ?? 0),
                  })}${speedMb ? ` • ${speedMb}` : ""}`}
            </span>
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              <Square className="h-2.5 w-2.5" />
              <span>{t("lanShareCardCancelBtn")}</span>
            </button>
          </div>
        </div>
      )}

      {progress && progress.done && !progress.cancelled && progress.primary_path && (
        <div className="space-y-1.5">
          <div
            className="flex items-center gap-1.5 text-[11.5px] font-medium"
            style={{ color: "var(--status-success-text, #34d399)" }}
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {t("lanShareCardDone", {
                count: progress.saved_paths.length,
                size: formatLanBytes(progress.bytes_downloaded),
              })}
              {speedMb ? ` • ${speedMb}` : ""}
            </span>
          </div>
          {!progress.can_open_directly && (
            <div className="text-[10.5px]" style={{ color: "var(--status-warn-text, #f59e0b)" }}>
              {t("lanShareDangerousFileBlocked")}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {progress.can_open_directly && (
              <button
                type="button"
                onClick={() =>
                  void bridge
                    .openSavedFile(progress.primary_path!)
                    .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
                }
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                <span>{t("lanShareOpenFileBtn")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                void bridge.revealSavedFile(progress.primary_path!).catch(() => undefined)
              }
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition hover:opacity-85"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>{t("lanShareRevealFolderBtn")}</span>
            </button>
          </div>
        </div>
      )}

      {progress && progress.cancelled && (
        <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
          {t("p2pCardCancelled")}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px]"
          style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{errorMsg}</span>
        </div>
      )}

      {!downloading && !(progress?.done && !progress.cancelled) && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            data-testid="internet-p2p-card-download-btn"
            disabled={disabled}
            onClick={() => void handleDownload()}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition hover:opacity-90 disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t("p2pCardDownloadBtn")}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={handleCopyTicket}
            title={t("p2pCopyTicketBtn")}
            aria-label={t("p2pCopyTicketBtn")}
            className="inline-flex items-center justify-center rounded-lg px-2 py-1.5 text-[11.5px] transition hover:opacity-85 disabled:opacity-50"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5" style={{ color: "var(--status-success-text)" }} />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      )}
    </div>
  );
}
