import {
  useEffect,
  useRef,
  useState,
  type AudioHTMLAttributes,
  type ImgHTMLAttributes,
  type VideoHTMLAttributes,
} from "react";
import {
  invalidateCachedMediaUrl,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
  useResolvedMediaUrl,
  type TezaMediaKind,
  type TezaMediaPriority,
} from "../utils/mediaCache";
import {
  isFullPhotoLoaded,
  markFullPhotoLoaded,
  resolvePhotoBubbleStrategy,
} from "../utils/networkHealth";

const IMAGE_LOAD_AUTO_RETRY_DELAYS_MS = [600, 1500] as const;

function useRelayElement(
  src: string,
  kind: TezaMediaKind,
  forceRelay: boolean,
  threadId?: string,
  msgId?: string,
  onFallbackFail?: () => void,
  externalRetryKey = 0,
  priority?: TezaMediaPriority,
) {
  const normalizedSrc = normalizeMediaRequestUrl(src);
  const sourceKey = `${normalizedSrc}|${externalRetryKey}`;
  const [retryState, setRetryState] = useState<{
    sourceKey: string;
    autoRetry: number;
    retryWaiting: boolean;
  }>({ sourceKey, autoRetry: 0, retryWaiting: false });
  const retryTimerRef = useRef<number | null>(null);

  const autoRetry = retryState.sourceKey === sourceKey ? retryState.autoRetry : 0;
  const retryWaiting = retryState.sourceKey === sourceKey ? retryState.retryWaiting : false;

  useEffect(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setRetryState((prev) =>
      prev.sourceKey === sourceKey
        ? prev
        : { sourceKey, autoRetry: 0, retryWaiting: false },
    );
    return () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [sourceKey]);

  const effectiveRetryKey = externalRetryKey * 10 + autoRetry;
  const { src: resolvedSrc, loading, failed, requestFallback } = useResolvedMediaUrl(
    normalizedSrc,
    forceRelay,
    { kind, threadId, msgId, retryKey: effectiveRetryKey, priority },
  );
  const onFallbackFailRef = useRef(onFallbackFail);
  onFallbackFailRef.current = onFallbackFail;

  const isImageLike = kind === "image" || kind === "thumb";

  const scheduleImageAutoRetry = () => {
    if (
      !isImageLike ||
      !isRemoteMediaUrl(normalizedSrc) ||
      autoRetry >= IMAGE_LOAD_AUTO_RETRY_DELAYS_MS.length
    ) {
      return false;
    }
    if (retryTimerRef.current !== null) {
      return true;
    }
    const timerSourceKey = sourceKey;
    invalidateCachedMediaUrl(normalizedSrc);
    setRetryState({ sourceKey: timerSourceKey, autoRetry, retryWaiting: true });
    const delayMs = IMAGE_LOAD_AUTO_RETRY_DELAYS_MS[autoRetry] ?? 1500;
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      setRetryState((prev) =>
        prev.sourceKey === timerSourceKey
          ? { sourceKey: timerSourceKey, autoRetry: prev.autoRetry + 1, retryWaiting: false }
          : prev,
      );
    }, delayMs);
    return true;
  };

  useEffect(() => {
    if (!failed) return;
    if (!scheduleImageAutoRetry()) {
      onFallbackFailRef.current?.();
    }
  }, [failed, kind, normalizedSrc, autoRetry, sourceKey]);

  const triggerErrorFallback = () => {
    invalidateCachedMediaUrl(normalizedSrc);
    if (isRemoteMediaUrl(normalizedSrc) && requestFallback()) {
      setRetryState((prev) =>
        prev.sourceKey === sourceKey
          ? { ...prev, retryWaiting: false }
          : { sourceKey, autoRetry: 0, retryWaiting: false },
      );
      return true;
    }
    if (scheduleImageAutoRetry()) {
      return true;
    }
    onFallbackFailRef.current?.();
    return false;
  };

  return { resolvedSrc, loading, retryWaiting, triggerErrorFallback, autoRetry };
}

interface Props extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> {
  src: string;
  thumbSrc?: string | null;
  preferThumbOnly?: boolean;
  priority?: TezaMediaPriority;
  mediaKind?: "image" | "thumb";
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  retryKey?: number;
  loadingPlaceholderClassName?: string;
  onFallbackFail?: () => void;
}

export function RelayImage({
  src,
  thumbSrc,
  preferThumbOnly = false,
  priority,
  mediaKind = "image",
  forceRelay = false,
  threadId,
  msgId,
  retryKey = 0,
  loadingPlaceholderClassName,
  onFallbackFail,
  onError,
  onLoad,
  className,
  ...rest
}: Props) {
  const normalizedFullSrc = normalizeMediaRequestUrl(src);
  const normalizedThumbSrc = normalizeMediaRequestUrl(thumbSrc);
  const baseKey = `${normalizedFullSrc}|${retryKey}`;
  const [upgradedForKey, setUpgradedForKey] = useState<string | null>(null);
  const [thumbBypassedForKey, setThumbBypassedForKey] = useState<string | null>(null);
  const [thumbLoadedForKey, setThumbLoadedForKey] = useState<string | null>(null);
  const [paintedForKey, setPaintedForKey] = useState<string | null>(null);

  const fullAlreadyCached =
    isFullPhotoLoaded(normalizedFullSrc) ||
    upgradedForKey === baseKey ||
    thumbBypassedForKey === baseKey;

  const strategy = resolvePhotoBubbleStrategy({
    fullUrl: normalizedFullSrc,
    thumbUrl: normalizedThumbSrc,
    isSlowNetwork: preferThumbOnly,
    fullAlreadyCached,
  });

  const usingThumbStage =
    strategy.initialKind === "thumb" &&
    Boolean(normalizedFullSrc) &&
    strategy.initialUrl !== normalizedFullSrc;

  const handlePrimaryFail = () => {
    if (usingThumbStage) {
      setThumbBypassedForKey(baseKey);
      return;
    }
    onFallbackFail?.();
  };

  const { resolvedSrc, loading, retryWaiting, triggerErrorFallback, autoRetry } = useRelayElement(
    strategy.initialUrl,
    usingThumbStage ? "thumb" : mediaKind,
    forceRelay,
    threadId,
    msgId,
    handlePrimaryFail,
    retryKey,
    priority,
  );

  const shouldPreloadFull = Boolean(strategy.upgradeUrl) && thumbLoadedForKey === baseKey;
  const { src: upgradeResolvedSrc } = useResolvedMediaUrl(
    shouldPreloadFull && strategy.upgradeUrl ? strategy.upgradeUrl : "",
    forceRelay,
    {
      kind: mediaKind,
      threadId,
      msgId,
      retryKey,
      priority,
    },
  );

  useEffect(() => {
    if (!shouldPreloadFull || !upgradeResolvedSrc) return;
    let cancelled = false;
    const preloader = new Image();
    preloader.referrerPolicy = "no-referrer";
    preloader.onload = () => {
      if (cancelled) return;
      markFullPhotoLoaded(normalizedFullSrc);
      setUpgradedForKey(baseKey);
    };
    preloader.src = upgradeResolvedSrc;
    return () => {
      cancelled = true;
      preloader.onload = null;
      preloader.onerror = null;
    };
  }, [shouldPreloadFull, upgradeResolvedSrc, normalizedFullSrc, baseKey]);

  if (retryWaiting || loading || !resolvedSrc) {
    if (retryWaiting || loading) {
      return (
        <span
          aria-hidden="true"
          data-no-copy="true"
          className={`inline-block min-h-[72px] min-w-[96px] rounded-xl bg-black/10 ${loadingPlaceholderClassName ?? ""} ${className ?? ""}`}
        />
      );
    }
    return null;
  }

  if (loadingPlaceholderClassName && isRemoteMediaUrl(normalizedFullSrc)) {
    const showPendingBox = !fullAlreadyCached && paintedForKey !== baseKey;
    return (
      <span
        className={
          showPendingBox
            ? `relative inline-flex items-center justify-center overflow-hidden rounded-xl bg-black/10 ${loadingPlaceholderClassName}`
            : "relative inline-block"
        }
      >
        {showPendingBox && (
          <span
            aria-hidden="true"
            className="h-5 w-5 animate-spin rounded-full border-2 border-current/25 border-t-current/70 opacity-60"
          />
        )}
        <img
          key={autoRetry}
          {...rest}
          className={
            showPendingBox
              ? "pointer-events-none absolute inset-0 h-full w-full opacity-0"
              : className
          }
          src={resolvedSrc}
          onLoad={(e) => {
            setPaintedForKey(baseKey);
            if (usingThumbStage) {
              setThumbLoadedForKey(baseKey);
            } else if (normalizedFullSrc) {
              markFullPhotoLoaded(normalizedFullSrc);
            }
            onLoad?.(e);
          }}
          onError={(e) => {
            if (!triggerErrorFallback()) onError?.(e);
          }}
        />
      </span>
    );
  }

  return (
    <img
      key={autoRetry}
      {...rest}
      className={className}
      src={resolvedSrc}
      onLoad={(e) => {
        setPaintedForKey(baseKey);
        if (usingThumbStage) {
          setThumbLoadedForKey(baseKey);
        } else if (normalizedFullSrc) {
          markFullPhotoLoaded(normalizedFullSrc);
        }
        onLoad?.(e);
      }}
      onError={(e) => {
        if (!triggerErrorFallback()) onError?.(e);
      }}
    />
  );
}

interface AudioProps extends Omit<AudioHTMLAttributes<HTMLAudioElement>, "src"> {
  src: string;
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  onFallbackFail?: () => void;
}

export function RelayAudio({
  src,
  forceRelay = false,
  threadId,
  msgId,
  onFallbackFail,
  onError,
  ...rest
}: AudioProps) {
  const { resolvedSrc, triggerErrorFallback } = useRelayElement(
    src,
    "audio",
    forceRelay,
    threadId,
    msgId,
    onFallbackFail,
  );
  if (!resolvedSrc) return null;

  return (
    <audio
      {...rest}
      src={resolvedSrc}
      onError={(e) => {
        if (!triggerErrorFallback()) onError?.(e);
      }}
    />
  );
}

interface VideoProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, "src"> {
  src: string;
  priority?: TezaMediaPriority;
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  onFallbackFail?: () => void;
}

export function RelayVideo({
  src,
  poster,
  priority,
  forceRelay = false,
  threadId,
  msgId,
  onFallbackFail,
  onError,
  ...rest
}: VideoProps) {
  const { resolvedSrc, triggerErrorFallback } = useRelayElement(
    src,
    "video",
    forceRelay,
    threadId,
    msgId,
    onFallbackFail,
    0,
    priority,
  );
  const { src: resolvedPosterSrc } = useResolvedMediaUrl(poster || "", forceRelay, {
    kind: "thumb",
    threadId,
    msgId,
    priority,
  });
  if (!resolvedSrc) return null;

  return (
    <video
      {...rest}
      src={resolvedSrc}
      poster={resolvedPosterSrc || undefined}
      onError={(e) => {
        if (!triggerErrorFallback()) onError?.(e);
      }}
    />
  );
}
