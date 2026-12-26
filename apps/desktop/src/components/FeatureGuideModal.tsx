import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Compass,
  Crosshair,
  ExternalLink,
  Image,
  Keyboard,
  LayoutDashboard,
  PenLine,
  Play,
  Search,
  ShieldCheck,
  Smile,
  Sparkles,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  FEATURE_GUIDE_CATEGORIES,
  FEATURE_GUIDE_ITEMS,
  filterFeatureGuideItems,
  TOUR_SCENES,
  type FeatureGuideActionId,
  type FeatureGuideCategoryId,
  type FeatureGuideItem,
  type TourSceneId,
} from "../utils/guidedTour";
import { isImeComposingEvent } from "../utils/searchNormalize";

export interface FeatureGuideModalProps {
  open: boolean;
  completedScenes: readonly TourSceneId[];
  onClose: () => void;
  onStartTourScene: (sceneId: TourSceneId) => void;
  onSpotlightAnchor: (item: FeatureGuideItem) => void;
  onRunAction: (actionId: FeatureGuideActionId) => void;
}

function SceneIcon({ sceneId }: { sceneId: TourSceneId }) {
  switch (sceneId) {
    case "workspace":
      return <LayoutDashboard className="h-4 w-4" />;
    case "composer-bar":
      return <PenLine className="h-4 w-4" />;
    case "plus-menu":
      return <Sparkles className="h-4 w-4" />;
    case "gif-klipy":
      return <Smile className="h-4 w-4" />;
    case "msg-context":
      return <Image className="h-4 w-4" />;
    case "nav-drawer":
      return <ShieldCheck className="h-4 w-4" />;
  }
}

export function FeatureGuideModal({
  open,
  completedScenes,
  onClose,
  onStartTourScene,
  onSpotlightAnchor,
  onRunAction,
}: FeatureGuideModalProps) {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];
  const [category, setCategory] = useState<FeatureGuideCategoryId>("messaging-ai");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filteredItems = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed) {
      return filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, trimmed, lang);
    }
    return FEATURE_GUIDE_ITEMS.filter((it) => it.category === category);
  }, [query, category, lang]);

  const completedCount = TOUR_SCENES.filter((s) => completedScenes.includes(s.id)).length;
  const totalSpots = TOUR_SCENES.reduce((acc, s) => acc + s.spots.length, 0);

  if (!open) return null;

  return (
    <div
      data-testid="feature-guide-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        data-testid="feature-guide-modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Khám phá & Hướng dẫn nhanh", "Feature Guide", "기능 가이드")}
        className="teza-anim-pop flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-5 py-4"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Compass className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[16px] font-bold">
                  {tr("Khám phá & Hướng dẫn nhanh", "Feature Guide & Discovery", "기능 가이드 및 탐색")}
                </h2>
                <kbd
                  className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  F1
                </kbd>
              </div>
              <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                {tr(
                  "Chọn từng mảng hướng dẫn tương tác, chỉ vị trí hoặc mở thử tính năng ngay.",
                  "Pick an interactive tour track, highlight where features live, or open them directly.",
                  "원하는 가이드 트랙을 선택하거나 위치를 확인하고 바로 실행해 보세요.",
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("Đóng", "Close", "닫기")}
            className="hover-menu shrink-0 rounded-lg p-1.5"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            className="space-y-3 px-5 py-4"
            style={{
              background: "var(--bg-stage)",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-bold">
                  {tr(
                    `Bản đồ tương tác (${TOUR_SCENES.length} màn hình · ${totalSpots} điểm nổi bật)`,
                    `Interactive Map Tour (${TOUR_SCENES.length} screens · ${totalSpots} highlights)`,
                    `대화형 가이드 맵 (${TOUR_SCENES.length}개 화면 · ${totalSpots}개 핵심)`,
                  )}
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    background: "var(--bg-surface)",
                    color:
                      completedCount === TOUR_SCENES.length
                        ? "var(--status-success-text, #10b981)"
                        : "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {tr(
                    `Đã xem ${completedCount}/${TOUR_SCENES.length}`,
                    `${completedCount}/${TOUR_SCENES.length} viewed`,
                    `${completedCount}/${TOUR_SCENES.length} 완료`,
                  )}
                </span>
              </div>
              <button
                type="button"
                data-testid="feature-guide-start-full-tour-btn"
                onClick={() => onStartTourScene("workspace")}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white shadow-md transition hover:brightness-110"
                style={{ background: "linear-gradient(135deg, #f59e0b, #ea580c)" }}
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>
                  {tr(
                    `Chạy bản đồ hướng dẫn (${TOUR_SCENES.length} bước)`,
                    `Start Map Tour (${TOUR_SCENES.length} screens)`,
                    `가이드 시작 (${TOUR_SCENES.length}단계)`,
                  )}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {TOUR_SCENES.map((scene, idx) => {
                const done = completedScenes.includes(scene.id);
                return (
                  <button
                    key={scene.id}
                    type="button"
                    data-testid={`feature-guide-scene-${scene.id}`}
                    onClick={() => onStartTourScene(scene.id)}
                    className="hover-menu flex items-start gap-2.5 rounded-2xl p-3 text-left transition"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: done
                        ? "1px solid rgba(16, 185, 129, 0.35)"
                        : "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                      style={{
                        background: "rgba(245, 158, 11, 0.14)",
                        color: "#f59e0b",
                      }}
                    >
                      <SceneIcon sceneId={scene.id} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="truncate text-[12.5px] font-semibold leading-snug">
                          {idx + 1}. {scene.shortTitle[lang]}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {done && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                background: "rgba(16, 185, 129, 0.14)",
                                color: "var(--status-success-text, #10b981)",
                              }}
                            >
                              <Check className="h-2.5 w-2.5" />
                              <span>{tr("Đã xem", "Done", "완료")}</span>
                            </span>
                          )}
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{
                              background: "rgba(245, 158, 11, 0.12)",
                              color: "#d97706",
                            }}
                          >
                            {tr(
                              `${scene.spots.length} điểm`,
                              `${scene.spots.length} spots`,
                              `${scene.spots.length}곳`,
                            )}
                          </span>
                        </div>
                      </div>
                      <p
                        className="line-clamp-2 text-[11px] leading-snug"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {scene.subtitle[lang]}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="flex flex-wrap items-center gap-2 px-5 py-3"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            <div
              className="flex min-w-[200px] flex-1 items-center gap-2 rounded-xl px-3 py-1.5"
              style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr(
                  "Tìm nhanh tính năng, phím tắt... (vd: meme, ocr, hẹn giờ)",
                  "Search features or shortcuts...",
                  "기능 또는 단축키 검색...",
                )}
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="rounded p-0.5 hover:opacity-80"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {!query.trim() && (
            <div
              className="scrollbar-none flex items-center gap-1.5 overflow-x-auto px-5 py-2.5"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              {FEATURE_GUIDE_CATEGORIES.map((cat) => {
                const active = category === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategory(cat.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition"
                    style={{
                      background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                      color: active ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    {cat.id === "shortcuts" ? (
                      <Keyboard className="h-3.5 w-3.5" />
                    ) : cat.id === "messaging-ai" ? (
                      <Sparkles className="h-3.5 w-3.5" />
                    ) : null}
                    <span>{cat.label[lang]}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="p-5">
            {filteredItems.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center py-10 text-center text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {tr(
                  "Không tìm thấy tính năng phù hợp.",
                  "No matching features found.",
                  "일치하는 기능을 찾을 수 없습니다.",
                )}
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {filteredItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-2.5 rounded-2xl p-3.5"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13.5px] font-semibold leading-snug">
                          {item.title[lang]}
                        </h3>
                        {item.shortcut && (
                          <kbd
                            className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                            style={{
                              background: "var(--bg-panel-solid)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--accent)",
                            }}
                          >
                            {item.shortcut}
                          </kbd>
                        )}
                      </div>
                      <p
                        className="text-[12px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {item.desc[lang]}
                      </p>
                    </div>

                    {(item.spotlightAnchor || item.actionId) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {item.spotlightAnchor && (
                          <button
                            type="button"
                            onClick={() => onSpotlightAnchor(item)}
                            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium"
                            style={{
                              background: "var(--bg-panel-solid)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          >
                            <Crosshair className="h-3 w-3" style={{ color: "var(--accent)" }} />
                            <span>{tr("Chỉ vị trí", "Show where", "위치 보기")}</span>
                          </button>
                        )}
                        {item.actionId && (
                          <button
                            type="button"
                            onClick={() => onRunAction(item.actionId!)}
                            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                            style={{
                              background: "var(--accent-soft)",
                              color: "var(--accent)",
                            }}
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>
                              {item.actionLabel?.[lang] ?? tr("Mở thử", "Try it", "열기")}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
