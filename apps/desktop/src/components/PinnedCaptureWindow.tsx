import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Forward,
  Loader2,
  RotateCcw,
  ScanText,
  Sparkles,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useCaptureOcr } from "../hooks/useCaptureOcr";
import { useCaptureTranslation } from "../hooks/useOcrTranslation";
import { CaptureTranslationButtons, OcrTranslationPanel } from "./OcrTranslationPanel";
import { applyWindowTheme, watchWindowTheme } from "../utils/theme";
import { useI18n } from "../i18n";
import type { PinnedCaptureDto } from "../types";
import { copyTextReliable } from "../utils/clipboard";
import { buildTezaLocalAttachmentUrl } from "../utils/mediaCache";
import { buildScreenshotFileName } from "../utils/screenshotEditor";

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.1;

export function PinnedCaptureWindow() {
  const { t } = useI18n();
  useLayoutEffect(watchWindowTheme, []);
  const pinId = useMemo(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("id")?.trim() || "";
  }, []);

  const [meta, setMeta] = useState<PinnedCaptureDto | null>(null);
  const [imageUrl, setImageUrl] = useState<string>("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [dimmed, setDimmed] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);

  const [ocrCopied, setOcrCopied] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const ocrExtractRef = useRef<() => { width: number; height: number; rgba: Uint8Array } | null>(
    () => null,
  );
  const {
    ocrOpen,
    ocrLoading,
    ocrResult,
    ocrText,
    setOcrText,
    ocrMode,
    ocrError,
    localOcrProgress,
    runOcr,
    closeOcr,
  } = useCaptureOcr(() => ocrExtractRef.current(), {
    onBeforeStart: () => {
      setMenuPos(null);
      setOcrCopied(false);
    },
    updateLangOnlyWhenUnset: true,
  });
  const translation = useCaptureTranslation(pinId, ocrText, !ocrOpen || ocrLoading || Boolean(ocrError));
  const { isOpen: translating, close: closeTranslation } = translation;
  const toastTimerRef = useRef<number | null>(null);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    document.documentElement.style.background = "var(--bg-stage, #0b101b)";
    document.body.style.background = "var(--bg-stage, #0b101b)";
    document.body.style.overflow = "hidden";
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!pinId) {
      setLoadError(t("screenshotLoadFailed"));
      return;
    }
    let cancelled = false;
    void bridge
      .capturePinGetMeta(pinId)
      .then((dto) => {
        if (cancelled) return;
        if (!dto) {
          setLoadError(t("screenshotLoadFailed"));
          return;
        }
        setMeta(dto);
        applyWindowTheme(dto.theme);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pinId, t]);

  useEffect(() => {
    if (!meta?.image_path) {
      setImageUrl("");
      return;
    }
    let cancelled = false;
    void buildTezaLocalAttachmentUrl(meta.image_path)
      .then((url) => {
        if (cancelled) return;
        if (!url) {
          setLoadError(t("screenshotLoadFailed"));
          return;
        }
        setImageUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(t("screenshotLoadFailed"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [meta?.image_path, t]);

  const baseSize = useMemo(() => {
    const w = Math.min(1600, Math.max(120, meta?.width ?? 360));
    const h = Math.min(1200, Math.max(80, meta?.height ?? 240));
    return { w, h };
  }, [meta?.height, meta?.width]);

  const extractRgba = useCallback((): { width: number; height: number; rgba: Uint8Array } | null => {
    const img = imgRef.current;
    if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      return null;
    }
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      width,
      height,
      rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
    };
  }, []);

  const applyZoom = useCallback(
    (nextZoomRaw: number) => {
      const clamped = Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoomRaw)) * 100) / 100;
      setZoom(clamped);
      void bridge.capturePinResize(
        Math.round(baseSize.w * clamped),
        Math.round(baseSize.h * clamped),
      );
    },
    [baseSize.h, baseSize.w],
  );

  const handleClose = useCallback(() => {
    if (!pinId) {
      window.close();
      return;
    }
    void bridge.capturePinClose(pinId);
  }, [pinId]);

  const handleCopyImage = useCallback(async () => {
    setMenuPos(null);
    const extracted = extractRgba();
    if (!extracted) return;
    try {
      await bridge.captureCopyRgbaNative(extracted.width, extracted.height, extracted.rgba);
      showToast(t("screenshotCopiedNotice"));
    } catch (err) {
      showToast(String(err));
    }
  }, [extractRgba, showToast, t]);

  const handleSaveImage = useCallback(async () => {
    setMenuPos(null);
    const extracted = extractRgba();
    if (!extracted) return;
    try {
      const saved = await bridge.captureSaveRgbaDialog(
        extracted.width,
        extracted.height,
        extracted.rgba,
        buildScreenshotFileName(),
      );
      if (saved) {
        showToast(t("screenshotSavedNotice"));
      }
    } catch (err) {
      showToast(String(err));
    }
  }, [extractRgba, showToast, t]);

  const handleForwardImage = useCallback(async () => {
    setMenuPos(null);
    const extracted = extractRgba();
    if (!extracted) return;
    try {
      await bridge.capturePinForward(extracted.width, extracted.height, extracted.rgba);
    } catch (err) {
      showToast(String(err));
    }
  }, [extractRgba, showToast]);
  ocrExtractRef.current = extractRgba;

  const handleCopyOcrText = useCallback(async () => {
    const clean = ocrText.trim();
    if (!clean) return;
    try {
      await copyTextReliable(clean);
      setOcrCopied(true);
      showToast(t("captureOcrCopied"));
    } catch (err) {
      showToast(String(err));
    }
  }, [ocrText, showToast, t]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (translating) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeTranslation();
        }
        return;
      }
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement;

      if (e.key === "Escape") {
        e.preventDefault();
        if (menuPos) {
          setMenuPos(null);
        } else if (ocrOpen) {
          closeOcr();
        } else {
          handleClose();
        }
        return;
      }

      if (isEditingText) return;

      if ((e.ctrlKey || e.metaKey) && (e.code === "KeyC" || e.key.toLowerCase() === "c")) {
        e.preventDefault();
        void handleCopyImage();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.code === "KeyS" || e.key.toLowerCase() === "s")) {
        e.preventDefault();
        void handleSaveImage();
        return;
      }
      if (e.key === "0") {
        e.preventDefault();
        applyZoom(1);
        return;
      }
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        applyZoom(zoomRef.current + ZOOM_STEP);
        return;
      }
      if (e.key === "-") {
        e.preventDefault();
        applyZoom(zoomRef.current - ZOOM_STEP);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applyZoom, closeOcr, handleClose, handleCopyImage, handleSaveImage, menuPos, ocrOpen, translating, closeTranslation]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (ocrOpen) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      applyZoom(zoomRef.current + delta);
    },
    [applyZoom, ocrOpen],
  );

  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const menuW = 190;
    const menuH = 216;
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuW - 8));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuH - 8));
    setMenuPos({ x, y });
  }, []);

  const showControls = hovered || ocrOpen || menuPos !== null;

  return (
    <div
      className="relative h-screen w-screen overflow-hidden select-none"
      style={{
        background: "var(--bg-stage, #0b101b)",
        opacity: dimmed ? 0.65 : 1,
        border: "1.5px solid var(--accent, rgba(0, 104, 255, 0.7))",
        boxSizing: "border-box",
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onWheel={handleWheel}
      onContextMenu={handleContextMenu}
      onClick={() => {
        if (menuPos) setMenuPos(null);
      }}
    >
      <div
        data-tauri-drag-region
        onDoubleClick={() => handleClose()}
        className="flex h-full w-full cursor-grab items-center justify-center active:cursor-grabbing"
      >
        {loadError ? (
          <div className="px-3 text-center text-xs text-rose-300">{loadError}</div>
        ) : imageUrl ? (
          <img
            ref={imgRef}
            src={imageUrl}
            crossOrigin="anonymous"
            alt="Pinned screenshot"
            draggable={false}
            data-tauri-drag-region
            className="h-full w-full object-contain"
            onError={() => setLoadError(t("screenshotLoadFailed"))}
          />
        ) : (
          <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
        )}
      </div>

      <div
        className={`absolute right-1.5 top-1.5 z-20 flex items-center gap-0.5 rounded-lg border px-1 py-0.5 shadow-lg backdrop-blur-md transition-opacity duration-150 ${
          showControls ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        style={{
          background: "var(--bg-panel-solid, rgba(15, 23, 42, 0.92))",
          borderColor: "var(--border-subtle, rgba(255, 255, 255, 0.15))",
          color: "var(--text-primary, #f1f5f9)",
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => applyZoom(1)}
          title={t("capturePinResetZoom")}
          className="rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-slate-200 transition hover:bg-white/15"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => setDimmed((prev) => !prev)}
          title={t("capturePinToggleOpacity")}
          className={`rounded p-1 transition hover:bg-white/15 ${dimmed ? "text-sky-400" : "text-slate-200"}`}
        >
          {dimmed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => void runOcr()}
          title={t("captureOcrBtnTitle")}
          className={`rounded p-1 transition hover:bg-white/15 ${ocrOpen ? "text-sky-400" : "text-slate-200"}`}
        >
          <ScanText className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleForwardImage()}
          title={t("captureForwardBtnTitle")}
          className="rounded p-1 text-sky-300 transition hover:bg-white/15"
        >
          <Forward className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleCopyImage()}
          title={`${t("screenshotCopyBtn")} (Ctrl+C)`}
          className="rounded p-1 text-slate-200 transition hover:bg-white/15"
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleSaveImage()}
          title={`${t("screenshotSaveBtn")} (Ctrl+S)`}
          className="rounded p-1 text-slate-200 transition hover:bg-white/15"
        >
          <Download className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleClose}
          title={`${t("cancel")} (Esc)`}
          className="rounded p-1 text-rose-300 transition hover:bg-rose-500/25 hover:text-rose-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {ocrOpen && (
        <div
          className="absolute inset-x-1.5 bottom-1.5 top-9 z-30 flex flex-col overflow-auto rounded-xl border shadow-2xl backdrop-blur-md"
          style={{
            background: "var(--bg-panel-solid, rgba(15, 23, 42, 0.95))",
            borderColor: "var(--border-subtle, rgba(255, 255, 255, 0.15))",
            color: "var(--text-primary, #f1f5f9)",
          }}
          onContextMenu={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-1.5 border-b border-white/10 px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold">
              {ocrResult?.engine === "ai_vision" ? (
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              ) : (
                <ScanText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              )}
              <span className="truncate">{t("captureOcrTitle")}</span>
            </div>
            <div className="flex items-center gap-1">
              <div className="flex items-center rounded border border-white/12 bg-slate-950/70 p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => {
                    void runOcr({ mode: "local_vi" });
                  }}
                  className={`rounded px-1.5 py-0.5 font-medium transition ${
                    ocrMode === "local_vi" ||
                    (ocrMode === "auto" && ocrResult?.engine === "local_vi_onnx")
                      ? "bg-emerald-600 text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {t("captureOcrModeLocalVi")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void runOcr({ mode: "ai" });
                  }}
                  className={`rounded px-1.5 py-0.5 font-medium transition ${
                    ocrMode === "ai" || (ocrMode === "auto" && ocrResult?.engine === "ai_vision")
                      ? "bg-[#0068ff] text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {t("captureOcrModeAi")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void runOcr({ mode: "windows" });
                  }}
                  className={`rounded px-1.5 py-0.5 font-medium transition ${
                    ocrMode === "windows" || (ocrMode === "auto" && ocrResult?.engine === "windows_ocr")
                      ? "bg-white/20 text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {t("captureOcrModeWindows")}
                </button>
              </div>
              <button
                type="button"
                onClick={closeOcr}
                className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex flex-1 flex-col gap-1.5 p-2">
            {ocrResult?.warning && !ocrLoading && !ocrError && (
              <div className="rounded border border-amber-400/30 bg-amber-500/12 px-2 py-1 text-[10px] leading-snug text-amber-200">
                {ocrResult.warning}
              </div>
            )}
            {ocrResult && !ocrResult.local_vi_installed && !ocrLoading && !ocrError && (
              <button
                type="button"
                onClick={() => void runOcr({ mode: "local_vi" })}
                className="flex w-full items-center justify-center gap-1 rounded border border-emerald-400/35 bg-emerald-500/12 px-2 py-1 text-[10px] font-medium text-emerald-200 transition hover:bg-emerald-500/20"
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>{t("captureOcrInstallLocalViBtn")}</span>
              </button>
            )}
            {ocrLoading ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 text-xs text-slate-300">
                <div className="flex items-center gap-1.5">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  <span>
                    {localOcrProgress
                      ? t("captureOcrDownloadingLocalVi", { percent: localOcrProgress.percent })
                      : ocrMode === "local_vi"
                        ? t("captureOcrScanningLocalVi")
                        : ocrMode === "windows"
                          ? t("captureOcrScanning")
                          : ocrMode === "ai"
                            ? t("captureOcrScanningAi")
                            : t("captureOcrScanning")}
                  </span>
                </div>
                {localOcrProgress && (
                  <div className="w-40 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-1 rounded-full bg-emerald-400 transition-all"
                      style={{ width: `${Math.max(4, localOcrProgress.percent)}%` }}
                    />
                  </div>
                )}
              </div>
            ) : ocrError ? (
              <div className="rounded-lg bg-rose-500/15 p-2 text-[11px] leading-relaxed text-rose-200">
                {ocrError}
              </div>
            ) : (
              <textarea
                {...translation.textarea}
                value={ocrText}
                onChange={(e) => setOcrText(e.target.value)}
                placeholder={t("captureOcrEmpty")}
                className="min-h-16 flex-1 w-full resize-none rounded-lg border border-white/12 bg-slate-950/80 p-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-sky-500"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-white/10 px-2.5 py-1.5">
            {translation.canTranslate && <CaptureTranslationButtons translation={translation} />}
            <button
              type="button"
              disabled={!ocrText.trim() || ocrLoading}
              onClick={() => void handleCopyOcrText()}
              className="flex items-center gap-1 rounded-md bg-[#0068ff] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#1a78ff] disabled:opacity-40"
            >
              {ocrCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{ocrCopied ? t("captureOcrCopied") : t("captureOcrCopyBtn")}</span>
            </button>
          </div>
        </div>
      )}

      <OcrTranslationPanel translation={translation} />

      {menuPos && (
        <div
          className="fixed z-40 min-w-[178px] rounded-xl border border-white/15 bg-slate-900/95 p-1 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
          style={{ left: menuPos.x, top: menuPos.y }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void handleForwardImage()}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sky-300 hover:bg-white/10"
          >
            <Forward className="h-3.5 w-3.5" />
            <span className="flex-1">{t("captureForwardBtn")}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopyImage()}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            <Copy className="h-3.5 w-3.5 text-slate-300" />
            <span className="flex-1">{t("screenshotCopyBtn")}</span>
            <span className="text-[10px] text-slate-400">Ctrl+C</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSaveImage()}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            <Download className="h-3.5 w-3.5 text-slate-300" />
            <span className="flex-1">{t("screenshotSaveBtn")}</span>
            <span className="text-[10px] text-slate-400">Ctrl+S</span>
          </button>
          <button
            type="button"
            onClick={() => void runOcr()}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            <ScanText className="h-3.5 w-3.5 text-sky-400" />
            <span className="flex-1">{t("captureOcrBtnTitle")}</span>
          </button>
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              setDimmed((prev) => !prev);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            {dimmed ? <Eye className="h-3.5 w-3.5 text-slate-300" /> : <EyeOff className="h-3.5 w-3.5 text-slate-300" />}
            <span className="flex-1">{t("capturePinToggleOpacity")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              applyZoom(1);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            <RotateCcw className="h-3.5 w-3.5 text-slate-300" />
            <span className="flex-1">{t("capturePinResetZoom")}</span>
            <span className="text-[10px] text-slate-400">100%</span>
          </button>
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              handleClose();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-300 hover:bg-rose-500/20"
          >
            <X className="h-3.5 w-3.5" />
            <span className="flex-1">{t("cancel")}</span>
            <span className="text-[10px] text-rose-300/75">Esc</span>
          </button>
        </div>
      )}

      {toast && (
        <div className="pointer-events-none absolute bottom-2 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-full border border-sky-400/40 bg-slate-900/92 px-3 py-1 text-[11px] font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
