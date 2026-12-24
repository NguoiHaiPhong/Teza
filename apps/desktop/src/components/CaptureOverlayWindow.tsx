import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  Circle,
  Copy,
  Download,
  Forward,
  Grid3x3,
  Highlighter,
  Loader2,
  MoveUpRight,
  Paperclip,
  Pencil,
  Pin,
  Redo2,
  ScanText,
  Send,
  Sparkles,
  Square,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useCaptureOcr } from "../hooks/useCaptureOcr";
import { useCaptureTranslation } from "../hooks/useOcrTranslation";
import { CaptureTranslationButtons, OcrTranslationPanel } from "./OcrTranslationPanel";
import { applyWindowTheme, watchWindowTheme } from "../utils/theme";
import { useI18n } from "../i18n";
import type { DesktopCaptureSessionDto } from "../types";
import {
  computeBottomActionToolbarLayout,
  computeMagnifierPosition,
  computeOcrPopoverPosition,
  computeRightDrawingToolbarLayout,
  findMonitorBoxForPoint,
  findSnappedWindowRect,
  rgbToHex,
} from "../utils/captureOverlay";
import { copyTextReliable } from "../utils/clipboard";
import { buildTezaLocalAttachmentUrl, getMediaProtocolToken } from "../utils/mediaCache";
import {
  type AnnotationOp,
  buildScreenshotFileName,
  clampCropRect,
  type CropHandle,
  type CropRect,
  type EditorTool,
  normalizeRect,
  renderAnnotatedCanvas,
  resizeCropRect,
} from "../utils/screenshotEditor";
import { isImeComposingEvent } from "../utils/searchNormalize";

type DrawTool = Exclude<EditorTool, "crop">;

interface AnnotationHistory {
  ops: AnnotationOp[];
  past: AnnotationOp[][];
  future: AnnotationOp[][];
}

const EMPTY_HISTORY: AnnotationHistory = {
  ops: [],
  past: [],
  future: [],
};

const MAX_HISTORY_DEPTH = 100;

const COLORS = ["#ef4444", "#facc15", "#22c55e", "#0068ff", "#ffffff", "#111827"] as const;

const SIZE_PRESETS = [
  { id: "sm", label: "S", stroke: 3, wide: 14, font: 18, dot: 6 },
  { id: "md", label: "M", stroke: 5, wide: 22, font: 26, dot: 10 },
  { id: "lg", label: "L", stroke: 9, wide: 34, font: 38, dot: 14 },
] as const;

const HANDLES: { id: CropHandle; cursor: string; posClass: string }[] = [
  { id: "nw", cursor: "nwse-resize", posClass: "-left-[5px] -top-[5px]" },
  { id: "n", cursor: "ns-resize", posClass: "left-1/2 -top-[5px] -translate-x-1/2" },
  { id: "ne", cursor: "nesw-resize", posClass: "-right-[5px] -top-[5px]" },
  { id: "e", cursor: "ew-resize", posClass: "-right-[5px] top-1/2 -translate-y-1/2" },
  { id: "se", cursor: "nwse-resize", posClass: "-bottom-[5px] -right-[5px]" },
  { id: "s", cursor: "ns-resize", posClass: "left-1/2 -bottom-[5px] -translate-x-1/2" },
  { id: "sw", cursor: "nesw-resize", posClass: "-bottom-[5px] -left-[5px]" },
  { id: "w", cursor: "ew-resize", posClass: "-left-[5px] top-1/2 -translate-y-1/2" },
];

type DragState =
  | null
  | { kind: "idle-press"; startPx: number; startPy: number; snapCandidate: CropRect | null }
  | { kind: "select-draw"; startPx: number; startPy: number }
  | { kind: "handle"; handle: CropHandle; startPx: number; startPy: number; orig: CropRect }
  | { kind: "draw-op" };

export function CaptureOverlayWindow() {
  const { t } = useI18n();
  useLayoutEffect(watchWindowTheme, []);

  const [session, setSession] = useState<DesktopCaptureSessionDto | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1920,
    h: typeof window !== "undefined" ? window.innerHeight : 1080,
  }));

  const [cursorPx, setCursorPx] = useState({ x: 0, y: 0 });
  const [selection, setSelection] = useState<CropRect | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [resizingHandle, setResizingHandle] = useState(false);
  const [activeTool, setActiveTool] = useState<DrawTool | null>(null);
  const [color, setColor] = useState<string>(COLORS[0]);
  const [sizeIdx, setSizeIdx] = useState<number>(1);
  const [history, setHistory] = useState<AnnotationHistory>(EMPTY_HISTORY);
  const [activeOp, setActiveOp] = useState<AnnotationOp | null>(null);
  const [textDraft, setTextDraft] = useState<{
    px: number;
    py: number;
    value: string;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const ocrExtractRef = useRef<() => { width: number; height: number; rgba: Uint8Array } | null>(
    () => null,
  );
  const {
    ocrOpen,
    ocrLoading,
    ocrResult,
    ocrText,
    setOcrText,
    ocrLang,
    ocrMode,
    ocrError,
    localOcrProgress,
    runOcr,
    closeOcr,
    resetOcr,
  } = useCaptureOcr(() => ocrExtractRef.current());
  const translation = useCaptureTranslation(
    session?.session_id ?? "",
    ocrText,
    !session || !ocrOpen || ocrLoading || Boolean(ocrError),
  );
  const { isOpen: translating, close: closeTranslation } = translation;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<DragState>(null);
  const activeOpRef = useRef<AnnotationOp | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [pixelHex, setPixelHex] = useState("#000000");

  const ops = history.ops;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMsg(null);
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.style.background = "#0b101b";
    document.body.style.background = "#0b101b";
    document.body.style.overflow = "hidden";
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const releaseCanvasBacking = useCallback(() => {
    const src = sourceCanvasRef.current;
    if (src) {
      src.width = 0;
      src.height = 0;
      sourceCanvasRef.current = null;
    }
    const stage = stageCanvasRef.current;
    if (stage) {
      stage.width = 0;
      stage.height = 0;
    }
    const loupe = loupeCanvasRef.current;
    if (loupe) {
      loupe.width = 0;
      loupe.height = 0;
    }
  }, []);

  const applyNewSession = useCallback((next: DesktopCaptureSessionDto | null) => {
    dragRef.current = null;
    activeOpRef.current = null;
    setIsDragging(false);
    setResizingHandle(false);
    setSelection(null);
    setActiveTool(null);
    setHistory(EMPTY_HISTORY);
    setActiveOp(null);
    setTextDraft(null);
    setBusyAction(null);
    setToastMsg(null);
    resetOcr();
    setImgEl((prev) => {
      if (prev) {
        prev.onload = null;
        prev.onerror = null;
        prev.src = "";
      }
      return null;
    });
    if (!next) {
      releaseCanvasBacking();
    }
    setSession(next);
    if (next) {
      applyWindowTheme(next.theme);
      setCursorPx({ x: next.initial_cursor_x, y: next.initial_cursor_y });
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      window.focus();
      window.setTimeout(() => rootRef.current?.focus({ preventScroll: true }), 10);
    }
  }, [resetOcr, releaseCanvasBacking]);

  useEffect(() => {
    let disposed = false;
    void getMediaProtocolToken();
    void bridge
      .captureOverlayGetSession()
      .then((sess) => {
        if (!disposed && sess) {
          applyNewSession(sess);
        }
      })
      .catch(() => undefined);

    let unlistenSession: (() => void) | null = null;
    let unlistenClear: (() => void) | null = null;
    void listen<DesktopCaptureSessionDto>("teza://capture-session", (ev) => {
      if (!disposed && ev.payload) {
        applyNewSession(ev.payload);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenSession = fn;
      }
    });
    void listen("teza://capture-clear", () => {
      if (!disposed) {
        applyNewSession(null);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenClear = fn;
      }
    });

    return () => {
      disposed = true;
      unlistenSession?.();
      unlistenClear?.();
      releaseCanvasBacking();
    };
  }, [applyNewSession, releaseCanvasBacking]);

  useEffect(() => {
    if (!session?.image_path) return;
    let cancelled = false;
    const sid = session.session_id;
    const targetVw = session.vw;
    const targetVh = session.vh;
    void buildTezaLocalAttachmentUrl(session.image_path)
      .then((url) => {
        if (cancelled) return;
        if (!url) {
          showToast(t("screenshotLoadFailed"));
          void bridge.captureOverlayReady(sid).catch(() => undefined);
          return;
        }
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          if (cancelled) return;
          const drawW = img.naturalWidth || targetVw;
          const drawH = img.naturalHeight || targetVh;
          const off = document.createElement("canvas");
          off.width = drawW;
          off.height = drawH;
          const offCtx = off.getContext("2d", { willReadFrequently: true });
          if (offCtx) {
            offCtx.drawImage(img, 0, 0);
          }
          sourceCanvasRef.current = off;

          const stage = stageCanvasRef.current;
          if (stage && drawW > 0 && drawH > 0) {
            if (stage.width !== drawW || stage.height !== drawH) {
              stage.width = drawW;
              stage.height = drawH;
            }
            const stageCtx = stage.getContext("2d", { willReadFrequently: true });
            if (stageCtx) {
              stageCtx.clearRect(0, 0, drawW, drawH);
              stageCtx.drawImage(img, 0, 0, drawW, drawH);
              stageCtx.fillStyle = "rgba(8, 13, 24, 0.48)";
              stageCtx.fillRect(0, 0, drawW, drawH);
            }
          }

          setViewport({ w: window.innerWidth, h: window.innerHeight });
          setImgEl(img);
          void bridge.captureOverlayReady(sid).catch(() => undefined);
          window.focus();
          window.setTimeout(() => rootRef.current?.focus({ preventScroll: true }), 20);
        };
        img.onerror = () => {
          if (!cancelled) {
            showToast(t("screenshotLoadFailed"));
            void bridge.captureOverlayReady(sid).catch(() => undefined);
          }
        };
        img.src = url;
      })
      .catch(() => {
        if (!cancelled) {
          showToast(t("screenshotLoadFailed"));
          void bridge.captureOverlayReady(sid).catch(() => undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session?.session_id, session?.image_path, session?.vw, session?.vh, showToast, t]);

  const vw = session?.vw ?? viewport.w;
  const vh = session?.vh ?? viewport.h;
  const scaleX = vw > 0 ? viewport.w / vw : 1;
  const scaleY = vh > 0 ? viewport.h / vh : 1;

  const clientToPhysical = useCallback(
    (clientX: number, clientY: number) => ({
      px: Math.max(0, Math.min(vw, (clientX / Math.max(1, viewport.w)) * vw)),
      py: Math.max(0, Math.min(vh, (clientY / Math.max(1, viewport.h)) * vh)),
    }),
    [vw, vh, viewport.w, viewport.h],
  );

  const physToCss = useCallback(
    (rect: CropRect) => ({
      x: rect.x * scaleX,
      y: rect.y * scaleY,
      w: rect.w * scaleX,
      h: rect.h * scaleY,
    }),
    [scaleX, scaleY],
  );

  const snappedWindow = useMemo(() => {
    if (!session || selection || isDragging) return null;
    return findSnappedWindowRect(session.window_rects, cursorPx.x, cursorPx.y);
  }, [session, selection, isDragging, cursorPx.x, cursorPx.y]);

  const activeHighlightRect: CropRect | null = useMemo(() => {
    if (selection) return selection;
    if (snappedWindow) {
      return {
        x: snappedWindow.x,
        y: snappedWindow.y,
        w: snappedWindow.w,
        h: snappedWindow.h,
      };
    }
    return null;
  }, [selection, snappedWindow]);

  const activeMonitorInfo = useMemo(() => {
    if (!session) {
      return { box: { x: 0, y: 0, w: vw, h: vh }, index: 0 };
    }
    const refX = selection ? selection.x + selection.w / 2 : cursorPx.x;
    const refY = selection ? selection.y + selection.h / 2 : cursorPx.y;
    return findMonitorBoxForPoint(session.monitors, session.vx, session.vy, vw, vh, refX, refY);
  }, [session, selection, cursorPx.x, cursorPx.y, vw, vh]);

  const activeMonitorCss = useMemo(
    () => ({
      x: activeMonitorInfo.box.x * scaleX,
      y: activeMonitorInfo.box.y * scaleY,
      w: activeMonitorInfo.box.w * scaleX,
      h: activeMonitorInfo.box.h * scaleY,
    }),
    [activeMonitorInfo.box, scaleX, scaleY],
  );

  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas || !imgEl || vw <= 0 || vh <= 0) return;
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    ctx.clearRect(0, 0, vw, vh);
    ctx.drawImage(imgEl, 0, 0, vw, vh);
    ctx.fillStyle = "rgba(8, 13, 24, 0.48)";
    ctx.fillRect(0, 0, vw, vh);

    if (activeHighlightRect && activeHighlightRect.w >= 2 && activeHighlightRect.h >= 2) {
      const r = clampCropRect(activeHighlightRect, vw, vh, 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();

      if (selection) {
        const list = activeOp ? [...ops, activeOp] : ops;
        if (list.length > 0) {
          ctx.translate(r.x, r.y);
          renderAnnotatedCanvas(ctx, imgEl, r.w, r.h, list, r);
          if (activeOp?.kind === "mosaic") {
            const mx = Math.min(activeOp.x1, activeOp.x2) - r.x;
            const my = Math.min(activeOp.y1, activeOp.y2) - r.y;
            const mw = Math.abs(activeOp.x2 - activeOp.x1);
            const mh = Math.abs(activeOp.y2 - activeOp.y1);
            if (mw >= 2 && mh >= 2) {
              ctx.save();
              ctx.setLineDash([5, 4]);
              ctx.lineWidth = 1.5;
              ctx.strokeStyle = "rgba(56, 189, 248, 0.95)";
              ctx.strokeRect(mx, my, mw, mh);
              ctx.restore();
            }
          }
        } else {
          ctx.drawImage(imgEl, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
        }
      } else {
        ctx.drawImage(imgEl, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      }
      ctx.restore();
    }
  }, [imgEl, vw, vh, activeHighlightRect, selection, ops, activeOp]);

  const showLoupe = Boolean(
    imgEl &&
      session &&
      (!selection || (isDragging && (dragRef.current?.kind === "select-draw" || resizingHandle))),
  );

  useEffect(() => {
    if (!showLoupe) return;
    const loupe = loupeCanvasRef.current;
    const src = sourceCanvasRef.current;
    if (!loupe || !src) return;
    const ctx = loupe.getContext("2d");
    if (!ctx) return;

    const sampleW = 29;
    const sampleH = 19;
    const cx = Math.max(0, Math.min(vw - 1, Math.round(cursorPx.x)));
    const cy = Math.max(0, Math.min(vh - 1, Math.round(cursorPx.y)));
    const sx = cx - Math.floor(sampleW / 2);
    const sy = cy - Math.floor(sampleH / 2);

    ctx.fillStyle = "#0b101b";
    ctx.fillRect(0, 0, loupe.width, loupe.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, sx, sy, sampleW, sampleH, 0, 0, loupe.width, loupe.height);

    const midX = Math.floor(loupe.width / 2);
    const midY = Math.floor(loupe.height / 2);
    ctx.strokeStyle = "rgba(0, 104, 255, 0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(midX, 0);
    ctx.lineTo(midX, loupe.height);
    ctx.moveTo(0, midY);
    ctx.lineTo(loupe.width, midY);
    ctx.stroke();

    const srcCtx = src.getContext("2d", { willReadFrequently: true });
    if (srcCtx) {
      const px = srcCtx.getImageData(cx, cy, 1, 1).data;
      setPixelHex(rgbToHex(px[0], px[1], px[2]));
    }
  }, [showLoupe, cursorPx.x, cursorPx.y, vw, vh]);

  const pushAnnotationOp = useCallback((op: AnnotationOp) => {
    setHistory((prev) => ({
      ops: [...prev.ops, op],
      past: [...prev.past.slice(-(MAX_HISTORY_DEPTH - 1)), prev.ops],
      future: [],
    }));
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) return prev;
      return {
        ops: prev.past[prev.past.length - 1],
        past: prev.past.slice(0, -1),
        future: [...prev.future, prev.ops],
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) return prev;
      return {
        ops: prev.future[prev.future.length - 1],
        past: [...prev.past.slice(-(MAX_HISTORY_DEPTH - 1)), prev.ops],
        future: prev.future.slice(0, -1),
      };
    });
  }, []);

  const resScale = useMemo(() => {
    if (!selection) return 1;
    const longest = Math.max(selection.w, selection.h, 1);
    return Math.max(1, Math.min(2.2, longest / 1100));
  }, [selection]);

  const commitTextDraft = useCallback(() => {
    if (!textDraft || !selection) {
      setTextDraft(null);
      return;
    }
    const trimmed = textDraft.value.trim();
    if (trimmed) {
      const preset = SIZE_PRESETS[sizeIdx] ?? SIZE_PRESETS[1];
      const fontSize = Math.round(preset.font * resScale);
      pushAnnotationOp({
        kind: "text",
        color,
        fontSize,
        x: Math.max(selection.x + 6, Math.min(selection.x + selection.w - 24, textDraft.px)),
        y: Math.max(selection.y + 6, Math.min(selection.y + selection.h - fontSize - 4, textDraft.py)),
        text: trimmed,
      });
    }
    setTextDraft(null);
  }, [textDraft, selection, sizeIdx, resScale, color, pushAnnotationOp]);

  const renderExportRgba = useCallback(
    (rectOverride?: CropRect): {
      width: number;
      height: number;
      rgba: Uint8Array;
      rect: CropRect;
    } => {
      const targetRect = rectOverride ?? selection;
      if (!imgEl || !targetRect) {
        throw new Error("Chưa có vùng ảnh được chọn");
      }
      const rect = clampCropRect(targetRect, vw, vh, 2);
      const pendingTrimmed = textDraft?.value.trim() ?? "";
      const pendingOps: AnnotationOp[] =
        textDraft && pendingTrimmed
          ? [
              ...ops,
              {
                kind: "text",
                color,
                fontSize: Math.round((SIZE_PRESETS[sizeIdx] ?? SIZE_PRESETS[1]).font * resScale),
                x: Math.max(rect.x + 6, Math.min(rect.x + rect.w - 24, textDraft.px)),
                y: Math.max(rect.y + 6, Math.min(rect.y + rect.h - 24, textDraft.py)),
                text: pendingTrimmed,
              },
            ]
          : ops;

      const off = document.createElement("canvas");
      off.width = Math.max(1, rect.w);
      off.height = Math.max(1, rect.h);
      const ctx = off.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Không khởi tạo được bộ đệm xuất ảnh");
      renderAnnotatedCanvas(ctx, imgEl, off.width, off.height, pendingOps, rect);
      const imgData = ctx.getImageData(0, 0, off.width, off.height);
      return {
        width: off.width,
        height: off.height,
        rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
        rect,
      };
    },
    [imgEl, selection, vw, vh, textDraft, ops, color, sizeIdx, resScale],
  );
  ocrExtractRef.current = () => {
    if (!selection) return null;
    const { width, height, rgba } = renderExportRgba();
    return { width, height, rgba };
  };

  const resolveActionRect = useCallback((): CropRect | null => {
    if (selection && selection.w >= 2 && selection.h >= 2) return selection;
    if (snappedWindow && snappedWindow.w >= 12 && snappedWindow.h >= 12) {
      return {
        x: snappedWindow.x,
        y: snappedWindow.y,
        w: snappedWindow.w,
        h: snappedWindow.h,
      };
    }
    return null;
  }, [selection, snappedWindow]);

  const handleCancel = useCallback(async () => {
    if (busyAction) return;
    setBusyAction("cancel");
    try {
      await bridge.captureOverlayComplete({
        session_id: session?.session_id ?? "",
        action: "cancel",
      });
    } finally {
      setBusyAction(null);
    }
  }, [session, busyAction]);

  const handleCopyImage = useCallback(async () => {
    const targetRect = resolveActionRect();
    if (!session || !targetRect || busyAction) return;
    setBusyAction("copy");
    try {
      const { width, height, rgba } = renderExportRgba(targetRect);
      await bridge.captureCopyRgbaNative(width, height, rgba);
      await bridge.captureOverlayComplete({
        session_id: session.session_id,
        action: "copy",
        width,
        height,
      });
    } catch (err) {
      showToast(String(err));
    } finally {
      setBusyAction(null);
    }
  }, [session, resolveActionRect, busyAction, renderExportRgba, showToast]);

  const handleSaveFile = useCallback(async () => {
    const targetRect = resolveActionRect();
    if (!session || !targetRect || busyAction) return;
    setBusyAction("save");
    try {
      const { width, height, rgba } = renderExportRgba(targetRect);
      const suggested = buildScreenshotFileName(new Date(), "png");
      const savedPath = await bridge.captureSaveRgbaDialog(width, height, rgba, suggested);
      if (savedPath) {
        await bridge.captureOverlayComplete({
          session_id: session.session_id,
          action: "save",
          saved_path: savedPath,
          width,
          height,
        });
      }
    } catch (err) {
      showToast(String(err));
    } finally {
      setBusyAction(null);
    }
  }, [session, resolveActionRect, busyAction, renderExportRgba, showToast]);

  const handleForwardToChats = useCallback(async () => {
    const targetRect = resolveActionRect();
    if (!session || !targetRect || !session.can_forward_to_chat || busyAction) return;
    setBusyAction("forward");
    try {
      const { width, height, rgba } = renderExportRgba(targetRect);
      const saved = await bridge.captureSaveRgbaTemp(width, height, rgba);
      await bridge.captureOverlayComplete({
        session_id: session.session_id,
        action: "forward",
        file_path: saved.file_path,
        file_name: saved.file_name,
        size_bytes: saved.size_bytes,
        width: saved.width,
        height: saved.height,
      });
    } catch (err) {
      showToast(String(err));
    } finally {
      setBusyAction(null);
    }
  }, [session, resolveActionRect, busyAction, renderExportRgba, showToast]);

  const handleAttachOrSend = useCallback(
    async (mode: "send" | "attach") => {
      const targetRect = resolveActionRect();
      if (!session || !targetRect || busyAction) return;
      if (!session.can_send_to_chat) {
        await handleCopyImage();
        return;
      }
      setBusyAction(mode);
      try {
        const { width, height, rgba } = renderExportRgba(targetRect);
        const saved = await bridge.captureSaveRgbaTemp(width, height, rgba);
        await bridge.captureOverlayComplete({
          session_id: session.session_id,
          action: mode,
          file_path: saved.file_path,
          file_name: saved.file_name,
          size_bytes: saved.size_bytes,
          width: saved.width,
          height: saved.height,
        });
      } catch (err) {
        showToast(String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [session, resolveActionRect, busyAction, renderExportRgba, handleCopyImage, showToast],
  );

  const handlePinToScreen = useCallback(async () => {
    const targetRect = resolveActionRect();
    if (!session || !targetRect || busyAction) return;
    setBusyAction("pin");
    try {
      const { width, height, rgba, rect } = renderExportRgba(targetRect);
      await bridge.capturePinRgba(width, height, rgba, {
        screenX: session.vx + rect.x,
        screenY: session.vy + rect.y,
        theme: session.theme,
      });
      await bridge.captureOverlayComplete({
        session_id: session.session_id,
        action: "pin",
        width,
        height,
      });
    } catch (err) {
      showToast(String(err));
    } finally {
      setBusyAction(null);
    }
  }, [session, resolveActionRect, busyAction, renderExportRgba, showToast]);

  const handleCopyOcrText = useCallback(async () => {
    if (!ocrText.trim()) return;
    try {
      await copyTextReliable(ocrText);
      showToast(t("captureOcrCopied"));
    } catch (err) {
      showToast(String(err));
    }
  }, [ocrText, showToast, t]);

  const handleInsertOcrToChat = useCallback(async (text: string) => {
    if (!session?.can_send_to_chat || !text.trim() || busyAction) return;
    setBusyAction("ocr_insert");
    try {
      await bridge.captureOverlayComplete({
        session_id: session.session_id,
        action: "ocr_insert",
        ocr_text: text,
      });
    } finally {
      setBusyAction(null);
    }
  }, [session, busyAction]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (translating) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeTranslation();
        }
        return;
      }
      const inInput =
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement ||
        document.activeElement instanceof HTMLSelectElement;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (textDraft) {
          setTextDraft(null);
          return;
        }
        if (ocrOpen) {
          closeOcr();
          return;
        }
        if (activeTool) {
          setActiveTool(null);
          return;
        }
        void handleCancel();
        return;
      }

      if (!session || inInput || ocrOpen || document.activeElement instanceof HTMLButtonElement) return;

      const keyLower = e.key.toLowerCase();
      const isCodeOrKey = (code: string, key: string) => e.code === code || keyLower === key;
      const hasActionTarget = Boolean(resolveActionRect());

      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyA", "a")) {
        e.preventDefault();
        const mon = activeMonitorInfo.box;
        setSelection({ x: mon.x, y: mon.y, w: mon.w, h: mon.h });
        closeOcr();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && isCodeOrKey("KeyZ", "z")) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        (isCodeOrKey("KeyY", "y") || (e.shiftKey && isCodeOrKey("KeyZ", "z")))
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyC", "c") && hasActionTarget) {
        e.preventDefault();
        e.stopPropagation();
        void handleCopyImage();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyS", "s") && hasActionTarget) {
        e.preventDefault();
        e.stopPropagation();
        void handleSaveFile();
        return;
      }
      if (e.key === "Enter" && hasActionTarget) {
        e.preventDefault();
        if (e.shiftKey && session.can_send_to_chat) {
          void handleAttachOrSend("attach");
        } else if (session.can_send_to_chat) {
          void handleAttachOrSend("send");
        } else {
          void handleCopyImage();
        }
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && isCodeOrKey("KeyP", "p") && hasActionTarget) {
        e.preventDefault();
        void handlePinToScreen();
        return;
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        isCodeOrKey("KeyF", "f") &&
        hasActionTarget &&
        session.can_forward_to_chat
      ) {
        e.preventDefault();
        void handleForwardToChats();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    session,
    selection,
    textDraft,
    ocrOpen,
    closeOcr,
    translating,
    closeTranslation,
    activeTool,
    activeMonitorInfo.box,
    resolveActionRect,
    handleCancel,
    handleUndo,
    handleRedo,
    handleCopyImage,
    handleSaveFile,
    handleAttachOrSend,
    handlePinToScreen,
    handleForwardToChats,
  ]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!session || !imgEl) return;
    if (e.button === 2) return;
    if (e.button !== 0) return;

    if (textDraft) {
      commitTextDraft();
      return;
    }

    const { px, py } = clientToPhysical(e.clientX, e.clientY);
    setCursorPx({ x: px, y: py });

    if (selection && activeTool) {
      const inside =
        px >= selection.x &&
        px <= selection.x + selection.w &&
        py >= selection.y &&
        py <= selection.y + selection.h;
      if (!inside) return;

      if (activeTool === "text") {
        e.preventDefault();
        setTextDraft({ px, py, value: "" });
        window.setTimeout(() => textInputRef.current?.focus(), 15);
        return;
      }

      e.currentTarget.setPointerCapture(e.pointerId);
      const preset = SIZE_PRESETS[sizeIdx] ?? SIZE_PRESETS[1];
      const strokeW = Math.round(preset.stroke * resScale);
      const wideW = Math.round(preset.wide * resScale);
      dragRef.current = { kind: "draw-op" };
      setIsDragging(true);

      let op: AnnotationOp;
      if (activeTool === "pen" || activeTool === "highlighter") {
        op = {
          kind: activeTool,
          color,
          size: activeTool === "highlighter" ? wideW : strokeW,
          points: [{ x: px, y: py }],
        };
      } else if (activeTool === "mosaic") {
        op = {
          kind: "mosaic",
          size: Math.max(10, Math.round(preset.wide * 0.85 * resScale)),
          x1: px,
          y1: py,
          x2: px,
          y2: py,
        };
      } else {
        op = {
          kind: activeTool,
          color,
          size: strokeW,
          x1: px,
          y1: py,
          x2: px,
          y2: py,
        };
      }
      activeOpRef.current = op;
      setActiveOp(op);
      return;
    }

    if (selection) {
      const inside =
        px >= selection.x &&
        px <= selection.x + selection.w &&
        py >= selection.y &&
        py <= selection.y + selection.h;
      if (inside) {
        e.currentTarget.setPointerCapture(e.pointerId);
        closeOcr();
        dragRef.current = {
          kind: "handle",
          handle: "move",
          startPx: px,
          startPy: py,
          orig: selection,
        };
        setIsDragging(true);
        setResizingHandle(false);
        return;
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      setHistory(EMPTY_HISTORY);
      closeOcr();
      dragRef.current = { kind: "select-draw", startPx: px, startPy: py };
      setSelection({ x: Math.round(px), y: Math.round(py), w: 0, h: 0 });
      setIsDragging(true);
      setResizingHandle(false);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const snap = snappedWindow
      ? { x: snappedWindow.x, y: snappedWindow.y, w: snappedWindow.w, h: snappedWindow.h }
      : null;
    dragRef.current = { kind: "idle-press", startPx: px, startPy: py, snapCandidate: snap };
    setIsDragging(true);
    setResizingHandle(false);
  };

  const handleHandlePointerDown = (
    handle: CropHandle,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!selection || e.button !== 0) return;
    e.stopPropagation();
    const { px, py } = clientToPhysical(e.clientX, e.clientY);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: "handle",
      handle,
      startPx: px,
      startPy: py,
      orig: selection,
    };
    setIsDragging(true);
    setResizingHandle(true);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!session) return;
    const { px, py } = clientToPhysical(e.clientX, e.clientY);
    setCursorPx({ x: px, y: py });

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === "idle-press") {
      if (Math.hypot(px - drag.startPx, py - drag.startPy) >= 5) {
        dragRef.current = {
          kind: "select-draw",
          startPx: drag.startPx,
          startPy: drag.startPy,
        };
        setSelection(normalizeRect(drag.startPx, drag.startPy, px, py, vw, vh));
      }
      return;
    }

    if (drag.kind === "select-draw") {
      setSelection(normalizeRect(drag.startPx, drag.startPy, px, py, vw, vh));
      return;
    }

    if (drag.kind === "handle") {
      const dx = px - drag.startPx;
      const dy = py - drag.startPy;
      setSelection(resizeCropRect(drag.orig, drag.handle, dx, dy, vw, vh, 12));
      return;
    }

    if (drag.kind === "draw-op" && activeOpRef.current && selection) {
      const clampedX = Math.max(selection.x, Math.min(selection.x + selection.w, px));
      const clampedY = Math.max(selection.y, Math.min(selection.y + selection.h, py));
      const cur = activeOpRef.current;
      let next: AnnotationOp;
      if (cur.kind === "pen" || cur.kind === "highlighter") {
        const last = cur.points[cur.points.length - 1];
        if (last && Math.hypot(clampedX - last.x, clampedY - last.y) < 1.5) return;
        next = { ...cur, points: [...cur.points, { x: clampedX, y: clampedY }] };
      } else if (
        cur.kind === "arrow" ||
        cur.kind === "rect" ||
        cur.kind === "ellipse" ||
        cur.kind === "mosaic"
      ) {
        let tx = clampedX;
        let ty = clampedY;
        if (e.shiftKey) {
          const dx = tx - cur.x1;
          const dy = ty - cur.y1;
          if (cur.kind === "rect" || cur.kind === "ellipse") {
            const side = Math.max(Math.abs(dx), Math.abs(dy));
            tx = Math.max(selection.x, Math.min(selection.x + selection.w, cur.x1 + Math.sign(dx || 1) * side));
            ty = Math.max(selection.y, Math.min(selection.y + selection.h, cur.y1 + Math.sign(dy || 1) * side));
          } else if (cur.kind === "arrow") {
            const len = Math.hypot(dx, dy);
            const snappedAngle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
            tx = Math.max(selection.x, Math.min(selection.x + selection.w, cur.x1 + Math.cos(snappedAngle) * len));
            ty = Math.max(selection.y, Math.min(selection.y + selection.h, cur.y1 + Math.sin(snappedAngle) * len));
          }
        }
        next = { ...cur, x2: tx, y2: ty };
      } else {
        return;
      }
      activeOpRef.current = next;
      setActiveOp(next);
    }
  };

  const finishPointerDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setIsDragging(false);
    setResizingHandle(false);

    if (drag.kind === "idle-press") {
      if (drag.snapCandidate && drag.snapCandidate.w >= 12 && drag.snapCandidate.h >= 12) {
        setSelection(drag.snapCandidate);
      }
      return;
    }

    if (drag.kind === "select-draw") {
      setSelection((prev) => (prev && prev.w >= 8 && prev.h >= 8 ? prev : null));
      return;
    }

    if (drag.kind === "draw-op") {
      const op = activeOpRef.current;
      activeOpRef.current = null;
      setActiveOp(null);
      if (!op) return;
      if (op.kind === "pen" || op.kind === "highlighter") {
        if (op.points.length >= 2) pushAnnotationOp(op);
      } else if (
        op.kind === "arrow" ||
        op.kind === "rect" ||
        op.kind === "ellipse" ||
        op.kind === "mosaic"
      ) {
        if (Math.hypot(op.x2 - op.x1, op.y2 - op.y1) >= 4) {
          pushAnnotationOp(op);
        }
      }
    }
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!session || activeTool) return;
    const { px, py } = clientToPhysical(e.clientX, e.clientY);
    if (selection) {
      const inside =
        px >= selection.x &&
        px <= selection.x + selection.w &&
        py >= selection.y &&
        py <= selection.y + selection.h;
      if (inside) {
        if (session.can_send_to_chat) {
          void handleAttachOrSend("send");
        } else {
          void handleCopyImage();
        }
      }
      return;
    }
    const mon = findMonitorBoxForPoint(session.monitors, session.vx, session.vy, vw, vh, px, py).box;
    setSelection({ x: mon.x, y: mon.y, w: mon.w, h: mon.h });
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (textDraft) {
      setTextDraft(null);
      return;
    }
    if (ocrOpen) {
      closeOcr();
      return;
    }
    if (selection) {
      closeOcr();
      setSelection(null);
      setActiveTool(null);
      setHistory(EMPTY_HISTORY);
      setActiveOp(null);
      return;
    }
    void handleCancel();
  };

  if (!session) {
    return <div className="h-screen w-screen bg-[#0b101b]" />;
  }

  const selCss = selection ? physToCss(selection) : null;
  const highlightCss = activeHighlightRect ? physToCss(activeHighlightRect) : null;

  const actionBarWidthEst = session.can_send_to_chat
    ? session.can_forward_to_chat
      ? 402
      : 368
    : session.can_forward_to_chat
      ? 392
      : 286;
  const actionBarHeightEst = 42;
  const drawBarWidthEst = 42;
  const drawBarHeightEst = 326;
  const subBarWidthEst = 38;
  const subBarHeightEst = activeTool === "mosaic" ? 96 : 246;

  const actionBarLayout =
    selCss && !isDragging
      ? computeBottomActionToolbarLayout(
          selCss,
          activeMonitorCss,
          actionBarWidthEst,
          actionBarHeightEst,
        )
      : null;

  const drawBarLayout =
    selCss && !isDragging
      ? computeRightDrawingToolbarLayout(
          selCss,
          activeMonitorCss,
          drawBarWidthEst,
          drawBarHeightEst,
          subBarWidthEst,
          subBarHeightEst,
          actionBarLayout,
        )
      : null;

  const loupePos = showLoupe
    ? computeMagnifierPosition(
        cursorPx.x * scaleX,
        cursorPx.y * scaleY,
        activeMonitorCss,
        148,
        152,
      )
    : null;

  const ocrRightClearance =
    drawBarLayout?.placement === "right"
      ? drawBarWidthEst + 12 + (activeTool ? subBarWidthEst + 8 : 0)
      : 0;
  const ocrPos =
    ocrOpen && selCss
      ? computeOcrPopoverPosition(selCss, activeMonitorCss, 360, 404, ocrRightClearance)
      : null;

  const drawToolItems: { id: DrawTool; icon: typeof Square; title: string }[] = [
    { id: "rect", icon: Square, title: t("toolRect") },
    { id: "ellipse", icon: Circle, title: t("toolEllipse") },
    { id: "arrow", icon: MoveUpRight, title: t("toolArrow") },
    { id: "pen", icon: Pencil, title: t("toolPen") },
    { id: "highlighter", icon: Highlighter, title: t("toolHighlighter") },
    { id: "mosaic", icon: Grid3x3, title: t("toolMosaic") },
    { id: "text", icon: Type, title: t("toolText") },
  ];

  const showHintPill = !selection && !isDragging;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-testid="capture-overlay-root"
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={finishPointerDrag}
      onDoubleClick={handleStageDoubleClick}
      onContextMenu={handleContextMenu}
      className="relative h-screen w-screen overflow-hidden select-none bg-[#0b101b] outline-none"
      style={{
        cursor:
          selection && !activeTool
            ? "crosshair"
            : activeTool === "text"
              ? "text"
              : "crosshair",
      }}
    >
      <canvas
        ref={stageCanvasRef}
        className="pointer-events-none block h-full w-full"
      />

      {highlightCss && highlightCss.w >= 2 && highlightCss.h >= 2 && (
        <div
          className="pointer-events-none absolute"
          style={{
            left: `${highlightCss.x}px`,
            top: `${highlightCss.y}px`,
            width: `${highlightCss.w}px`,
            height: `${highlightCss.h}px`,
            border: selection ? "2px solid #0068ff" : "2px solid #38bdf8",
            boxShadow: selection
              ? "0 0 0 1px rgba(255,255,255,0.35), 0 8px 28px rgba(0,0,0,0.35)"
              : "0 0 0 1px rgba(56,189,248,0.55), 0 0 16px rgba(0,104,255,0.45)",
          }}
        >
          <div
            className="pointer-events-none absolute flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold text-white shadow-md"
            style={{
              left: 0,
              top: highlightCss.y - activeMonitorCss.y >= 30 ? "-26px" : "6px",
              background: "rgba(15, 23, 42, 0.88)",
              border: "1px solid rgba(148, 163, 184, 0.3)",
            }}
          >
            <span>
              {Math.round(activeHighlightRect?.w ?? 0)} × {Math.round(activeHighlightRect?.h ?? 0)}
            </span>
            {!selection && snappedWindow?.title && (
              <span className="max-w-[200px] truncate text-sky-300">
                · {snappedWindow.title}
              </span>
            )}
          </div>

          {selection && !activeTool && !isDragging &&
            HANDLES.map((h) => (
              <div
                key={h.id}
                onPointerDown={(e) => handleHandlePointerDown(h.id, e)}
                onPointerMove={handleStagePointerMove}
                onPointerUp={finishPointerDrag}
                onPointerCancel={finishPointerDrag}
                className={`pointer-events-auto absolute h-2.5 w-2.5 rounded-full border-[1.5px] border-[#0068ff] bg-white shadow ${h.posClass}`}
                style={{ cursor: h.cursor }}
              />
            ))}
        </div>
      )}

      {!selection && !isDragging && !snappedWindow && (
        <>
          <div
            className="pointer-events-none absolute"
            style={{
              left: `${cursorPx.x * scaleX}px`,
              top: `${activeMonitorCss.y}px`,
              width: "1px",
              height: `${activeMonitorCss.h}px`,
              background: "rgba(56, 189, 248, 0.65)",
            }}
          />
          <div
            className="pointer-events-none absolute"
            style={{
              left: `${activeMonitorCss.x}px`,
              top: `${cursorPx.y * scaleY}px`,
              width: `${activeMonitorCss.w}px`,
              height: "1px",
              background: "rgba(56, 189, 248, 0.65)",
            }}
          />
        </>
      )}

      {showHintPill && (
        <div
          className="pointer-events-none absolute -translate-x-1/2 rounded-full px-4 py-1.5 text-xs font-medium text-slate-100 shadow-xl backdrop-blur-md"
          style={{
            left: `${activeMonitorCss.x + activeMonitorCss.w / 2}px`,
            top: `${activeMonitorCss.y + 18}px`,
            background: "rgba(15, 23, 42, 0.88)",
            border: "1px solid rgba(59, 130, 246, 0.55)",
          }}
        >
          {t("captureOverlayZaloHint")}
        </div>
      )}

      {showLoupe && loupePos && (
        <div
          className="pointer-events-none absolute z-20 overflow-hidden rounded-xl shadow-2xl"
          style={{
            left: `${loupePos.left}px`,
            top: `${loupePos.top}px`,
            width: "148px",
            background: "rgba(15, 23, 42, 0.94)",
            border: "1px solid rgba(148, 163, 184, 0.35)",
          }}
        >
          <canvas
            ref={loupeCanvasRef}
            width={146}
            height={96}
            className="block h-[96px] w-[146px]"
            style={{ imageRendering: "pixelated" }}
          />
          <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 font-mono text-[10.5px] text-slate-200">
            <span className="truncate">
              {selection
                ? `${Math.round(selection.w)}×${Math.round(selection.h)}`
                : `${Math.round(cursorPx.x)}, ${Math.round(cursorPx.y)}`}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm border border-white/40"
                style={{ background: pixelHex }}
              />
              <span>{pixelHex}</span>
            </span>
          </div>
        </div>
      )}

      {textDraft && (
        <div
          className="absolute z-30"
          style={{
            left: `${textDraft.px * scaleX}px`,
            top: `${textDraft.py * scaleY}px`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <input
            ref={textInputRef}
            value={textDraft.value}
            onChange={(e) =>
              setTextDraft((prev) => (prev ? { ...prev, value: e.target.value } : prev))
            }
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                commitTextDraft();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setTextDraft(null);
              }
            }}
            onBlur={commitTextDraft}
            placeholder={t("screenshotTextPlaceholder")}
            className="min-w-[180px] rounded-lg border px-2.5 py-1 font-bold shadow-2xl outline-none"
            style={{
              background: "rgba(15, 23, 42, 0.9)",
              borderColor: "#0068ff",
              color,
              fontSize:
                SIZE_PRESETS[sizeIdx]?.id === "sm"
                  ? "13px"
                  : SIZE_PRESETS[sizeIdx]?.id === "lg"
                    ? "20px"
                    : "16px",
            }}
          />
        </div>
      )}

      {drawBarLayout && selection && (
        <>
          <div
            data-testid="capture-draw-toolbar"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute z-30 flex flex-col items-center gap-0.5 rounded-xl px-1 py-1.5 shadow-2xl backdrop-blur-md"
            style={{
              left: `${drawBarLayout.left}px`,
              top: `${drawBarLayout.top}px`,
              background: "rgba(17, 24, 39, 0.94)",
              border: "1px solid rgba(148, 163, 184, 0.28)",
              color: "#f1f5f9",
            }}
          >
            {drawToolItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.title}
                  onClick={() => setActiveTool((cur) => (cur === item.id ? null : item.id))}
                  className="flex h-8 w-8 items-center justify-center rounded-lg transition hover:bg-white/12"
                  style={{
                    background: isActive ? "#0068ff" : undefined,
                    color: isActive ? "#ffffff" : "#e2e8f0",
                  }}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}

            <div className="my-1 h-px w-5 bg-white/15" />

            <button
              type="button"
              disabled={!canUndo}
              title={t("screenshotUndoTitle")}
              onClick={handleUndo}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/12 disabled:opacity-35"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              title={t("screenshotRedoTitle")}
              onClick={handleRedo}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/12 disabled:opacity-35"
            >
              <Redo2 className="h-4 w-4" />
            </button>
          </div>

          {activeTool && (
            <div
              data-testid="capture-tool-options"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute z-30"
              style={{
                left: `${drawBarLayout.subBar.left}px`,
                top: `${drawBarLayout.subBar.top}px`,
              }}
            >
              <ToolOptionsBar
                activeTool={activeTool}
                sizeIdx={sizeIdx}
                onSizeChange={setSizeIdx}
                color={color}
                onColorChange={setColor}
              />
            </div>
          )}
        </>
      )}

      {actionBarLayout && selection && (
        <div
          data-testid="capture-floating-toolbar"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="absolute z-30"
          style={{
            left: `${actionBarLayout.left}px`,
            top: `${actionBarLayout.top}px`,
          }}
        >
          <div
            className="flex items-center gap-0.5 rounded-xl px-1.5 py-1 shadow-2xl backdrop-blur-md"
            style={{
              background: "rgba(17, 24, 39, 0.94)",
              border: "1px solid rgba(148, 163, 184, 0.28)",
              color: "#f1f5f9",
            }}
          >
            <button
              type="button"
              disabled={busyAction !== null}
              title={t("captureOcrBtnTitle")}
              onClick={() => void runOcr()}
              className="flex h-8 w-8 items-center justify-center rounded-lg transition hover:bg-white/12 disabled:opacity-40"
              style={{
                background: ocrOpen ? "rgba(0, 104, 255, 0.28)" : undefined,
                color: ocrOpen ? "#60a5fa" : "#e2e8f0",
              }}
            >
              {ocrLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ScanText className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              title={`${t("capturePinBtnTitle")} (P)`}
              onClick={() => void handlePinToScreen()}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/12 disabled:opacity-40"
            >
              {busyAction === "pin" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Pin className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              title={`${t("screenshotSaveBtn")} (Ctrl+S)`}
              onClick={() => void handleSaveFile()}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/12 disabled:opacity-40"
            >
              {busyAction === "save" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              title={`${t("screenshotCopyBtn")} (Ctrl+C)`}
              onClick={() => void handleCopyImage()}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/12 disabled:opacity-40"
            >
              {busyAction === "copy" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </button>

            <div className="mx-1 h-5 w-px bg-white/15" />

            <button
              type="button"
              disabled={busyAction !== null}
              title={`${t("cancel")} (Esc)`}
              onClick={() => void handleCancel()}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-rose-400 transition hover:bg-rose-500/20 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>

            {session.can_send_to_chat ? (
              <>
                {session.can_forward_to_chat && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    title={`${t("captureForwardBtnTitle")} (F)`}
                    onClick={() => void handleForwardToChats()}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-sky-300 transition hover:bg-white/12 disabled:opacity-40"
                  >
                    {busyAction === "forward" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Forward className="h-4 w-4" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  title={`${t("screenshotAttachBtn")} (Shift+Enter)`}
                  onClick={() => void handleAttachOrSend("attach")}
                  className="flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-100 transition hover:bg-white/12 disabled:opacity-40"
                >
                  {busyAction === "attach" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Paperclip className="h-3.5 w-3.5" />
                  )}
                  <span>{t("screenshotAttachBtn")}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  title={`${t("screenshotSendBtn")} (Enter)`}
                  onClick={() => void handleAttachOrSend("send")}
                  className="ml-0.5 flex h-8 items-center gap-1.5 rounded-lg bg-[#0068ff] px-3 text-xs font-semibold text-white shadow transition hover:bg-[#1a78ff] disabled:opacity-50"
                >
                  {busyAction === "send" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span>{t("screenshotSendBtn")}</span>
                </button>
              </>
            ) : (
              <>
                {session.can_forward_to_chat && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    title={`${t("captureForwardBtnTitle")} (F)`}
                    onClick={() => void handleForwardToChats()}
                    className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-sky-200 transition hover:bg-white/12 disabled:opacity-40"
                  >
                    {busyAction === "forward" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Forward className="h-3.5 w-3.5" />
                    )}
                    <span>{t("captureForwardBtn")}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  title={`${t("screenshotCopyBtn")} (Enter / Ctrl+C)`}
                  onClick={() => void handleCopyImage()}
                  className="ml-0.5 flex h-8 items-center gap-1.5 rounded-lg bg-[#0068ff] px-3 text-xs font-semibold text-white shadow transition hover:bg-[#1a78ff] disabled:opacity-50"
                >
                  {busyAction === "copy" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  <span>{t("screenshotCopyBtn")}</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {ocrOpen && ocrPos && (
        <div
          data-testid="capture-ocr-popover"
          onContextMenu={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="absolute z-40 flex w-[360px] flex-col overflow-y-auto rounded-2xl shadow-2xl backdrop-blur-md"
          style={{
            left: `${ocrPos.left}px`,
            top: `${ocrPos.top}px`,
            maxHeight: Math.max(100, activeMonitorCss.y + activeMonitorCss.h - ocrPos.top - 8),
            background: "rgba(17, 24, 39, 0.96)",
            border: "1px solid rgba(148, 163, 184, 0.3)",
            color: "#f1f5f9",
          }}
        >
          <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
              {ocrResult?.engine === "ai_vision" ? (
                <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
              ) : (
                <ScanText className="h-4 w-4 shrink-0 text-sky-400" />
              )}
              <span className="truncate">{t("captureOcrTitle")}</span>
            </div>
            <div className="flex items-center gap-1">
              <div className="flex items-center rounded-lg border border-white/12 bg-slate-950/70 p-0.5 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => {
                    void runOcr({ mode: "local_vi" });
                  }}
                  className={`rounded-md px-1.5 py-0.5 font-medium transition ${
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
                  className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition ${
                    ocrMode === "ai" || (ocrMode === "auto" && ocrResult?.engine === "ai_vision")
                      ? "bg-[#0068ff] text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{t("captureOcrModeAi")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void runOcr({ mode: "windows" });
                  }}
                  className={`rounded-md px-1.5 py-0.5 font-medium transition ${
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
                className="rounded-md p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {ocrResult && (
            <div className="flex items-center justify-between gap-2 border-b border-white/8 bg-white/[0.03] px-3.5 py-1.5 text-[11px] text-slate-300">
              <span className="truncate">{ocrResult.engine_label}</span>
              {ocrResult.engine === "windows_ocr" && ocrResult.available_languages.length > 1 && (
                <select
                  value={ocrLang || ocrResult.language_tag}
                  onChange={(e) => {
                    const next = e.target.value;
                    void runOcr({ preferredLang: next, mode: "windows" });
                  }}
                  className="max-w-[130px] rounded-md border border-white/15 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-100 outline-none"
                >
                  {ocrResult.available_languages.map((l) => (
                    <option key={l.tag} value={l.tag}>
                      {l.display_name || l.tag}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <div className="space-y-2 p-3">
            {ocrResult?.warning && !ocrLoading && !ocrError && (
              <div className="rounded-lg border border-amber-400/30 bg-amber-500/12 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200">
                {ocrResult.warning}
              </div>
            )}
            {ocrResult && !ocrResult.local_vi_installed && !ocrLoading && !ocrError && (
              <button
                type="button"
                onClick={() => void runOcr({ mode: "local_vi" })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/20"
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                <span>{t("captureOcrInstallLocalViBtn")}</span>
              </button>
            )}
            {ocrLoading ? (
              <div className="flex h-32 flex-col items-center justify-center gap-2 text-xs text-slate-300">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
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
                  <div className="w-56 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-1.5 rounded-full bg-emerald-400 transition-all"
                      style={{ width: `${Math.max(4, localOcrProgress.percent)}%` }}
                    />
                  </div>
                )}
              </div>
            ) : ocrError ? (
              <div className="rounded-xl bg-rose-500/15 p-3 text-xs leading-relaxed text-rose-200">
                {ocrError}
              </div>
            ) : (
              <textarea
                {...translation.textarea}
                value={ocrText}
                onChange={(e) => setOcrText(e.target.value)}
                rows={7}
                placeholder={t("captureOcrEmpty")}
                className="w-full resize-none rounded-xl border border-white/12 bg-slate-950/75 p-2.5 text-xs leading-relaxed text-slate-100 outline-none focus:border-sky-500"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/10 px-3 py-2.5">
            {translation.canTranslate && <CaptureTranslationButtons translation={translation} />}
            <button
              type="button"
              disabled={!ocrText.trim() || ocrLoading}
              onClick={() => void handleCopyOcrText()}
              className="flex items-center gap-1 rounded-lg border border-white/15 bg-white/8 px-2.5 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-white/15 disabled:opacity-40"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{t("captureOcrCopyBtn")}</span>
            </button>
            {session.can_send_to_chat && (
              <button
                type="button"
                disabled={!ocrText.trim() || ocrLoading || busyAction !== null}
                onClick={() => void handleInsertOcrToChat(ocrText).catch((err) => showToast(String(err)))}
                className="flex items-center gap-1 rounded-lg bg-[#0068ff] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#1a78ff] disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{t("captureOcrInsertBtn")}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <OcrTranslationPanel
        translation={translation}
        monitor={activeMonitorCss}
        onInsert={session.can_send_to_chat ? handleInsertOcrToChat : undefined}
      />

      {toastMsg && (
        <div
          className="pointer-events-none absolute bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-1.5 text-xs font-medium text-white shadow-xl"
          style={{ background: "rgba(15, 23, 42, 0.92)", border: "1px solid rgba(56,189,248,0.4)" }}
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}

function ToolOptionsBar({
  activeTool,
  sizeIdx,
  onSizeChange,
  color,
  onColorChange,
}: {
  activeTool: DrawTool;
  sizeIdx: number;
  onSizeChange: (idx: number) => void;
  color: string;
  onColorChange: (c: string) => void;
}) {
  return (
    <div
      className="flex flex-col items-center gap-2 rounded-xl px-1.5 py-2 shadow-xl backdrop-blur-md"
      style={{
        background: "rgba(17, 24, 39, 0.94)",
        border: "1px solid rgba(148, 163, 184, 0.28)",
      }}
    >
      <div className="flex flex-col items-center gap-1">
        {SIZE_PRESETS.map((preset, idx) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => onSizeChange(idx)}
            className="flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-white/12"
            style={{
              background: sizeIdx === idx ? "rgba(0, 104, 255, 0.35)" : undefined,
            }}
          >
            <span
              className="rounded-full bg-slate-100"
              style={{ width: `${preset.dot}px`, height: `${preset.dot}px` }}
            />
          </button>
        ))}
      </div>

      {activeTool !== "mosaic" && (
        <>
          <div className="h-px w-4 bg-white/15" />
          <div className="flex flex-col items-center gap-1.5">
            {COLORS.map((c) => {
              const selected = color === c;
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => onColorChange(c)}
                  className="h-4 w-4 rounded-full transition hover:scale-110"
                  style={{
                    background: c,
                    boxShadow: selected
                      ? "0 0 0 2px #111827, 0 0 0 3.5px #38bdf8"
                      : "0 0 0 1px rgba(255,255,255,0.45)",
                  }}
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
