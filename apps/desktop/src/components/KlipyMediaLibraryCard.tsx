import { useCallback, useEffect, useState } from "react";
import { FolderOpen, KeyRound, Loader2, Trash2 } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { KlipyStatusDto, MediaLibraryStatsDto } from "../types";

function formatMb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function KlipyMediaLibraryCard() {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];

  const [status, setStatus] = useState<KlipyStatusDto | null>(null);
  const [stats, setStats] = useState<MediaLibraryStatsDto | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const [statusRes, statsRes] = await Promise.allSettled([
      bridge.klipyGetStatus(),
      bridge.mediaLibraryStats(),
    ]);
    if (statusRes.status === "fulfilled") {
      setStatus(statusRes.value);
    }
    if (statsRes.status === "fulfilled") {
      setStats(statsRes.value);
    }
    const err =
      statusRes.status === "rejected"
        ? statusRes.reason
        : statsRes.status === "rejected"
          ? statsRes.reason
          : null;
    if (err !== null) {
      setFeedback({ ok: false, text: String(err) });
    }
  }, []);

  useEffect(() => {
    void load();
    let unlisten: (() => void) | null = null;
    void bridge.onMediaLibraryUpdated(() => void load()).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [load]);

  const handleSaveKey = async (nextKey: string) => {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await bridge.klipySetApiKey(nextKey);
      setStatus(updated);
      setKeyInput("");
      setFeedback({
        ok: true,
        text: nextKey.trim()
          ? tr("Đã lưu khóa KLIPY cục bộ (mã hóa DPAPI).", "Saved custom KLIPY key (DPAPI encrypted).", "KLIPY 키가 저장되었습니다.")
          : tr("Đã xóa khóa tùy chỉnh.", "Cleared custom KLIPY key.", "사용자 지정 키를 삭제했습니다."),
      });
    } catch (err) {
      setFeedback({ ok: false, text: String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleClearUnpinned = async () => {
    setClearing(true);
    setFeedback(null);
    try {
      const count = await bridge.mediaLibraryClearUnpinned();
      await load();
      setFeedback({
        ok: true,
        text: tr(
          `Đã dọn ${count} mục chưa ghim trong kho cục bộ.`,
          `Removed ${count} unpinned items from local library.`,
          `고정되지 않은 항목 ${count}개를 정리했습니다.`,
        ),
      });
    } catch (err) {
      setFeedback({ ok: false, text: String(err) });
    } finally {
      setClearing(false);
    }
  };

  const sourceLabel = status === null
    ? tr("Đang kiểm tra...", "Checking...", "확인 중...")
    : !status.configured
      ? tr("Chưa cấu hình khóa KLIPY", "No KLIPY key configured", "KLIPY 키 미설정")
      : status.source === "custom"
        ? tr("Đang dùng khóa tùy chỉnh", "Using custom key", "사용자 지정 키 사용 중")
        : tr("Đang dùng khóa tích hợp sẵn", "Using built-in key", "내장 키 사용 중");

  return (
    <div
      className="space-y-3 rounded-xl p-3"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold">
            <KeyRound className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{tr("Kho GIF / Meme cục bộ & KLIPY", "Local GIF / Meme Library & KLIPY", "로컬 GIF/밈 보관함 및 KLIPY")}</span>
          </div>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            {tr(
              "Tự động lưu GIF từ chat (loại trừ hội thoại ẩn & tin tự hủy), chống trùng SHA-256, trần 1 GB / 1.000 mục.",
              "Auto-saves chat GIFs (excludes hidden & TTL chats), SHA-256 deduplicated, 1 GB / 1,000 item LRU limit.",
              "채팅 GIF를 자동 저장하며(숨김/TTL 제외) SHA-256 중복 제거 및 1GB/1,000개 한도로 관리합니다.",
            )}
          </p>
        </div>
        <span
          className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
          style={{
            background: status?.configured ? "rgba(34, 197, 94, 0.14)" : "var(--chip-bg)",
            color: status?.configured ? "var(--status-success-text)" : "var(--text-secondary)",
          }}
        >
          {sourceLabel}
        </span>
      </div>

      {stats && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs" style={{ background: "var(--bg-input)" }}>
          <span style={{ color: "var(--text-secondary)" }}>
            {stats.total_count} / {stats.quota_items} {tr("mục", "items", "개")} ·{" "}
            <strong style={{ color: "var(--text-primary)" }}>{formatMb(stats.total_bytes)}</strong> / 1 GB ·{" "}
            {stats.pinned_count} {tr("đã ghim", "pinned", "고정됨")}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void bridge.mediaLibraryOpenFolder()}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium"
              style={{ border: "1px solid var(--border-subtle)" }}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {tr("Mở thư mục", "Open folder", "폴더 열기")}
            </button>
            <button
              type="button"
              disabled={clearing || stats.total_count <= stats.pinned_count}
              onClick={() => void handleClearUnpinned()}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-45"
              style={{ color: "var(--danger-text)", border: "1px solid var(--border-subtle)" }}
            >
              {clearing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
              {tr("Dọn chưa ghim", "Clear unpinned", "미고정 정리")}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="password"
          value={keyInput}
          onChange={(e) => setKeyInput(e.target.value)}
          placeholder={tr(
            "Khóa KLIPY API tùy chỉnh (tùy chọn — bỏ trống nếu dùng khóa tích hợp)",
            "Custom KLIPY API key (optional — leave blank for built-in key)",
            "사용자 지정 KLIPY API 키 (선택 사항)",
          )}
          autoComplete="off"
          className="min-w-[200px] flex-1 rounded-lg px-2.5 py-1.5 text-xs outline-none"
          style={{
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        />
        <button
          type="button"
          disabled={saving || !keyInput.trim()}
          onClick={() => void handleSaveKey(keyInput)}
          className="tf-btn inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-45"
        >
          {saving && <Loader2 className="h-3 w-3 animate-spin" />}
          {tr("Lưu khóa", "Save key", "키 저장")}
        </button>
        {status?.has_custom_key && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveKey("")}
            className="hover-menu rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-45"
            style={{ border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            {tr("Gỡ khóa", "Clear", "삭제")}
          </button>
        )}
      </div>

      {feedback && (
        <p
          role="status"
          className="text-xs"
          style={{ color: feedback.ok ? "var(--status-success-text)" : "var(--danger-text)" }}
        >
          {feedback.text}
        </p>
      )}
    </div>
  );
}
