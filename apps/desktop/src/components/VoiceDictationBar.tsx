import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Download, Loader2, Mic, X } from "lucide-react";
import { bridge } from "../bridge";
import type { SttDownloadProgressDto, SttStatusDto } from "../types";
import {
  computeRmsLevel,
  float32ToPcm16Base64,
  resampleFloat32Linear,
  STT_TARGET_SAMPLE_RATE,
} from "../utils/sttAudio";

export interface VoiceDictationBarProps {
  onInsertText: (text: string) => void;
  onCancel: () => void;
  onError?: (msg: string) => void;
}

type DictationPhase = "checking" | "needs_setup" | "downloading" | "listening" | "finalizing" | "error";

export function VoiceDictationBar({
  onInsertText,
  onCancel,
  onError,
}: VoiceDictationBarProps) {
  const [phase, setPhase] = useState<DictationPhase>("checking");
  const [status, setStatus] = useState<SttStatusDto | null>(null);
  const [language, setLanguage] = useState("vi");
  const [committedText, setCommittedText] = useState("");
  const [partialText, setPartialText] = useState("");
  const [level, setLevel] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dlProgress, setDlProgress] = useState<SttDownloadProgressDto | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmBufRef = useRef<number[]>([]);
  const pushInFlightRef = useRef(false);
  const stoppedRef = useRef(false);

  const cleanupAudioOnly = useCallback(async () => {
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {}
      processorRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      await audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const startListening = useCallback(
    async (langId: string) => {
      stoppedRef.current = false;
      pcmBufRef.current = [];
      pushInFlightRef.current = false;
      setCommittedText("");
      setPartialText("");
      setElapsedSec(0);
      setErrorMsg(null);
      setPhase("listening");

      try {
        const sid = await bridge.sttStreamStart(langId);
        if (stoppedRef.current) {
          await bridge.sttStreamCancel(sid).catch(() => {});
          return;
        }
        sessionIdRef.current = sid;

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (stoppedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          await bridge.sttStreamCancel(sid).catch(() => {});
          return;
        }
        streamRef.current = stream;

        const g = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
        const AudioCtx = g.AudioContext ?? g.webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("Trình duyệt không hỗ trợ AudioContext.");
        }
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        processorRef.current = processor;

        processor.onaudioprocess = (ev) => {
          if (stoppedRef.current) return;
          const raw = ev.inputBuffer.getChannelData(0);
          setLevel(computeRmsLevel(raw));
          const resampled = resampleFloat32Linear(raw, ctx.sampleRate, STT_TARGET_SAMPLE_RATE);
          const buf = pcmBufRef.current;
          for (let i = 0; i < resampled.length; i++) {
            buf.push(resampled[i]);
          }
          // Push every ~320 ms (5120 samples @ 16 kHz)
          if (buf.length >= 5120 && !pushInFlightRef.current && sessionIdRef.current) {
            const chunk = new Float32Array(buf.splice(0, buf.length));
            const activeSid = sessionIdRef.current;
            pushInFlightRef.current = true;
            const b64 = float32ToPcm16Base64(chunk);
            void bridge
              .sttStreamPush(activeSid, b64, STT_TARGET_SAMPLE_RATE)
              .then((upd) => {
                if (stoppedRef.current) return;
                setCommittedText(upd.committed);
                setPartialText(upd.partial);
              })
              .catch((err) => {
                if (!stoppedRef.current) {
                  const msg = err instanceof Error ? err.message : String(err);
                  setErrorMsg(msg);
                  setPhase("error");
                }
              })
              .finally(() => {
                pushInFlightRef.current = false;
              });
          }
        };

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(ctx.destination);
      } catch (err) {
        await cleanupAudioOnly();
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        setPhase("error");
        onError?.(msg);
      }
    },
    [cleanupAudioOnly, onError],
  );

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void bridge
      .onSttDownloadProgress((ev) => {
        if (!active) return;
        setDlProgress(ev);
      })
      .then((fn) => {
        unlisten = fn;
      });

    void (async () => {
      try {
        const st = await bridge.sttGetStatus();
        if (!active) return;
        setStatus(st);
        setLanguage(st.active_language || "vi");
        if (st.ready) {
          await startListening(st.active_language || "vi");
        } else {
          setPhase("needs_setup");
        }
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        setPhase("error");
      }
    })();

    return () => {
      active = false;
      stoppedRef.current = true;
      unlisten?.();
      void cleanupAudioOnly();
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid) {
        void bridge.sttStreamCancel(sid).catch(() => {});
      }
    };
  }, [cleanupAudioOnly, startListening]);

  useEffect(() => {
    if (phase !== "listening") return;
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  const handleFinishAndInsert = useCallback(async () => {
    if (phase !== "listening") return;
    stoppedRef.current = true;
    setPhase("finalizing");
    await cleanupAudioOnly();

    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    try {
      if (sid) {
        if (pcmBufRef.current.length > 0) {
          const tail = new Float32Array(pcmBufRef.current.splice(0, pcmBufRef.current.length));
          await bridge
            .sttStreamPush(sid, float32ToPcm16Base64(tail), STT_TARGET_SAMPLE_RATE)
            .catch(() => {});
        }
        const done = await bridge.sttStreamFinish(sid);
        const finalText = (done.text || [committedText, partialText].filter(Boolean).join(" ")).trim();
        if (finalText) {
          onInsertText(finalText);
        } else {
          onCancel();
        }
      } else {
        onCancel();
      }
    } catch (err) {
      const fallback = [committedText, partialText].filter(Boolean).join(" ").trim();
      if (fallback) {
        onInsertText(fallback);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        setPhase("error");
      }
    }
  }, [cleanupAudioOnly, committedText, onCancel, onInsertText, partialText, phase]);

  const handleCancelClick = useCallback(async () => {
    stoppedRef.current = true;
    await cleanupAudioOnly();
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid) {
      await bridge.sttStreamCancel(sid).catch(() => {});
    }
    onCancel();
  }, [cleanupAudioOnly, onCancel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        void handleCancelClick();
      } else if (e.key === "Enter" && !e.shiftKey && phase === "listening") {
        e.preventDefault();
        e.stopPropagation();
        void handleFinishAndInsert();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [handleCancelClick, handleFinishAndInsert, phase]);

  const handleDownloadAndStart = async () => {
    setErrorMsg(null);
    setPhase("downloading");
    try {
      const st = await bridge.sttDownloadPack(language);
      setStatus(st);
      if (st.ready) {
        await startListening(language);
      } else {
        setErrorMsg("Đã tải xong nhưng gói nhận dạng chưa sẵn sàng.");
        setPhase("error");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase("error");
    }
  };

  const handleSwitchLanguage = async (nextLang: string) => {
    if (nextLang === language) return;
    stoppedRef.current = true;
    await cleanupAudioOnly();
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid) {
      await bridge.sttStreamCancel(sid).catch(() => {});
    }
    setLanguage(nextLang);
    await bridge.sttUpdateConfig({ language: nextLang }).catch(() => {});
    const st = await bridge.sttGetStatus();
    setStatus(st);
    const pack = st.languages.find((l) => l.id === nextLang);
    if (pack?.installed && st.worker_installed && st.vad_installed) {
      await startListening(nextLang);
    } else {
      setPhase("needs_setup");
    }
  };

  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const secs = String(elapsedSec % 60).padStart(2, "0");

  return (
    <div
      className="flex flex-col gap-2 rounded-xl px-3 py-2.5"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--accent)",
      }}
    >
      {phase === "checking" && (
        <div className="flex items-center justify-between gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
            Đang chuẩn bị nhận dạng giọng nói...
          </span>
          <button type="button" onClick={() => void handleCancelClick()} className="p-1 opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {phase === "needs_setup" && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
              Nhập tin nhắn bằng giọng nói (chạy trực tiếp trên máy)
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              Cần tải gói nhận dạng giọng nói TinyASR (~38 MB) một lần duy nhất.
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleDownloadAndStart()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
              style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
            >
              <Download className="h-3.5 w-3.5" />
              <span>Tải gói &amp; bắt đầu nói</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCancelClick()}
              className="rounded-lg p-1.5"
              style={{ color: "var(--text-secondary)" }}
              title="Đóng"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {phase === "downloading" && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5" style={{ color: "var(--text-primary)" }}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
              Đang tải {dlProgress?.item || "gói giọng nói"} ({dlProgress?.percent ?? 0}%)
            </span>
            <button
              type="button"
              onClick={() => {
                void bridge.sttCancelDownload();
                void handleCancelClick();
              }}
              className="text-[11px] text-rose-400 hover:underline"
            >
              Hủy
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/20">
            <div
              className="h-full rounded-full transition-all duration-150"
              style={{
                width: `${Math.max(4, dlProgress?.percent ?? 5)}%`,
                background: "var(--accent)",
              }}
            />
          </div>
        </div>
      )}

      {(phase === "listening" || phase === "finalizing") && (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-rose-500/20 text-rose-400">
                <Mic className="h-3.5 w-3.5" />
                {phase === "listening" && (
                  <span className="absolute inset-0 animate-ping rounded-full bg-rose-500/30" />
                )}
              </span>
              <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                {phase === "finalizing" ? "Đang hoàn tất câu..." : "Đang nghe giọng nói"}
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
                {mins}:{secs}
              </span>
              <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-black/20 sm:block">
                <div
                  className="h-full rounded-full bg-rose-400 transition-all duration-75"
                  style={{ width: `${Math.max(8, Math.round(level * 100))}%` }}
                />
              </div>
            </div>

            <div className="flex items-center gap-1">
              {(status?.languages ?? []).map((langPack) => (
                <button
                  key={langPack.id}
                  type="button"
                  disabled={phase !== "listening"}
                  onClick={() => void handleSwitchLanguage(langPack.id)}
                  className="rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold uppercase transition"
                  style={
                    language === langPack.id
                      ? { background: "var(--accent)", color: "var(--text-on-accent-strong)" }
                      : {
                          background: "var(--bg-surface)",
                          color: "var(--text-secondary)",
                          opacity: langPack.installed ? 1 : 0.55,
                        }
                  }
                  title={langPack.installed ? langPack.label : `${langPack.label} (chưa tải)`}
                >
                  {langPack.id}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleCancelClick()}
                className="hover-menu ml-1 rounded-lg px-2 py-1 text-xs"
                style={{ color: "var(--text-secondary)" }}
                title="Hủy (Esc)"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={phase !== "listening"}
                onClick={() => void handleFinishAndInsert()}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition disabled:opacity-50"
                style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
                title="Chèn vào ô soạn tin (Enter)"
              >
                {phase === "finalizing" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>Chèn chữ</span>
              </button>
            </div>
          </div>

          <div
            className="min-h-[34px] rounded-lg px-2.5 py-1.5 text-sm leading-snug"
            style={{
              background: "var(--bg-surface)",
              color: "var(--text-primary)",
            }}
          >
            {committedText || partialText ? (
              <>
                <span>{committedText}</span>
                {committedText && partialText ? " " : ""}
                {partialText && (
                  <span className="italic opacity-70">{partialText}</span>
                )}
              </>
            ) : (
              <span className="text-xs opacity-60">
                Hãy nói bình thường... nhấn Enter hoặc bấm &quot;Chèn chữ&quot; khi nói xong.
              </span>
            )}
          </div>
        </>
      )}

      {phase === "error" && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-400">
          <span className="min-w-0 flex-1">{errorMsg || "Không thể nhận dạng giọng nói."}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void startListening(language)}
              className="rounded-lg px-2.5 py-1 font-semibold"
              style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
            >
              Thử lại
            </button>
            <button
              type="button"
              onClick={() => void handleCancelClick()}
              className="rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
