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
} from "../utils/mediaCache";

const IMAGE_LOAD_AUTO_RETRY_DELAYS_MS = [600, 1500] as const;

function useRelayElement(
  src: string,
  kind: TezaMediaKind,
  forceRelay: boolean,
  threadId?: string,
  msgId?: string,
  onFallbackFail?: () => void,
  externalRetryKey = 0,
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
    { kind, threadId, msgId, retryKey: effectiveRetryKey },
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
  reservePhotoSpace?: boolean;
  src: string;
  mediaKind?: "image" | "thumb";
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  retryKey?: number;
  onFallbackFail?: () => void;
}

// Reuse only numeric dimensions of previously rendered standalone photos.
const photoSizes = new Map<string, { width: number; height: number }>();

export function RelayImage({
  reservePhotoSpace = false,
  src,
  mediaKind = "image",
  forceRelay = false,
  threadId,
  msgId,
  retryKey = 0,
  onFallbackFail,
  onError,
  className,
  onLoad,
  ...rest
}: Props) {
  const { resolvedSrc, loading, retryWaiting, triggerErrorFallback, autoRetry } = useRelayElement(
    src,
    mediaKind,
    forceRelay,
    threadId,
    msgId,
    onFallbackFail,
    retryKey,
  );
  const sizeKey = reservePhotoSpace && threadId && msgId
    ? JSON.stringify([threadId, msgId]) : null;
  const size = sizeKey ? photoSizes.get(sizeKey) : undefined;
  if (retryWaiting || loading || !resolvedSrc) {
    if (retryWaiting || loading) {
      return (
        <span
          aria-hidden="true"
          data-no-copy="true"
          style={size}
          className={`inline-block min-h-[72px] min-w-[96px] animate-pulse rounded-xl bg-black/10 ${className ?? ""}`}
        />
      );
    }
    return null;
  }

  return (
    <img
      key={`${autoRetry}:${resolvedSrc.slice(0, 48)}`}
      {...rest}
      width={rest.width ?? size?.width}
      height={rest.height ?? size?.height}
      onLoad={(event) => {
        if (sizeKey) {
          const { width, height } = event.currentTarget;
          if (width && height) {
            photoSizes.set(sizeKey, { width, height });
            if (photoSizes.size > 256) photoSizes.delete(photoSizes.keys().next().value!);
          }
        }
        onLoad?.(event);
      }}
      className={className}
      src={resolvedSrc}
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
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  onFallbackFail?: () => void;
}

export function RelayVideo({
  src,
  poster,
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
  );
  const { src: resolvedPosterSrc } = useResolvedMediaUrl(poster || "", forceRelay, {
    kind: "thumb",
    threadId,
    msgId,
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
