import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Languages,
  Loader2,
  Sparkles,
  Subtitles,
  Trash2,
  Users,
  User,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import type {
  CallCaptionLineDto,
  CallCaptionMode,
  CallCaptionStateDto,
  CallCaptionUpdateDto,
  SttDownloadProgressDto,
} from "../types";

export interface CallCaptionsOverlayProps {
  open: boolean;
  isCallConnected: boolean;
  partnerName: string;
  captionState: CallCaptionStateDto;
  captionBusy: boolean;
  lines: CallCaptionLineDto[];
  livePartials: Record<string, CallCaptionLineDto>;
  errorMsg: string | null;
  onToggleActive: () => void;
  onUpdateConfig: (patch: CallCaptionUpdateDto) => Promise<void>;
  onClearLines: () => void;
  onClose: () => void;
  onRetryAfterDownload: () => Promise<void>;
}

const SOURCE_LANGS = [
  { id: "vi", label: "VI" },
  { id: "en", label: "EN" },
  { id: "ko", label: "KO" },
] as const;

const TARGET_LANGS = [
  { id: "vi", label: "Tiếng Việt" },
  { id: "en", label: "English" },
  { id: "ko", label: "한국어" },
] as const;

function formatCaptionClock(tsMs: number): string {
  if (!tsMs) return "";
  try {
    return new Date(tsMs).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function formatCaptionsAsTranscript(lines: CallCaptionLineDto[]): string {
  return lines
    .filter((l) => l.is_final && l.text.trim().length > 0)
    .map((l) => {
      const clock = formatCaptionClock(l.ts_ms);
      const base = `[${clock}] ${l.speaker_name}: ${l.text.trim()}`;
      return l.translated_text?.trim()
        ? `${base}\n   ↳ ${l.translated_text.trim()}`
        : base;
    })
    .join("\n");
}

export function CallCaptionsOverlay({
  open,
  isCallConnected,
  partnerName,
  captionState,
  captionBusy,
  lines,
  livePartials,
  errorMsg,
  onToggleActive,
  onUpdateConfig,
  onClearLines,
  onClose,
  onRetryAfterDownload,
}: CallCaptionsOverlayProps) {
  const [minimized, setMinimized] = useState(false);
  const [copied, setCopied] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryText, setSummaryText] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [downloadingStt, setDownloadingStt] = useState(false);
  const [dlProgress, setDlProgress] = useState<SttDownloadProgressDto | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const partialList = useMemo(
    () => Object.values(livePartials).filter((p) => p.text.trim().length > 0),
    [livePartials],
  );

  useEffect(() => {
    if (!downloadingStt) return;
    let unlisten: (() => void) | undefined;
    void bridge
      .onSttDownloadProgress((ev) => {
        setDlProgress(ev);
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [downloadingStt]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || minimized) return;
    el.scrollTop = el.scrollHeight;
  }, [lines.length, partialList, minimized]);

  useEffect(() => {
    if (lines.length === 0) {
      setSummaryText(null);
      setSummaryError(null);
    }
  }, [lines.length]);

  if (!open) return null;

  const displayError = errorMsg || captionState.error || null;
  const needsSttDownload = Boolean(
    displayError &&
      (displayError.includes("tinyasr") ||
        displayError.includes("Chưa tải gói ngôn ngữ") ||
        displayError.includes("Silero VAD")),
  );

  const handleDownloadAndRetry = async () => {
    if (downloadingStt) return;
    setDownloadingStt(true);
    setDlProgress(null);
    try {
      await bridge.sttDownloadPack(captionState.language || "vi");
      setDownloadingStt(false);
      await onRetryAfterDownload();
    } catch {
      setDownloadingStt(false);
    }
  };

  const handleCopyAll = async () => {
    const txt = formatCaptionsAsTranscript(lines);
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  const handleSummarize = async () => {
    const txt = formatCaptionsAsTranscript(lines);
    if (!txt || summarizing) return;
    setSummarizing(true);
    setSummaryError(null);
    try {
      const out = await bridge.callCaptionSummarize(partnerName || "Đối phương", txt);
      setSummaryText(out);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : String(err));
    } finally {
      setSummarizing(false);
    }
  };

  const handleModeToggle = () => {
    const nextMode: CallCaptionMode =
      captionState.mode === "both" ? "remote_only" : "both";
    void onUpdateConfig({ mode: nextMode });
  };

  return (
    <div
      role="region"
      aria-label="Phụ đề trực tiếp cuộc gọi"
      className="fixed bottom-4 right-4 z-[85] flex w-[360px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl shadow-2xl"
      style={{
        background: "var(--bg-surface)",
        border: `1px solid ${captionState.active ? "var(--accent)" : "var(--border-subtle)"}`,
        color: "var(--text-primary)",
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-2"
        style={{
          background: "var(--card-bg)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Subtitles
            className="h-4 w-4 shrink-0"
            style={{ color: captionState.active ? "#10b981" : "var(--accent)" }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold">
                {captionState.active ? "Phụ đề trực tiếp" : "Biên bản cuộc gọi"}
              </span>
              {captionState.active && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  LIVE
                </span>
              )}
            </div>
            {partnerName && (
              <div className="truncate text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                {partnerName}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isCallConnected && (
            <button
              type="button"
              disabled={captionBusy}
              onClick={onToggleActive}
              className="rounded-lg px-2 py-1 text-[11px] font-semibold transition disabled:opacity-45"
              style={
                captionState.active
                  ? { background: "rgba(239, 68, 68, 0.16)", color: "#f87171" }
                  : { background: "var(--accent)", color: "var(--text-on-accent-strong)" }
              }
            >
              {captionBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : captionState.active ? (
                "Tạm dừng"
              ) : (
                "Bật CC"
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized((v) => !v)}
            className="hover-menu rounded-lg p-1"
            style={{ color: "var(--text-secondary)" }}
            title={minimized ? "Mở rộng" : "Thu gọn"}
          >
            {minimized ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="hover-menu rounded-lg p-1"
            style={{ color: "var(--text-secondary)" }}
            title="Đóng bảng phụ đề"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {!minimized && (
        <>
          {/* Compact controls row */}
          <div
            className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 text-[11px]"
            style={{
              background: "var(--bg-sidebar)",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            <button
              type="button"
              onClick={handleModeToggle}
              className="hover-menu inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition"
              style={{
                background: "var(--card-bg)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
              title={
                captionState.mode === "both"
                  ? "Đang chuyển chữ cả Bạn và Đối phương (bấm để chỉ nghe Đối phương)"
                  : "Chỉ chuyển chữ giọng Đối phương (bấm để bật cả 2 chiều)"
              }
            >
              {captionState.mode === "both" ? (
                <>
                  <Users className="h-3 w-3" style={{ color: "var(--accent)" }} />
                  <span>2 chiều</span>
                </>
              ) : (
                <>
                  <User className="h-3 w-3" style={{ color: "var(--accent)" }} />
                  <span>Đối phương</span>
                </>
              )}
            </button>

            <div className="flex items-center gap-0.5">
              {SOURCE_LANGS.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  disabled={captionBusy}
                  onClick={() => void onUpdateConfig({ language: l.id })}
                  className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition"
                  style={
                    captionState.language === l.id
                      ? { background: "var(--accent)", color: "var(--text-on-accent-strong)" }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {l.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  void onUpdateConfig({
                    translate_enabled: !captionState.translate_enabled,
                  })
                }
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition"
                style={
                  captionState.translate_enabled
                    ? { background: "var(--accent-soft)", color: "var(--accent)" }
                    : { color: "var(--text-secondary)" }
                }
                title="Bật/tắt dịch phụ đề trực tiếp"
              >
                <Languages className="h-3 w-3" />
                <span>Dịch</span>
              </button>
              {captionState.translate_enabled && (
                <select
                  value={captionState.translate_target}
                  onChange={(e) =>
                    void onUpdateConfig({ translate_target: e.target.value })
                  }
                  className="rounded px-1 py-0.5 text-[10.5px] outline-none"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {TARGET_LANGS.map((tl) => (
                    <option key={tl.id} value={tl.id}>
                      → {tl.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Error / One-click setup */}
          {displayError && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
              style={{
                background: "rgba(239, 68, 68, 0.12)",
                color: "#f87171",
                borderBottom: "1px solid rgba(239, 68, 68, 0.25)",
              }}
            >
              <span className="min-w-0 flex-1 leading-snug">{displayError}</span>
              {needsSttDownload && (
                <button
                  type="button"
                  disabled={downloadingStt}
                  onClick={() => void handleDownloadAndRetry()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent-strong)",
                  }}
                >
                  {downloadingStt ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  <span>
                    {downloadingStt
                      ? `Đang tải ${dlProgress?.percent ?? 0}%`
                      : `Tải gói ${captionState.language.toUpperCase()}`}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* Transcript scroll body */}
          <div
            ref={scrollRef}
            className="max-h-[260px] min-h-[120px] space-y-2 overflow-y-auto px-3 py-2.5 text-xs"
          >
            {lines.length === 0 && partialList.length === 0 ? (
              <div className="py-6 text-center text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {captionState.active
                  ? "Đang lắng nghe giọng nói trong cuộc gọi..."
                  : "Nhấn Bật CC để chuyển lời thoại thành văn bản trực tiếp."}
              </div>
            ) : (
              <>
                {lines.map((line) => {
                  const isSelf = line.speaker_role === "self";
                  return (
                    <div key={line.id} className="space-y-0.5 leading-relaxed">
                      <div className="flex items-baseline gap-1.5">
                        <span
                          className="shrink-0 text-[11px] font-semibold"
                          style={{ color: isSelf ? "#10b981" : "var(--accent)" }}
                        >
                          {line.speaker_name}:
                        </span>
                        <span className="break-words">{line.text}</span>
                      </div>
                      {line.translated_text && (
                        <div
                          className="ml-2 border-l-2 pl-2 text-[11.5px] italic"
                          style={{
                            borderColor: "var(--accent)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {line.translated_text}
                        </div>
                      )}
                    </div>
                  );
                })}
                {partialList.map((p) => {
                  const isSelf = p.speaker_role === "self";
                  return (
                    <div key={p.id} className="flex items-baseline gap-1.5 opacity-75">
                      <span
                        className="shrink-0 text-[11px] font-semibold"
                        style={{ color: isSelf ? "#10b981" : "var(--accent)" }}
                      >
                        {p.speaker_name}:
                      </span>
                      <span className="break-words italic">{p.text}…</span>
                    </div>
                  );
                })}
              </>
            )}

            {summaryError && (
              <div
                className="rounded-lg px-2.5 py-1.5 text-[11px]"
                style={{ background: "rgba(239, 68, 68, 0.12)", color: "#f87171" }}
              >
                {summaryError}
              </div>
            )}

            {summaryText && (
              <div
                className="mt-2 rounded-xl p-2.5 text-xs leading-relaxed"
                style={{
                  background: "var(--accent-soft)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1 text-[11px] font-semibold"
                    style={{ color: "var(--accent)" }}
                  >
                    <Sparkles className="h-3 w-3" />
                    Tóm tắt AI
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(summaryText).then(() => {
                        setCopiedSummary(true);
                        window.setTimeout(() => setCopiedSummary(false), 1500);
                      });
                    }}
                    className="inline-flex items-center gap-0.5 text-[10.5px] opacity-80 hover:opacity-100"
                  >
                    {copiedSummary ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedSummary ? "Đã chép" : "Chép"}</span>
                  </button>
                </div>
                <div className="whitespace-pre-wrap">{summaryText}</div>
              </div>
            )}
          </div>

          {/* Footer actions */}
          {lines.length > 0 && (
            <div
              className="flex items-center justify-between gap-1.5 px-2.5 py-1.5"
              style={{
                background: "var(--card-bg)",
                borderTop: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCopyAll()}
                  className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copied ? "Đã chép" : "Sao chép"}</span>
                </button>
                <button
                  type="button"
                  disabled={summarizing}
                  onClick={() => void handleSummarize()}
                  className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {summarizing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3 text-amber-400" />
                  )}
                  <span>Tóm tắt AI</span>
                </button>
              </div>
              <button
                type="button"
                onClick={onClearLines}
                className="hover-menu rounded-lg p-1 text-rose-400"
                title="Xóa biên bản hiện tại"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
