import { Loader2, SkipForward, Square, Volume2 } from "lucide-react";
import { useI18n } from "../i18n";
import { ttsPlayer, useTtsPlayer } from "../utils/ttsPlayer";

function formatEngineBadge(engine: string): string {
  switch (engine) {
    case "vieneu_managed":
    case "vieneu_local":
      return "VieNeu 48kHz";
    case "openai_server":
      return "TTS LAN";
    case "system":
      return "Windows";
    default:
      return "TTS";
  }
}

export function TtsSpeakingPill() {
  const { t } = useI18n();
  const snap = useTtsPlayer();

  if (!snap.loading && !snap.speaking) return null;

  return (
    <div
      data-testid="tts-speaking-pill"
      className="fixed bottom-4 right-4 z-[65] flex max-w-[340px] items-center gap-2 rounded-full px-3 py-1.5 text-xs shadow-lg backdrop-blur-md"
      style={{
        background: "var(--bg-panel-solid)",
        border: "1px solid var(--accent)",
        color: "var(--text-primary)",
      }}
    >
      <span
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
        style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
      >
        {snap.loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Volume2 className="h-3.5 w-3.5 animate-pulse" />
        )}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-semibold">
            {snap.loading ? t("ttsSpeakingPillLoading") : snap.currentLabel || t("ttsSpeakingPillPlaying")}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
          <span>{formatEngineBadge(snap.currentEngine)}</span>
          {snap.queueLength > 0 && <span>· +{snap.queueLength}</span>}
        </div>
      </div>

      {snap.queueLength > 0 && (
        <button
          type="button"
          onClick={() => ttsPlayer.skipCurrent()}
          title={t("ttsSkipBtn")}
          aria-label={t("ttsSkipBtn")}
          className="hover-menu inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition"
          style={{ color: "var(--text-secondary)" }}
        >
          <SkipForward className="h-3.5 w-3.5" />
        </button>
      )}

      <button
        type="button"
        onClick={() => ttsPlayer.stopAll()}
        title={t("ttsStopBtn")}
        aria-label={t("ttsStopBtn")}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition hover:brightness-110"
        style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
      >
        <Square className="h-3 w-3 fill-current" />
      </button>
    </div>
  );
}
