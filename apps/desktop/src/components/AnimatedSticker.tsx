import { useCallback, useEffect, useRef, useState } from "react";
import type { StickerItem } from "../types";
import { normalizeMediaRequestUrl, useResolvedMediaUrl } from "../utils/mediaCache";
import {
  clampStickerKeyframe,
  classifySpriteSheetDimensions,
  computeSpriteFrameStyle,
  resolveStickerAnimMode,
  type SpriteSheetLayout,
} from "../utils/stickerAnim";
import { RelayImage } from "./RelayImage";
import { stickerPreviewUrls } from "../utils/stickerLibrary";

export interface AnimatedStickerProps {
  sticker?: StickerItem | null;
  fallbackUrl?: string;
  size?: number;
  autoPlay?: boolean;
  priority?: boolean;
  maxLoops?: number;
  className?: string;
  alt?: string;
  threadId?: string;
  msgId?: string;
  onClick?: () => void;
  onFallbackFail?: () => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function AnimatedSticker(props: AnimatedStickerProps) {
  const [visible, setVisible] = useState(false);
  const probe = useRef<HTMLSpanElement>(null);
  const deferred = props.autoPlay === false && !props.priority && !visible && typeof IntersectionObserver !== "undefined";
  useEffect(() => {
    if (!deferred || !probe.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setVisible(true);
    });
    observer.observe(probe.current);
    return () => observer.disconnect();
  }, [deferred]);
  if (!deferred) return <StickerContent {...props} />;
  const size = props.size ?? 128;
  return <span ref={probe} role="img" aria-label={props.alt ?? "Sticker"} style={{ width: size, height: size }} />;
}

function StickerContent({
  sticker,
  priority = false,
  fallbackUrl,
  size = 128,
  autoPlay = true,
  maxLoops = 5,
  className = "",
  alt = "Sticker",
  threadId,
  msgId,
  onClick,
  onFallbackFail,
}: AnimatedStickerProps) {
  const mode = resolveStickerAnimMode(sticker);
  const totalFrames = Math.max(1, Math.floor(sticker?.total_frames || 1));
  const keyframe = clampStickerKeyframe(totalFrames, sticker?.fkey);
  const stepMs = Math.max(30, sticker?.duration || 250);
  const safeMaxLoops = Math.max(1, Math.floor(maxLoops || 5));

  const reducedMotion = prefersReducedMotion();
  const [playing, setPlaying] = useState<boolean>(() => Boolean(autoPlay && !reducedMotion));
  const [frameIndex, setFrameIndex] = useState<number>(() =>
    autoPlay && !reducedMotion ? 0 : keyframe,
  );
  const [playNonce, setPlayNonce] = useState(0);
  const [spriteBroken, setSpriteBroken] = useState(false);
  const [spriteLayout, setSpriteLayout] = useState<SpriteSheetLayout>("pending");
  const spriteProbeRef = useRef<HTMLImageElement | null>(null);

  const { sprite, preview } = stickerPreviewUrls(sticker, fallbackUrl);
  const spriteRawUrl = normalizeMediaRequestUrl(sprite);
  const staticRawUrl = normalizeMediaRequestUrl(mode === "static" ? sticker?.url || fallbackUrl : preview ||
    (sticker?.id ? `https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=${sticker.id}&size=130` : ""));
  const loading = priority ? "eager" : "lazy";
  const fetchPriority = priority ? "high" : "auto";

  const effectiveMode = mode === "sprite" && spriteBroken ? "static" : mode;

  useEffect(() => {
    setSpriteBroken(false);
    setSpriteLayout("pending");
    const shouldStart = Boolean(autoPlay && !prefersReducedMotion());
    setPlaying(shouldStart);
    setFrameIndex(shouldStart ? 0 : keyframe);
  }, [sticker?.id, sticker?.sticker_sprite_url, mode, autoPlay, keyframe]);

  const {
    src: resolvedSpriteSrc,
    loading: spriteLoading,
    failed: spriteFetchFailed,
    requestFallback: requestSpriteFallback,
  } = useResolvedMediaUrl(effectiveMode === "sprite" && playing ? spriteRawUrl : "", true, {
    kind: "image",
    threadId,
    msgId,
    priority: priority ? "urgent" : undefined,
  });

  useEffect(() => {
    if (effectiveMode === "sprite" && spriteFetchFailed) {
      setSpriteBroken(true);
    }
  }, [effectiveMode, spriteFetchFailed]);

  useEffect(() => {
    if (effectiveMode !== "sprite" || !resolvedSpriteSrc || spriteLoading) {
      setSpriteLayout("pending");
      return;
    }
    const img = spriteProbeRef.current;
    if (
      img &&
      img.getAttribute("src") === resolvedSpriteSrc &&
      img.complete &&
      img.naturalWidth > 0 &&
      img.naturalHeight > 0
    ) {
      setSpriteLayout(
        classifySpriteSheetDimensions(img.naturalWidth, img.naturalHeight, totalFrames),
      );
    } else {
      setSpriteLayout("pending");
    }
  }, [effectiveMode, resolvedSpriteSrc, spriteLoading, totalFrames, sticker?.id]);

  const stepCountRef = useRef(0);
  useEffect(() => {
    if (effectiveMode !== "sprite" || spriteLayout !== "strip" || !playing || totalFrames < 2) {
      return;
    }
    stepCountRef.current = 0;
    setFrameIndex(0);
    const maxSteps = totalFrames * safeMaxLoops;
    const intervalId = window.setInterval(() => {
      stepCountRef.current += 1;
      if (stepCountRef.current >= maxSteps) {
        window.clearInterval(intervalId);
        setFrameIndex(keyframe);
        setPlaying(false);
        return;
      }
      setFrameIndex(stepCountRef.current % totalFrames);
    }, stepMs);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [effectiveMode, spriteLayout, playing, totalFrames, stepMs, safeMaxLoops, keyframe, playNonce]);

  useEffect(() => {
    if (effectiveMode !== "webp" || !playing) {
      return;
    }
    const perCycleMs =
      sticker?.duration && sticker.duration > 0
        ? Math.max(800, sticker.duration * Math.max(1, totalFrames > 1 ? totalFrames : 1))
        : 1600;
    const stopAfterMs = Math.min(10_000, Math.max(2500, safeMaxLoops * perCycleMs));
    const timerId = window.setTimeout(() => {
      setPlaying(false);
    }, stopAfterMs);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [effectiveMode, playing, sticker?.duration, totalFrames, safeMaxLoops, playNonce]);

  const replay = useCallback(() => {
    if (effectiveMode === "static") return;
    setFrameIndex(0);
    setPlaying(true);
    setPlayNonce((n) => n + 1);
  }, [effectiveMode]);

  const handleMouseEnter = () => {
    if (effectiveMode === "static") return;
    replay();
  };

  const handleMouseLeave = () => {
    if (effectiveMode === "static") return;
    if (!autoPlay) {
      setPlaying(false);
      setFrameIndex(keyframe);
    }
  };

  const handleClick = () => {
    if (effectiveMode !== "static") {
      replay();
    }
    onClick?.();
  };

  if (effectiveMode === "sprite") {
    const frameStyle = computeSpriteFrameStyle(totalFrames, frameIndex, size);
    const hasSprite = Boolean(playing && resolvedSpriteSrc && !spriteLoading);
    const handleSpriteProbeError = () => {
      if (!requestSpriteFallback()) {
        setSpriteBroken(true);
      }
    };
    return (
      <div
        role="img"
        aria-label={alt}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        className={`relative inline-block shrink-0 select-none overflow-hidden ${className}`}
        style={{
          width: `${size}px`,
          height: `${size}px`,
        }}
      >
        {hasSprite && spriteLayout === "strip" ? (
          <div
            className="h-full w-full"
            style={{
              backgroundImage: `url("${resolvedSpriteSrc}")`,
              backgroundRepeat: "no-repeat",
              backgroundSize: frameStyle.backgroundSize,
              backgroundPosition: frameStyle.backgroundPosition,
            }}
          />
        ) : hasSprite && spriteLayout === "single" ? (
          <img
            src={resolvedSpriteSrc}
            alt={alt}
            referrerPolicy="no-referrer"
            decoding="async"
            onError={handleSpriteProbeError}
            className="h-full w-full object-contain"
          />
        ) : staticRawUrl ? (
          <RelayImage
            src={staticRawUrl}
            threadId={threadId}
            msgId={msgId}
            priority={priority ? "urgent" : undefined}
            alt={alt}
            referrerPolicy="no-referrer"
            loading={loading}
            fetchPriority={fetchPriority}
            decoding="async"
            onFallbackFail={onFallbackFail}
            className="h-full w-full object-contain"
          />
        ) : (
          <span
            aria-hidden="true"
            className="inline-block h-full w-full animate-pulse rounded-xl bg-black/10"
          />
        )}
        {hasSprite && spriteLayout !== "single" && (
          <img
            ref={spriteProbeRef}
            src={resolvedSpriteSrc}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            className="pointer-events-none absolute h-0 w-0 opacity-0"
            onLoad={(e) => {
              setSpriteLayout(
                classifySpriteSheetDimensions(
                  e.currentTarget.naturalWidth,
                  e.currentTarget.naturalHeight,
                  totalFrames,
                ),
              );
            }}
            onError={handleSpriteProbeError}
          />
        )}
      </div>
    );
  }

  if (effectiveMode === "webp") {
    const webpPlayUrl = spriteRawUrl || sticker?.sticker_webp_url || sticker?.url || staticRawUrl;
    const activeUrl = playing ? webpPlayUrl : staticRawUrl;
    return (
      <div
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        className={`relative inline-flex shrink-0 select-none items-center justify-center ${className}`}
        style={{ width: `${size}px`, height: `${size}px` }}
      >
        {activeUrl ? (
          <RelayImage
            key={playing ? `webp-play-${playNonce}` : "webp-static"}
            src={activeUrl}
            threadId={threadId}
            msgId={msgId}
            priority={priority ? "urgent" : undefined}
            alt={alt}
            referrerPolicy="no-referrer"
            loading={loading}
            fetchPriority={fetchPriority}
            decoding="async"
            onFallbackFail={onFallbackFail}
            className="h-full w-full object-contain"
          />
        ) : null}
      </div>
    );
  }

  return (
    <div
      onClick={onClick}
      className={`relative inline-flex shrink-0 select-none items-center justify-center ${className}`}
      style={{ width: `${size}px`, height: `${size}px` }}
    >
      {staticRawUrl ? (
        <RelayImage
          src={staticRawUrl}
          threadId={threadId}
          msgId={msgId}
          priority={priority ? "urgent" : undefined}
          alt={alt}
          referrerPolicy="no-referrer"
          loading={loading}
          fetchPriority={fetchPriority}
          decoding="async"
          onFallbackFail={onFallbackFail}
          className="h-full w-full object-contain"
        />
      ) : null}
    </div>
  );
}
