import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  CheckSquare,
  Cloud,
  CornerUpLeft,
  Download,
  ExternalLink,
  FileText,
  Film,
  HardDrive,
  Link2,
  Loader2,
  Mic,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n, type TranslationKey, type UiLanguage } from "../i18n";
import type {
  LocalThreadStorageUsageDto,
  MediaHubCategory,
  MediaHubItemDto,
  MediaHubSenderOptionDto,
  MediaVaultStatsDto,
  ThreadDto,
} from "../types";
import { normalizeMediaRequestUrl } from "../utils/mediaCache";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { RelayAudio, RelayImage } from "./RelayImage";

interface MediaHubExtraCopy {
  emptyBatchHasMore: string;
  bulkDownloadSaved: (saved: number, failed: number) => string;
  evictConfirmTitle: (count: number, sizeLabel: string) => string;
  evictConfirmWarning: string;
  evictConfirmBtn: string;
  cancelBtn: string;
  footerHint: string;
  voiceFallbackTitle: string;
  voicePlayError: string;
}

const MEDIA_HUB_COPY: Record<UiLanguage, MediaHubExtraCopy> = {
  vi: {
    emptyBatchHasMore: "Chưa tìm thấy trong lô gần nhất — bấm Tải thêm để tìm cũ hơn",
    bulkDownloadSaved: (saved, failed) =>
      failed > 0 ? `Đã lưu ${saved} tệp, ${failed} tệp thất bại` : `Đã lưu ${saved} tệp`,
    evictConfirmTitle: (count, sizeLabel) =>
      sizeLabel
        ? `Xác nhận xóa bộ nhớ đệm trên PC (${count} mục • ${sizeLabel})?`
        : `Xác nhận xóa bộ nhớ đệm trên PC (${count} mục)?`,
    evictConfirmWarning:
      "Cảnh báo: Media Zalo cũ hơn 14 ngày có thể không còn tải lại được từ máy chủ Zalo sau khi xóa bản lưu cục bộ.",
    evictConfirmBtn: "Xác nhận xóa cache",
    cancelBtn: "Hủy",
    footerHint: "Chuột phải vào mục để mở menu • Esc để đóng",
    voiceFallbackTitle: "Tin nhắn thoại",
    voicePlayError: "Không phát được bản ghi âm này. Hãy thử lưu tệp về máy.",
  },
  en: {
    emptyBatchHasMore: "No matches in the latest batch — click Load more to search older items",
    bulkDownloadSaved: (saved, failed) => {
      const unit = saved === 1 ? "file" : "files";
      return failed > 0 ? `Saved ${saved} ${unit}, ${failed} failed` : `Saved ${saved} ${unit}`;
    },
    evictConfirmTitle: (count, sizeLabel) => {
      const unit = count === 1 ? "item" : "items";
      return sizeLabel
        ? `Remove from local PC cache (${count} ${unit} • ${sizeLabel})?`
        : `Remove from local PC cache (${count} ${unit})?`;
    },
    evictConfirmWarning:
      "Warning: Zalo media older than 14 days may no longer be downloadable from Zalo servers after clearing local PC cache.",
    evictConfirmBtn: "Confirm clear cache",
    cancelBtn: "Cancel",
    footerHint: "Right-click an item for menu • Press Esc to close",
    voiceFallbackTitle: "Voice message",
    voicePlayError: "Unable to play this voice message. Try saving it to disk.",
  },
  ko: {
    emptyBatchHasMore: "최근 항목에서 찾지 못했습니다 — 더 불러오기를 눌러 이전 항목을 검색하세요",
    bulkDownloadSaved: (saved, failed) =>
      failed > 0 ? `${saved}개 파일 저장됨, ${failed}개 실패` : `${saved}개 파일 저장됨`,
    evictConfirmTitle: (count, sizeLabel) =>
      sizeLabel
        ? `PC 로컬 캐시에서 삭제할까요? (${count}개 • ${sizeLabel})`
        : `PC 로컬 캐시에서 삭제할까요? (${count}개)`,
    evictConfirmWarning:
      "주의: 14일이 지난 Zalo 미디어는 로컬 캐시를 삭제하면 Zalo 서버에서 다시 다운로드하지 못할 수 있습니다.",
    evictConfirmBtn: "캐시 삭제 확인",
    cancelBtn: "취소",
    footerHint: "항목을 우클릭해 메뉴 열기 • Esc로 닫기",
    voiceFallbackTitle: "음성 메시지",
    voicePlayError: "이 음성 메시지를 재생할 수 없습니다. PC에 저장해 보세요.",
  },
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return "";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatShortDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
}

function extractFirstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s<>"')]+/i);
  return m ? m[0] : null;
}

const CATEGORIES: { id: MediaHubCategory; labelKey: TranslationKey }[] = [
  { id: "all", labelKey: "mediaHubCatAll" },
  { id: "photo", labelKey: "mediaHubCatPhoto" },
  { id: "video", labelKey: "mediaHubCatVideo" },
  { id: "file", labelKey: "mediaHubCatFile" },
  { id: "doc", labelKey: "mediaHubCatDoc" },
  { id: "archive", labelKey: "mediaHubCatArchive" },
  { id: "voice", labelKey: "mediaHubCatVoice" },
  { id: "link", labelKey: "mediaHubCatLink" },
];

const MIN_SIZE_OPTIONS: { bytes: number; label: string | null }[] = [
  { bytes: 0, label: null },
  { bytes: 1024 * 1024, label: "≥ 1 MB" },
  { bytes: 5 * 1024 * 1024, label: "≥ 5 MB" },
  { bytes: 20 * 1024 * 1024, label: "≥ 20 MB" },
  { bytes: 50 * 1024 * 1024, label: "≥ 50 MB" },
];

export interface MediaHubModalProps {
  open: boolean;
  isLocked?: boolean;
  initialThreadId?: string | null;
  initialCategory?: MediaHubCategory;
  threads: ThreadDto[];
  onClose: () => void;
  onJumpToMessage: (threadId: string, msgId: string) => void;
  onOpenLightbox: (item: MediaHubItemDto, allVisualItems: MediaHubItemDto[]) => void;
  onSaveFile: (url: string, fileName: string, ref?: { threadId: string; msgId: string }) => void;
  onOpenExternalUrl: (url: string) => void;
  onNotify?: (msg: string) => void;
  onStorageChanged?: () => void;
}

export default function MediaHubModal({
  open,
  isLocked = false,
  initialThreadId = null,
  initialCategory = "all",
  threads,
  onClose,
  onJumpToMessage,
  onOpenLightbox,
  onSaveFile,
  onOpenExternalUrl,
  onNotify,
  onStorageChanged,
}: MediaHubModalProps) {
  const { t, lang } = useI18n();
  const hubCopy = MEDIA_HUB_COPY[lang] ?? MEDIA_HUB_COPY.vi;
  const [category, setCategory] = useState<MediaHubCategory>(initialCategory);
  const [threadId, setThreadId] = useState<string>(initialThreadId ?? "");
  const [senderId, setSenderId] = useState<string>("");
  const [queryInput, setQueryInput] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");
  const [localOnly, setLocalOnly] = useState<boolean>(false);
  const [minSizeBytes, setMinSizeBytes] = useState<number>(0);

  const [items, setItems] = useState<MediaHubItemDto[]>([]);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [nextBeforeTs, setNextBeforeTs] = useState<number | null>(null);
  const [nextBeforeMsgId, setNextBeforeMsgId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  const [senders, setSenders] = useState<MediaHubSenderOptionDto[]>([]);
  const [vaultStats, setVaultStats] = useState<MediaVaultStatsDto | null>(null);
  const [threadStorageMap, setThreadStorageMap] = useState<Map<string, LocalThreadStorageUsageDto>>(
    () => new Map(),
  );

  const [selectMode, setSelectMode] = useState<boolean>(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [busyAction, setBusyAction] = useState<boolean>(false);
  const [activeVoiceItem, setActiveVoiceItem] = useState<MediaHubItemDto | null>(null);
  const [voiceLoadError, setVoiceLoadError] = useState<boolean>(false);
  const [pendingEvictItems, setPendingEvictItems] = useState<MediaHubItemDto[] | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: MediaHubItemDto;
  } | null>(null);

  const reqSeqRef = useRef(0);
  const prevOpenRef = useRef(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setCategory(initialCategory);
      setThreadId(initialThreadId ?? "");
      setSenderId("");
      setQueryInput("");
      setDebouncedQuery("");
      setLocalOnly(false);
      setMinSizeBytes(0);
      setSelectMode(false);
      setSelectedKeys(new Set());
      setActiveVoiceItem(null);
      setVoiceLoadError(false);
      setPendingEvictItems(null);
      setContextMenu(null);
    } else if (!open && prevOpenRef.current) {
      setActiveVoiceItem(null);
      setVoiceLoadError(false);
      setPendingEvictItems(null);
      setContextMenu(null);
    }
    prevOpenRef.current = open;
  }, [open, initialCategory, initialThreadId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(queryInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("[data-teza-lightbox], [data-teza-download-dialog]")) return;
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (pendingEvictItems) {
          if (!busyAction) setPendingEvictItems(null);
        } else if (contextMenu) {
          setContextMenu(null);
        } else if (selectMode) {
          setSelectMode(false);
          setSelectedKeys(new Set());
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, isLocked, pendingEvictItems, busyAction, contextMenu, selectMode, onClose]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => setContextMenu(null);
    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
    };
  }, [contextMenu]);

  const refreshMeta = useCallback(async () => {
    try {
      const [stats, byThread] = await Promise.all([
        bridge.mediaGetStats(),
        bridge.mediaListStorageByThread(150),
      ]);
      setVaultStats(stats);
      const map = new Map<string, LocalThreadStorageUsageDto>();
      for (const row of byThread) {
        map.set(row.thread_id, row);
      }
      setThreadStorageMap(map);
    } catch {
      // Non-fatal metadata load
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshMeta();
  }, [open, refreshMeta]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void bridge
      .mediaHubListSenders(threadId || null, category)
      .then((list) => {
        if (!cancelled) setSenders(list);
      })
      .catch(() => {
        if (!cancelled) setSenders([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, threadId, category]);

  const fetchPage = useCallback(
    async (append: boolean) => {
      const seq = ++reqSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      try {
        const page = await bridge.mediaHubQuery({
          thread_id: threadId || null,
          category,
          sender_id: senderId || null,
          query: debouncedQuery || null,
          local_only: localOnly,
          min_size_bytes: minSizeBytes > 0 ? minSizeBytes : null,
          before_ts: append ? nextBeforeTs : null,
          before_msg_id: append ? nextBeforeMsgId : null,
          limit: 60,
        });
        if (seq !== reqSeqRef.current) return;
        setItems((prev) => {
          if (!append) return page.items;
          const seen = new Set(prev.map((it) => `${it.thread_id}::${it.msg_id}`));
          const extra = page.items.filter((it) => !seen.has(`${it.thread_id}::${it.msg_id}`));
          return [...prev, ...extra];
        });
        setHasMore(page.has_more);
        setNextBeforeTs(page.next_before_ts);
        setNextBeforeMsgId(page.next_before_msg_id);
      } catch (err) {
        if (seq === reqSeqRef.current) {
          onNotify?.(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      threadId,
      category,
      senderId,
      debouncedQuery,
      localOnly,
      minSizeBytes,
      nextBeforeTs,
      nextBeforeMsgId,
      onNotify,
    ],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedKeys(new Set());
    setPendingEvictItems(null);
    void fetchPage(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, threadId, category, senderId, debouncedQuery, localOnly, minSizeBytes]);

  useEffect(() => {
    if (!open || !hasMore || loading || loadingMore || items.length === 0) return;
    const root = scrollContainerRef.current;
    const sentinel = loadMoreSentinelRef.current;
    if (!root || !sentinel || typeof IntersectionObserver === "undefined") return;
    let triggered = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (triggered) return;
        if (entries.some((entry) => entry.isIntersecting)) {
          triggered = true;
          void fetchPage(true);
        }
      },
      { root, rootMargin: "240px 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [open, hasMore, loading, loadingMore, items.length, fetchPage]);

  const threadOptions = useMemo(() => {
    const merged = new Map<string, { id: string; title: string; bytes: number }>();
    for (const usage of threadStorageMap.values()) {
      merged.set(usage.thread_id, {
        id: usage.thread_id,
        title: usage.thread_title || usage.thread_id,
        bytes: usage.total_bytes,
      });
    }
    for (const th of threads) {
      const existing = merged.get(th.id);
      if (existing) {
        if (th.title && th.title !== th.id) existing.title = th.title;
      } else {
        merged.set(th.id, {
          id: th.id,
          title: th.title || th.id,
          bytes: 0,
        });
      }
    }
    return Array.from(merged.values()).sort(
      (a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title),
    );
  }, [threads, threadStorageMap]);

  const visualItems = useMemo(
    () => items.filter((it) => (it.category === "photo" || it.category === "video") && it.attachment_url),
    [items],
  );

  const selectedItems = useMemo(
    () => items.filter((it) => selectedKeys.has(`${it.thread_id}::${it.msg_id}`)),
    [items, selectedKeys],
  );

  const downloadableSelectedItems = useMemo(
    () =>
      selectedItems.filter(
        (it) =>
          it.category !== "link" &&
          Boolean(normalizeMediaRequestUrl(it.attachment_url) || it.attachment_url),
      ),
    [selectedItems],
  );

  const selectedLocalBytes = useMemo(
    () =>
      selectedItems
        .filter((it) => it.local_cached)
        .reduce((acc, it) => acc + (it.size_bytes || 0), 0),
    [selectedItems],
  );

  const pendingEvictBytes = useMemo(
    () =>
      (pendingEvictItems ?? [])
        .filter((it) => it.local_cached)
        .reduce((acc, it) => acc + (it.size_bytes || 0), 0),
    [pendingEvictItems],
  );

  const pageLocalBytes = useMemo(
    () => items.filter((it) => it.local_cached).reduce((acc, it) => acc + (it.size_bytes || 0), 0),
    [items],
  );

  const toggleSelectItem = useCallback((item: MediaHubItemDto) => {
    const k = `${item.thread_id}::${item.msg_id}`;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }, []);

  const requestEvictItems = useCallback(
    (targetItems: MediaHubItemDto[]) => {
      if (busyAction || targetItems.length === 0) return;
      setPendingEvictItems(targetItems);
    },
    [busyAction],
  );

  const handleEvictItems = useCallback(
    async (targetItems: MediaHubItemDto[]) => {
      if (busyAction || targetItems.length === 0) return;
      const pairs: [string, string][] = targetItems.map((it) => [it.thread_id, it.msg_id]);
      setBusyAction(true);
      try {
        const res = await bridge.mediaEvictMessagesLocal(pairs, false);
        if (res.removed_objects > 0) {
          onNotify?.(t("drawerEvictDoneToast", { size: formatBytes(res.freed_bytes) }));
        } else if (res.skipped_pinned > 0) {
          onNotify?.(t("drawerEvictSkippedPinnedToast"));
        } else if (res.skipped_shared > 0) {
          onNotify?.(t("drawerEvictSkippedSharedToast"));
        } else {
          onNotify?.(t("drawerEvictNoneLocalToast"));
        }
        setSelectedKeys(new Set());
        await Promise.all([fetchPage(false), refreshMeta()]);
        onStorageChanged?.();
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(false);
      }
    },
    [busyAction, fetchPage, onNotify, onStorageChanged, refreshMeta, t],
  );

  const handleBulkDownload = useCallback(async () => {
    if (busyAction) return;
    const downloadable = downloadableSelectedItems
      .map((it) => ({
        url: normalizeMediaRequestUrl(it.attachment_url) || it.attachment_url || "",
        file_name: it.attachment_name || `${it.category}-${it.msg_id}`,
        msg_id: it.msg_id,
      }))
      .filter((it) => it.url.length > 0);
    if (downloadable.length === 0) return;
    setBusyAction(true);
    try {
      const res = await bridge.saveRemoteFilesBatch(downloadable);
      if (!res.cancelled) {
        onNotify?.(hubCopy.bulkDownloadSaved(res.saved_count, res.failed_count));
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }, [busyAction, downloadableSelectedItems, hubCopy, onNotify]);

  const handleTogglePin = useCallback(
    async (item: MediaHubItemDto) => {
      if (!item.sha256) return;
      try {
        const nextPin = !item.is_pinned_media;
        await bridge.mediaSetPin(item.sha256, nextPin);
        setItems((prev) =>
          prev.map((it) =>
            it.sha256 === item.sha256 ? { ...it, is_pinned_media: nextPin } : it,
          ),
        );
        void refreshMeta();
        onStorageChanged?.();
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : String(err));
      }
    },
    [onNotify, onStorageChanged, refreshMeta],
  );

  const handleOpenItemPrimary = useCallback(
    (item: MediaHubItemDto) => {
      if (selectMode) {
        toggleSelectItem(item);
        return;
      }
      if ((item.category === "photo" || item.category === "video") && item.attachment_url) {
        onOpenLightbox(item, visualItems);
        return;
      }
      if (item.category === "voice" && item.attachment_url) {
        setVoiceLoadError(false);
        setActiveVoiceItem(item);
        return;
      }
      if (item.category === "link") {
        const url =
          extractFirstUrl(item.text) ||
          extractFirstUrl(item.attachment_url || "") ||
          extractFirstUrl(item.attachment_name || "");
        if (url) {
          onOpenExternalUrl(url);
        } else {
          onClose();
          onJumpToMessage(item.thread_id, item.msg_id);
        }
        return;
      }
      if (item.attachment_url) {
        const normalized = normalizeMediaRequestUrl(item.attachment_url) || item.attachment_url;
        onSaveFile(normalized, item.attachment_name || item.text || "attachment", {
          threadId: item.thread_id,
          msgId: item.msg_id,
        });
      } else {
        onClose();
        onJumpToMessage(item.thread_id, item.msg_id);
      }
    },
    [
      selectMode,
      toggleSelectItem,
      onOpenLightbox,
      visualItems,
      onOpenExternalUrl,
      onClose,
      onJumpToMessage,
      onSaveFile,
    ],
  );

  if (!open) return null;

  const isVisualGrid = category === "photo" || category === "video";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[2px] sm:p-5"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("mediaHubTitle")}
        onClick={(e) => e.stopPropagation()}
        className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4.5 w-4.5 shrink-0" style={{ color: "var(--accent)" }} />
              <h2 className="truncate text-base font-bold">{t("mediaHubTitle")}</h2>
              {vaultStats && (
                <span
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  {formatBytes(vaultStats.total_bytes)} • {vaultStats.object_count}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("mediaHubSubtitle")}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                void refreshMeta();
                void fetchPage(false);
              }}
              title={t("storageRefreshStats")}
              className="hover-menu rounded-lg p-2 disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title={t("close")}
              className="hover-menu rounded-lg p-2"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* Category tabs + Filter toolbar */}
        <div
          className="space-y-2.5 px-5 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)", background: "var(--bg-sidebar)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {CATEGORIES.map((c) => {
                const active = category === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setCategory(c.id);
                      setSenderId("");
                    }}
                    className="rounded-lg px-2.5 py-1 text-xs font-medium transition"
                    style={{
                      background: active ? "var(--accent)" : "var(--bg-surface)",
                      color: active ? "var(--text-on-accent)" : "var(--text-primary)",
                    }}
                  >
                    {t(c.labelKey)}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                if (selectMode) {
                  setSelectMode(false);
                  setSelectedKeys(new Set());
                } else {
                  setSelectMode(true);
                }
              }}
              className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium"
              style={{
                background: selectMode ? "var(--accent-soft)" : "var(--bg-surface)",
                color: selectMode ? "var(--accent)" : "var(--text-primary)",
              }}
            >
              {selectMode ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
              <span>{selectMode ? t("mediaHubCancelSelectBtn") : t("mediaHubSelectModeBtn")}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
            {/* Search */}
            <div
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 sm:col-span-4"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
            >
              <Search className="h-3.5 w-3.5 shrink-0 opacity-60" />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder={t("mediaHubSearchPlaceholder")}
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              />
              {queryInput && (
                <button
                  type="button"
                  onClick={() => setQueryInput("")}
                  className="rounded p-0.5 opacity-60 hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {/* Thread filter */}
            <select
              value={threadId}
              onChange={(e) => {
                setThreadId(e.target.value);
                setSenderId("");
              }}
              className="rounded-lg px-2.5 py-1.5 text-xs outline-none sm:col-span-3"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">{t("mediaHubThreadAll")}</option>
              {threadOptions.map((th) => (
                <option key={th.id} value={th.id}>
                  {th.title}
                  {th.bytes > 0 ? ` (${formatBytes(th.bytes)})` : ""}
                </option>
              ))}
            </select>

            {/* Sender filter */}
            <select
              value={senderId}
              onChange={(e) => setSenderId(e.target.value)}
              className="rounded-lg px-2.5 py-1.5 text-xs outline-none sm:col-span-2"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">{t("mediaHubSenderAll")}</option>
              {senders.map((s) => (
                <option key={s.sender_id} value={s.sender_id}>
                  {s.sender_name} ({s.count})
                </option>
              ))}
            </select>

            {/* Min size + Local only */}
            <div className="flex items-center gap-1.5 sm:col-span-3">
              <select
                value={minSizeBytes}
                onChange={(e) => setMinSizeBytes(Number(e.target.value) || 0)}
                className="min-w-0 flex-1 rounded-lg px-2 py-1.5 text-xs outline-none"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {MIN_SIZE_OPTIONS.map((opt) => (
                  <option key={opt.bytes} value={opt.bytes}>
                    {opt.label ?? t("mediaHubMinSizeAll")}
                  </option>
                ))}
              </select>
              <label
                className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium select-none"
                style={{
                  background: localOnly ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: localOnly ? "var(--accent)" : "var(--text-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <input
                  type="checkbox"
                  checked={localOnly}
                  onChange={(e) => setLocalOnly(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                />
                <span>{t("mediaHubLocalOnlyLabel")}</span>
              </label>
            </div>
          </div>

          {/* Bulk selection action bar */}
          {selectMode && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
            >
              <div className="flex items-center gap-2">
                <span className="font-semibold">
                  {t("mediaHubSelectedCount", { count: selectedKeys.size })}
                  {selectedLocalBytes > 0 ? ` (${formatBytes(selectedLocalBytes)})` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedKeys.size === items.length) {
                      setSelectedKeys(new Set());
                    } else {
                      setSelectedKeys(new Set(items.map((it) => `${it.thread_id}::${it.msg_id}`)));
                    }
                  }}
                  className="rounded-md px-2 py-0.5 text-[11px] font-medium hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  {t("mediaHubSelectAllVisibleBtn", { count: items.length })}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyAction || downloadableSelectedItems.length === 0}
                  onClick={() => void handleBulkDownload()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-90 disabled:opacity-40"
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {t("mediaHubBulkDownloadBtn", { count: downloadableSelectedItems.length })}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busyAction || selectedItems.length === 0}
                  onClick={() => requestEvictItems(selectedItems)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition hover:opacity-90 disabled:opacity-40"
                  style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t("mediaHubBulkEvictBtn", { count: selectedItems.length })}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Inline 2-step cache eviction confirmation banner */}
        {pendingEvictItems && pendingEvictItems.length > 0 && (
          <div
            role="alertdialog"
            aria-modal="false"
            data-testid="media-hub-evict-confirm"
            className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs"
            style={{
              background: "var(--danger-bg)",
              borderBottom: "1px solid rgba(239, 68, 68, 0.4)",
              color: "var(--danger-text)",
            }}
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold">
                  {hubCopy.evictConfirmTitle(
                    pendingEvictItems.length,
                    pendingEvictBytes > 0 ? formatBytes(pendingEvictBytes) : "",
                  )}
                </div>
                <p className="text-[11px] leading-snug opacity-90">
                  {hubCopy.evictConfirmWarning}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setPendingEvictItems(null)}
                className="hover-menu rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {hubCopy.cancelBtn}
              </button>
              <button
                type="button"
                data-testid="media-hub-evict-confirm-btn"
                disabled={busyAction}
                onClick={() => {
                  const targets = pendingEvictItems;
                  setPendingEvictItems(null);
                  void handleEvictItems(targets);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {busyAction && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{hubCopy.evictConfirmBtn}</span>
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading && items.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center gap-2 text-xs opacity-70">
              <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
              <span>{t("mediaHubLoading")}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center gap-2 px-4 text-center text-xs opacity-75">
              <HardDrive className="h-8 w-8 opacity-40" />
              <span>{hasMore ? hubCopy.emptyBatchHasMore : t("mediaHubEmpty")}</span>
            </div>
          ) : isVisualGrid ? (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
              {items.map((item) => {
                const key = `${item.thread_id}::${item.msg_id}`;
                const isSelected = selectedKeys.has(key);
                const isVid = item.category === "video";
                const dur = isVid ? formatDuration(item.duration_ms) : "";
                return (
                  <div
                    key={key}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({
                        x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 210)),
                        item,
                      });
                    }}
                    className="group relative flex flex-col overflow-hidden rounded-xl transition"
                    style={{
                      background: "var(--bg-surface)",
                      border: isSelected
                        ? "2px solid var(--accent)"
                        : "1px solid var(--border-subtle)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenItemPrimary(item)}
                      className="relative aspect-square w-full overflow-hidden bg-black/30"
                    >
                      {isVid ? (
                        <div className="relative flex h-full w-full items-center justify-center bg-slate-900/80 text-white">
                          {item.thumb_url && (
                            <RelayImage
                              src={item.thumb_url}
                              mediaKind="thumb"
                              threadId={item.thread_id}
                              msgId={item.msg_id}
                              alt={item.attachment_name || "Video"}
                              referrerPolicy="no-referrer"
                              className="absolute inset-0 h-full w-full object-cover opacity-80"
                              loading="lazy"
                            />
                          )}
                          <span className="relative z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/55">
                            <Play className="h-4 w-4 fill-white" />
                          </span>
                          {dur && (
                            <span className="absolute bottom-1.5 right-1.5 z-10 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold">
                              {dur}
                            </span>
                          )}
                        </div>
                      ) : (
                        item.attachment_url && (
                          <RelayImage
                            src={item.attachment_url}
                            threadId={item.thread_id}
                            msgId={item.msg_id}
                            alt={item.attachment_name || "Photo"}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover transition duration-150 group-hover:scale-[1.03]"
                            loading="lazy"
                          />
                        )
                      )}

                      {/* Top badges */}
                      <div className="absolute left-1.5 top-1.5 flex items-center gap-1">
                        {selectMode && (
                          <span
                            className="flex h-5 w-5 items-center justify-center rounded-md border text-white"
                            style={{
                              background: isSelected ? "var(--accent)" : "rgba(0,0,0,0.55)",
                              borderColor: isSelected ? "var(--accent)" : "rgba(255,255,255,0.5)",
                            }}
                          >
                            {isSelected && <Check className="h-3.5 w-3.5" />}
                          </span>
                        )}
                        {item.local_cached && item.size_bytes > 0 && (
                          <span className="rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                            {formatBytes(item.size_bytes)}
                          </span>
                        )}
                      </div>

                      {item.is_pinned_media && (
                        <span
                          className="absolute right-1.5 top-1.5 rounded bg-black/70 p-1 text-amber-300"
                          title={t("mediaHubUnpinMediaTitle")}
                        >
                          <Pin className="h-3 w-3" />
                        </span>
                      )}
                    </button>

                    <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[11px]">
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{item.thread_title}</div>
                        <div className="truncate text-[10px]" style={{ color: "var(--text-secondary)" }}>
                          {item.sender_name || item.sender_id} • {formatShortDate(item.ts)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onJumpToMessage(item.thread_id, item.msg_id);
                        }}
                        title={t("drawerCtxJumpToMsg")}
                        className="hover-menu shrink-0 rounded p-1 opacity-75 hover:opacity-100"
                        style={{ color: "var(--accent)" }}
                      >
                        <CornerUpLeft className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-1.5">
              {items.map((item) => {
                const key = `${item.thread_id}::${item.msg_id}`;
                const isSelected = selectedKeys.has(key);
                const ext = (item.attachment_name || "").split(".").pop()?.toLowerCase() || "";
                const isArchive = ["zip", "rar", "7z", "tar", "gz"].includes(ext);
                const linkUrl =
                  item.category === "link"
                    ? extractFirstUrl(item.text) ||
                      extractFirstUrl(item.attachment_url || "") ||
                      extractFirstUrl(item.attachment_name || "")
                    : null;

                const isVoicePlaying =
                  activeVoiceItem !== null &&
                  activeVoiceItem.thread_id === item.thread_id &&
                  activeVoiceItem.msg_id === item.msg_id;

                return (
                  <div
                    key={key}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({
                        x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 210)),
                        item,
                      });
                    }}
                    className="flex items-center gap-3 rounded-xl px-3 py-2 transition"
                    style={{
                      background: isVoicePlaying ? "var(--accent-soft)" : "var(--bg-surface)",
                      border:
                        isSelected || isVoicePlaying
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                    }}
                  >
                    {selectMode && (
                      <button
                        type="button"
                        onClick={() => toggleSelectItem(item)}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border"
                        style={{
                          background: isSelected ? "var(--accent)" : "transparent",
                          borderColor: isSelected ? "var(--accent)" : "var(--border-subtle)",
                          color: "var(--text-on-accent)",
                        }}
                      >
                        {isSelected && <Check className="h-3.5 w-3.5" />}
                      </button>
                    )}

                    {/* Preview / Icon */}
                    <button
                      type="button"
                      onClick={() => handleOpenItemPrimary(item)}
                      className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg"
                      style={{ background: "var(--bg-sidebar)", color: "var(--accent)" }}
                    >
                      {item.category === "photo" && item.attachment_url ? (
                        <RelayImage
                          src={item.attachment_url}
                          threadId={item.thread_id}
                          msgId={item.msg_id}
                          alt={item.attachment_name || "Photo"}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      ) : item.category === "video" ? (
                        <Film className="h-4.5 w-4.5" />
                      ) : item.category === "voice" ? (
                        <Mic className="h-4.5 w-4.5" />
                      ) : item.category === "link" ? (
                        <Link2 className="h-4.5 w-4.5" />
                      ) : isArchive ? (
                        <Archive className="h-4.5 w-4.5" />
                      ) : (
                        <FileText className="h-4.5 w-4.5" />
                      )}
                    </button>

                    {/* Details */}
                    <button
                      type="button"
                      onClick={() => handleOpenItemPrimary(item)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium">
                          {item.attachment_name ||
                            linkUrl ||
                            item.text ||
                            (item.category === "voice"
                              ? hubCopy.voiceFallbackTitle
                              : item.category)}
                        </span>
                        {item.category === "voice" && formatDuration(item.duration_ms) && (
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                            style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
                          >
                            {formatDuration(item.duration_ms)}
                          </span>
                        )}
                        {item.local_cached && (
                          <span
                            className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{ color: "var(--status-success-text)" }}
                          >
                            {t("mediaHubLocalBadge")}
                            {item.size_bytes > 0 ? ` • ${formatBytes(item.size_bytes)}` : ""}
                          </span>
                        )}
                        {!item.local_cached && item.size_bytes > 0 && (
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                            style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
                          >
                            {formatBytes(item.size_bytes)}
                          </span>
                        )}
                        {item.cloud_synced && (
                          <span
                            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium"
                            style={{ color: "var(--status-info-text)" }}
                            title={t("mediaHubCloudBadge")}
                          >
                            <Cloud className="h-2.5 w-2.5" />
                            <span>{t("mediaHubCloudBadge")}</span>
                          </span>
                        )}
                      </div>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-1.5 truncate text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span
                          className="rounded px-1.5 py-0.2 font-medium"
                          style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
                        >
                          {item.thread_title}
                        </span>
                        <span>{item.sender_name || item.sender_id}</span>
                        <span>•</span>
                        <span>{formatShortDate(item.ts)}</span>
                      </div>
                    </button>

                    {/* Row quick actions */}
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onJumpToMessage(item.thread_id, item.msg_id);
                        }}
                        title={t("drawerCtxJumpToMsg")}
                        className="hover-menu rounded-lg p-1.5"
                        style={{ color: "var(--accent)" }}
                      >
                        <CornerUpLeft className="h-3.5 w-3.5" />
                      </button>

                      {item.category === "link" && linkUrl ? (
                        <button
                          type="button"
                          onClick={() => onOpenExternalUrl(linkUrl)}
                          title={t("drawerCtxOpenLink")}
                          className="hover-menu rounded-lg p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        item.attachment_url && (
                          <button
                            type="button"
                            onClick={() => {
                              const normalized =
                                normalizeMediaRequestUrl(item.attachment_url) ||
                                item.attachment_url ||
                                "";
                              onSaveFile(normalized, item.attachment_name || "attachment", {
                                threadId: item.thread_id,
                                msgId: item.msg_id,
                              });
                            }}
                            title={t("drawerCtxSaveFile")}
                            className="hover-menu rounded-lg p-1.5"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        )
                      )}

                      {item.sha256 && item.local_cached && (
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(item)}
                          title={
                            item.is_pinned_media
                              ? t("mediaHubUnpinMediaTitle")
                              : t("mediaHubPinMediaTitle")
                          }
                          className="hover-menu rounded-lg p-1.5"
                          style={{
                            color: item.is_pinned_media
                              ? "var(--status-warn-text)"
                              : "var(--text-secondary)",
                          }}
                        >
                          {item.is_pinned_media ? (
                            <PinOff className="h-3.5 w-3.5" />
                          ) : (
                            <Pin className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}

                      {item.local_cached && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => requestEvictItems([item])}
                          title={t("drawerCtxEvictLocal")}
                          className="hover-menu rounded-lg p-1.5 disabled:opacity-40"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {hasMore && (
            <div className="mt-4 flex flex-col items-center gap-2">
              {items.length > 0 && (
                <div ref={loadMoreSentinelRef} className="h-1 w-full" aria-hidden="true" />
              )}
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchPage(true)}
                className="hover-surface inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--accent)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t("mediaHubLoadMoreBtn")}</span>
              </button>
            </div>
          )}
        </div>

        {/* Inline voice playback bar */}
        {activeVoiceItem && activeVoiceItem.attachment_url && (
          <div
            data-testid="media-hub-voice-player"
            className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-xs"
            style={{
              borderTop: "1px solid var(--border-subtle)",
              background: "var(--bg-surface)",
              color: "var(--text-primary)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2 sm:max-w-[260px]">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Mic className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="truncate font-semibold">
                  {activeVoiceItem.attachment_name ||
                    activeVoiceItem.text ||
                    hubCopy.voiceFallbackTitle}
                </div>
                <div
                  className="truncate text-[10.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {activeVoiceItem.sender_name || activeVoiceItem.sender_id} •{" "}
                  {formatShortDate(activeVoiceItem.ts)}
                </div>
              </div>
            </div>

            <div className="min-w-[200px] flex-1">
              {voiceLoadError ? (
                <div className="text-[11px]" style={{ color: "var(--danger-text)" }}>
                  {hubCopy.voicePlayError}
                </div>
              ) : (
                <RelayAudio
                  key={`${activeVoiceItem.thread_id}::${activeVoiceItem.msg_id}`}
                  controls
                  autoPlay
                  preload="metadata"
                  src={
                    normalizeMediaRequestUrl(activeVoiceItem.attachment_url) ||
                    activeVoiceItem.attachment_url
                  }
                  threadId={activeVoiceItem.thread_id}
                  msgId={activeVoiceItem.msg_id}
                  onFallbackFail={() => setVoiceLoadError(true)}
                  className="h-9 w-full"
                />
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const normalized =
                    normalizeMediaRequestUrl(activeVoiceItem.attachment_url) ||
                    activeVoiceItem.attachment_url ||
                    "";
                  onSaveFile(
                    normalized,
                    activeVoiceItem.attachment_name || `${hubCopy.voiceFallbackTitle}.aac`,
                    {
                      threadId: activeVoiceItem.thread_id,
                      msgId: activeVoiceItem.msg_id,
                    },
                  );
                }}
                title={t("drawerCtxSaveFile")}
                className="hover-menu rounded-lg p-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <Download className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveVoiceItem(null);
                  setVoiceLoadError(false);
                }}
                title={t("close")}
                className="hover-menu rounded-lg p-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-[11.5px]"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-sidebar)",
            color: "var(--text-secondary)",
          }}
        >
          <span>
            {t("mediaHubPageLocalSummary", {
              count: items.length,
              size: formatBytes(pageLocalBytes),
            })}
          </span>
          <span>{hubCopy.footerHint}</span>
        </div>
      </div>

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          data-teza-floating-popup="true"
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[70] w-56 rounded-xl py-1 shadow-2xl"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              const it = contextMenu.item;
              setContextMenu(null);
              onClose();
              onJumpToMessage(it.thread_id, it.msg_id);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
          >
            <CornerUpLeft className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("drawerCtxJumpToMsg")}</span>
          </button>

          {contextMenu.item.category === "link" ? (
            <button
              type="button"
              onClick={() => {
                const it = contextMenu.item;
                setContextMenu(null);
                const url =
                  extractFirstUrl(it.text) ||
                  extractFirstUrl(it.attachment_url || "") ||
                  extractFirstUrl(it.attachment_name || "");
                if (url) onOpenExternalUrl(url);
              }}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{t("drawerCtxOpenLink")}</span>
            </button>
          ) : (
            contextMenu.item.attachment_url && (
              <button
                type="button"
                onClick={() => {
                  const it = contextMenu.item;
                  setContextMenu(null);
                  const normalized =
                    normalizeMediaRequestUrl(it.attachment_url) || it.attachment_url || "";
                  onSaveFile(normalized, it.attachment_name || "attachment", {
                    threadId: it.thread_id,
                    msgId: it.msg_id,
                  });
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t("drawerCtxSaveFile")}</span>
              </button>
            )
          )}

          {contextMenu.item.sha256 && contextMenu.item.local_cached && (
            <button
              type="button"
              onClick={() => {
                const it = contextMenu.item;
                setContextMenu(null);
                void handleTogglePin(it);
              }}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
            >
              {contextMenu.item.is_pinned_media ? (
                <PinOff className="h-3.5 w-3.5" style={{ color: "var(--status-warn-text)" }} />
              ) : (
                <Pin className="h-3.5 w-3.5" />
              )}
              <span>
                {contextMenu.item.is_pinned_media
                  ? t("mediaHubUnpinMediaTitle")
                  : t("mediaHubPinMediaTitle")}
              </span>
            </button>
          )}

          {contextMenu.item.local_cached && (
            <button
              type="button"
              onClick={() => {
                const it = contextMenu.item;
                setContextMenu(null);
                requestEvictItems([it]);
              }}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
              style={{ color: "var(--danger-text)" }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t("drawerCtxEvictLocal")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
