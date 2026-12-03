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
  const [autoRetry, setAutoRetry] = useState(0);
  const [retryWaiting, setRetryWaiting] = useState(false);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setAutoRetry(0);
    setRetryWaiting(false);
    return () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [normalizedSrc, externalRetryKey]);

  const effectiveRetryKey = externalRetryKey * 10 + autoRetry;
  const { src: resolvedSrc, loading, failed, requestFallback } = useResolvedMediaUrl(
    normalizedSrc,
    forceRelay,
    { kind, threadId, msgId, retryKey: effectiveRetryKey },
  );
  const onFallbackFailRef = useRef(onFallbackFail);
  onFallbackFailRef.current = onFallbackFail;

  const scheduleImageAutoRetry = () => {
    if (
      kind !== "image" ||
      !isRemoteMediaUrl(normalizedSrc) ||
      autoRetry >= IMAGE_LOAD_AUTO_RETRY_DELAYS_MS.length
    ) {
      return false;
    }
    if (retryTimerRef.current !== null) {
      return true;
    }
    invalidateCachedMediaUrl(normalizedSrc);
    setRetryWaiting(true);
    const delayMs = IMAGE_LOAD_AUTO_RETRY_DELAYS_MS[autoRetry] ?? 1500;
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      setRetryWaiting(false);
      setAutoRetry((prev) => prev + 1);
    }, delayMs);
    return true;
  };

  useEffect(() => {
    if (!failed) return;
    if (!scheduleImageAutoRetry()) {
      onFallbackFailRef.current?.();
    }
  }, [failed, kind, normalizedSrc, autoRetry]);

  const triggerErrorFallback = () => {
    invalidateCachedMediaUrl(normalizedSrc);
    if (isRemoteMediaUrl(normalizedSrc) && requestFallback()) {
      setRetryWaiting(false);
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
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  retryKey?: number;
  onFallbackFail?: () => void;
}

export function RelayImage({
  src,
  forceRelay = false,
  threadId,
  msgId,
  retryKey = 0,
  onFallbackFail,
  onError,
  className,
  ...rest
}: Props) {
  const { resolvedSrc, loading, retryWaiting, triggerErrorFallback, autoRetry } = useRelayElement(
    src,
    "image",
    forceRelay,
    threadId,
    msgId,
    onFallbackFail,
    retryKey,
  );
  // While awaiting fallback fetch or auto-retry backoff, NEVER leave a broken native <img>
  // icon + alt filename visible inside the chat bubble; render a subtle loading skeleton instead.
  if (retryWaiting || loading || !resolvedSrc) {
    if (retryWaiting || loading) {
      return (
        <span
          aria-hidden="true"
          data-no-copy="true"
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
  if (!resolvedSrc) return null;

  return (
    <video
      {...rest}
      src={resolvedSrc}
      onError={(e) => {
        if (!triggerErrorFallback()) onError?.(e);
      }}
    />
  );
}
