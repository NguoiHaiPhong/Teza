import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, FileText, Loader2, Pause, Play } from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { isRemoteMediaUrl, normalizeMediaRequestUrl, useResolvedMediaUrl } from "../utils/mediaCache";
import { decodeAudioUrlToPcm16Base64 } from "../utils/sttAudio";
import { formatMediaDuration } from "../utils/videoMeta";

interface Props {
  src: string;
  threadId: string;
  msgId: string;
  durationMs?: number | null;
  isOutgoing: boolean;
  speedTitle: string;
  onFallbackFail?: () => void;
}

const SPEED_OPTIONS = [1, 1.5, 2] as const;

let activeVoiceAudioEl: HTMLAudioElement | null = null;

function claimSingleVoicePlayback(el: HTMLAudioElement) {
  if (activeVoiceAudioEl && activeVoiceAudioEl !== el && !activeVoiceAudioEl.paused) {
    activeVoiceAudioEl.pause();
  }
  activeVoiceAudioEl = el;
}

function releaseSingleVoicePlayback(el: HTMLAudioElement | null) {
  if (el && activeVoiceAudioEl === el) {
    activeVoiceAudioEl = null;
  }
}

function buildDeterministicBars(seed: string, count = 26): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    hash = Math.imul(hash ^ (i + 17), 1664525) + 1013904223;
    const norm = ((hash >>> 0) % 100) / 100;
    const envelope = Math.sin(((i + 0.5) / count) * Math.PI);
    const height = Math.round(24 + (0.35 + 0.65 * envelope) * norm * 72);
    bars.push(Math.min(100, Math.max(20, height)));
  }
  return bars;
}

export function VoiceWaveformPlayer({
  src,
  threadId,
  msgId,
  durationMs,
  isOutgoing,
  speedTitle,
  onFallbackFail,
}: Props) {
  const normalizedSrc = normalizeMediaRequestUrl(src);
  const { src: resolvedSrc, failed, requestFallback } = useResolvedMediaUrl(normalizedSrc, false, {
    kind: "audio",
    threadId,
    msgId,
  });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);
  const [totalSec, setTotalSec] = useState(() =>
    durationMs && durationMs > 0 ? durationMs / 1000 : 0,
  );
  const [speedIdx, setSpeedIdx] = useState(0);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(true);
  const [transcribing, setTranscribing] = useState(false);
  const [downloadingStt, setDownloadingStt] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const bars = useMemo(() => buildDeterministicBars(`${msgId}:${normalizedSrc}`), [msgId, normalizedSrc]);
  const speed = SPEED_OPTIONS[speedIdx];

  useEffect(() => {
    setTranscript(null);
    setTranscriptError(null);
    setTranscriptOpen(true);
    if (!isTauri() || !threadId || !msgId) return;
    let active = true;
    void bridge
      .sttGetCachedVoiceTranscript(threadId, msgId)
      .then((cached) => {
        if (active && cached?.text) {
          setTranscript(cached.text);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [threadId, msgId]);

  const runTranscribe = async () => {
    if (!resolvedSrc || transcribing) return;
    if (transcript) {
      setTranscriptOpen((v) => !v);
      return;
    }
    setTranscribing(true);
    setTranscriptError(null);
    try {
      const decoded = await decodeAudioUrlToPcm16Base64(resolvedSrc);
      const res = await bridge.sttTranscribePcm({
        pcmI16B64: decoded.pcmI16B64,
        sampleRate: decoded.sampleRate,
        threadId,
        msgId,
      });
      const text = res.text.trim();
      setTranscript(text || "(Không nghe rõ lời thoại trong tin nhắn này)");
      setTranscriptOpen(true);
    } catch (err) {
      setTranscriptError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranscribing(false);
    }
  };

  const handleDownloadAndTranscribe = async () => {
    if (downloadingStt) return;
    setDownloadingStt(true);
    setTranscriptError(null);
    try {
      await bridge.sttDownloadPack();
      setDownloadingStt(false);
      await runTranscribe();
    } catch (err) {
      setTranscriptError(err instanceof Error ? err.message : String(err));
      setDownloadingStt(false);
    }
  };

  const handleCopyTranscript = async () => {
    if (!transcript) return;
    try {
      await navigator.clipboard.writeText(transcript);
      setCopiedTranscript(true);
      window.setTimeout(() => setCopiedTranscript(false), 1500);
    } catch {}
  };

  const needsSttSetup = Boolean(
    transcriptError &&
      (transcriptError.includes("tinyasr") ||
        transcriptError.includes("Chưa tải gói ngôn ngữ") ||
        transcriptError.includes("Silero VAD")),
  );

  useEffect(() => {
    if (failed) {
      onFallbackFail?.();
    }
  }, [failed, onFallbackFail]);

  const durationMsRef = useRef(durationMs);
  durationMsRef.current = durationMs;

  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      releaseSingleVoicePlayback(el);
    }
    setPlaying(false);
    setCurrentSec(0);
    const d = durationMsRef.current;
    setTotalSec(d && d > 0 ? d / 1000 : 0);
  }, [resolvedSrc, msgId]);

  useEffect(() => {
    if (durationMs && durationMs > 0) {
      setTotalSec((prev) => (prev > 0 ? prev : durationMs / 1000));
    }
  }, [durationMs]);

  useEffect(() => {
    return () => {
      const el = audioRef.current;
      if (el) {
        el.pause();
        releaseSingleVoicePlayback(el);
      }
    };
  }, []);

  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      el.playbackRate = speed;
    }
  }, [speed]);

  const progress = totalSec > 0 ? Math.min(1, Math.max(0, currentSec / totalSec)) : 0;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el || !resolvedSrc) return;
    if (el.paused) {
      claimSingleVoicePlayback(el);
      el.playbackRate = speed;
      void el.play().catch(() => {
        releaseSingleVoicePlayback(el);
      });
    } else {
      el.pause();
    }
  };

  const seekToRatio = (ratio: number) => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    el.currentTime = clamped * el.duration;
    setCurrentSec(el.currentTime);
  };

  const seekBySeconds = (deltaSec: number) => {
    const el = audioRef.current;
    const dur =
      el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : totalSec;
    if (!el || dur <= 0) return;
    const next = Math.min(dur, Math.max(0, (el.currentTime || 0) + deltaSec));
    el.currentTime = next;
    setCurrentSec(next);
  };

  const displayTime =
    playing || currentSec > 0
      ? formatMediaDuration(Math.max(1000, Math.round(currentSec * 1000)))
      : totalSec > 0
        ? formatMediaDuration(Math.round(totalSec * 1000))
        : "0:00";

  return (
    <div
      className="mb-1 flex min-w-[220px] max-w-[320px] flex-col gap-1.5 rounded-xl px-2.5 py-2"
      style={{
        background: isOutgoing ? "rgba(255,255,255,0.12)" : "var(--card-bg)",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2.5">
      {resolvedSrc && (
        <audio
          ref={audioRef}
          preload="metadata"
          src={resolvedSrc}
          onPlay={(e) => {
            claimSingleVoicePlayback(e.currentTarget);
            setPlaying(true);
          }}
          onPause={(e) => {
            releaseSingleVoicePlayback(e.currentTarget);
            setPlaying(false);
          }}
          onEnded={(e) => {
            releaseSingleVoicePlayback(e.currentTarget);
            setPlaying(false);
            setCurrentSec(0);
          }}
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) {
              setTotalSec(dur);
            }
          }}
          onTimeUpdate={(e) => {
            setCurrentSec(e.currentTarget.currentTime || 0);
          }}
          onError={() => {
            if (!(isRemoteMediaUrl(normalizedSrc) && requestFallback())) {
              onFallbackFail?.();
            }
          }}
        />
      )}

      <button
        type="button"
        onClick={togglePlay}
        disabled={!resolvedSrc}
        aria-label={playing ? "Pause" : "Play"}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition hover:brightness-110 disabled:opacity-50"
        style={{
          background: isOutgoing ? "rgba(255,255,255,0.22)" : "var(--accent)",
          color: isOutgoing ? "#fff" : "var(--text-on-accent-strong)",
        }}
      >
        {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div
          role="slider"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          tabIndex={0}
          className="flex h-7 cursor-pointer items-center gap-[2px]"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width > 0) {
              seekToRatio((e.clientX - rect.left) / rect.width);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              seekBySeconds(-5);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              seekBySeconds(5);
            } else if (e.key === "Home") {
              e.preventDefault();
              seekToRatio(0);
            } else if (e.key === "End") {
              e.preventDefault();
              seekToRatio(1);
            } else if (e.key === " " || e.key === "Enter") {
              e.preventDefault();
              togglePlay();
            }
          }}
        >
          {bars.map((h, i) => {
            const filled = (i + 0.5) / bars.length <= progress;
            return (
              <span
                key={i}
                className="flex-1 rounded-full transition-colors"
                style={{
                  height: `${Math.max(20, Math.round(h * 0.85))}%`,
                  background: filled
                    ? isOutgoing
                      ? "#ffffff"
                      : "var(--accent)"
                    : isOutgoing
                      ? "rgba(255,255,255,0.34)"
                      : "var(--text-muted)",
                  opacity: filled ? 1 : 0.45,
                }}
              />
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-1 text-[11px] tabular-nums opacity-80">
          <span>{displayTime}</span>
          <div className="flex items-center gap-1">
            {isTauri() && resolvedSrc && (
              <button
                type="button"
                disabled={transcribing || downloadingStt}
                title={
                  transcript
                    ? transcriptOpen
                      ? "Ẩn nội dung chép lời"
                      : "Hiện nội dung chép lời"
                    : "Chuyển tin nhắn thoại thành chữ (TinyASR)"
                }
                onClick={() => void runTranscribe()}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition hover:opacity-100 disabled:opacity-50"
                style={{
                  background: isOutgoing ? "rgba(255,255,255,0.18)" : "var(--chip-bg)",
                }}
              >
                {transcribing ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <FileText className="h-3 w-3" />
                )}
                <span>{transcribing ? "Đang chép..." : transcript ? (transcriptOpen ? "Ẩn chữ" : "Xem chữ") : "Chép lời"}</span>
              </button>
            )}
            <button
              type="button"
              title={speedTitle}
              onClick={() => setSpeedIdx((prev) => (prev + 1) % SPEED_OPTIONS.length)}
              className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition hover:opacity-100"
              style={{
                background: isOutgoing ? "rgba(255,255,255,0.18)" : "var(--chip-bg)",
              }}
            >
              {speed}x
            </button>
          </div>
        </div>
      </div>
      </div>

      {transcriptError && (
        <div
          className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-[11px]"
          style={{
            background: isOutgoing ? "rgba(0,0,0,0.22)" : "rgba(239, 68, 68, 0.1)",
            color: isOutgoing ? "#fecaca" : "#f87171",
          }}
        >
          <span className="min-w-0 flex-1 leading-snug">{transcriptError}</span>
          {needsSttSetup && (
            <button
              type="button"
              disabled={downloadingStt}
              onClick={() => void handleDownloadAndTranscribe()}
              className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-semibold"
              style={{
                background: isOutgoing ? "rgba(255,255,255,0.22)" : "var(--accent)",
                color: isOutgoing ? "#fff" : "var(--text-on-accent-strong)",
              }}
            >
              {downloadingStt ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
              <span>{downloadingStt ? "Đang tải..." : "Tải gói STT"}</span>
            </button>
          )}
        </div>
      )}

      {transcript && transcriptOpen && (
        <div
          className="rounded-lg px-2 py-1.5 text-xs leading-relaxed"
          style={{
            background: isOutgoing ? "rgba(0,0,0,0.18)" : "var(--bg-surface)",
            color: isOutgoing ? "#ffffff" : "var(--text-primary)",
          }}
        >
          <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px] opacity-75">
            <span>Chép lời</span>
            <button
              type="button"
              onClick={() => void handleCopyTranscript()}
              className="inline-flex items-center gap-0.5 hover:opacity-100"
            >
              {copiedTranscript ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
              <span>{copiedTranscript ? "Đã chép" : "Chép"}</span>
            </button>
          </div>
          <div className="whitespace-pre-wrap break-words">{transcript}</div>
        </div>
      )}
    </div>
  );
}
