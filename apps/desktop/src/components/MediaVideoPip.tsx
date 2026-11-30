import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  CornerUpLeft,
  GripHorizontal,
  Maximize2,
  Scaling,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  applyPipDrag,
  applyPipPreset,
  applyPipResize,
  clampPipRect,
  computeDefaultPipRect,
  getNextPipPreset,
  type PipRect,
  type ResizeHandle,
} from "../utils/videoPipLayout";
import { RelayVideo } from "./RelayImage";

export interface FloatingMediaVideoState {
  url: string;
  title: string;
  threadId?: string;
  threadTitle?: string;
  msgId?: string;
  initialTime?: number;
  autoPlay?: boolean;
}

interface Props {
  video: FloatingMediaVideoState;
  isLocked?: boolean;
  onClose: () => void;
  onExpandToLightbox?: (video: FloatingMediaVideoState, currentTime: number) => void;
  onJumpToMessage?: (threadId: string, msgId: string) => void;
}

type PointerOp =
  | {
      kind: "drag";
      pointerId: number;
      startX: number;
      startY: number;
      startRect: PipRect;
    }
  | {
      kind: "resize";
      handle: ResizeHandle;
      pointerId: number;
      startX: number;
      startY: number;
      startRect: PipRect;
    };

const RESIZE_HANDLES: ReadonlyArray<{
  handle: ResizeHandle;
  className: string;
}> = [
  { handle: "n", className: "inset-x-3 top-0 h-1.5 cursor-ns-resize" },
  { handle: "s", className: "inset-x-3 bottom-0 h-1.5 cursor-ns-resize" },
  { handle: "w", className: "inset-y-3 left-0 w-1.5 cursor-ew-resize" },
  { handle: "e", className: "inset-y-3 right-0 w-1.5 cursor-ew-resize" },
  { handle: "nw", className: "left-0 top-0 h-3 w-3 cursor-nwse-resize" },
  { handle: "ne", className: "right-0 top-0 h-3 w-3 cursor-nesw-resize" },
  { handle: "sw", className: "bottom-0 left-0 h-3 w-3 cursor-nesw-resize" },
  { handle: "se", className: "bottom-0 right-0 h-3 w-3 cursor-nwse-resize" },
];

export function MediaVideoPip({
  video,
  isLocked = false,
  onClose,
  onExpandToLightbox,
  onJumpToMessage,
}: Props) {
  const { t } = useI18n();
  const [rect, setRect] = useState<PipRect>(() =>
    computeDefaultPipRect(
      typeof window !== "undefined" ? window.innerWidth : 1280,
      typeof window !== "undefined" ? window.innerHeight : 800,
    ),
  );
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const pointerOpRef = useRef<PointerOp | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const appliedInitialTimeKeyRef = useRef<string>("");

  const videoKey = `${video.url}::${video.msgId ?? ""}::${video.initialTime ?? 0}`;

  useEffect(() => {
    const onResize = () => {
      setRect((prev) => clampPipRect(prev, window.innerWidth, window.innerHeight));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const op = pointerOpRef.current;
      if (!op || e.pointerId !== op.pointerId) return;
      const dx = e.clientX - op.startX;
      const dy = e.clientY - op.startY;
      if (op.kind === "drag") {
        setRect(applyPipDrag(op.startRect, dx, dy, window.innerWidth, window.innerHeight));
      } else {
        setRect(
          applyPipResize(op.startRect, op.handle, dx, dy, window.innerWidth, window.innerHeight),
        );
      }
    };
    const stopOp = (e: PointerEvent) => {
      if (pointerOpRef.current && e.pointerId === pointerOpRef.current.pointerId) {
        pointerOpRef.current = null;
      }
    };
    const clearOp = () => {
      pointerOpRef.current = null;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopOp);
    window.addEventListener("pointercancel", stopOp);
    window.addEventListener("blur", clearOp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stopOp);
      window.removeEventListener("pointercancel", stopOp);
      window.removeEventListener("blur", clearOp);
    };
  }, []);

  const handleCycleSize = useCallback(() => {
    setRect((prev) => {
      const next = getNextPipPreset(prev);
      return applyPipPreset(prev, next, window.innerWidth, window.innerHeight);
    });
  }, []);

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest("button")) return;
    e.preventDefault();
    pointerOpRef.current = {
      kind: "drag",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startRect: rectRef.current,
    };
  };

  const startResize = (handle: ResizeHandle) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    pointerOpRef.current = {
      kind: "resize",
      handle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startRect: rectRef.current,
    };
  };

  if (isLocked) return null;

  return (
    <div
      data-testid="media-video-pip"
      role="region"
      aria-label={video.title || t("videoBadgeLabel")}
      className="teza-anim-pop fixed z-[55] flex flex-col overflow-hidden rounded-2xl shadow-2xl"
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        background: "var(--bg-panel-solid)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      {/* Draggable PiP header bar */}
      <div
        onPointerDown={startDrag}
        onDoubleClick={handleCycleSize}
        title={t("videoPipDragTitle")}
        className="flex h-9 shrink-0 cursor-grab items-center justify-between gap-2 px-2.5 active:cursor-grabbing"
        style={{
          background: "var(--bg-sidebar)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <GripHorizontal
            className="h-3.5 w-3.5 shrink-0 opacity-65"
            style={{ color: "var(--text-secondary)" }}
          />
          <span className="truncate text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
            {video.title || t("videoBadgeLabel")}
          </span>
          {video.threadTitle && (
            <span
              className="hidden truncate rounded-full px-1.5 py-0.5 text-[10px] sm:inline"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              {video.threadTitle}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={handleCycleSize}
            title={t("videoPipCycleSizeTitle")}
            aria-label={t("videoPipCycleSizeTitle")}
            className="rounded-md p-1 transition hover:bg-white/10"
            style={{ color: "var(--text-secondary)" }}
          >
            <Scaling className="h-3.5 w-3.5" />
          </button>
          {video.threadId && video.msgId && onJumpToMessage && (
            <button
              type="button"
              onClick={() => onJumpToMessage(video.threadId!, video.msgId!)}
              title={t("videoPipJumpToMessageTitle")}
              aria-label={t("videoPipJumpToMessageTitle")}
              className="rounded-md p-1 transition hover:bg-white/10"
              style={{ color: "var(--text-secondary)" }}
            >
              <CornerUpLeft className="h-3.5 w-3.5" />
            </button>
          )}
          {onExpandToLightbox && (
            <button
              type="button"
              onClick={() => {
                const currentTime = videoElRef.current?.currentTime ?? video.initialTime ?? 0;
                onExpandToLightbox(video, currentTime);
              }}
              title={t("videoPipOpenLightboxTitle")}
              aria-label={t("videoPipOpenLightboxTitle")}
              className="rounded-md p-1 transition hover:bg-white/10"
              style={{ color: "var(--text-secondary)" }}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            data-testid="media-video-pip-close"
            onClick={onClose}
            title={t("videoPipCloseTitle")}
            aria-label={t("videoPipCloseTitle")}
            className="rounded-md p-1 transition hover:bg-rose-500/20 hover:text-rose-400"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Video surface */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black">
        <RelayVideo
          key={videoKey}
          controls
          autoPlay={video.autoPlay ?? true}
          playsInline
          preload="metadata"
          src={video.url}
          threadId={video.threadId}
          msgId={video.msgId}
          onLoadedMetadata={(e) => {
            videoElRef.current = e.currentTarget;
            if (
              appliedInitialTimeKeyRef.current !== videoKey &&
              typeof video.initialTime === "number" &&
              Number.isFinite(video.initialTime) &&
              video.initialTime > 0
            ) {
              appliedInitialTimeKeyRef.current = videoKey;
              try {
                e.currentTarget.currentTime = video.initialTime;
              } catch {
                // Ignore seek failures on streaming sources without duration
              }
            }
          }}
          onPlay={(e) => {
            videoElRef.current = e.currentTarget;
          }}
          className="h-full w-full object-contain"
        />
      </div>

      {/* 8-way resize handles */}
      {RESIZE_HANDLES.map(({ handle, className }) => (
        <div
          key={handle}
          onPointerDown={startResize(handle)}
          className={`absolute z-10 ${className}`}
        />
      ))}
    </div>
  );
}
