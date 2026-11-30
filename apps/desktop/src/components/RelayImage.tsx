import {
  useEffect,
  useRef,
  useState,
  type AudioHTMLAttributes,
  type ImgHTMLAttributes,
  type VideoHTMLAttributes,
} from "react";
import {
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
) {
  const normalizedSrc = normalizeMediaRequestUrl(src);
  const [autoRetry, setAutoRetry] = useState(0);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setAutoRetry(0);
    return () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [normalizedSrc]);

  const { src: resolvedSrc, failed, requestFallback } = useResolvedMediaUrl(
    normalizedSrc,
    forceRelay,
    { kind, threadId, msgId, retryKey: autoRetry },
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
    const delayMs = IMAGE_LOAD_AUTO_RETRY_DELAYS_MS[autoRetry] ?? 1500;
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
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
    if (isRemoteMediaUrl(normalizedSrc) && requestFallback()) {
      return true;
    }
    if (scheduleImageAutoRetry()) {
      return true;
    }
    onFallbackFailRef.current?.();
    return false;
  };

  return { resolvedSrc, triggerErrorFallback, autoRetry };
}

interface Props extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> {
  src: string;
  forceRelay?: boolean;
  threadId?: string;
  msgId?: string;
  onFallbackFail?: () => void;
}

export function RelayImage({
  src,
  forceRelay = false,
  threadId,
  msgId,
  onFallbackFail,
  onError,
  ...rest
}: Props) {
  const { resolvedSrc, triggerErrorFallback, autoRetry } = useRelayElement(
    src,
    "image",
    forceRelay,
    threadId,
    msgId,
    onFallbackFail,
  );
  if (!resolvedSrc) return null;

  return (
    <img
      key={autoRetry}
      {...rest}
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
