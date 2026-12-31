import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerUpLeft,
  Download,
  FileText,
  Languages,
  Loader2,
  PictureInPicture2,
  Pin,
  PinOff,
  Play,
  RotateCw,
  ScanText,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useOcrTranslation } from "../hooks/useOcrTranslation";
import { useI18n, type UiLanguage } from "../i18n";
import type { LocalOcrDownloadProgressDto, OcrResultDto } from "../types";
import { copyImageReliable, copyTextReliable } from "../utils/clipboard";
import { createLightboxBackdropGesture, LIGHTBOX_DRAG_THRESHOLD } from "../utils/lightboxBackdrop";
import {
  LIGHTBOX_OCR_AUTO_SCAN_DEBOUNCE_MS,
  extractImageElementRgba,
  extractSelectedTextInsideContainer,
  sanitizeOcrOverlayBoxes,
  sharedLightboxOcrCache,
  shouldAutoScanLightboxImage,
} from "../utils/lightboxOcr";
import {
  clampLightboxPan,
  clampLightboxZoom,
  computeFilmstripWindow,
  LIGHTBOX_MAX_ZOOM,
  LIGHTBOX_MIN_ZOOM,
  zoomAroundPoint,
} from "../utils/lightboxPan";
import {
  isBlobUrl,
  isDataImageUrl,
  isDataUrl,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
} from "../utils/mediaCache";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { OcrTranslationPanel } from "./OcrTranslationPanel";
import { RelayImage, RelayVideo } from "./RelayImage";

const BLOB_CONVERT_ERRORS: Record<
  UiLanguage,
  {
    convertFailed: string;
    readFailed: string;
    loadFailed: string;
    invalidDimensions: string;
    canvasInitFailed: string;
  }
> = {
  vi: {
    convertFailed: "Không chuyển đổi được dữ liệu ảnh cục bộ",
    readFailed: "Không đọc được dữ liệu ảnh cục bộ",
    loadFailed: "Không đọc được ảnh cục bộ để lưu",
    invalidDimensions: "Ảnh cục bộ không có kích thước hợp lệ",
    canvasInitFailed: "Không khởi tạo được bộ đệm ảnh",
  },
  en: {
    convertFailed: "Could not convert local image data",
    readFailed: "Could not read local image data",
    loadFailed: "Could not load local image for saving",
    invalidDimensions: "Local image has invalid dimensions",
    canvasInitFailed: "Could not initialize image canvas buffer",
  },
  ko: {
    convertFailed: "로컬 이미지 데이터를 변환할 수 없습니다",
    readFailed: "로컬 이미지 데이터를 읽을 수 없습니다",
    loadFailed: "저장할 로컬 이미지를 불러올 수 없습니다",
    invalidDimensions: "로컬 이미지 크기가 올바르지 않습니다",
    canvasInitFailed: "이미지 캔버스 버퍼를 초기화할 수 없습니다",
  },
};

async function blobUrlToDataUrl(blobUrl: string, lang: UiLanguage = "vi"): Promise<string> {
  const errCopy = BLOB_CONVERT_ERRORS[lang] ?? BLOB_CONVERT_ERRORS.vi;
  try {
    const res = await fetch(blobUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string" && reader.result.length > 0) {
          resolve(reader.result);
        } else {
          reject(new Error(errCopy.convertFailed));
        }
      };
      reader.onerror = () => reject(new Error(errCopy.readFailed));
      reader.readAsDataURL(blob);
    });
  } catch {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(errCopy.loadFailed));
      el.src = blobUrl;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) {
      throw new Error(errCopy.invalidDimensions);
    }
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error(errCopy.canvasInitFailed);
    }
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL("image/png");
  }
}

export interface LightboxItem {
  url: string;
  title: string;
  kind?: "image" | "video";
  thumbUrl?: string;
  previewOnly?: boolean;
  threadId?: string;
  msgId?: string;
  initialTime?: number;
}

interface Props {
  items: LightboxItem[];
  activeIndex: number | null;
  isLocked?: boolean;
  standaloneWindow?: boolean;
  alwaysOnTop?: boolean;
  onToggleAlwaysOnTop?: () => void;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onNotify?: (msg: string) => void;
  onOpenVideoPip?: (item: LightboxItem, currentTime: number, autoPlay: boolean) => void;
  onJumpToMessage?: (item: LightboxItem) => void;
  onOpenAiSetup?: () => void;
}

export function MediaLightbox({
  items,
  activeIndex,
  isLocked = false,
  standaloneWindow = false,
  alwaysOnTop = false,
  onToggleAlwaysOnTop,
  onIndexChange,
  onClose,
  onNotify,
  onOpenVideoPip,
  onJumpToMessage,
  onOpenAiSetup,
}: Props) {
  const { t, lang } = useI18n();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [copied, setCopied] = useState(false);
  const [textCopied, setTextCopied] = useState(false);
  const [selectedText, setSelectedText] = useState("");
  const [backdrop] = useState(createLightboxBackdropGesture);
  const [saving, setSaving] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; selectedText: string } | null>(null);
  const [localViInstalled, setLocalViInstalled] = useState(false);
  const [textLayerEnabled, setTextLayerEnabled] = useState(true);
  const [highlightOcrBoxes, setHighlightOcrBoxes] = useState(false);
  const [ocrScanning, setOcrScanning] = useState(false);
  const [ocrResult, setOcrResult] = useState<OcrResultDto | null>(null);
  const [imageReadyKey, setImageReadyKey] = useState("");
  const [imageFailed, setImageFailed] = useState(false);
  const [imageRetryKey, setImageRetryKey] = useState(0);
  const [imgNaturalSize, setImgNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ocrOverlayRef = useRef<SVGSVGElement | null>(null);
  const ocrReqSeqRef = useRef(0);
  const ocrStartedRef = useRef(false);
  const selectingTextRef = useRef(false);
  const textCopiedTimerRef = useRef<number | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const activeThumbRef = useRef<HTMLButtonElement | null>(null);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const rotationRef = useRef(rotation);
  const suppressClickRef = useRef(false);
  const dragRef = useRef({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    moved: false,
  });

  zoomRef.current = zoom;
  panRef.current = pan;
  rotationRef.current = rotation;

  const valid = activeIndex !== null && activeIndex >= 0 && activeIndex < items.length;
  const current = valid ? items[activeIndex] : null;
  const isVideoItem = current?.kind === "video";
  const normalizedUrl = current ? normalizeMediaRequestUrl(current.url) : "";
  const activeImageKey = current && !isVideoItem ? `${current.threadId ?? ""}|${current.msgId ?? ""}|${normalizedUrl}` : "";
  const translation = useOcrTranslation(`${activeIndex}|${activeImageKey}`, isLocked || !valid || isVideoItem);
  const { isOpen: translationOpen, close: closeTranslation } = translation;
  const hasPrev = valid && activeIndex > 0;
  const hasNext = valid && activeIndex < items.length - 1;
  const ocrBoxes = useMemo(() => sanitizeOcrOverlayBoxes(ocrResult?.boxes), [ocrResult]);

  const showTextCopiedFeedback = useCallback(() => {
    setTextCopied(true);
    if (textCopiedTimerRef.current !== null) {
      window.clearTimeout(textCopiedTimerRef.current);
    }
    textCopiedTimerRef.current = window.setTimeout(() => {
      textCopiedTimerRef.current = null;
      setTextCopied(false);
    }, 1800);
  }, []);

  const copyOcrText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      try {
        await copyTextReliable(clean);
        showTextCopiedFeedback();
      } catch (err) {
        onNotify?.(String(err));
      }
    },
    [onNotify, showTextCopiedFeedback],
  );

  const runLightboxOcr = useCallback(
    async (forceRun: boolean, onReady?: (result: OcrResultDto) => void) => {
      if (!activeImageKey || isVideoItem || isLocked) return;
      const cached = sharedLightboxOcrCache.get(activeImageKey);
      if (cached) {
        setOcrResult(cached);
        setOcrScanning(false);
        onReady?.(cached);
        return;
      }
      const imgEl = stageRef.current?.querySelector("img");
      if (!imgEl || !imgEl.complete || imgEl.naturalWidth === 0) return;
      const reqSeq = ++ocrReqSeqRef.current;
      ocrStartedRef.current = true;
      setOcrScanning(true);
      let extracted: { width: number; height: number; rgba: Uint8Array } | null = null;
      try {
        extracted = extractImageElementRgba(imgEl);
      } catch {
        try {
          const dataUrl = await blobUrlToDataUrl(imgEl.currentSrc || imgEl.src, lang);
          const cleanImg = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("decode failed"));
            el.src = dataUrl;
          });
          if (ocrReqSeqRef.current !== reqSeq) return;
          extracted = extractImageElementRgba(cleanImg);
        } catch {
          extracted = null;
        }
      }
      if (ocrReqSeqRef.current !== reqSeq) return;
      if (!extracted) {
        setOcrScanning(false);
        if (forceRun) onNotify?.(t("captureOcrEmpty"));
        return;
      }

      try {
        const res = await bridge.captureOcrRgba(
          extracted.width,
          extracted.height,
          extracted.rgba,
          undefined,
          forceRun ? "local_vi" : "local_vi_installed_only",
        );
        if (ocrReqSeqRef.current !== reqSeq) return;
        sharedLightboxOcrCache.set(activeImageKey, res);
        setOcrResult(res);
        if (res.local_vi_installed) {
          setLocalViInstalled(true);
        }
        if (forceRun && res.warning) {
          onNotify?.(res.warning);
        }
        onReady?.(res);
      } catch (err) {
        if (ocrReqSeqRef.current !== reqSeq) return;
        if (forceRun) {
          onNotify?.(String(err));
        }
      } finally {
        if (ocrReqSeqRef.current === reqSeq) {
          setOcrScanning(false);
        }
      }
    },
    [activeImageKey, isVideoItem, isLocked, lang, onNotify, t],
  );

  const getMetrics = useCallback(() => {
    const stage = stageRef.current;
    const img = stage?.querySelector("img") ?? null;
    return {
      stageW: stage?.clientWidth ?? 0,
      stageH: stage?.clientHeight ?? 0,
      imgW: img?.offsetWidth ?? 0,
      imgH: img?.offsetHeight ?? 0,
    };
  }, []);

  const applyZoom = useCallback(
    (targetZoom: number, clientX?: number, clientY?: number) => {
      const oldZoom = zoomRef.current;
      const nextZoom = clampLightboxZoom(targetZoom);
      if (nextZoom <= 1) {
        setZoom(nextZoom);
        setPan({ x: 0, y: 0 });
        return;
      }
      const { stageW, stageH, imgW, imgH } = getMetrics();
      let anchorPan = panRef.current;
      if (typeof clientX === "number" && typeof clientY === "number" && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect();
        const cursorOffsetX = clientX - (rect.left + rect.width / 2);
        const cursorOffsetY = clientY - (rect.top + rect.height / 2);
        anchorPan = zoomAroundPoint(panRef.current, oldZoom, nextZoom, cursorOffsetX, cursorOffsetY);
      }
      const clamped = clampLightboxPan(
        anchorPan.x,
        anchorPan.y,
        nextZoom,
        stageW,
        stageH,
        imgW,
        imgH,
        rotationRef.current,
      );
      setZoom(nextZoom);
      setPan(clamped);
    },
    [getMetrics],
  );

  const goPrev = useCallback(() => {
    if (hasPrev && activeIndex !== null) onIndexChange(activeIndex - 1);
  }, [hasPrev, activeIndex, onIndexChange]);

  const goNext = useCallback(() => {
    if (hasNext && activeIndex !== null) onIndexChange(activeIndex + 1);
  }, [hasNext, activeIndex, onIndexChange]);

  useLayoutEffect(() => {
    videoRef.current = null;
    ocrReqSeqRef.current += 1;
    ocrStartedRef.current = false;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragging(false);
    dragRef.current.active = false;
    suppressClickRef.current = false;
    selectingTextRef.current = false;
    backdrop.cancel();
    setSelectedText("");
    setRotation(0);
    setCopied(false);
    setTextCopied(false);
    setContextMenu(null);
    setHighlightOcrBoxes(false);
    setOcrScanning(false);
    setImageReadyKey("");
    setImageFailed(false);
    setImageRetryKey(0);
    setImgNaturalSize({ w: 0, h: 0 });
    const cached = activeImageKey ? sharedLightboxOcrCache.get(activeImageKey) : null;
    setOcrResult(cached);
    return () => {
      ocrReqSeqRef.current += 1;
      videoRef.current = null;
    };
  }, [activeIndex, current?.url, activeImageKey, backdrop]);

  useLayoutEffect(() => {
    if (!isLocked) return;
    setSelectedText("");
    setContextMenu(null);
    backdrop.cancel();
    ocrReqSeqRef.current += 1;
    ocrStartedRef.current = false;
    setOcrScanning(false);
    if (videoRef.current && !videoRef.current.paused) {
      try {
        videoRef.current.pause();
      } catch {}
    }
  }, [isLocked, backdrop]);

  useEffect(() => {
    if (!valid || isLocked || isVideoItem || !isTauri()) return;
    let alive = true;
    const unlistenPromise = listen<LocalOcrDownloadProgressDto>(
      "teza://local-ocr-progress",
      ({ payload }) => {
        if (!alive || !payload) return;
        if (payload.stage === "ready") {
          setLocalViInstalled(true);
        }
      },
    ).catch(() => undefined);

    void bridge
      .captureLocalOcrStatus()
      .then((st) => {
        if (!alive) return;
        if (st?.installed) {
          setLocalViInstalled(true);
          return;
        }
        setLocalViInstalled(false);
        void bridge
          .captureLocalOcrInstall()
          .then((next) => {
            if (alive && next?.installed) {
              setLocalViInstalled(true);
            }
          })
          .catch(() => {});
      })
      .catch(() => {});

    return () => {
      alive = false;
      void unlistenPromise.then((stop) => stop?.());
    };
  }, [valid, isLocked, isVideoItem]);

  useEffect(() => {
    if (!valid || isLocked || !activeImageKey || ocrResult) return;
    if (
      !shouldAutoScanLightboxImage({
        isVideo: isVideoItem,
        imageLoaded: imageReadyKey === activeImageKey,
        scanStarted: ocrStartedRef.current,
        localViInstalled,
        textLayerEnabled,
      })
    ) {
      return;
    }
    const cached = sharedLightboxOcrCache.get(activeImageKey);
    if (cached) {
      setOcrResult(cached);
      return;
    }
    const scheduledAt = ocrReqSeqRef.current;
    const timer = window.setTimeout(() => {
      if (scheduledAt === ocrReqSeqRef.current) {
        void runLightboxOcr(false);
      }
    }, LIGHTBOX_OCR_AUTO_SCAN_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [
    valid,
    isLocked,
    activeImageKey,
    isVideoItem,
    imageReadyKey,
    localViInstalled,
    textLayerEnabled,
    ocrResult,
    runLightboxOcr,
  ]);

  useEffect(() => {
    if (!valid || isVideoItem || isLocked) return;
    const updateSelection = () => {
      if (!selectingTextRef.current) {
        setSelectedText(extractSelectedTextInsideContainer(ocrOverlayRef.current));
      }
    };
    const finishSelection = () => {
      if (!selectingTextRef.current) return;
      selectingTextRef.current = false;
      suppressClickRef.current = true;
      updateSelection();
    };
    const cancel = () => {
      backdrop.cancel();
      finishSelection();
    };
    document.addEventListener("selectionchange", updateSelection);
    window.addEventListener("pointerup", finishSelection, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", cancel);
    return () => {
      document.removeEventListener("selectionchange", updateSelection);
      window.removeEventListener("pointerup", finishSelection, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", cancel);
    };
  }, [valid, isVideoItem, isLocked, backdrop]);

  useEffect(() => {
    return () => {
      if (textCopiedTimerRef.current !== null) {
        window.clearTimeout(textCopiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    window.addEventListener("click", dismiss);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (zoomRef.current <= 1) return;
    const { stageW, stageH, imgW, imgH } = getMetrics();
    setPan((prev) =>
      clampLightboxPan(prev.x, prev.y, zoomRef.current, stageW, stageH, imgW, imgH, rotation),
    );
  }, [rotation, getMetrics]);

  useEffect(() => {
    if (!dragging) return;
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag.active || e.pointerId !== drag.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > LIGHTBOX_DRAG_THRESHOLD) {
        drag.moved = true;
      }
      const { stageW, stageH, imgW, imgH } = getMetrics();
      setPan(
        clampLightboxPan(
          drag.startPanX + dx,
          drag.startPanY + dy,
          zoomRef.current,
          stageW,
          stageH,
          imgW,
          imgH,
          rotationRef.current,
        ),
      );
    };
    const finishDrag = (pointerId?: number) => {
      const drag = dragRef.current;
      if (!drag.active) return;
      if (typeof pointerId === "number" && pointerId !== drag.pointerId) return;
      if (drag.moved) suppressClickRef.current = true;
      drag.active = false;
      setDragging(false);
    };
    const onPointerUp = (e: PointerEvent) => finishDrag(e.pointerId);
    const onBlur = () => finishDrag();

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [dragging, getMetrics]);

  const canExport =
    isRemoteMediaUrl(normalizedUrl) ||
    isDataImageUrl(normalizedUrl) ||
    isDataUrl(normalizedUrl) ||
    (!isVideoItem && isBlobUrl(normalizedUrl));
  const canCopyImage =
    !isVideoItem &&
    (isRemoteMediaUrl(normalizedUrl) ||
      isDataImageUrl(normalizedUrl) ||
      isBlobUrl(normalizedUrl));

  const handleCopyImage = useCallback(async () => {
    if (!canCopyImage || copied) return;
    try {
      await copyImageReliable(normalizedUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      onNotify?.(String(err));
    }
  }, [canCopyImage, copied, normalizedUrl, onNotify]);

  const clearSelection = useCallback(() => {
    if (extractSelectedTextInsideContainer(ocrOverlayRef.current)) {
      window.getSelection()?.removeAllRanges();
    }
    setSelectedText("");
  }, []);

  const dismissLayer = useCallback((hadSelection = false) => {
    if (translationOpen) closeTranslation();
    else if (contextMenu) setContextMenu(null);
    else if (hadSelection || extractSelectedTextInsideContainer(ocrOverlayRef.current)) clearSelection();
    else onClose();
  }, [translationOpen, closeTranslation, contextMenu, clearSelection, onClose]);

  useEffect(() => {
    if (!valid || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (document.querySelector("[data-teza-download-dialog]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) dismissLayer();
        return;
      }
      if (translationOpen) return;
      const videoActive = isVideoItem || document.activeElement?.tagName === "VIDEO";
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "c" && !videoActive) {
        const selected = extractSelectedTextInsideContainer(ocrOverlayRef.current);
        if (selected) {
          e.preventDefault();
          e.stopPropagation();
          void copyOcrText(selected);
          return;
        }
        if (canCopyImage) {
          e.preventDefault();
          e.stopPropagation();
          void handleCopyImage();
          return;
        }
      }
      if (e.key === "ArrowLeft") {
        if (videoActive && !e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        goPrev();
      } else if (e.key === "ArrowRight") {
        if (videoActive && !e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        goNext();
      } else if (!videoActive && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        e.stopPropagation();
        if (!ocrResult && !ocrScanning) {
          setTextLayerEnabled(true);
          void runLightboxOcr(true);
        } else {
          setTextLayerEnabled((prev) => !prev);
          clearSelection();
        }
      } else if (!videoActive && (e.key === "+" || e.key === "=")) {
        e.preventDefault();
        e.stopPropagation();
        applyZoom(zoomRef.current + 0.25);
      } else if (!videoActive && e.key === "-") {
        e.preventDefault();
        e.stopPropagation();
        applyZoom(zoomRef.current - 0.25);
      } else if (!videoActive && e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        applyZoom(1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    valid,
    isLocked,
    isVideoItem,
    translationOpen,
    dismissLayer,
    clearSelection,
    canCopyImage,
    ocrResult,
    ocrScanning,
    goPrev,
    goNext,
    applyZoom,
    copyOcrText,
    handleCopyImage,
    runLightboxOcr,
  ]);

  const filmstripWindow = useMemo(
    () => computeFilmstripWindow(items.length, activeIndex ?? 0),
    [items.length, activeIndex],
  );

  useEffect(() => {
    if (!valid || items.length <= 1) return;
    activeThumbRef.current?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    });
  }, [valid, activeIndex, items.length]);

  if (!current) return null;

  const canTranslateAll = !isLocked && !imageFailed && !ocrScanning && imageReadyKey === activeImageKey;
  const translateSelection = (text: string) => {
    setContextMenu(null);
    if (!isLocked && text.trim()) translation.open("selection", text);
  };
  const translateAll = () => {
    setContextMenu(null);
    if (!canTranslateAll) return;
    const open = (result: OcrResultDto) => {
      if (result.text.trim()) translation.open("all", result.text);
      else onNotify?.(translation.labels.empty);
    };
    if (ocrResult) open(ocrResult);
    else {
      setTextLayerEnabled(true);
      void runLightboxOcr(true, open);
    }
  };

  const handleSaveAs = async () => {
    if (!canExport || saving) return;
    if (isVideoItem && isBlobUrl(normalizedUrl)) return;
    setSaving(true);
    try {
      const targetUrl =
        !isVideoItem && isBlobUrl(normalizedUrl)
          ? await blobUrlToDataUrl(normalizedUrl, lang)
          : normalizedUrl;
      await bridge.saveRemoteFile(
        targetUrl,
        current.previewOnly ? "teza-preview" : current.title || (isVideoItem ? "teza-video" : "teza-image"),
        undefined,
        {
          threadId: current.threadId,
          msgId: current.msgId,
          previewOnly: current.previewOnly,
        },
      );
    } catch (err) {
      onNotify?.(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleFloatVideoPip = () => {
    if (!isVideoItem || !onOpenVideoPip) return;
    const videoEl = videoRef.current?.isConnected ? videoRef.current : null;
    const currentTime = videoEl?.currentTime ?? current.initialTime ?? 0;
    const autoPlay = videoEl ? !videoEl.paused : true;
    if (videoEl && !videoEl.paused) {
      videoEl.pause();
    }
    onOpenVideoPip(current, currentTime, autoPlay);
  };

  return (
    <div
      role="dialog"
      aria-modal={!standaloneWindow}
      data-teza-lightbox="true"
      className={
        standaloneWindow
          ? "flex h-screen w-screen flex-col bg-[#0b0e14]"
          : "fixed inset-x-0 top-9 bottom-0 z-[65] flex flex-col bg-black/90 backdrop-blur-sm"
      }
      onClick={(e) => {
        if (isLocked || translationOpen || document.querySelector("[data-teza-download-dialog]")) return;
        if (isVideoItem) {
          if (!standaloneWindow) onClose();
          return;
        }
        const click = backdrop.consume();
        if (click && e.target === stageRef.current && !suppressClickRef.current) {
          dismissLayer(click.hadSelection);
        }
      }}
    >
      <div
        className="flex h-14 shrink-0 items-center justify-between gap-1 px-2 text-white md:gap-3 md:px-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {items.length > 1 && activeIndex !== null && (
            <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium text-white/85">
              {activeIndex + 1} / {items.length}
            </span>
          )}
          <span className="truncate text-sm font-medium">{current.title}</span>
        </div>

        <div className="flex shrink-0 items-center gap-1 lg:gap-1.5">
          {isVideoItem ? (
            onOpenVideoPip && (
              <button
                type="button"
                data-testid="lightbox-video-pip-btn"
                onClick={handleFloatVideoPip}
                title={t("videoPipFloatBtn")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/12 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
              >
                <PictureInPicture2 className="h-4 w-4" />
                <span>{t("videoPipFloatBtn")}</span>
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                disabled={zoom <= LIGHTBOX_MIN_ZOOM}
                onClick={() => applyZoom(zoom - 0.25)}
                title={t("zoomOutTitle")}
                className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"
              >
                <ZoomOut className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => applyZoom(1)}
                title="100%"
                className="w-12 rounded-md py-1 text-center text-xs font-mono text-white/75 hover:bg-white/10"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                disabled={zoom >= LIGHTBOX_MAX_ZOOM}
                onClick={() => applyZoom(zoom + 0.25)}
                title={t("zoomInTitle")}
                className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"
              >
                <ZoomIn className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                title={t("rotateTitle")}
                className="rounded-lg p-2 hover:bg-white/10"
              >
                <RotateCw className="h-5 w-5" />
              </button>
              <button
                type="button"
                data-testid="lightbox-livetext-toggle-btn"
                disabled={ocrScanning}
                onMouseEnter={() => {
                  if (ocrBoxes.length > 0 && textLayerEnabled) setHighlightOcrBoxes(true);
                }}
                onMouseLeave={() => setHighlightOcrBoxes(false)}
                onClick={() => {
                  if (!ocrResult && !ocrScanning) {
                    setTextLayerEnabled(true);
                    void runLightboxOcr(true);
                  } else {
                    setTextLayerEnabled((prev) => !prev);
                    setHighlightOcrBoxes(false);
                    clearSelection();
                  }
                }}
                title={
                  ocrScanning
                    ? t("lightboxLiveTextScanningTitle")
                    : !ocrResult && !localViInstalled
                      ? t("lightboxLiveTextScanNowTitle")
                      : textLayerEnabled
                        ? t("lightboxLiveTextToggleOnTitle")
                        : t("lightboxLiveTextToggleOffTitle")
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                  textLayerEnabled && ocrBoxes.length > 0
                    ? "bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/45 hover:bg-sky-500/35"
                    : "text-white/80 hover:bg-white/10"
                }`}
              >
                {ocrScanning ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ScanText className="h-4 w-4" />
                )}
                {ocrBoxes.length > 0 && textLayerEnabled && (
                  <span className="hidden xl:inline">
                    {t("lightboxLiveTextFoundCount", { count: ocrBoxes.length })}
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="lightbox-translate-all-btn"
                title={translation.labels.all}
                aria-label={translation.labels.all}
                disabled={!canTranslateAll}
                onClick={translateAll}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/12 px-2 py-1.5 text-xs font-medium transition hover:bg-white/20 disabled:opacity-50"
              >
                <Languages className="h-4 w-4" />
                <span className="hidden md:inline">{translation.labels.all}</span>
              </button>
              {ocrResult?.text && textLayerEnabled && (
                <button
                  type="button"
                  data-testid="lightbox-livetext-copy-all-btn"
                  onClick={() => void copyOcrText(ocrResult.text)}
                  title={t("lightboxLiveTextCopyAllBtn")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/12 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
                >
                  {textCopied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <FileText className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden lg:inline">{t("lightboxLiveTextCopyAllBtn")}</span>
                </button>
              )}
            </>
          )}
          {onJumpToMessage && current.msgId && (
            <button
              type="button"
              onClick={() => {
                if (!standaloneWindow) {
                  onClose();
                }
                onJumpToMessage(current);
              }}
              title={t("drawerCtxJumpToMsg")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/12 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
            >
              <CornerUpLeft className="h-4 w-4" />
              <span className="hidden lg:inline">{t("drawerCtxJumpToMsg")}</span>
            </button>
          )}
          {standaloneWindow && onToggleAlwaysOnTop && (
            <button
              type="button"
              data-testid="media-viewer-pin-btn"
              onClick={onToggleAlwaysOnTop}
              title={alwaysOnTop ? t("mediaViewerUnpinTitle") : t("mediaViewerPinTitle")}
              className={`rounded-lg p-2 transition ${
                alwaysOnTop
                  ? "bg-sky-500/30 text-sky-200 ring-1 ring-sky-400/55 hover:bg-sky-500/40"
                  : "hover:bg-white/10"
              }`}
            >
              {alwaysOnTop ? <PinOff className="h-5 w-5" /> : <Pin className="h-5 w-5" />}
            </button>
          )}
          {canCopyImage && (
            <button
              type="button"
              onClick={() => void handleCopyImage()}
              title={t("copyImageClipboardTitle")}
              className="rounded-lg p-2 hover:bg-white/10"
            >
              {copied ? (
                <Check className="h-5 w-5 text-emerald-400" />
              ) : (
                <Copy className="h-5 w-5" />
              )}
            </button>
          )}
          {canExport && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveAs()}
              title={isVideoItem ? t("saveVideoMenu") : t(current.previewOnly ? "drawerSavePreview" : "saveImageLocalTitle")}
              className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-50"
            >
              <Download className="h-5 w-5" />
            </button>
          )}
          {!standaloneWindow && (
            <button onClick={onClose} title={t("close")} className="rounded-lg p-2 hover:bg-white/10">
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={stageRef}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-6 select-none ${
          translationOpen ? "lg:mr-[25rem]" : ""
        }`}
        onPointerMove={backdrop.move}
        onPointerUp={backdrop.end}
        onPointerLeave={backdrop.cancel}
        onWheel={(e) => {
          if (isVideoItem || (e.target as Element).closest("[data-teza-floating-popup]")) return;
          backdrop.cancel();
          e.stopPropagation();
          applyZoom(e.deltaY < 0 ? zoom + 0.2 : zoom - 0.2, e.clientX, e.clientY);
        }}
        onPointerDown={(e) => {
          if (isVideoItem || isLocked || translationOpen) return;
          const target = e.target as Element;
          const hadSelection = !!extractSelectedTextInsideContainer(ocrOverlayRef.current);
          backdrop.begin(e, hadSelection);
          if (e.button === 2 && hadSelection) e.preventDefault();
          if (!e.isPrimary || e.button !== 0) return;
          suppressClickRef.current = false;
          if (target.closest("button, [data-teza-floating-popup]")) return;
          if (contextMenu) {
            e.preventDefault();
            return;
          }
          if (target.closest('[data-ocr-text-box="true"]')) {
            selectingTextRef.current = true;
            setSelectedText("");
            return;
          }
          if (hadSelection) e.preventDefault();
          if (zoom <= 1) return;
          e.preventDefault();
          dragRef.current = {
            active: true,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startPanX: panRef.current.x,
            startPanY: panRef.current.y,
            moved: false,
          };
          setDragging(true);
        }}
      >
        {hasPrev && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            title={t("prevPhotoTitle")}
            className="absolute left-4 z-10 rounded-full bg-black/55 p-3 text-white transition hover:bg-black/80"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        {isVideoItem ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full max-w-full items-center justify-center"
          >
            <RelayVideo
              key={`${normalizedUrl}:${current.msgId ?? ""}`}
              controls
              autoPlay
              playsInline
              preload="metadata"
              priority="urgent"
              src={normalizedUrl}
              poster={current.thumbUrl ? normalizeMediaRequestUrl(current.thumbUrl) || undefined : undefined}
              threadId={current.threadId}
              msgId={current.msgId}
              onLoadedMetadata={(e) => {
                videoRef.current = e.currentTarget;
                if (
                  typeof current.initialTime === "number" &&
                  Number.isFinite(current.initialTime) &&
                  current.initialTime > 0
                ) {
                  try {
                    e.currentTarget.currentTime = current.initialTime;
                  } catch {
                  }
                }
              }}
              onPlay={(e) => {
                videoRef.current = e.currentTarget;
              }}
              className="max-h-[calc(100vh-11rem)] max-w-[90vw] rounded-xl bg-black shadow-2xl"
            />
          </div>
        ) : (
          <div
            key={`${activeIndex}|${activeImageKey}`}
            style={{
              transform: translationOpen
                ? `rotate(${rotation}deg)`
                : `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom}) rotate(${rotation}deg)`,
            }}
            className={`relative inline-block leading-none ${
              dragging || translationOpen ? "" : "transition-transform duration-150"
            }`}
            onContextMenu={(e) => {
              if (isLocked || translationOpen || imageFailed) return;
              e.preventDefault();
              e.stopPropagation();
              const sel = extractSelectedTextInsideContainer(ocrOverlayRef.current);
              setContextMenu({
                x: Math.max(8, Math.min(e.clientX, window.innerWidth - 256)),
                y: Math.max(8, Math.min(e.clientY, window.innerHeight - 288)),
                selectedText: sel,
              });
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (contextMenu) {
                setContextMenu(null);
                return;
              }
              if ((e.target as Element).closest('[data-ocr-text-box="true"]') || suppressClickRef.current) return;
              if (extractSelectedTextInsideContainer(ocrOverlayRef.current)) {
                clearSelection();
                return;
              }
              if (zoom > 1) {
                applyZoom(1);
              } else {
                applyZoom(2, e.clientX, e.clientY);
              }
            }}
          >
            {imageFailed ? (
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/15 bg-white/5 px-8 py-6 text-center text-white/85"
              >
                <span className="text-sm font-medium">{t("mediaViewerImageLoadFailed")}</span>
                <button
                  type="button"
                  onClick={() => {
                    setImageFailed(false);
                    setImageRetryKey((k) => k + 1);
                  }}
                  className="rounded-lg bg-white/15 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-white/25"
                >
                  {t("retryShort")}
                </button>
              </div>
            ) : (
              <RelayImage
                src={normalizedUrl}
                priority="urgent"
                mediaKind={current.previewOnly ? "thumb" : "image"}
                threadId={current.threadId}
                msgId={current.msgId}
                retryKey={imageRetryKey}
                alt={current.title}
                referrerPolicy="no-referrer"
                draggable={false}
                onFallbackFail={() => setImageFailed(true)}
                onLoad={(e) => {
                  setImageFailed(false);
                  const el = e.currentTarget;
                  if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                    setImgNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                    setImageReadyKey(activeImageKey);
                  }
                }}
                className={`block max-h-[calc(100vh-11rem)] max-w-[calc(100vw-4rem)] h-auto w-auto rounded-lg shadow-2xl select-none ${
                  zoom > 1 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in"
                } ${translationOpen ? (rotation % 180 === 0
                  ? "lg:max-w-[calc(100vw-29rem)]"
                  : "lg:max-h-[calc(100vw-29rem)] lg:max-w-[calc(100vh-11rem)]") : ""}`}
              />
            )}
            {textLayerEnabled &&
              ocrBoxes.length > 0 &&
              imgNaturalSize.w > 0 &&
              imgNaturalSize.h > 0 && (
                <svg
                  ref={ocrOverlayRef}
                  data-testid="lightbox-ocr-layer"
                  viewBox={`0 0 ${imgNaturalSize.w} ${imgNaturalSize.h}`}
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                >
                  {ocrBoxes.map((box, idx) => {
                    const bx = box.x * imgNaturalSize.w;
                    const by = box.y * imgNaturalSize.h;
                    const bw = Math.max(4, box.width * imgNaturalSize.w);
                    const bh = Math.max(8, box.height * imgNaturalSize.h);
                    return (
                      <g key={`${idx}-${box.x.toFixed(3)}-${box.y.toFixed(3)}`}>
                        {highlightOcrBoxes && (
                          <rect
                            x={bx}
                            y={by}
                            width={bw}
                            height={bh}
                            rx={Math.max(2, bh * 0.12)}
                            fill="rgba(0, 145, 255, 0.16)"
                            stroke="rgba(56, 189, 248, 0.7)"
                            strokeWidth={Math.max(1, imgNaturalSize.w * 0.0014)}
                            pointerEvents="none"
                          />
                        )}
                        <text
                          data-ocr-text-box="true"
                          x={bx}
                          y={by + bh * 0.82}
                          fontSize={Math.max(8, bh * 0.84)}
                          textLength={bw}
                          lengthAdjust="spacingAndGlyphs"
                          className="teza-lightbox-ocr-text"
                        >
                          {box.text}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
          </div>
        )}

        {selectedText && textLayerEnabled && !isLocked && !contextMenu && !translationOpen && (
          <div
            data-teza-floating-popup="true"
            data-testid="lightbox-selection-actions"
            className="absolute bottom-4 z-20 flex items-center gap-1 rounded-xl border p-1 text-[13px] shadow-xl"
            style={{ background: "var(--bg-panel-solid)", color: "var(--text-primary)", borderColor: "var(--border-subtle)" }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-medium hover:brightness-110"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              onClick={() => translateSelection(selectedText)}
            >
              <Languages className="h-4 w-4" />
              {translation.labels.selection}
            </button>
            <button
              type="button"
              className="hover-menu rounded-lg p-2"
              title={t("lightboxLiveTextCopySelectedMenu")}
              onClick={() => void copyOcrText(selectedText)}
            >
              {textCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
            <button type="button" className="hover-menu rounded-lg p-2" title={t("close")} onClick={clearSelection}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {textCopied && (
          <div
            role="status"
            className="pointer-events-none fixed bottom-20 left-1/2 z-[72] -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full bg-emerald-600/95 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xl"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{t("lightboxLiveTextCopiedToast")}</span>
          </div>
        )}

        {contextMenu && !isVideoItem && (
          <div
            data-teza-floating-popup="true"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            className="fixed z-[70] max-h-[calc(100vh-1rem)] w-60 overflow-y-auto rounded-xl py-1 shadow-2xl"
            style={{
              left: `${contextMenu.x}px`,
              top: `${contextMenu.y}px`,
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {contextMenu.selectedText && (
              <button
                type="button"
                onClick={() => translateSelection(contextMenu.selectedText)}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] font-medium"
              >
                <Languages className="h-3.5 w-3.5" />
                {translation.labels.selection}
              </button>
            )}
            <button
              type="button"
              disabled={!canTranslateAll}
              onClick={translateAll}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] disabled:opacity-50"
            >
              <Languages className="h-3.5 w-3.5" />
              {translation.labels.all}
            </button>
            {contextMenu.selectedText && (
              <button
                type="button"
                onClick={() => {
                  const sel = contextMenu.selectedText;
                  setContextMenu(null);
                  void copyOcrText(sel);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] font-medium"
                style={{ color: "var(--accent)" }}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>{t("lightboxLiveTextCopySelectedMenu")}</span>
              </button>
            )}
            {ocrResult?.text && (
              <button
                type="button"
                onClick={() => {
                  const full = ocrResult.text;
                  setContextMenu(null);
                  void copyOcrText(full);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <ScanText className="h-3.5 w-3.5" />
                <span>{t("lightboxLiveTextCopyAllBtn")}</span>
              </button>
            )}
            {canExport && (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setContextMenu(null);
                  void handleSaveAs();
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t(current.previewOnly ? "drawerSavePreview" : "saveImageMenu")}</span>
              </button>
            )}
            {canCopyImage && (
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  void handleCopyImage();
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>{t("copyImage")}</span>
              </button>
            )}
            {onJumpToMessage && current.msgId && (
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  if (!standaloneWindow) {
                    onClose();
                  }
                  onJumpToMessage(current);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <CornerUpLeft className="h-3.5 w-3.5" />
                <span>{t("drawerCtxJumpToMsg")}</span>
              </button>
            )}
          </div>
        )}

        {hasNext && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            title={t("nextPhotoTitle")}
            className="absolute right-4 z-10 rounded-full bg-black/55 p-3 text-white transition hover:bg-black/80"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>

      {translationOpen && (
        <OcrTranslationPanel translation={translation} onOpenAiSetup={onOpenAiSetup} placement="right" />
      )}

      {items.length > 1 && (
        <div
          data-testid="lightbox-filmstrip"
          aria-label={t("lightboxFilmstripAria")}
          onClick={(e) => e.stopPropagation()}
          onWheel={(e) => {
            if (!filmstripRef.current) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.stopPropagation();
              filmstripRef.current.scrollLeft += e.deltaY;
            }
          }}
          className="shrink-0 border-t border-white/10 bg-black/55 px-4 py-2.5 backdrop-blur-md"
        >
          <div
            ref={filmstripRef}
            className="mx-auto flex max-w-4xl items-center gap-2 overflow-x-auto px-1 py-0.5"
          >
            {items.slice(filmstripWindow.start, filmstripWindow.end).map((item, offset) => {
              const idx = filmstripWindow.start + offset;
              const isActive = idx === activeIndex;
              const thumbUrl = normalizeMediaRequestUrl(item.url);
              const videoThumbUrl = item.thumbUrl ? normalizeMediaRequestUrl(item.thumbUrl) : "";
              const isThumbVideo = item.kind === "video";
              return (
                <button
                  key={`${item.msgId ?? idx}-${idx}`}
                  ref={isActive ? activeThumbRef : undefined}
                  type="button"
                  data-testid={`lightbox-thumb-${idx}`}
                  aria-current={isActive ? "true" : undefined}
                  title={item.title || t("lightboxFilmstripItemTitle", { index: idx + 1 })}
                  onClick={() => onIndexChange(idx)}
                  className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-lg transition-all duration-150 ${
                    isActive
                      ? "scale-105 opacity-100 ring-2 shadow-lg"
                      : "opacity-55 hover:opacity-90"
                  }`}
                  style={
                    isActive
                      ? { ["--tw-ring-color" as string]: "var(--accent)" }
                      : undefined
                  }
                >
                  {isThumbVideo ? (
                    <div className="relative flex h-full w-full items-center justify-center bg-slate-900 text-white">
                      {videoThumbUrl && (
                        <RelayImage
                          src={videoThumbUrl}
                          mediaKind="thumb"
                          threadId={item.threadId}
                          msgId={item.msgId}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-cover opacity-80"
                        />
                      )}
                      <span className="relative z-10 flex h-6 w-6 items-center justify-center rounded-full bg-black/55">
                        <Play className="h-3.5 w-3.5 fill-white" />
                      </span>
                    </div>
                  ) : (
                    <RelayImage
                      src={thumbUrl}
                      mediaKind={item.previewOnly ? "thumb" : "image"}
                      threadId={item.threadId}
                      msgId={item.msgId}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
