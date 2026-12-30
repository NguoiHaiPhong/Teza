import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  FolderOpen,
  Laugh,
  Loader2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  GifItem,
  KlipyMediaItem,
  KlipyStatusDto,
  MediaLibraryStatsDto,
  SavedMediaItemDto,
} from "../types";
import { getCachedMediaProtocolToken, getMediaProtocolToken } from "../utils/mediaCache";
import {
  KLIPY_MAX_PAGES,
  KLIPY_PAGE_SIZE,
  LIBRARY_MAX_LIMIT,
  LIBRARY_PAGE_STEP,
  klipyItemUniqueKey,
  mergeKlipyPageItems,
  nextLibraryLimit,
  shouldTriggerScrollLoadMore,
} from "../utils/klipyPagination";

export interface GifMemePickerProps {
  threadId?: string;
  onSendGif?: (gif: GifItem) => Promise<unknown>;
  onSendLibraryItem?: (item: SavedMediaItemDto) => Promise<unknown>;
  onUploadLocalGif?: () => void;
  onOpenMemeStudio?: () => void;
  onOpenSettings?: () => void;
  onClosePicker: () => void;
  onError: (err: unknown) => void;
}

type LibrarySubTab = "all" | "gif" | "meme" | "pinned";
type KlipySubTab = "gif" | "meme" | "sticker" | "clip";

const KLIPY_QUICK_TAGS = ["Haha", "Love", "OK", "Hi", "Thanks", "Cute", "Cry"];

function formatCompactBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function GifMemePicker({
  threadId,
  onSendGif,
  onSendLibraryItem,
  onUploadLocalGif,
  onOpenMemeStudio,
  onOpenSettings,
  onClosePicker,
  onError,
}: GifMemePickerProps) {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];

  const [section, setSection] = useState<"library" | "klipy">("klipy");
  const [libTab, setLibTab] = useState<LibrarySubTab>("all");
  const [libQuery, setLibQuery] = useState("");
  const [libLimit, setLibLimit] = useState(LIBRARY_PAGE_STEP);
  const [libItems, setLibItems] = useState<SavedMediaItemDto[]>([]);
  const [libStats, setLibStats] = useState<MediaLibraryStatsDto | null>(null);
  const [libLoading, setLibLoading] = useState(false);

  const [klipyTab, setKlipyTab] = useState<KlipySubTab>("gif");
  const [klipyQuery, setKlipyQuery] = useState("");
  const [klipyItems, setKlipyItems] = useState<KlipyMediaItem[]>([]);
  const [klipyPage, setKlipyPage] = useState(1);
  const [klipyHasNext, setKlipyHasNext] = useState(false);
  const [klipyLoading, setKlipyLoading] = useState(false);
  const [klipyLoadingMore, setKlipyLoadingMore] = useState(false);
  const [klipyError, setKlipyError] = useState<string | null>(null);
  const [klipyLoadMoreError, setKlipyLoadMoreError] = useState<string | null>(null);
  const [klipyStatus, setKlipyStatus] = useState<KlipyStatusDto | null>(null);
  const [klipyLogoFailed, setKlipyLogoFailed] = useState(false);
  const [klipyNonce, setKlipyNonce] = useState(0);
  const [sendingKey, setSendingKey] = useState<string | null>(null);

  const klipyGridRef = useRef<HTMLDivElement | null>(null);
  const klipyItemsRef = useRef<KlipyMediaItem[]>([]);
  klipyItemsRef.current = klipyItems;
  const klipyReqSeqRef = useRef(0);
  const klipyLoadingMoreRef = useRef(false);

  const [libError, setLibError] = useState<string | null>(null);
  const [mediaToken, setMediaToken] = useState<string>(() => getCachedMediaProtocolToken() ?? "");

  useEffect(() => {
    setLibLimit(LIBRARY_PAGE_STEP);
  }, [libTab, libQuery]);

  const loadLibrary = useCallback(async () => {
    setLibLoading(true);
    setLibError(null);
    try {
      const [itemsRes, statsRes, tokenRes] = await Promise.allSettled([
        bridge.mediaLibraryList({
          kind: libTab === "gif" ? "gif" : libTab === "meme" ? "meme" : "all",
          pinnedOnly: libTab === "pinned",
          query: libQuery,
          limit: libLimit,
        }),
        bridge.mediaLibraryStats(),
        getMediaProtocolToken(),
      ]);
      if (tokenRes.status === "fulfilled" && tokenRes.value) {
        setMediaToken(tokenRes.value);
      }
      if (itemsRes.status === "fulfilled") {
        setLibItems(itemsRes.value);
      } else {
        setLibItems([]);
        setLibError(String(itemsRes.reason));
      }
      if (statsRes.status === "fulfilled") {
        setLibStats(statsRes.value);
      }
    } finally {
      setLibLoading(false);
    }
  }, [libTab, libQuery, libLimit]);

  useEffect(() => {
    if (section !== "library") return;
    void loadLibrary();
  }, [section, loadLibrary]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void bridge.onMediaLibraryUpdated(() => {
      if (section === "library") void loadLibrary();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [section, loadLibrary]);

  useEffect(() => {
    let cancelled = false;
    void bridge.klipyGetStatus().then((s) => {
      if (!cancelled) setKlipyStatus(s);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [klipyNonce]);

  const klipyLocale = lang === "ko" ? "kr" : lang === "en" ? "us" : "vn";

  useEffect(() => {
    if (section !== "klipy") return;
    let cancelled = false;
    const seq = ++klipyReqSeqRef.current;
    klipyLoadingMoreRef.current = false;
    setKlipyLoadingMore(false);
    setKlipyLoadMoreError(null);
    const delay = klipyQuery.trim() ? 320 : 0;
    const timer = window.setTimeout(() => {
      setKlipyLoading(true);
      setKlipyError(null);
      void bridge
        .klipyBrowsePage({
          kind: klipyTab,
          query: klipyQuery.trim(),
          locale: klipyLocale,
          page: 1,
          perPage: KLIPY_PAGE_SIZE,
        })
        .then((res) => {
          if (cancelled || klipyReqSeqRef.current !== seq) return;
          const merged = mergeKlipyPageItems([], res.items);
          klipyItemsRef.current = merged.items;
          setKlipyItems(merged.items);
          setKlipyPage(res.page);
          setKlipyHasNext(res.has_next && res.page < KLIPY_MAX_PAGES && merged.items.length > 0);
          setKlipyLoading(false);
          if (klipyGridRef.current) klipyGridRef.current.scrollTop = 0;
        })
        .catch((err) => {
          if (cancelled || klipyReqSeqRef.current !== seq) return;
          klipyItemsRef.current = [];
          setKlipyItems([]);
          setKlipyPage(1);
          setKlipyHasNext(false);
          setKlipyError(err instanceof Error ? err.message : String(err));
          setKlipyLoading(false);
        });
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [section, klipyTab, klipyQuery, klipyLocale, klipyNonce]);

  const loadMoreKlipy = useCallback(() => {
    if (
      section !== "klipy" ||
      klipyLoading ||
      klipyLoadingMoreRef.current ||
      !klipyHasNext ||
      klipyPage >= KLIPY_MAX_PAGES
    ) {
      return;
    }
    const seq = klipyReqSeqRef.current;
    const nextPage = klipyPage + 1;
    klipyLoadingMoreRef.current = true;
    setKlipyLoadingMore(true);
    setKlipyLoadMoreError(null);
    void bridge
      .klipyBrowsePage({
        kind: klipyTab,
        query: klipyQuery.trim(),
        locale: klipyLocale,
        page: nextPage,
        perPage: KLIPY_PAGE_SIZE,
      })
      .then((res) => {
        if (klipyReqSeqRef.current !== seq) return;
        const merged = mergeKlipyPageItems(klipyItemsRef.current, res.items);
        klipyItemsRef.current = merged.items;
        setKlipyItems(merged.items);
        setKlipyPage(res.page);
        setKlipyHasNext(res.has_next && res.page < KLIPY_MAX_PAGES && merged.addedCount > 0);
      })
      .catch((err) => {
        if (klipyReqSeqRef.current !== seq) return;
        setKlipyLoadMoreError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (klipyReqSeqRef.current === seq) {
          klipyLoadingMoreRef.current = false;
          setKlipyLoadingMore(false);
        }
      });
  }, [section, klipyLoading, klipyHasNext, klipyPage, klipyTab, klipyQuery, klipyLocale]);

  const handleSendKlipyItem = async (item: KlipyMediaItem) => {
    if (sendingKey) return;
    setSendingKey(item.id);
    try {
      if ((item.kind === "gif" || item.kind === "clip") && onSendGif) {
        onClosePicker();
        await onSendGif({
          id: item.id,
          url: item.url,
          preview_url: item.preview_url || item.url,
          title: item.title || item.slug,
          width: item.width,
          height: item.height,
          category: "KLIPY",
          source: "klipy",
        });
      } else {
        const saved = await bridge.mediaLibrarySaveFromUrl({
          url: item.url,
          kind: item.kind === "meme" ? "meme" : item.kind === "sticker" ? "sticker" : "gif",
          title: item.title || item.slug,
          tags: [klipyQuery.trim(), ...(item.tags ?? [])].filter(Boolean).join(", "),
          source: "klipy",
          pinned: false,
          width: item.width,
          height: item.height,
        });
        onClosePicker();
        if (onSendLibraryItem) {
          await onSendLibraryItem(saved);
        } else if (threadId) {
          await bridge.mediaLibrarySendItem(threadId, saved.id, "");
        }
      }
    } catch (err) {
      onError(err);
    } finally {
      setSendingKey(null);
    }
  };

  const handleSendSavedItem = async (item: SavedMediaItemDto) => {
    if (sendingKey) return;
    setSendingKey(item.id);
    try {
      onClosePicker();
      if (onSendLibraryItem) {
        await onSendLibraryItem(item);
      } else if (threadId) {
        await bridge.mediaLibrarySendItem(threadId, item.id, "");
      }
    } catch (err) {
      onError(err);
    } finally {
      setSendingKey(null);
    }
  };

  const isNotConfigured = klipyError === "KLIPY_NOT_CONFIGURED";
  const isRelayBlocked = klipyError === "KLIPY_RELAY_BLOCKED";

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-1.5">
        <div
          className="inline-flex rounded-xl p-0.5 text-[11.5px] font-semibold"
          style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            data-testid="gif-section-klipy"
            data-tour="gif-section-klipy"
            onClick={() => setSection("klipy")}
            className="rounded-lg px-2.5 py-1 transition"
            style={{
              background: section === "klipy" ? "var(--accent-soft)" : "transparent",
              color: section === "klipy" ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            KLIPY
          </button>
          <button
            type="button"
            data-testid="gif-section-library"
            data-tour="gif-section-library"
            onClick={() => setSection("library")}
            className="rounded-lg px-2.5 py-1 transition"
            style={{
              background: section === "library" ? "var(--accent-soft)" : "transparent",
              color: section === "library" ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            {tr("Kho của tôi", "My library", "내 보관함")}
          </button>
        </div>

        <div className="flex items-center gap-1">
          {onOpenMemeStudio && (
            <button
              type="button"
              data-testid="gif-picker-open-meme-studio"
              data-tour="gif-open-meme-studio"
              onClick={() => {
                onClosePicker();
                onOpenMemeStudio();
              }}
              className="hover-surface inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
              title={tr("Mở Meme Studio", "Open Meme Studio", "밈 스튜디오 열기")}
            >
              <Laugh className="h-3.5 w-3.5" />
              <span>{tr("Tạo Meme", "Meme", "밈")}</span>
            </button>
          )}
          {onUploadLocalGif && (
            <button
              type="button"
              data-testid="composer-upload-gif-btn"
              onClick={onUploadLocalGif}
              className="hover-surface inline-flex items-center justify-center rounded-lg p-1.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
              title={tr("Tải tệp GIF từ máy", "Upload local GIF", "로컬 GIF 업로드")}
            >
              <Upload className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {section === "klipy" ? (
        <>
          <div className="flex items-center gap-1.5">
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl px-2.5 py-1.5"
              style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <input
                type="text"
                data-testid="composer-gif-search"
                value={klipyQuery}
                onChange={(e) => setKlipyQuery(e.target.value)}
                placeholder="Search KLIPY"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              {klipyQuery && (
                <button
                  type="button"
                  onClick={() => setKlipyQuery("")}
                  aria-label="Clear"
                  className="rounded p-0.5 hover:opacity-80"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: "gif", label: "GIF" },
                { id: "meme", label: "Meme" },
                { id: "sticker", label: "Sticker" },
                { id: "clip", label: "Clip" },
              ] as const
            ).map((tab) => {
              const active = klipyTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`klipy-tab-${tab.id}`}
                  onClick={() => setKlipyTab(tab.id)}
                  className="shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition"
                  style={{
                    background: active ? "var(--accent-soft)" : "transparent",
                    color: active ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-1">
            {KLIPY_QUICK_TAGS.map((tag) => {
              const active = klipyQuery.trim().toLowerCase() === tag.toLowerCase();
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setKlipyQuery(active ? "" : tag)}
                  className="rounded-full px-2 py-0.5 text-[10.5px] font-medium transition"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--bg-hover)",
                    color: active ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  {tag}
                </button>
              );
            })}
          </div>

          {klipyLoading ? (
            <div className="flex h-44 items-center justify-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{tr("Đang tải từ KLIPY...", "Loading from KLIPY...", "KLIPY에서 불러오는 중...")}</span>
            </div>
          ) : isNotConfigured ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 px-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              <p>
                {tr(
                  "Chưa cấu hình khóa KLIPY API. Dán khóa trong Cài đặt để tra cứu GIF/Meme/Sticker/Clip — hoặc dùng ngay Kho của tôi ngoại tuyến.",
                  "KLIPY API key isn't configured yet. Paste your key in Settings, or use My library offline.",
                  "KLIPY API 키가 설정되지 않았습니다. 설정에서 키를 입력하거나 오프라인 내 보관함을 사용하세요.",
                )}
              </p>
              <div className="flex gap-1.5">
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClosePicker();
                      onOpenSettings();
                    }}
                    className="tf-btn inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {tr("Mở Cài đặt", "Open Settings", "설정 열기")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSection("library")}
                  className="hover-surface rounded-xl px-3 py-1.5 text-xs font-medium"
                  style={{ border: "1px solid var(--border-subtle)" }}
                >
                  {tr("Kho của tôi", "My library", "내 보관함")}
                </button>
              </div>
            </div>
          ) : isRelayBlocked ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 px-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              <p>
                {tr(
                  "Đang bật chế độ Relay nên tạm tắt gọi KLIPY trực tiếp. Hãy dùng Kho của tôi ngoại tuyến.",
                  "Relay mode is active — direct KLIPY browsing is paused. Use My library offline.",
                  "릴레이 모드가 켜져 있어 KLIPY 직접 조회가 일시 중지되었습니다.",
                )}
              </p>
              <button
                type="button"
                onClick={() => setSection("library")}
                className="tf-btn rounded-xl px-3 py-1.5 text-xs font-semibold"
              >
                {tr("Mở Kho của tôi", "Open My library", "내 보관함 열기")}
              </button>
            </div>
          ) : klipyError ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 px-4 text-center text-xs" style={{ color: "var(--danger-text)" }}>
              <p>{klipyError}</p>
              <button
                type="button"
                onClick={() => setKlipyNonce((n) => n + 1)}
                className="hover-surface inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium"
                style={{ color: "var(--text-primary)", border: "1px solid var(--border-subtle)" }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {tr("Thử lại", "Retry", "다시 시도")}
              </button>
            </div>
          ) : klipyItems.length === 0 ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 px-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              <span>{tr("Không tìm thấy kết quả phù hợp", "No matching results found", "일치하는 결과가 없습니다")}</span>
            </div>
          ) : (
            <div
              ref={klipyGridRef}
              data-testid="composer-gif-grid"
              onScroll={(e) => {
                if (klipyLoadMoreError) return;
                const el = e.currentTarget;
                if (
                  shouldTriggerScrollLoadMore({
                    scrollTop: el.scrollTop,
                    clientHeight: el.clientHeight,
                    scrollHeight: el.scrollHeight,
                  })
                ) {
                  loadMoreKlipy();
                }
              }}
              className="grid max-h-52 grid-cols-2 gap-1.5 overflow-y-auto pr-1"
            >
              {klipyItems.map((item) => {
                const previewUrl = item.preview_url || item.url;
                const isSending = sendingKey === item.id;
                return (
                  <button
                    key={klipyItemUniqueKey(item)}
                    type="button"
                    title={item.title || item.slug}
                    disabled={Boolean(sendingKey)}
                    onClick={() => void handleSendKlipyItem(item)}
                    className="group/gif relative h-24 overflow-hidden rounded-xl transition hover:scale-[1.02] disabled:opacity-60"
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <img
                      src={previewUrl}
                      alt={item.title || item.kind}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                    {isSending && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/45">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                      </div>
                    )}
                    <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-black/65 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
                      {item.kind}
                    </span>
                  </button>
                );
              })}

              {klipyLoadingMore ? (
                <div
                  className="col-span-2 flex items-center justify-center gap-1.5 py-2 text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{tr("Đang tải thêm...", "Loading more...", "더 불러오는 중...")}</span>
                </div>
              ) : klipyLoadMoreError ? (
                <div className="col-span-2 flex flex-col items-center gap-1 py-1.5 text-center text-[11px]">
                  <span style={{ color: "var(--danger-text)" }}>{klipyLoadMoreError}</span>
                  <button
                    type="button"
                    onClick={loadMoreKlipy}
                    className="hover-surface inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
                    style={{
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{tr("Thử tải thêm", "Retry loading more", "다시 불러오기")}</span>
                  </button>
                </div>
              ) : klipyHasNext ? (
                <button
                  type="button"
                  data-testid="klipy-load-more-btn"
                  onClick={loadMoreKlipy}
                  className="hover-surface col-span-2 inline-flex items-center justify-center gap-1 rounded-xl py-1.5 text-[11.5px] font-semibold transition"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--accent)",
                  }}
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                  <span>{tr("Tải thêm", "Load more", "더 보기")}</span>
                </button>
              ) : klipyItems.length > KLIPY_PAGE_SIZE ? (
                <div
                  className="col-span-2 py-1 text-center text-[10.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {tr(
                    `Đã hiển thị hết ${klipyItems.length} kết quả`,
                    `Showing all ${klipyItems.length} results`,
                    `총 ${klipyItems.length}개 결과를 모두 표시했습니다`,
                  )}
                </div>
              ) : null}
            </div>
          )}

          <div
            className="flex items-center justify-between border-t pt-1.5 text-[10.5px]"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              {!klipyLogoFailed ? (
                <img
                  src="/klipy-logo.png"
                  alt="KLIPY"
                  onError={() => setKlipyLogoFailed(true)}
                  className="h-3.5 w-auto object-contain"
                />
              ) : (
                <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[9px] font-extrabold tracking-wider text-[var(--text-on-accent-strong,white)]">
                  KLIPY
                </span>
              )}
              <span>Powered by KLIPY</span>
            </span>
            {klipyStatus?.source === "custom" && (
              <span className="opacity-70">{tr("Khóa tùy chỉnh", "Custom key", "사용자 키")}</span>
            )}
          </div>
        </>
      ) : (
        <>
          <div
            className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5"
            style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
          >
            <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
            <input
              type="text"
              data-testid="media-library-search"
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
              placeholder={tr("Tìm trong kho cục bộ...", "Search local library...", "로컬 보관함 검색...")}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              style={{ color: "var(--text-primary)" }}
            />
            {libQuery && (
              <button
                type="button"
                onClick={() => setLibQuery("")}
                className="rounded p-0.5 hover:opacity-80"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "all", label: tr("Tất cả", "All", "전체") },
                  { id: "gif", label: "GIF" },
                  { id: "meme", label: "Meme" },
                  { id: "pinned", label: tr("Đã ghim", "Pinned", "고정") },
                ] as const
              ).map((tab) => {
                const active = libTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setLibTab(tab.id)}
                    className="rounded-lg px-2 py-1 text-[11px] font-semibold transition"
                    style={{
                      background: active ? "var(--accent-soft)" : "transparent",
                      color: active ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => void bridge.mediaLibraryOpenFolder()}
              title={tr("Mở thư mục kho", "Open library folder", "보관함 폴더 열기")}
              className="hover-surface rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          </div>

          {libLoading ? (
            <div className="flex h-44 items-center justify-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : libError ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 px-4 text-center text-xs" style={{ color: "var(--danger-text)" }}>
              <span className="break-words">{libError}</span>
              <button
                type="button"
                onClick={() => void loadLibrary()}
                className="hover-surface inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
                style={{ border: "1px solid var(--border-subtle)", color: "var(--text-primary)" }}
              >
                <RefreshCw className="h-3 w-3" />
                {tr("Thử lại", "Retry", "재시도")}
              </button>
            </div>
          ) : libItems.length === 0 ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 px-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              <span>
                {tr(
                  "Kho cục bộ chưa có mục nào. GIF nhận/gửi trong chat & mục từ KLIPY sẽ tự động lưu tại đây!",
                  "Your local library is empty. Chat GIFs & sent KLIPY items auto-save here!",
                  "로컬 보관함이 비어 있습니다. 채팅 GIF와 KLIPY 항목이 자동으로 저장됩니다!",
                )}
              </span>
            </div>
          ) : (
            <div
              onScroll={(e) => {
                if (
                  libLoading ||
                  libLimit >= LIBRARY_MAX_LIMIT ||
                  libItems.length < libLimit ||
                  (libStats && libStats.total_count <= libItems.length)
                ) {
                  return;
                }
                const el = e.currentTarget;
                if (
                  shouldTriggerScrollLoadMore({
                    scrollTop: el.scrollTop,
                    clientHeight: el.clientHeight,
                    scrollHeight: el.scrollHeight,
                  })
                ) {
                  setLibLimit((prev) => nextLibraryLimit(prev));
                }
              }}
              className="grid max-h-52 grid-cols-2 gap-1.5 overflow-y-auto pr-1"
            >
              {libItems.map((item) => {
                const url = mediaToken ? bridge.buildMediaLibraryUrl(item.id, mediaToken) : "";
                return (
                  <div
                    key={item.id}
                    className="group relative h-24 overflow-hidden rounded-xl"
                    style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
                  >
                    <button
                      type="button"
                      title={item.title || item.kind}
                      onClick={() => void handleSendSavedItem(item)}
                      className="flex h-full w-full items-center justify-center"
                    >
                      {url ? (
                        <img
                          src={url}
                          alt={item.title || item.kind}
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--text-secondary)" }} />
                      )}
                    </button>
                    <div className="pointer-events-none absolute right-1 top-1 flex gap-1 opacity-0 transition group-hover:pointer-events-auto group-hover:opacity-100">
                      <button
                        type="button"
                        title={item.pinned ? tr("Bỏ ghim", "Unpin", "고정 해제") : tr("Ghim giữ mãi", "Pin forever", "영구 고정")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void bridge.mediaLibraryTogglePin(item.id, !item.pinned).then(() => void loadLibrary());
                        }}
                        className="rounded-md bg-black/70 p-1 text-white hover:bg-black/90"
                      >
                        {item.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                      </button>
                      <button
                        type="button"
                        title={tr("Xóa khỏi kho", "Remove", "삭제")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void bridge.mediaLibraryDelete(item.id).then(() => void loadLibrary());
                        }}
                        className="rounded-md bg-black/70 p-1 text-rose-300 hover:bg-black/90"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    {item.pinned && (
                      <Pin className="pointer-events-none absolute left-1 top-1 h-3 w-3 text-amber-300 drop-shadow" />
                    )}
                    <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-black/65 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                      {item.ext}
                    </span>
                  </div>
                );
              })}
              {libItems.length >= libLimit &&
                libLimit < LIBRARY_MAX_LIMIT &&
                (!libStats || libStats.total_count > libItems.length) && (
                  <button
                    type="button"
                    onClick={() => setLibLimit((prev) => nextLibraryLimit(prev))}
                    className="hover-surface col-span-2 inline-flex items-center justify-center gap-1 rounded-xl py-1.5 text-[11.5px] font-semibold transition"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span>{tr("Tải thêm từ kho", "Load more from library", "보관함에서 더 보기")}</span>
                  </button>
                )}
            </div>
          )}

          {libStats && (
            <div className="flex items-center justify-between border-t pt-1.5 text-[10.5px]" style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}>
              <span>
                {libStats.total_count} {tr("mục ngoại tuyến", "offline items", "오프라인 항목")} · {formatCompactBytes(libStats.total_bytes)}
              </span>
              <span>{tr("Tự động lưu · Chống trùng", "Auto-save · Dedup", "자동 저장")}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
