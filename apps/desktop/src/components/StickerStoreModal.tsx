import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  StickerCategoryDto,
  StickerItem,
  StickerPackDetailDto,
  StickerPersonalizedStateDto,
} from "../types";
import { matchesSearchQuery } from "../utils/searchNormalize";
import { resolveStickerAnimMode } from "../utils/stickerAnim";
import { seedStickerDetailCache } from "../utils/stickerCache";
import { AnimatedSticker } from "./AnimatedSticker";
import { RelayImage } from "./RelayImage";

interface Props {
  open: boolean;
  initialCateId?: number | null;
  onClose: () => void;
  onInstalledChanged?: (state: StickerPersonalizedStateDto) => void;
  onSendSticker?: (sticker: StickerItem) => void;
  onShowNotice?: (text: string, tone?: "info" | "success" | "warn" | "error") => void;
  onError?: (err: unknown) => void;
}

export function StickerStoreModal({
  open,
  initialCateId = null,
  onClose,
  onInstalledChanged,
  onSendSticker,
  onShowNotice,
  onError,
}: Props) {
  const { lang, t } = useI18n();
  const [categories, setCategories] = useState<StickerCategoryDto[]>([]);
  const [installedCates, setInstalledCates] = useState<number[]>([]);
  const [personalizedLoaded, setPersonalizedLoaded] = useState(false);
  const [personalizedError, setPersonalizedError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCateId, setSelectedCateId] = useState<number | null>(null);
  const [packDetailsById, setPackDetailsById] = useState<
    Record<number, StickerPackDetailDto>
  >({});
  const [loadingPackId, setLoadingPackId] = useState<number | null>(null);
  const [mutatingCateId, setMutatingCateId] = useState<number | null>(null);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onInstalledChangedRef = useRef(onInstalledChanged);
  onInstalledChangedRef.current = onInstalledChanged;
  const installedCatesRef = useRef(installedCates);
  installedCatesRef.current = installedCates;
  const loadSeqRef = useRef(0);

  const personalizedGuardMessage =
    lang === "vi"
      ? "Không tải được danh sách nhãn dán đã cài. Hãy làm mới trước khi cài đặt hoặc xóa bộ nhãn dán."
      : lang === "ko"
        ? "설치된 스티커 목록을 불러오지 못했습니다. 스티커 팩을 설치하거나 삭제하기 전에 새로고침하세요."
        : "Failed to load your installed sticker packs. Refresh before installing or removing packs.";

  const installedSet = useMemo(() => new Set(installedCates), [installedCates]);

  const loadPackDetail = useCallback(async (cateId: number, force = false) => {
    if (!Number.isSafeInteger(cateId) || cateId <= 0) return;
    setLoadingPackId(cateId);
    try {
      const detail = await bridge.stickerCategoryDetail(cateId);
      seedStickerDetailCache(detail.stickers, { hydrated: true });
      setPackDetailsById((prev) => {
        if (!force && prev[cateId] && prev[cateId].stickers.length === detail.stickers.length) {
          return { ...prev, [cateId]: detail };
        }
        return { ...prev, [cateId]: detail };
      });
    } catch (err) {
      onErrorRef.current?.(err);
    } finally {
      setLoadingPackId((cur) => (cur === cateId ? null : cur));
    }
  }, []);

  const loadStore = useCallback(
    async (forceRefresh = false, preferredCateId?: number | null) => {
      const seq = ++loadSeqRef.current;
      setLoadingList(true);
      setPersonalizedError(null);
      try {
        const [storeRes, personalizedRes] = await Promise.allSettled([
          bridge.stickerStoreList(forceRefresh),
          bridge.stickerPersonalizedList(forceRefresh),
        ]);
        if (seq !== loadSeqRef.current) return;

        let storeCats: StickerCategoryDto[] = [];
        let reportedError = false;
        if (storeRes.status === "fulfilled") {
          storeCats = Array.isArray(storeRes.value) ? storeRes.value : [];
        } else {
          onErrorRef.current?.(storeRes.reason);
          reportedError = true;
        }

        let nextInstalled: number[] | null = null;
        let installedPacks: StickerPackDetailDto[] = [];
        if (personalizedRes.status === "fulfilled") {
          const personalized = personalizedRes.value;
          nextInstalled = Array.isArray(personalized?.sticker_cates)
            ? personalized.sticker_cates
            : [];
          installedPacks = Array.isArray(personalized?.installed_packs)
            ? personalized.installed_packs
            : [];
          setInstalledCates(nextInstalled);
          setPersonalizedLoaded(true);
          setPersonalizedError(null);
        } else {
          const reason = personalizedRes.reason;
          const errText =
            reason instanceof Error
              ? reason.message.trim()
              : String(reason ?? "").trim();
          setPersonalizedLoaded(false);
          setPersonalizedError(errText || personalizedGuardMessage);
          if (!reportedError) {
            onErrorRef.current?.(reason);
          }
        }

        const detailSeeds: Record<number, StickerPackDetailDto> = {};
        for (const pack of installedPacks) {
          detailSeeds[pack.category.id] = pack;
          seedStickerDetailCache(pack.stickers, { hydrated: true });
        }
        if (Object.keys(detailSeeds).length > 0) {
          setPackDetailsById((prev) => ({ ...prev, ...detailSeeds }));
        }

        const effectiveInstalled = nextInstalled ?? installedCatesRef.current;
        const mergedCategories: StickerCategoryDto[] = [];
        const seen = new Set<number>();
        for (const cat of storeCats) {
          if (seen.has(cat.id)) continue;
          seen.add(cat.id);
          mergedCategories.push({
            ...cat,
            is_installed: effectiveInstalled.includes(cat.id) || cat.is_installed,
          });
        }
        for (const pack of installedPacks) {
          if (seen.has(pack.category.id)) continue;
          seen.add(pack.category.id);
          mergedCategories.push({
            ...pack.category,
            is_installed: true,
          });
        }
        setCategories(mergedCategories);

        const targetId =
          preferredCateId && preferredCateId > 0
            ? preferredCateId
            : selectedCateId && mergedCategories.some((c) => c.id === selectedCateId)
              ? selectedCateId
              : mergedCategories[0]?.id ?? null;

        if (targetId) {
          setSelectedCateId(targetId);
          if (forceRefresh || !detailSeeds[targetId]) {
            void loadPackDetail(targetId, forceRefresh);
          }
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setLoadingList(false);
        }
      }
    },
    [loadPackDetail, personalizedGuardMessage, selectedCateId],
  );

  useEffect(() => {
    if (!open) return;
    setSearchQuery("");
    setPersonalizedLoaded(false);
    setPersonalizedError(null);
    if (initialCateId && initialCateId > 0) {
      setSelectedCateId(initialCateId);
    }
    void loadStore(false, initialCateId);
  }, [open, initialCateId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return categories;
    return categories.filter((c) => matchesSearchQuery(`${c.name} ${c.desc} ${c.id}`, q));
  }, [categories, searchQuery]);

  const activePackDetail =
    selectedCateId !== null ? packDetailsById[selectedCateId] ?? null : null;
  const activeCategory = useMemo(() => {
    if (selectedCateId === null) return null;
    return (
      categories.find((c) => c.id === selectedCateId) ??
      activePackDetail?.category ??
      null
    );
  }, [categories, selectedCateId, activePackDetail]);

  const isSelectedInstalled = Boolean(
    selectedCateId !== null && installedSet.has(selectedCateId),
  );

  const handleToggleInstall = async (cateId: number, packName: string) => {
    if (mutatingCateId !== null || loadingList) return;
    if (!personalizedLoaded) {
      const msg = personalizedError || personalizedGuardMessage;
      setPersonalizedError(msg);
      onErrorRef.current?.(new Error(msg));
      return;
    }
    const currentlyInstalled = installedSet.has(cateId);
    const nextCates = currentlyInstalled
      ? installedCates.filter((id) => id !== cateId)
      : [cateId, ...installedCates.filter((id) => id !== cateId)];
    setMutatingCateId(cateId);
    try {
      const updated = await bridge.stickerPersonalizedUpdate(nextCates);
      const updatedIds = Array.isArray(updated.sticker_cates)
        ? updated.sticker_cates
        : nextCates;
      setInstalledCates(updatedIds);
      setCategories((prev) =>
        prev.map((c) => ({
          ...c,
          is_installed: updatedIds.includes(c.id),
        })),
      );
      for (const pack of updated.installed_packs ?? []) {
        seedStickerDetailCache(pack.stickers, { hydrated: true });
        setPackDetailsById((prev) => ({ ...prev, [pack.category.id]: pack }));
      }
      onInstalledChangedRef.current?.(updated);
      window.dispatchEvent(new CustomEvent("teza:stickers-updated"));
      onShowNotice?.(
        currentlyInstalled
          ? t("stickerStoreRemovedToast", { name: packName })
          : t("stickerStoreInstalledToast", { name: packName }),
        "success",
      );
    } catch (err) {
      onErrorRef.current?.(err);
    } finally {
      setMutatingCateId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      data-testid="sticker-store-modal"
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("stickerStoreTitle")}
        onClick={(e) => e.stopPropagation()}
        className="flex h-[min(640px,86vh)] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-4 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <span
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Sparkles className="h-4 w-4" />
            </span>
            <h2 className="text-[15px] font-semibold">{t("stickerStoreTitle")}</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loadingList}
              onClick={() => void loadStore(true, selectedCateId)}
              title={t("stickerStoreRefreshBtn")}
              aria-label={t("stickerStoreRefreshBtn")}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">{t("stickerStoreRefreshBtn")}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("close")}
              title={t("close")}
              className="hover-menu rounded-lg p-1.5 transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {!personalizedLoaded && personalizedError && !loadingList && (
          <div
            role="alert"
            data-testid="sticker-store-personalized-error"
            className="flex items-center justify-between gap-2 px-4 py-2 text-xs"
            style={{
              background: "var(--danger-bg)",
              color: "var(--danger-text)",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate" title={personalizedError}>
                {personalizedGuardMessage}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadStore(true, selectedCateId)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-85"
              style={{
                background: "var(--bg-panel-solid)",
                color: "var(--text-primary)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t("stickerStoreRefreshBtn")}</span>
            </button>
          </div>
        )}

        {/* Body: 2-pane split */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Left: Pack search + list */}
          <div
            className="flex h-48 shrink-0 flex-col border-b sm:h-auto sm:w-[270px] sm:border-b-0 sm:border-r"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="p-2.5">
              <div
                className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5"
                style={{
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                <input
                  type="text"
                  data-testid="sticker-store-search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("stickerStoreSearchPlaceholder")}
                  className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                  style={{ color: "var(--text-primary)" }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label={t("clearStickerSearchLabel")}
                    className="rounded p-0.5 transition hover:opacity-80"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {loadingList && categories.length === 0 ? (
                <div
                  className="flex h-full items-center justify-center gap-2 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t("stickerStoreLoading")}</span>
                </div>
              ) : filteredCategories.length === 0 ? (
                <div
                  className="flex h-full items-center justify-center px-3 text-center text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("stickerStoreEmpty")}
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredCategories.map((cat) => {
                    const active = selectedCateId === cat.id;
                    const installed = installedSet.has(cat.id);
                    const iconSrc = cat.icon_url || cat.icon_preview;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          setSelectedCateId(cat.id);
                          if (!packDetailsById[cat.id]) {
                            void loadPackDetail(cat.id);
                          }
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition"
                        style={{
                          background: active ? "var(--accent-soft)" : "transparent",
                          border: active
                            ? "1px solid var(--accent)"
                            : "1px solid transparent",
                        }}
                      >
                        <div
                          className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg"
                          style={{ background: "var(--bg-surface)" }}
                        >
                          {iconSrc ? (
                            <RelayImage
                              src={iconSrc}
                              alt={cat.name}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              className="h-9 w-9 object-contain"
                            />
                          ) : (
                            <Sparkles
                              className="h-4 w-4 opacity-70"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-semibold">
                              {cat.name || `#${cat.id}`}
                            </span>
                            {installed && (
                              <span
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }}
                              >
                                <Check className="h-2.5 w-2.5" />
                                {t("stickerStoreInstalledBadge")}
                              </span>
                            )}
                          </div>
                          <div
                            className="mt-0.5 truncate text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {cat.total_stickers > 0
                              ? t("stickerStorePackCount", { count: cat.total_stickers })
                              : cat.desc || `#${cat.id}`}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right: Pack details & animated stickers preview */}
          <div className="flex min-h-0 flex-1 flex-col">
            {selectedCateId === null ? (
              <div
                className="flex flex-1 items-center justify-center px-4 text-center text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("stickerStoreSelectPackHint")}
              </div>
            ) : (
              <>
                <div
                  className="flex items-center justify-between gap-3 px-4 py-3"
                  style={{
                    background: "var(--bg-surface)",
                    borderBottom: "1px solid var(--border-subtle)",
                  }}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {(activeCategory?.icon_url || activeCategory?.icon_preview) && (
                      <RelayImage
                        src={activeCategory.icon_url || activeCategory.icon_preview}
                        alt={activeCategory.name}
                        referrerPolicy="no-referrer"
                        className="h-11 w-11 shrink-0 rounded-xl object-contain"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-[14.5px] font-semibold">
                        {activeCategory?.name || `Sticker Pack #${selectedCateId}`}
                      </div>
                      {activeCategory?.desc && (
                        <div
                          className="mt-0.5 line-clamp-2 text-xs"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {activeCategory.desc}
                        </div>
                      )}
                      {activePackDetail && (
                        <div
                          className="mt-0.5 text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {t("stickerStorePackCount", {
                            count:
                              activePackDetail.stickers.length ||
                              activeCategory?.total_stickers ||
                              0,
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid="sticker-store-toggle-install-btn"
                    disabled={
                      mutatingCateId === selectedCateId || loadingList || !personalizedLoaded
                    }
                    title={
                      !personalizedLoaded
                        ? personalizedError || personalizedGuardMessage
                        : undefined
                    }
                    onClick={() =>
                      void handleToggleInstall(
                        selectedCateId,
                        activeCategory?.name || `#${selectedCateId}`,
                      )
                    }
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:opacity-55 ${
                      isSelectedInstalled ? "hover-surface" : "tf-btn"
                    }`}
                    style={
                      isSelectedInstalled
                        ? {
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                            border: "1px solid var(--border-subtle)",
                          }
                        : undefined
                    }
                  >
                    {mutatingCateId === selectedCateId ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>
                          {isSelectedInstalled
                            ? t("stickerStoreRemovingBtn")
                            : t("stickerStoreInstallingBtn")}
                        </span>
                      </>
                    ) : isSelectedInstalled ? (
                      <>
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{t("stickerStoreRemoveBtn")}</span>
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        <span>{t("stickerStoreInstallBtn")}</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  {loadingPackId === selectedCateId && !activePackDetail ? (
                    <div
                      className="flex h-full items-center justify-center gap-2 text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t("stickerStoreLoadingPack")}</span>
                    </div>
                  ) : !activePackDetail || activePackDetail.stickers.length === 0 ? (
                    <div
                      className="flex h-full items-center justify-center text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("noStickersAvailable")}
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
                      {activePackDetail.stickers.map((s) => {
                        const animMode = resolveStickerAnimMode(s);
                        return (
                          <button
                            key={`${s.cate_id}-${s.id}`}
                            type="button"
                            onClick={() => {
                              if (onSendSticker) {
                                onSendSticker(s);
                                onClose();
                              }
                            }}
                            title={
                              onSendSticker
                                ? t("stickerSuggestSendTitle")
                                : `Sticker #${s.id}`
                            }
                            className="hover-surface relative flex flex-col items-center justify-center rounded-xl p-2 transition hover:scale-105"
                            style={{ border: "1px solid var(--border-subtle)" }}
                          >
                            <AnimatedSticker
                              sticker={s}
                              size={76}
                              autoPlay={false}
                              maxLoops={3}
                              alt={`Sticker ${s.id}`}
                            />
                            {animMode !== "static" && (
                              <span
                                className="pointer-events-none absolute right-1.5 top-1.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none"
                                style={{
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }}
                              >
                                {t("stickerAnimatedBadge")}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
