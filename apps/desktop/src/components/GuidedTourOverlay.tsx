import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Sparkles, X } from "lucide-react";
import { useI18n } from "../i18n";
import {
  clipRectToBounds,
  computeMultiSpotCardPosition,
  getNextTourScene,
  getPrevTourScene,
  getTourSceneById,
  getTourSceneIndex,
  rectIntersectionArea,
  TOUR_SCENES,
  type RectBox,
  type TourSceneId,
  type TourStage,
} from "../utils/guidedTour";

export type ActiveGuidedTour =
  | { mode: "scene"; sceneId: TourSceneId }
  | { mode: "single"; anchor: string; stage?: TourStage; title: string; desc: string; tip?: string };

export interface GuidedTourOverlayProps {
  tour: ActiveGuidedTour | null;
  completedScenes: readonly TourSceneId[];
  onChangeTour: (next: ActiveGuidedTour) => void;
  onCompleteScene: (sceneId: TourSceneId) => void;
  onClose: (completed?: boolean) => void;
}

const CARD_MAX_WIDTH = 446;

interface ResolvedSpotRect {
  index: number; // 0-based index into scene.spots
  id: string;
  label: string;
  rect: RectBox;
  el: HTMLElement;
}

function getClippedVisibleRect(el: HTMLElement): RectBox | null {
  const raw = el.getBoundingClientRect();
  if (raw.width <= 4 || raw.height <= 4) return null;

  const viewportBounds: RectBox = {
    left: 4,
    top: 4,
    width: Math.max(0, window.innerWidth - 8),
    height: Math.max(0, window.innerHeight - 8),
  };

  let clipped: RectBox | null = clipRectToBounds(
    { left: raw.left, top: raw.top, width: raw.width, height: raw.height },
    viewportBounds,
    0.55,
  );
  if (!clipped) return null;

  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const cs = window.getComputedStyle(parent);
    const clipsY =
      cs.overflowY === "auto" ||
      cs.overflowY === "scroll" ||
      cs.overflowY === "hidden" ||
      cs.overflowY === "clip";
    const clipsX =
      cs.overflowX === "auto" ||
      cs.overflowX === "scroll" ||
      cs.overflowX === "hidden" ||
      cs.overflowX === "clip";
    if (clipsY || clipsX) {
      const pr = parent.getBoundingClientRect();
      if (pr.width > 0 && pr.height > 0) {
        const parentBox: RectBox = {
          left: clipsX ? pr.left : viewportBounds.left,
          top: clipsY ? pr.top : viewportBounds.top,
          width: clipsX ? pr.width : viewportBounds.width,
          height: clipsY ? pr.height : viewportBounds.height,
        };
        clipped = clipRectToBounds(clipped, parentBox, 0.55);
        if (!clipped) return null;
      }
    }
    parent = parent.parentElement;
  }

  const origArea = raw.width * raw.height;
  const visArea = clipped.width * clipped.height;
  if (origArea > 0 && visArea / origArea < 0.55) {
    return null;
  }
  return clipped;
}

function maybeScrollIntoPopupView(el: HTMLElement): void {
  if (el.closest('[data-tour="chat-timeline"]')) return;
  if (
    el.closest('[data-teza-floating-popup="true"]') ||
    el.closest('[data-tour="nav-drawer-panel"]')
  ) {
    if (!getClippedVisibleRect(el)) {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch {
      }
    }
  }
}

function findVisibleAnchor(anchors: readonly string[]): { el: HTMLElement; rect: RectBox } | null {
  for (const anchor of anchors) {
    if (!anchor) continue;
    const nodes = document.querySelectorAll<HTMLElement>(`[data-tour="${anchor}"]`);
    let lastMatch: { el: HTMLElement; rect: RectBox } | null = null;
    for (const el of nodes) {
      maybeScrollIntoPopupView(el);
      const clipped = getClippedVisibleRect(el);
      if (!clipped) continue;
      const pad = 5;
      const left = Math.max(4, clipped.left - pad);
      const top = Math.max(4, clipped.top - pad);
      const right = Math.min(window.innerWidth - 4, clipped.left + clipped.width + pad);
      const bottom = Math.min(window.innerHeight - 4, clipped.top + clipped.height + pad);
      if (right > left + 8 && bottom > top + 8) {
        lastMatch = { el, rect: { left, top, width: right - left, height: bottom - top } };
      }
    }
    if (lastMatch) return lastMatch;
  }
  return null;
}

export function GuidedTourOverlay({
  tour,
  completedScenes,
  onChangeTour,
  onCompleteScene,
  onClose,
}: GuidedTourOverlayProps) {
  const { lang } = useI18n();
  const rawMaskId = useId();
  const maskId = `teza-tour-mask-${rawMaskId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [resolvedSpots, setResolvedSpots] = useState<ResolvedSpotRect[]>([]);
  const [hoveredSpotId, setHoveredSpotId] = useState<string | null>(null);
  const [vp, setVp] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [cardSize, setCardSize] = useState({ width: CARD_MAX_WIDTH, height: 340 });

  const isScene = tour?.mode === "scene";
  const scene = isScene ? getTourSceneById(tour.sceneId) : null;
  const sceneIdx = scene ? getTourSceneIndex(scene.id) : 0;
  const nextScene = scene ? getNextTourScene(scene.id) : null;
  const prevScene = scene ? getPrevTourScene(scene.id) : null;

  useEffect(() => {
    setHoveredSpotId(null);
  }, [tour]);

  const spotSpecs = useMemo(() => {
    if (tour?.mode === "scene" && scene) {
      return scene.spots.map((s, index) => ({
        index,
        id: s.id,
        label: s.label[lang],
        anchors: [s.anchor, ...(s.fallbackAnchors ?? [])],
      }));
    }
    if (tour?.mode === "single" && tour.anchor) {
      return [
        {
          index: 0,
          id: "single",
          label: tour.title,
          anchors: [tour.anchor],
        },
      ];
    }
    return [];
  }, [tour, scene, lang]);

  const recompute = useCallback(() => {
    setVp({ width: window.innerWidth, height: window.innerHeight });
    if (spotSpecs.length === 0) {
      setResolvedSpots([]);
      return;
    }
    const foundList: ResolvedSpotRect[] = [];
    const usedEls = new Set<HTMLElement>();
    for (const spec of spotSpecs) {
      const match = findVisibleAnchor(spec.anchors);
      if (match && !usedEls.has(match.el)) {
        usedEls.add(match.el);
        foundList.push({
          index: spec.index,
          id: spec.id,
          label: spec.label,
          rect: match.rect,
          el: match.el,
        });
      }
    }
    setResolvedSpots(foundList);
  }, [spotSpecs]);

  useLayoutEffect(() => {
    if (!tour) return;
    const observed = new Set<HTMLElement>();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(recompute) : null;

    const syncMeasure = () => {
      recompute();
      if (ro && spotSpecs.length > 0) {
        for (const spec of spotSpecs) {
          const match = findVisibleAnchor(spec.anchors);
          if (match && !observed.has(match.el)) {
            ro.observe(match.el);
            observed.add(match.el);
          }
        }
      }
    };

    syncMeasure();
    const timers = [
      window.setTimeout(syncMeasure, 60),
      window.setTimeout(syncMeasure, 180),
      window.setTimeout(syncMeasure, 340),
    ];

    let rafId: number | null = null;
    let mo: MutationObserver | null = null;
    let moStopTimer: number | null = null;
    if (typeof MutationObserver !== "undefined" && spotSpecs.length > 0) {
      mo = new MutationObserver(() => {
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          syncMeasure();
        });
      });
      mo.observe(document.body, { childList: true, subtree: true });
      moStopTimer = window.setTimeout(() => {
        mo?.disconnect();
        mo = null;
      }, 750);
    }

    window.addEventListener("resize", syncMeasure);
    window.addEventListener("scroll", syncMeasure, true);
    return () => {
      for (const id of timers) window.clearTimeout(id);
      if (moStopTimer !== null) window.clearTimeout(moStopTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      mo?.disconnect();
      window.removeEventListener("resize", syncMeasure);
      window.removeEventListener("scroll", syncMeasure, true);
      ro?.disconnect();
    };
  }, [tour, spotSpecs, recompute]);

  useLayoutEffect(() => {
    if (!tour || !cardRef.current) return;
    const r = cardRef.current.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      setCardSize({ width: r.width, height: r.height });
    }
  }, [tour, vp.width, vp.height, resolvedSpots.length]);

  const handleGoPrev = useCallback(() => {
    if (!isScene || !prevScene) return;
    onChangeTour({ mode: "scene", sceneId: prevScene.id });
  }, [isScene, prevScene, onChangeTour]);

  const handleGoNext = useCallback(() => {
    if (!isScene || !scene) {
      onClose(true);
      return;
    }
    onCompleteScene(scene.id);
    if (nextScene) {
      onChangeTour({ mode: "scene", sceneId: nextScene.id });
    } else {
      onClose(true);
    }
  }, [isScene, scene, nextScene, onChangeTour, onCompleteScene, onClose]);

  useEffect(() => {
    if (!tour) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose(false);
        return;
      }
      if (tour.mode === "scene") {
        if (e.key === "ArrowRight" || e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          handleGoNext();
        } else if (e.key === "ArrowLeft" && prevScene) {
          e.preventDefault();
          e.stopPropagation();
          handleGoPrev();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onClose(true);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [tour, prevScene, handleGoNext, handleGoPrev, onClose]);

  if (!tour) return null;

  const effectiveCardWidth = Math.min(CARD_MAX_WIDTH, vp.width - 32);
  const spotRects = resolvedSpots.map((s) => s.rect);
  const cardPos = computeMultiSpotCardPosition(spotRects, vp, {
    width: effectiveCardWidth,
    height: cardSize.height,
  });
  const cardBox: RectBox = {
    left: cardPos.left,
    top: cardPos.top,
    width: effectiveCardWidth,
    height: cardSize.height,
  };

  // Compute non-overlapping inline mini-tag pills next to spots when space permits
  const placedTags: RectBox[] = [];
  const tagBySpotId = new Map<string, { left: number; top: number }>();
  if (isScene) {
    for (const spot of resolvedSpots) {
      const estW = Math.min(185, Math.max(96, spot.label.length * 7 + 34));
      const estH = 24;
      const candidates = [
        { left: spot.rect.left + spot.rect.width + 8, top: spot.rect.top },
        { left: spot.rect.left + 20, top: spot.rect.top - estH - 6 },
        { left: spot.rect.left, top: spot.rect.top + spot.rect.height + 6 },
        { left: spot.rect.left - estW - 14, top: spot.rect.top },
      ];
      for (const c of candidates) {
        if (
          c.left < 8 ||
          c.top < 8 ||
          c.left + estW > vp.width - 8 ||
          c.top + estH > vp.height - 8
        ) {
          continue;
        }
        const box: RectBox = { left: c.left, top: c.top, width: estW, height: estH };
        const hitsCard = rectIntersectionArea(box, cardBox) > 0;
        const hitsOtherSpot = resolvedSpots.some(
          (other) => other.id !== spot.id && rectIntersectionArea(box, other.rect) > 0,
        );
        const hitsOtherTag = placedTags.some((pt) => rectIntersectionArea(box, pt) > 0);
        if (!hitsCard && !hitsOtherSpot && !hitsOtherTag) {
          placedTags.push(box);
          tagBySpotId.set(spot.id, { left: c.left, top: c.top });
          break;
        }
      }
    }
  }

  const title = isScene && scene ? scene.title[lang] : tour.mode === "single" ? tour.title : "";
  const resolvedIdSet = new Set(resolvedSpots.map((s) => s.id));

  return (
    <div
      data-testid="guided-tour-overlay"
      className="fixed inset-0 z-[120]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Fullscreen SVG spotlight mask cutting out ALL visible spots cleanly */}
      <svg
        className="fixed inset-0 h-full w-full"
        width={vp.width}
        height={vp.height}
        onClick={() => onClose(false)}
        aria-hidden="true"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width={vp.width} height={vp.height} fill="white" />
            {resolvedSpots.map((spot) => (
              <rect
                key={spot.id}
                x={spot.rect.left}
                y={spot.rect.top}
                width={spot.rect.width}
                height={spot.rect.height}
                rx="13"
                ry="13"
                fill="black"
              />
            ))}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width={vp.width}
          height={vp.height}
          fill="rgba(7, 10, 18, 0.68)"
          mask={`url(#${maskId})`}
        />
      </svg>

      {/* Glowing Amber spotlight borders + numbered circular badges */}
      {resolvedSpots.map((spot) => {
        const isHovered = hoveredSpotId === spot.id;
        const dimmed = hoveredSpotId !== null && !isHovered;
        const badgeLeft = Math.max(6, Math.min(spot.rect.left - 9, vp.width - 28));
        const badgeTop = Math.max(6, Math.min(spot.rect.top - 9, vp.height - 28));
        const inlineTag = tagBySpotId.get(spot.id);

        return (
          <div key={spot.id}>
            <div
              onMouseEnter={() => setHoveredSpotId(spot.id)}
              onMouseLeave={() => setHoveredSpotId((cur) => (cur === spot.id ? null : cur))}
              className="fixed rounded-[13px] transition-all duration-200"
              style={{
                left: spot.rect.left,
                top: spot.rect.top,
                width: spot.rect.width,
                height: spot.rect.height,
                pointerEvents: "auto",
                border: isHovered ? "2.5px solid #fde047" : "2px solid #f59e0b",
                opacity: dimmed ? 0.55 : 1,
                boxShadow: isHovered
                  ? "0 0 0 3px rgba(253, 224, 71, 0.35), 0 0 28px rgba(245, 158, 11, 0.72)"
                  : "0 0 0 1px rgba(254, 243, 199, 0.25), 0 0 18px rgba(245, 158, 11, 0.42)",
              }}
            />

            {isScene && (
              <div
                onMouseEnter={() => setHoveredSpotId(spot.id)}
                onMouseLeave={() => setHoveredSpotId((cur) => (cur === spot.id ? null : cur))}
                className="fixed z-[121] flex h-6 w-6 select-none items-center justify-center rounded-full text-[11.5px] font-extrabold text-white shadow-lg transition-transform duration-150"
                style={{
                  left: badgeLeft,
                  top: badgeTop,
                  transform: isHovered ? "scale(1.18)" : "scale(1)",
                  background: isHovered
                    ? "linear-gradient(135deg, #fbbf24, #ea580c)"
                    : "linear-gradient(135deg, #f59e0b, #d97706)",
                  border: "2px solid #141821",
                }}
              >
                {spot.index + 1}
              </div>
            )}

            {isScene && inlineTag && (
              <div
                onMouseEnter={() => setHoveredSpotId(spot.id)}
                onMouseLeave={() => setHoveredSpotId((cur) => (cur === spot.id ? null : cur))}
                className="fixed z-[121] flex max-w-[185px] select-none items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold shadow-lg transition-all duration-150"
                style={{
                  left: inlineTag.left,
                  top: inlineTag.top,
                  background: isHovered ? "#f59e0b" : "rgba(20, 24, 33, 0.94)",
                  color: isHovered ? "#111827" : "#fef3c7",
                  border: isHovered
                    ? "1px solid #fde047"
                    : "1px solid rgba(245, 158, 11, 0.65)",
                  opacity: dimmed ? 0.55 : 1,
                }}
              >
                <span className="truncate">{spot.label}</span>
              </div>
            )}
          </div>
        );
      })}

      {/* High-contrast Obsidian + Warm Amber Legend Card */}
      <div
        ref={cardRef}
        data-testid="guided-tour-card"
        className="teza-anim-pop fixed z-[122] overflow-hidden rounded-2xl shadow-[0_24px_60px_rgba(0,0,0,0.58)]"
        style={{
          left: cardPos.left,
          top: cardPos.top,
          width: effectiveCardWidth,
          background: "#141821",
          border: "1.5px solid rgba(245, 158, 11, 0.62)",
          color: "#f8fafc",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top warm amber gradient bar */}
        <div
          className="h-1 w-full"
          style={{ background: "linear-gradient(90deg, #f59e0b, #f97316, #fbbf24)" }}
        />

        <div className="p-4">
          {/* 6-scene quick switcher pills */}
          {isScene && scene && (
            <div className="mb-3 grid grid-cols-3 gap-1 sm:grid-cols-6">
              {TOUR_SCENES.map((sItem, idx) => {
                const active = sItem.id === scene.id;
                const done = completedScenes.includes(sItem.id);
                return (
                  <button
                    key={sItem.id}
                    type="button"
                    data-testid={`guided-tour-scene-pill-${sItem.id}`}
                    onClick={() => onChangeTour({ mode: "scene", sceneId: sItem.id })}
                    title={sItem.title[lang]}
                    className="flex min-w-0 items-center justify-center gap-0.5 rounded-lg px-1.5 py-1 text-[10.5px] font-semibold transition"
                    style={{
                      background: active
                        ? "rgba(245, 158, 11, 0.22)"
                        : "rgba(255, 255, 255, 0.05)",
                      color: active ? "#fbbf24" : "#94a3b8",
                      border: active
                        ? "1px solid rgba(251, 191, 36, 0.75)"
                        : "1px solid rgba(255, 255, 255, 0.07)",
                    }}
                  >
                    {done && !active ? (
                      <Check className="h-2.5 w-2.5 shrink-0 text-emerald-400" />
                    ) : (
                      <span className="shrink-0 opacity-75">{idx + 1}.</span>
                    )}
                    <span className="truncate">{sItem.shortTitle[lang]}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Header */}
          <div className="mb-2.5 flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-white shadow"
                style={{ background: "linear-gradient(135deg, #f59e0b, #ea580c)" }}
              >
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                {isScene && scene && (
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-amber-400">
                    {tr(
                      `Bản đồ ${sceneIdx + 1} / ${TOUR_SCENES.length} · ${scene.spots.length} điểm nổi bật`,
                      `Map ${sceneIdx + 1} / ${TOUR_SCENES.length} · ${scene.spots.length} highlights`,
                      `가이드 ${sceneIdx + 1} / ${TOUR_SCENES.length} · ${scene.spots.length}개 핵심`,
                    )}
                  </div>
                )}
                <h3 className="truncate text-[15.5px] font-bold text-white">{title}</h3>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onClose(false)}
              aria-label={tr("Đóng", "Close", "닫기")}
              className="shrink-0 rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Concise numbered bullet list */}
          {isScene && scene ? (
            <div className="space-y-1.5">
              {scene.spots.map((spot, idx) => {
                const isHovered = hoveredSpotId === spot.id;
                const onScreen = resolvedIdSet.has(spot.id);
                return (
                  <div
                    key={spot.id}
                    onMouseEnter={() => onScreen && setHoveredSpotId(spot.id)}
                    onMouseLeave={() => setHoveredSpotId((cur) => (cur === spot.id ? null : cur))}
                    className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition"
                    style={{
                      background: isHovered
                        ? "rgba(245, 158, 11, 0.16)"
                        : "rgba(255, 255, 255, 0.04)",
                      border: isHovered
                        ? "1px solid rgba(251, 191, 36, 0.65)"
                        : "1px solid rgba(255, 255, 255, 0.06)",
                    }}
                  >
                    <span
                      className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold text-white"
                      style={{
                        background: onScreen
                          ? "linear-gradient(135deg, #f59e0b, #ea580c)"
                          : "rgba(148, 163, 184, 0.3)",
                      }}
                    >
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1 text-[12.5px] leading-snug text-slate-200">
                      <span className="font-bold text-amber-300">{spot.label[lang]}: </span>
                      <span>{spot.summary[lang]}</span>
                      {spot.badgeTag && (
                        <kbd
                          className="ml-1.5 inline-block rounded px-1.5 py-0.5 align-middle font-mono text-[10px] font-semibold text-amber-200"
                          style={{
                            background: "rgba(245, 158, 11, 0.16)",
                            border: "1px solid rgba(245, 158, 11, 0.4)",
                          }}
                        >
                          {spot.badgeTag}
                        </kbd>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : tour.mode === "single" ? (
            <p className="text-[13px] leading-relaxed text-slate-200">{tour.desc}</p>
          ) : null}

          {/* Optional footer tip */}
          {(isScene ? scene?.footerTip?.[lang] : tour.mode === "single" ? tour.tip : undefined) && (
            <div
              className="mt-2.5 rounded-xl px-3 py-2 text-[11.5px] leading-snug text-amber-100/85"
              style={{
                background: "rgba(245, 158, 11, 0.09)",
                border: "1px solid rgba(245, 158, 11, 0.22)",
              }}
            >
              {isScene ? scene?.footerTip?.[lang] : tour.mode === "single" ? tour.tip : ""}
            </div>
          )}

          {/* Footer controls */}
          <div className="mt-3.5 flex items-center justify-between gap-2">
            {isScene && scene ? (
              <div className="flex items-center gap-1.5">
                {TOUR_SCENES.map((sItem) => (
                  <button
                    key={sItem.id}
                    type="button"
                    aria-label={sItem.title[lang]}
                    onClick={() => onChangeTour({ mode: "scene", sceneId: sItem.id })}
                    className="h-1.5 rounded-full transition-all"
                    style={{
                      width: sItem.id === scene.id ? 18 : 6,
                      background:
                        sItem.id === scene.id
                          ? "#f59e0b"
                          : completedScenes.includes(sItem.id)
                            ? "rgba(52, 211, 153, 0.7)"
                            : "rgba(148, 163, 184, 0.35)",
                    }}
                  />
                ))}
              </div>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-1.5">
              {isScene && (
                <button
                  type="button"
                  onClick={() => onClose(false)}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-400 transition hover:bg-white/10 hover:text-white"
                >
                  {tr("Bỏ qua", "Skip", "건너뛰기")}
                </button>
              )}
              {isScene && prevScene && (
                <button
                  type="button"
                  onClick={handleGoPrev}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/15"
                  style={{ background: "rgba(255, 255, 255, 0.08)" }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{tr("Trước", "Back", "이전")}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="guided-tour-primary-btn"
                onClick={handleGoNext}
                className="inline-flex items-center gap-1 rounded-lg px-3.5 py-1.5 text-xs font-bold text-white shadow-md transition hover:brightness-110"
                style={{ background: "linear-gradient(135deg, #f59e0b, #ea580c)" }}
              >
                {!isScene || !nextScene ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>
                      {isScene ? tr("Hoàn tất", "Done", "완료") : tr("Đã hiểu", "Got it", "확인")}
                    </span>
                  </>
                ) : (
                  <>
                    <span>{tr("Tiếp theo", "Next", "다음")}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
