import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  FileAudio,
  FolderOpen,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { bridge } from "../bridge";
import type { CallRecordingEntryDto } from "../types";
import { formatSttBytes, formatSttDuration } from "../utils/sttAudio";

interface Props {
  onNotify?: (msg: string) => void;
  onOpenSttSettings?: () => void;
}

function formatRecordingDate(ms: number): string {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function CallRecordingsSection({ onNotify, onOpenSttSettings }: Props) {
  const [autoRecord, setAutoRecord] = useState(false);
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [entries, setEntries] = useState<CallRecordingEntryDto[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({});
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [transcribingId, setTranscribingId] = useState<string | null>(null);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setListLoading(true);
    setErrorMsg(null);
    try {
      const [prefs, list] = await Promise.all([
        bridge.callRecordingGetPrefs(),
        bridge.callRecordingsList(),
      ]);
      setAutoRecord(Boolean(prefs.auto_record));
      setEntries(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPrefsLoading(false);
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleToggleAutoRecord = async () => {
    const next = !autoRecord;
    setAutoRecord(next);
    try {
      await bridge.callRecordingSetPrefs(next);
      onNotify?.(next ? "Đã bật tự động ghi âm cuộc gọi" : "Đã tắt tự động ghi âm cuộc gọi");
    } catch (err) {
      setAutoRecord(!next);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTogglePlay = async (entry: CallRecordingEntryDto) => {
    if (playingId === entry.id) {
      setPlayingId(null);
      return;
    }
    setErrorMsg(null);
    if (!audioUrls[entry.id]) {
      setLoadingAudioId(entry.id);
      try {
        const url = await bridge.callRecordingReadAudio(entry.id);
        setAudioUrls({ [entry.id]: url });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setLoadingAudioId(null);
        return;
      } finally {
        setLoadingAudioId(null);
      }
    }
    setPlayingId(entry.id);
  };

  const handleTranscribe = async (entry: CallRecordingEntryDto) => {
    setTranscribingId(entry.id);
    setErrorMsg(null);
    try {
      const updated = await bridge.callRecordingTranscribe(entry.id);
      setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      onNotify?.("Đã chép lời cuộc gọi thành công");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
    } finally {
      setTranscribingId(null);
    }
  };

  const handleSummarize = async (entry: CallRecordingEntryDto) => {
    setSummarizingId(entry.id);
    setErrorMsg(null);
    try {
      const updated = await bridge.callRecordingSummarize(entry.id);
      setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      onNotify?.("Đã tóm tắt cuộc gọi bằng AI");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSummarizingId(null);
    }
  };

  const handleDelete = async (entry: CallRecordingEntryDto) => {
    setErrorMsg(null);
    try {
      const deleted = await bridge.callRecordingDelete(entry.id);
      if (!deleted) {
        await loadAll();
        setErrorMsg("Không tìm thấy bản ghi trong tài khoản này.");
        return;
      }
      setAudioUrls((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
      if (playingId === entry.id) setPlayingId(null);
      setEntries((prev) => prev.filter((e) => e.id !== entry.id));
      onNotify?.("Đã xóa bản ghi âm");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      // ignore clipboard failures
    }
  };

  const needsSttDownload = Boolean(
    errorMsg && (errorMsg.includes("tinyasr") || errorMsg.includes("Chưa tải gói ngôn ngữ")),
  );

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
          <FileAudio className="h-4 w-4" style={{ color: "var(--accent)" }} />
          <div>
            <div className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
              Ghi âm cuộc gọi
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              Lưu 2 kênh riêng biệt (Bạn / Đối phương) ở định dạng WAV 16 kHz ngay trên máy.
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void bridge.callRecordingOpenFolder()}
            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>Mở thư mục</span>
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={listLoading}
            className="hover-menu inline-flex items-center justify-center rounded-lg p-1.5 transition"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            title="Làm mới danh sách"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${listLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
        Mỗi tài khoản có thư mục riêng. Tệp WAV và bản chép lời không được mã hóa.
        Khi chọn Tóm tắt AI, tên người gọi và nội dung chép lời có thể được gửi tới nhà cung cấp AI đã chọn.
      </p>
      <label
        className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="min-w-0">
          <div className="text-xs font-medium" style={{ color: "var(--text-primary)" }}>
            Tự động ghi âm khi kết nối cuộc gọi
          </div>
          <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            Hoặc bật/tắt thủ công bằng nút chấm đỏ trên thanh cuộc gọi bất kỳ lúc nào.
          </div>
        </div>
        <input
          type="checkbox"
          checked={autoRecord}
          disabled={prefsLoading}
          onChange={() => void handleToggleAutoRecord()}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>

      {errorMsg && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
          style={{
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(239, 68, 68, 0.3)",
            color: "#f87171",
          }}
        >
          <span>{errorMsg}</span>
          {needsSttDownload && onOpenSttSettings && (
            <button
              type="button"
              onClick={onOpenSttSettings}
              className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
              style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
            >
              Mở cài đặt STT
            </button>
          )}
        </div>
      )}

      {listLoading ? (
        <div className="flex items-center justify-center gap-2 py-4 text-xs" style={{ color: "var(--text-secondary)" }}>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Đang tải danh sách bản ghi âm...</span>
        </div>
      ) : entries.length === 0 ? (
        <div
          className="rounded-lg px-3 py-4 text-center text-xs"
          style={{
            background: "var(--bg-surface)",
            color: "var(--text-secondary)",
          }}
        >
          Chưa có bản ghi âm cuộc gọi nào. Nhấn nút ghi âm đỏ trong lúc gọi để lưu lại.
        </div>
      ) : (
        <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1">
          {entries.map((entry) => {
            const isPlaying = playingId === entry.id;
            const isLoadingAudio = loadingAudioId === entry.id;
            const isTranscribing = transcribingId === entry.id;
            const isSummarizing = summarizingId === entry.id;
            return (
              <div
                key={entry.id}
                className="space-y-2 rounded-lg p-2.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="truncate text-xs font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {entry.partner_name || entry.partner_id || "Cuộc gọi"}
                      </span>
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        {entry.call_type === "DirectVideo" ? "Video" : "Thoại"}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
                      {formatRecordingDate(entry.started_at_ms)} · {formatSttDuration(entry.duration_ms)} ·{" "}
                      {formatSttBytes(entry.size_bytes)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleTogglePlay(entry)}
                      disabled={isLoadingAudio}
                      className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition"
                      style={{
                        background: isPlaying ? "var(--accent)" : "var(--card-bg)",
                        color: isPlaying ? "var(--text-on-accent-strong)" : "var(--text-primary)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      {isLoadingAudio ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : isPlaying ? (
                        <Pause className="h-3 w-3" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      <span>{isPlaying ? "Ẩn phát" : "Nghe lại"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleTranscribe(entry)}
                      disabled={isTranscribing}
                      className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition disabled:opacity-50"
                      style={{
                        background: "var(--card-bg)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                      title="Chép lời cuộc gọi thành văn bản tách người nói (tinyasr)"
                    >
                      {isTranscribing ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Mic className="h-3 w-3" style={{ color: "var(--accent)" }} />
                      )}
                      <span>{entry.transcript ? "Chép lại" : "Chép lời"}</span>
                    </button>

                    {entry.transcript && (
                      <button
                        type="button"
                        onClick={() => void handleSummarize(entry)}
                        disabled={isSummarizing}
                        className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition disabled:opacity-50"
                        style={{
                          background: "var(--card-bg)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                        title="Tóm tắt nội dung cuộc gọi bằng Trợ lý AI"
                      >
                        {isSummarizing ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3 text-amber-400" />
                        )}
                        <span>Tóm tắt AI</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void bridge.callRecordingOpenFolder(entry.id)}
                      className="hover-menu inline-flex items-center justify-center rounded-lg p-1.5 transition"
                      style={{ color: "var(--text-secondary)" }}
                      title="Hiển thị tệp trong thư mục"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDelete(entry)}
                      className="hover-menu inline-flex items-center justify-center rounded-lg p-1.5 text-rose-400 transition"
                      title="Xóa bản ghi âm"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {isPlaying && audioUrls[entry.id] && (
                  <audio
                    controls
                    autoPlay
                    src={audioUrls[entry.id]}
                    className="h-8 w-full"
                  />
                )}

                {entry.ai_summary && (
                  <div
                    className="rounded-lg p-2.5 text-xs leading-relaxed"
                    style={{
                      background: "var(--accent-soft)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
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
                        onClick={() => void handleCopyText(`${entry.id}:sum`, entry.ai_summary || "")}
                        className="inline-flex items-center gap-1 text-[10.5px] opacity-80 hover:opacity-100"
                      >
                        {copiedId === `${entry.id}:sum` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedId === `${entry.id}:sum` ? "Đã chép" : "Chép"}</span>
                      </button>
                    </div>
                    <div className="whitespace-pre-wrap">{entry.ai_summary}</div>
                  </div>
                )}

                {entry.transcript && (
                  <div
                    className="rounded-lg p-2.5 text-xs leading-relaxed"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                        Nội dung chép lời
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyText(`${entry.id}:tr`, entry.transcript || "")}
                        className="inline-flex items-center gap-1 text-[10.5px] opacity-80 hover:opacity-100"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {copiedId === `${entry.id}:tr` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedId === `${entry.id}:tr` ? "Đã chép" : "Chép"}</span>
                      </button>
                    </div>
                    <div className="max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-[11.5px]">
                      {entry.transcript}
                    </div>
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
