import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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
  Image as ImageIcon,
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
import { useI18n, type TranslationKey } from "../i18n";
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
import { RelayImage } from "./RelayImage";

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
  const { t } = useI18n();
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
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: MediaHubItemDto;
  } | null>(null);

  const reqSeqRef = useRef(0);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setCategory(initialCategory);
      setThreadId(initialThreadId ?? "");
      setSenderId("");
      setQueryInput("");
      setDebouncedQuery("");
      setSelectMode(false);
      setSelectedKeys(new Set());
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
        if (contextMenu) {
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
  }, [open, isLocked, contextMenu, selectMode, onClose]);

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
    void fetchPage(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, threadId, category, senderId, debouncedQuery, localOnly, minSizeBytes]);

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

  const selectedLocalBytes = useMemo(
    () =>
      selectedItems
        .filter((it) => it.local_cached)
        .reduce((acc, it) => acc + (it.size_bytes || 0), 0),
    [selectedItems],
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
    const downloadable = selectedItems
      .filter((it) => it.category !== "link" && it.attachment_url)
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
        onNotify?.(
          res.failed_count > 0
            ? `${res.saved_count} saved, ${res.failed_count} failed`
            : `${res.saved_count} saved`,
        );
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }, [busyAction, onNotify, selectedItems]);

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
                  disabled={busyAction || selectedItems.length === 0}
                  onClick={() => void handleBulkDownload()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-90 disabled:opacity-40"
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("mediaHubBulkDownloadBtn", { count: selectedItems.length })}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction || selectedItems.length === 0}
                  onClick={() => void handleEvictItems(selectedItems)}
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

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading && items.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center gap-2 text-xs opacity-70">
              <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
              <span>{t("mediaHubLoading")}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center gap-2 text-xs opacity-65">
              <HardDrive className="h-8 w-8 opacity-40" />
              <span>{t("mediaHubEmpty")}</span>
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
                      background: "var(--bg-surface)",
                      border: isSelected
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
                          {item.attachment_name || linkUrl || item.text || item.category}
                        </span>
                        {item.local_cached && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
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
                            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-400"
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
                            color: item.is_pinned_media ? "#f59e0b" : "var(--text-secondary)",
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
                          onClick={() => void handleEvictItems([item])}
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
            <div className="mt-4 flex justify-center">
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
          <span className="inline-flex items-center gap-1">
            <ImageIcon className="h-3.5 w-3.5" />
            <span>{t("drawerCtxJumpToMsg")}</span>
          </span>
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
                <PinOff className="h-3.5 w-3.5 text-amber-400" />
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
                void handleEvictItems([it]);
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
