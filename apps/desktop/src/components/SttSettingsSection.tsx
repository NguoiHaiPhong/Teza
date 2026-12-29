import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Loader2,
  Mic,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import type {
  SttConfigDto,
  SttDownloadProgressDto,
  SttStatusDto,
} from "../types";
import {
  float32ToPcm16Base64,
  formatSttBytes,
  resampleFloat32Linear,
  STT_TARGET_SAMPLE_RATE,
} from "../utils/sttAudio";

interface Props {
  onNotify?: (msg: string) => void;
}

export function SttSettingsSection({ onNotify }: Props) {
  const [config, setConfig] = useState<SttConfigDto | null>(null);
  const [status, setStatus] = useState<SttStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingLang, setDownloadingLang] = useState<string | null>(null);
  const [progress, setProgress] = useState<SttDownloadProgressDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Quick live mic test state
  const [testing, setTesting] = useState(false);
  const [testText, setTestText] = useState("");
  const testCleanupRef = useRef<(() => Promise<void>) | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [cfg, st] = await Promise.all([
        bridge.sttGetConfig(),
        bridge.sttGetStatus(),
      ]);
      setConfig(cfg);
      setStatus(st);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    let unlisten: (() => void) | undefined;
    void bridge.onSttDownloadProgress((ev) => {
      setProgress(ev);
      if (ev.stage === "done" || ev.stage === "error") {
        setDownloadingLang(null);
        void refresh();
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
      void testCleanupRef.current?.();
    };
  }, [refresh]);

  const handleUpdate = async (patch: Partial<SttConfigDto>) => {
    setErrorMsg(null);
    try {
      const updated = await bridge.sttUpdateConfig(patch);
      setConfig(updated);
      const st = await bridge.sttGetStatus();
      setStatus(st);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownload = async (langId: string) => {
    setErrorMsg(null);
    setDownloadingLang(langId);
    setProgress({
      stage: "downloading",
      item: langId.toUpperCase(),
      downloaded_bytes: 0,
      total_bytes: 0,
      percent: 0,
      bytes_per_sec: 0,
      error: null,
    });
    try {
      const st = await bridge.sttDownloadPack(langId);
      setStatus(st);
      setProgress(null);
      onNotify?.("Đã tải xong gói nhận dạng giọng nói");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingLang(null);
    }
  };

  const handleDeleteLang = async (langId: string) => {
    setErrorMsg(null);
    try {
      const st = await bridge.sttDeleteLanguagePack(langId);
      setStatus(st);
      onNotify?.("Đã xóa gói ngôn ngữ");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteAll = async () => {
    setErrorMsg(null);
    try {
      const st = await bridge.sttDeleteRuntime();
      setStatus(st);
      onNotify?.("Đã xóa toàn bộ gói nhận dạng giọng nói");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickLocalDir = async () => {
    try {
      const picked = await bridge.sttPickLocalDir();
      if (picked) {
        await handleUpdate({ local_dir: picked });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const stopMicTest = async () => {
    const fn = testCleanupRef.current;
    testCleanupRef.current = null;
    if (fn) await fn();
    setTesting(false);
  };

  const startMicTest = async () => {
    setErrorMsg(null);
    setTestText("");
    try {
      const sessionId = await bridge.sttStreamStart(config?.language ?? "vi");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const g = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
      const AudioCtx = g.AudioContext ?? g.webkitAudioContext;
      if (!AudioCtx) throw new Error("Trình duyệt không hỗ trợ AudioContext");
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      let buf: number[] = [];
      let inFlight = false;
      let stopped = false;

      processor.onaudioprocess = (ev) => {
        if (stopped) return;
        const input = ev.inputBuffer.getChannelData(0);
        const resampled = resampleFloat32Linear(input, ctx.sampleRate, STT_TARGET_SAMPLE_RATE);
        for (let i = 0; i < resampled.length; i++) buf.push(resampled[i]);
        if (buf.length >= 5120 && !inFlight) {
          const chunk = new Float32Array(buf.splice(0, buf.length));
          inFlight = true;
          const b64 = float32ToPcm16Base64(chunk);
          void bridge
            .sttStreamPush(sessionId, b64, STT_TARGET_SAMPLE_RATE)
            .then((upd) => {
              if (!stopped && upd.full_text) {
                setTestText(upd.full_text);
              }
            })
            .catch(() => {})
            .finally(() => {
              inFlight = false;
            });
        }
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);
      setTesting(true);

      testCleanupRef.current = async () => {
        stopped = true;
        processor.disconnect();
        source.disconnect();
        silentGain.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        await ctx.close().catch(() => {});
        try {
          if (buf.length > 0) {
            const tail = new Float32Array(buf.splice(0, buf.length));
            await bridge.sttStreamPush(sessionId, float32ToPcm16Base64(tail), STT_TARGET_SAMPLE_RATE);
          }
          const done = await bridge.sttStreamFinish(sessionId);
          if (done.text) setTestText(done.text);
        } catch {
          await bridge.sttStreamCancel(sessionId).catch(() => {});
        }
      };
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        <span>Đang kiểm tra bộ nhận dạng giọng nói...</span>
      </div>
    );
  }

  return (
    <div
      className="space-y-3 rounded-xl p-3.5"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Mic className="h-4 w-4" style={{ color: "var(--accent)" }} />
          <div>
            <div className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
              Nhận dạng giọng nói ngoại tuyến (Speech-to-Text · TinyASR)
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              Dùng chung cho nhập tin nhắn bằng giọng nói, chép lời tin nhắn thoại và ghi âm cuộc gọi. Chạy hoàn toàn trên máy, không gửi âm thanh ra ngoài.
            </div>
          </div>
        </div>
        <span
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={
            status?.ready
              ? { background: "rgba(16, 185, 129, 0.14)", color: "#10b981" }
              : { background: "rgba(245, 158, 11, 0.14)", color: "#f59e0b" }
          }
        >
          {status?.ready && <CheckCircle2 className="h-3 w-3" />}
          <span>{status?.ready ? "Đã sẵn sàng" : "Chưa tải gói ngôn ngữ"}</span>
        </span>
      </div>

      {errorMsg && (
        <div
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(239, 68, 68, 0.3)",
            color: "#f87171",
          }}
        >
          {errorMsg}
        </div>
      )}

      {downloadingLang && progress && (
        <div
          className="space-y-1.5 rounded-lg p-2.5"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span style={{ color: "var(--text-primary)" }}>
              {progress.stage === "extracting"
                ? `Đang giải nén ${progress.item}...`
                : `Đang tải ${progress.item}... ${progress.percent}%`}
            </span>
            <button
              type="button"
              onClick={() => void bridge.sttCancelDownload()}
              className="inline-flex items-center gap-1 text-rose-400 hover:underline"
            >
              <X className="h-3 w-3" />
              <span>Hủy</span>
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/20">
            <div
              className="h-full rounded-full transition-all duration-150"
              style={{
                width: `${Math.max(4, progress.percent)}%`,
                background: "var(--accent)",
              }}
            />
          </div>
          {progress.total_bytes > 0 && (
            <div className="text-[10.5px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
              {formatSttBytes(progress.downloaded_bytes)} / {formatSttBytes(progress.total_bytes)}
              {progress.bytes_per_sec > 0 ? ` · ${formatSttBytes(progress.bytes_per_sec)}/s` : ""}
            </div>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
          Gói ngôn ngữ (~32–37 MB / ngôn ngữ)
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
          {(status?.languages ?? []).map((pack) => {
            const isActive = config?.language === pack.id;
            const isDl = downloadingLang === pack.id;
            return (
              <div
                key={pack.id}
                className="flex flex-col justify-between gap-2 rounded-lg p-2.5"
                style={{
                  background: isActive ? "var(--accent-soft)" : "var(--bg-surface)",
                  border: `1px solid ${isActive ? "var(--accent)" : "var(--border-subtle)"}`,
                }}
              >
                <div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                      {pack.label}
                    </span>
                    {pack.installed && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    )}
                  </div>
                  <div className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                    {pack.installed
                      ? `Đã cài (${formatSttBytes(pack.disk_bytes)})`
                      : `Chưa tải (~${formatSttBytes(pack.est_bytes)})`}
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  {pack.installed ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleUpdate({ language: pack.id })}
                        className="flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition"
                        style={
                          isActive
                            ? { background: "var(--accent)", color: "var(--text-on-accent-strong)" }
                            : {
                                background: "var(--card-bg)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-primary)",
                              }
                        }
                      >
                        {isActive ? "Đang chọn" : "Dùng mặc định"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteLang(pack.id)}
                        className="rounded-md p-1 text-rose-400 hover:bg-rose-500/10"
                        title="Xóa gói ngôn ngữ này"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(downloadingLang)}
                      onClick={() => void handleDownload(pack.id)}
                      className="flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-50"
                      style={{
                        background: "var(--accent)",
                        color: "var(--text-on-accent-strong)",
                      }}
                    >
                      {isDl ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      <span>{isDl ? "Đang tải..." : "Tải gói"}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-col gap-1.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: "var(--text-primary)" }}>
            <input
              type="checkbox"
              checked={Boolean(config?.auto_prefetch && !config?.prefetch_opted_out)}
              onChange={(e) => void handleUpdate({ auto_prefetch: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>Tự động tải ngầm gói Tiếng Việt &amp; Tiếng Anh khi mạng khỏe</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: "var(--text-primary)" }}>
            <input
              type="checkbox"
              checked={Boolean(config?.low_cpu)}
              onChange={(e) => void handleUpdate({ low_cpu: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>Chế độ tiết kiệm CPU (cho laptop cấu hình thấp)</span>
          </label>
        </div>

        <div className="flex items-center gap-1.5">
          {status?.ready && (
            <button
              type="button"
              onClick={() => void (testing ? stopMicTest() : startMicTest())}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition"
              style={
                testing
                  ? { background: "#ef4444", color: "#fff" }
                  : {
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      border: "1px solid var(--accent)",
                    }
              }
            >
              {testing ? <Square className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
              <span>{testing ? "Dừng thử" : "Nói thử ngay"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handlePickLocalDir()}
            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px]"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            title="Chọn thư mục chứa teza-stt-worker.exe và models/ có sẵn"
          >
            <FolderOpen className="h-3 w-3" />
            <span>Thư mục cục bộ</span>
          </button>
          {(status?.managed_bytes ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => void handleDeleteAll()}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-400"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
              title="Xóa toàn bộ gói STT đã tải"
            >
              <Trash2 className="h-3 w-3" />
              <span>{formatSttBytes(status?.managed_bytes ?? 0)}</span>
            </button>
          )}
        </div>
      </div>

      {(testing || testText) && (
        <div
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <span className="mr-1.5 text-[10.5px] font-semibold" style={{ color: "var(--accent)" }}>
            {testing ? "Đang nghe:" : "Kết quả thử:"}
          </span>
          <span>{testText || (testing ? "Hãy nói một câu tiếng Việt..." : "")}</span>
        </div>
      )}
    </div>
  );
}
