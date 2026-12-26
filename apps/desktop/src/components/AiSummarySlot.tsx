import { Check, Loader2, Sparkles, Square, Volume2, X } from "lucide-react";
import { useI18n } from "../i18n";
import { useAiSummaryForThread } from "../stores/aiStreamStore";
import { ttsPlayer, useTtsPlayer } from "../utils/ttsPlayer";
import { sanitizeTextForSpeech } from "../utils/ttsText";

interface AiSummaryHeaderButtonProps {
  threadId: string;
  unreadDividerCount: number;
  onSummarize: (threadId: string) => void;
}

export function AiSummaryHeaderButton({
  threadId,
  unreadDividerCount,
  onSummarize,
}: AiSummaryHeaderButtonProps) {
  const { t } = useI18n();
  const summaryEntry = useAiSummaryForThread(threadId);
  const active = unreadDividerCount > 0 || Boolean(summaryEntry);

  return (
    <button
      type="button"
      disabled={Boolean(summaryEntry?.loading)}
      onClick={() => onSummarize(threadId)}
      title={t("aiSummarizeUnreadBtn")}
      className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-60"
      style={{
        color: active ? "var(--accent)" : "var(--text-secondary)",
        background: active ? "var(--accent-soft)" : "transparent",
      }}
    >
      {summaryEntry?.loading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <Sparkles className="h-4 w-4" />
      )}
      {unreadDividerCount > 0 && (
        <span className="hidden @[640px]:inline">{t("aiSummarizeUnreadBtn")}</span>
      )}
    </button>
  );
}

interface AiUnreadSummaryButtonProps {
  threadId: string;
  onSummarize: (threadId: string) => void;
}

export function AiUnreadSummaryButton({ threadId, onSummarize }: AiUnreadSummaryButtonProps) {
  const { t } = useI18n();
  const summaryEntry = useAiSummaryForThread(threadId);

  return (
    <button
      type="button"
      disabled={Boolean(summaryEntry?.loading)}
      onClick={() => onSummarize(threadId)}
      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold transition hover:opacity-85 disabled:opacity-60"
      style={{
        background: "var(--bg-sidebar)",
        border: "1px solid var(--border-subtle)",
        color: "var(--accent)",
      }}
    >
      {summaryEntry?.loading ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Sparkles className="h-3 w-3" />
      )}
      <span>{t("aiSummarizeUnreadBtn")}</span>
    </button>
  );
}

interface AiSummaryBannerProps {
  threadId: string;
  onSummarize: (threadId: string) => void;
  onDismiss: (threadId: string) => void;
  onOpenAiSettings: () => void;
}

export function AiSummaryBanner({
  threadId,
  onSummarize,
  onDismiss,
  onOpenAiSettings,
}: AiSummaryBannerProps) {
  const { lang, t } = useI18n();
  const summaryEntry = useAiSummaryForThread(threadId);
  const ttsSnap = useTtsPlayer();
  if (!summaryEntry) return null;

  const summaryTtsKey = `ai-summary:${threadId}`;
  const isReadingSummary =
    (ttsSnap.speaking || ttsSnap.loading) && ttsSnap.currentSourceKey === summaryTtsKey;
  const handleToggleSpeakSummary = () => {
    const res = summaryEntry.result;
    if (!res) return;
    const parts = [
      res.summary,
      ...res.bullet_points,
      ...res.action_items,
    ]
      .map((s) => (s || "").trim())
      .filter(Boolean);
    const clean = sanitizeTextForSpeech(parts.join(". "), 2600, lang);
    if (!clean) return;
    ttsPlayer.toggleSource(summaryTtsKey, {
      text: clean,
      label: t("aiSummaryCardTitle"),
    });
  };

  return (
    <div
      className="shrink-0 px-4 py-3 text-[13px]"
      style={{
        background: "var(--bg-surface)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            {summaryEntry.loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 font-semibold">
              <span>{t("aiSummaryCardTitle")}</span>
              {summaryEntry.result && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {t("aiSummaryMessageCount", {
                    count: summaryEntry.result.message_count,
                  })}
                </span>
              )}
              {summaryEntry.result?.model && (
                <span
                  className="rounded-full px-2 py-0.5 font-mono text-[10.5px]"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  {summaryEntry.result.model}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!summaryEntry.loading && summaryEntry.result && (
            <button
              type="button"
              data-testid="ai-summary-speak-btn"
              onClick={handleToggleSpeakSummary}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition"
              style={{
                color: isReadingSummary ? "var(--danger-text)" : "var(--accent)",
                background: isReadingSummary ? "var(--danger-bg)" : "transparent",
              }}
            >
              {isReadingSummary ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              <span>{isReadingSummary ? t("ttsStopBtn") : t("ttsReadSummaryBtn")}</span>
            </button>
          )}
          {!summaryEntry.loading && (
            <button
              type="button"
              onClick={() => onSummarize(threadId)}
              className="hover-menu rounded-lg px-2 py-1 text-xs font-medium transition"
              style={{ color: "var(--accent)" }}
            >
              {t("aiSummaryRetryBtn")}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDismiss(threadId)}
            title={t("close")}
            className="hover-menu rounded-lg p-1 transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {summaryEntry.loading && (
        <div className="mt-2 space-y-1.5">
          <div
            className="flex items-center gap-1.5 text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
            <span>{t("aiSummarizingLabel")}</span>
          </div>
          {summaryEntry.streamingText && (
            <div
              className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg px-3 py-2 text-xs leading-relaxed"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {summaryEntry.streamingText}
            </div>
          )}
        </div>
      )}

      {summaryEntry.error && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
          style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
        >
          <span className="wrap-anywhere flex-1">{summaryEntry.error}</span>
          <button
            type="button"
            onClick={onOpenAiSettings}
            className="rounded-lg px-2.5 py-1 text-xs font-semibold underline"
          >
            {t("aiSummarySettingsBtn")}
          </button>
        </div>
      )}

      {summaryEntry.result && (
        <div className="mt-2 max-h-56 space-y-2 overflow-y-auto pr-1 text-[13px] leading-relaxed">
          {summaryEntry.result.summary && (
            <p className="whitespace-pre-wrap" style={{ color: "var(--text-primary)" }}>
              {summaryEntry.result.summary}
            </p>
          )}
          {summaryEntry.result.bullet_points.length > 0 && (
            <div className="space-y-1">
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("aiSummaryBulletsHeading")}
              </div>
              <ul className="list-disc space-y-0.5 pl-5 text-[12.5px]">
                {summaryEntry.result.bullet_points.map((pt, i) => (
                  <li key={i}>{pt}</li>
                ))}
              </ul>
            </div>
          )}
          {summaryEntry.result.action_items.length > 0 && (
            <div className="space-y-1">
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--accent)" }}
              >
                {t("aiSummaryActionsHeading")}
              </div>
              <ul className="space-y-1 text-[12.5px]">
                {summaryEntry.result.action_items.map((act, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <Check
                      className="mt-0.5 h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <span>{act}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
