import { useCallback, useEffect, useRef, useState } from "react";
import type { StickerItem } from "../types";
import { normalizeMediaRequestUrl, useResolvedMediaUrl } from "../utils/mediaCache";
import {
  clampStickerKeyframe,
  computeSpriteFrameStyle,
  resolveStickerAnimMode,
} from "../utils/stickerAnim";
import { RelayImage } from "./RelayImage";

export interface AnimatedStickerProps {
  sticker?: StickerItem | null;
  fallbackUrl?: string;
  size?: number;
  autoPlay?: boolean;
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

export function AnimatedSticker({
  sticker,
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

  const spriteRawUrl = normalizeMediaRequestUrl(sticker?.sticker_sprite_url || "");
  const webpStaticRawUrl = normalizeMediaRequestUrl(
    sticker?.sticker_webp_url || sticker?.url || fallbackUrl || "",
  );
  const staticRawUrl = normalizeMediaRequestUrl(sticker?.url || fallbackUrl || "");

  const effectiveMode = mode === "sprite" && spriteBroken ? "static" : mode;

  // Reset animation state whenever sticker identity or mode changes.
  useEffect(() => {
    setSpriteBroken(false);
    const shouldStart = Boolean(autoPlay && !prefersReducedMotion());
    setPlaying(shouldStart);
    setFrameIndex(shouldStart ? 0 : keyframe);
  }, [sticker?.id, sticker?.sticker_sprite_url, mode, autoPlay, keyframe]);

  // Sprite-sheet frame stepper.
  const stepCountRef = useRef(0);
  useEffect(() => {
    if (effectiveMode !== "sprite" || !playing || totalFrames < 2) {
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
  }, [effectiveMode, playing, totalFrames, stepMs, safeMaxLoops, keyframe, playNonce]);

  // Animated WebP stop timer (~maxLoops * duration, capped safely around 8s).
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

  // Resolve sprite URL through Teza's local media proxy / relay pipeline.
  const {
    src: resolvedSpriteSrc,
    loading: spriteLoading,
    failed: spriteFetchFailed,
    requestFallback: requestSpriteFallback,
  } = useResolvedMediaUrl(effectiveMode === "sprite" ? spriteRawUrl : "", false, {
    kind: "image",
    threadId,
    msgId,
  });

  useEffect(() => {
    if (effectiveMode === "sprite" && spriteFetchFailed) {
      setSpriteBroken(true);
    }
  }, [effectiveMode, spriteFetchFailed]);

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
    const hasSprite = Boolean(resolvedSpriteSrc && !spriteLoading);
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
        {hasSprite ? (
          <>
            <div
              className="h-full w-full"
              style={{
                backgroundImage: `url("${resolvedSpriteSrc}")`,
                backgroundRepeat: "no-repeat",
                backgroundSize: frameStyle.backgroundSize,
                backgroundPosition: frameStyle.backgroundPosition,
              }}
            />
            {/* Hidden probe image to catch HTTP/decode errors on the sprite strip and trigger Relay fallback */}
            <img
              src={resolvedSpriteSrc}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="pointer-events-none absolute h-0 w-0 opacity-0"
              onError={() => {
                if (!requestSpriteFallback()) {
                  setSpriteBroken(true);
                }
              }}
            />
          </>
        ) : staticRawUrl ? (
          <RelayImage
            src={staticRawUrl}
            threadId={threadId}
            msgId={msgId}
            alt={alt}
            referrerPolicy="no-referrer"
            loading="lazy"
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
      </div>
    );
  }

  if (effectiveMode === "webp") {
    const webpPlayUrl = spriteRawUrl || webpStaticRawUrl;
    const activeUrl = playing ? webpPlayUrl : webpStaticRawUrl || webpPlayUrl;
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
            alt={alt}
            referrerPolicy="no-referrer"
            loading="lazy"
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
          alt={alt}
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onFallbackFail={onFallbackFail}
          className="h-full w-full object-contain"
        />
      ) : null}
    </div>
  );
}
