import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Loader2,
  Mic,
  Pause,
  Play,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { formatFileSizeLimit } from "../utils/uploadLimits";
import {
  appendWaveformBar,
  blobToBase64,
  classifyMicError,
  DEFAULT_WAVEFORM_BARS,
  formatVoiceDuration,
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_MS,
  MIN_VOICE_DURATION_MS,
  pickSupportedVoiceMime,
  sampleWaveformLevel,
  type MicErrorKind,
} from "../utils/voiceRecorder";

export interface VoiceRecordingResult {
  audioBase64: string;
  mimeType: string;
  durationMs: number;
  sizeBytes: number;
}

export interface VoiceRecorderLabels {
  recordingStatus: string;
  pausedStatus: string;
  previewStatus: string;
  sendingStatus: string;
  initializingStatus: string;
  maxDurationHint: string;
  tooShortHint: string;
  tooLargeError: string;
  emptyRecordingError: string;
  cancelButtonTitle: string;
  pauseButtonTitle: string;
  resumeButtonTitle: string;
  stopButtonTitle: string;
  sendButtonTitle: string;
  retryButtonLabel: string;
  closeButtonLabel: string;
  audioPreviewLabel: string;
  errorDeniedTitle: string;
  errorDeniedHint: string;
  errorNotFoundTitle: string;
  errorNotFoundHint: string;
  errorBusyTitle: string;
  errorBusyHint: string;
  errorUnsupportedTitle: string;
  errorUnsupportedHint: string;
  errorGenericTitle: string;
  errorGenericHint: string;
}

export const DEFAULT_VOICE_RECORDER_LABELS: VoiceRecorderLabels = {
  recordingStatus: "Đang ghi âm",
  pausedStatus: "Đã tạm dừng",
  previewStatus: "Nghe lại trước khi gửi",
  sendingStatus: "Đang gửi tin nhắn thoại...",
  initializingStatus: "Đang kết nối micro...",
  maxDurationHint: "Đã đạt giới hạn tối đa 05:00",
  tooShortHint: "Ghi âm quá ngắn (tối thiểu 0,4 giây)",
  tooLargeError: "Tin nhắn thoại vượt quá giới hạn 25 MB.",
  emptyRecordingError: "Không ghi nhận được dữ liệu âm thanh. Vui lòng thử lại.",
  cancelButtonTitle: "Hủy và xóa bản ghi (Esc)",
  pauseButtonTitle: "Tạm dừng ghi âm",
  resumeButtonTitle: "Tiếp tục ghi âm",
  stopButtonTitle: "Dừng để nghe lại",
  sendButtonTitle: "Gửi tin nhắn thoại",
  retryButtonLabel: "Thử lại",
  closeButtonLabel: "Đóng",
  audioPreviewLabel: "Nghe lại tin nhắn thoại vừa ghi",
  errorDeniedTitle: "Chưa được cấp quyền truy cập micro",
  errorDeniedHint:
    "Hãy cho phép Teza sử dụng micro trong Cài đặt Windows > Quyền riêng tư & bảo mật > Micro, rồi bấm Thử lại.",
  errorNotFoundTitle: "Không tìm thấy micro",
  errorNotFoundHint:
    "Hãy kiểm tra micro đã được kết nối và chọn làm thiết bị đầu vào mặc định trên máy tính.",
  errorBusyTitle: "Micro đang được ứng dụng khác sử dụng",
  errorBusyHint:
    "Hãy đóng ứng dụng hoặc cuộc gọi khác đang chiếm micro rồi bấm Thử lại.",
  errorUnsupportedTitle: "Thiết bị chưa hỗ trợ ghi âm trực tiếp",
  errorUnsupportedHint:
    "WebView hiện tại không hỗ trợ MediaRecorder hoặc getUserMedia.",
  errorGenericTitle: "Không thể bắt đầu ghi âm",
  errorGenericHint:
    "Đã xảy ra lỗi khi khởi tạo micro. Hãy kiểm tra thiết bị âm thanh và thử lại.",
};

export interface VoiceRecorderBarProps {
  onSendVoice: (result: VoiceRecordingResult) => Promise<void> | void;
  onCancel: () => void;
  onError?: (err: unknown) => void;
  labels?: Partial<VoiceRecorderLabels>;
  disabled?: boolean;
  isLocked?: boolean;
  hasBlockingOverlay?: boolean;
  maxDurationMs?: number;
  maxBytes?: number;
  waveformBars?: number;
}

type RecorderPhase =
  | "initializing"
  | "recording"
  | "paused"
  | "preview"
  | "sending"
  | "error";

type AudioContextCtor = typeof AudioContext;

const RECORDER_TIMESLICE_MS = 250;
const WAVEFORM_SAMPLE_INTERVAL_MS = 60;

function getAudioContextConstructor(): AudioContextCtor | null {
  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: AudioContextCtor;
  };
  return typeof g.AudioContext === "function"
    ? g.AudioContext
    : typeof g.webkitAudioContext === "function"
      ? g.webkitAudioContext
      : null;
}

export function extractVoiceSendErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) {
      return msg.trim();
    }
  }
  return fallback;
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.onended = null;
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors.
    }
  }
}

export function VoiceRecorderBar({
  onSendVoice,
  onCancel,
  onError,
  labels: labelsProp,
  disabled = false,
  isLocked = false,
  hasBlockingOverlay = false,
  maxDurationMs = MAX_VOICE_DURATION_MS,
  maxBytes = MAX_VOICE_BYTES,
  waveformBars = DEFAULT_WAVEFORM_BARS,
}: VoiceRecorderBarProps) {
  const effectiveMaxDurationMs = Math.max(
    MIN_VOICE_DURATION_MS,
    Math.min(MAX_VOICE_DURATION_MS, Math.floor(maxDurationMs)),
  );
  const effectiveMaxBytes = Math.max(
    1024,
    Math.min(MAX_VOICE_BYTES, Math.floor(maxBytes)),
  );
  const barCount = Math.max(8, Math.min(72, Math.floor(waveformBars)));

  const l = useMemo<VoiceRecorderLabels>(
    () => ({
      ...DEFAULT_VOICE_RECORDER_LABELS,
      ...labelsProp,
    }),
    [labelsProp],
  );

  const [phase, setPhase] = useState<RecorderPhase>("initializing");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [waveform, setWaveform] = useState<number[]>(() =>
    new Array<number>(barCount).fill(0),
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sizeBytes, setSizeBytes] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const [errorKind, setErrorKind] = useState<MicErrorKind | null>(null);
  const [customErrorText, setCustomErrorText] = useState<string | null>(null);
  const [canPause, setCanPause] = useState(true);

  const mountedRef = useRef(true);
  const sessionIdRef = useRef(0);
  const sendingRef = useRef(false);

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const timeDomainBufRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const sampleTimerRef = useRef<number | null>(null);

  const chunksRef = useRef<Blob[]>([]);
  const recordedBytesRef = useRef(0);
  const recordedBlobRef = useRef<Blob | null>(null);
  const recordedMimeRef = useRef<string>("audio/mp4");
  const previewUrlRef = useRef<string | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  const accumulatedMsRef = useRef(0);
  const segmentStartMsRef = useRef<number | null>(null);
  const stopActionRef = useRef<"preview" | "send">("preview");
  const finalDurationMsRef = useRef(0);
  const stopReasonNoticeRef = useRef<string | null>(null);

  const onSendVoiceRef = useRef(onSendVoice);
  onSendVoiceRef.current = onSendVoice;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const labelsRef = useRef(l);
  labelsRef.current = l;

  const getCurrentElapsedMs = useCallback((): number => {
    const activePart =
      segmentStartMsRef.current !== null
        ? Math.max(0, Date.now() - segmentStartMsRef.current)
        : 0;
    return accumulatedMsRef.current + activePart;
  }, []);

  const clearSampleTimer = useCallback(() => {
    if (sampleTimerRef.current !== null) {
      window.clearInterval(sampleTimerRef.current);
      sampleTimerRef.current = null;
    }
  }, []);

  const closeAudioGraph = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down nodes.
      }
      sourceNodeRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down nodes.
      }
      analyserRef.current = null;
    }
    timeDomainBufRef.current = null;

    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => {
        // Ignore close errors if context is already closing.
      });
    }
  }, []);

  const revokePreviewUrl = useCallback(() => {
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
      } catch {
        // Ignore pause errors during teardown.
      }
    }
    const existing = previewUrlRef.current;
    previewUrlRef.current = null;
    if (existing) {
      URL.revokeObjectURL(existing);
    }
    if (mountedRef.current) {
      setPreviewUrl(null);
    }
  }, []);

  const releaseCaptureResources = useCallback(() => {
    clearSampleTimer();
    closeAudioGraph();

    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors when tearing down.
        }
      }
    }

    const stream = streamRef.current;
    streamRef.current = null;
    stopStreamTracks(stream);
  }, [clearSampleTimer, closeAudioGraph]);

  const teardownAll = useCallback(() => {
    sessionIdRef.current += 1;
    sendingRef.current = false;
    releaseCaptureResources();
    revokePreviewUrl();
    chunksRef.current = [];
    recordedBytesRef.current = 0;
    recordedBlobRef.current = null;
    accumulatedMsRef.current = 0;
    segmentStartMsRef.current = null;
    finalDurationMsRef.current = 0;
    stopReasonNoticeRef.current = null;
  }, [releaseCaptureResources, revokePreviewUrl]);

  const ensurePreviewUrlForBlob = useCallback(
    (blob: Blob): string => {
      if (previewUrlRef.current) {
        return previewUrlRef.current;
      }
      const nextUrl = URL.createObjectURL(blob);
      previewUrlRef.current = nextUrl;
      if (mountedRef.current) {
        setPreviewUrl(nextUrl);
      }
      return nextUrl;
    },
    [],
  );

  const submitVoiceBlob = useCallback(
    async (
      blob: Blob,
      mimeType: string,
      durationMs: number,
      sessionId: number,
    ) => {
      if (sendingRef.current) {
        return;
      }
      if (blob.size <= 0) {
        if (mountedRef.current && sessionId === sessionIdRef.current) {
          setCustomErrorText(labelsRef.current.emptyRecordingError);
          setErrorKind("error");
          setPhase("error");
        }
        return;
      }
      if (blob.size > effectiveMaxBytes) {
        if (mountedRef.current && sessionId === sessionIdRef.current) {
          revokePreviewUrl();
          recordedBlobRef.current = null;
          setCustomErrorText(labelsRef.current.tooLargeError);
          setErrorKind("error");
          setPhase("error");
        }
        return;
      }

      if (audioElRef.current) {
        try {
          audioElRef.current.pause();
        } catch {
          // Ignore pause errors.
        }
      }

      sendingRef.current = true;
      if (mountedRef.current && sessionId === sessionIdRef.current) {
        setNotice(null);
        setSendFailed(false);
        setPhase("sending");
      }

      try {
        const audioBase64 = await blobToBase64(blob);
        if (!mountedRef.current || sessionId !== sessionIdRef.current) {
          return;
        }
        await onSendVoiceRef.current({
          audioBase64,
          mimeType,
          durationMs,
          sizeBytes: blob.size,
        });
        if (mountedRef.current && sessionId === sessionIdRef.current) {
          sendingRef.current = false;
          setSendFailed(false);
          revokePreviewUrl();
          recordedBlobRef.current = null;
        }
      } catch (err) {
        sendingRef.current = false;
        onErrorRef.current?.(err);
        if (mountedRef.current && sessionId === sessionIdRef.current) {
          // Keep the recorded audio intact in preview mode so user can retry sending.
          recordedBlobRef.current = blob;
          recordedMimeRef.current = mimeType;
          ensurePreviewUrlForBlob(blob);
          setSizeBytes(blob.size);
          setElapsedMs(durationMs);
          setSendFailed(true);
          setNotice(extractVoiceSendErrorMessage(err, labelsRef.current.errorGenericTitle));
          setPhase("preview");
        }
      }
    },
    [effectiveMaxBytes, ensurePreviewUrlForBlob, revokePreviewUrl],
  );

  const stopRecorderGracefully = useCallback(
    (action: "preview" | "send", reasonNotice: string | null = null) => {
      const recorder = recorderRef.current;
      const frozenMs = Math.min(effectiveMaxDurationMs, getCurrentElapsedMs());
      accumulatedMsRef.current = frozenMs;
      segmentStartMsRef.current = null;
      finalDurationMsRef.current = frozenMs;
      stopActionRef.current = action;
      stopReasonNoticeRef.current = reasonNotice;

      clearSampleTimer();
      closeAudioGraph();
      if (mountedRef.current) {
        setElapsedMs(frozenMs);
      }

      let stopError: unknown = null;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
          if (
            mountedRef.current &&
            action === "send" &&
            recorderRef.current === recorder
          ) {
            setPhase("sending");
          }
          return;
        } catch (err) {
          stopError = err;
        }
      }

      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
      }
      recorderRef.current = null;
      const stream = streamRef.current;
      streamRef.current = null;
      stopStreamTracks(stream);
      chunksRef.current = [];
      recordedBytesRef.current = 0;

      if (mountedRef.current) {
        setCustomErrorText(null);
        setErrorKind(stopError ? classifyMicError(stopError) : "error");
        setPhase("error");
      }
      if (stopError) {
        onErrorRef.current?.(stopError);
      }
    },
    [clearSampleTimer, closeAudioGraph, effectiveMaxDurationMs, getCurrentElapsedMs],
  );

  const startSamplingInterval = useCallback(
    (sessionId: number) => {
      clearSampleTimer();
      sampleTimerRef.current = window.setInterval(() => {
        if (!mountedRef.current || sessionId !== sessionIdRef.current) {
          clearSampleTimer();
          return;
        }
        const currentElapsed = getCurrentElapsedMs();
        if (currentElapsed >= effectiveMaxDurationMs) {
          stopRecorderGracefully("preview", labelsRef.current.maxDurationHint);
          return;
        }
        setElapsedMs(currentElapsed);

        const analyser = analyserRef.current;
        const buf = timeDomainBufRef.current;
        if (analyser && buf) {
          analyser.getByteTimeDomainData(buf);
          const level = sampleWaveformLevel(buf);
          setWaveform((prev) => appendWaveformBar(prev, level, barCount));
        }
      }, WAVEFORM_SAMPLE_INTERVAL_MS);
    },
    [
      barCount,
      clearSampleTimer,
      effectiveMaxDurationMs,
      getCurrentElapsedMs,
      stopRecorderGracefully,
    ],
  );

  const startRecording = useCallback(async () => {
    teardownAll();
    const sessionId = sessionIdRef.current;

    if (!mountedRef.current) {
      return;
    }

    setPhase("initializing");
    setElapsedMs(0);
    setSizeBytes(0);
    setNotice(null);
    setSendFailed(false);
    setErrorKind(null);
    setCustomErrorText(null);
    setWaveform(new Array<number>(barCount).fill(0));

    const hasGetUserMedia =
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function";
    const hasMediaRecorder = typeof MediaRecorder === "function";

    if (!hasGetUserMedia || !hasMediaRecorder) {
      setErrorKind("unsupported");
      setPhase("error");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (!mountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      const kind = classifyMicError(err);
      setErrorKind(kind);
      setPhase("error");
      onErrorRef.current?.(err);
      return;
    }

    // CRITICAL: If user cancelled or component unmounted while getUserMedia was pending,
    // immediately stop all returned tracks so the microphone indicator never stays live.
    if (!mountedRef.current || sessionId !== sessionIdRef.current) {
      stopStreamTracks(stream);
      return;
    }

    streamRef.current = stream;

    const preferredMime = pickSupportedVoiceMime();
    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch (err) {
        stopStreamTracks(stream);
        streamRef.current = null;
        if (!mountedRef.current || sessionId !== sessionIdRef.current) {
          return;
        }
        setErrorKind(classifyMicError(err));
        setPhase("error");
        onErrorRef.current?.(err);
        return;
      }
    }

    recorderRef.current = recorder;
    setCanPause(typeof recorder.pause === "function" && typeof recorder.resume === "function");

    // Optional live waveform analyser (recording still works even if AudioContext fails).
    const AudioCtx = getAudioContextConstructor();
    if (AudioCtx) {
      try {
        const ctx = new AudioCtx();
        if (ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        sourceNodeRef.current = source;
        const analyser = ctx.createAnalyser();
        analyserRef.current = analyser;
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        timeDomainBufRef.current = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      } catch {
        closeAudioGraph();
      }
    }

    chunksRef.current = [];
    recordedBytesRef.current = 0;
    recordedBlobRef.current = null;
    stopActionRef.current = "preview";
    stopReasonNoticeRef.current = null;

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (!mountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
        recordedBytesRef.current += ev.data.size;
        if (
          recordedBytesRef.current >= effectiveMaxBytes &&
          recorder.state !== "inactive"
        ) {
          stopRecorderGracefully("preview", labelsRef.current.tooLargeError);
        }
      }
    };

    recorder.onerror = (ev: Event) => {
      if (!mountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      const errObj = (ev as Event & { error?: unknown }).error ?? ev;
      releaseCaptureResources();
      setErrorKind(classifyMicError(errObj));
      setPhase("error");
      onErrorRef.current?.(errObj);
    };

    recorder.onstop = () => {
      // Release mic tracks & AudioContext as soon as MediaRecorder finalizes the container.
      const activeStream = streamRef.current;
      streamRef.current = null;
      stopStreamTracks(activeStream);
      clearSampleTimer();
      closeAudioGraph();
      recorderRef.current = null;

      if (!mountedRef.current || sessionId !== sessionIdRef.current) {
        chunksRef.current = [];
        return;
      }

      const chunks = chunksRef.current;
      chunksRef.current = [];
      const effectiveMime =
        recorder.mimeType || preferredMime || chunks[0]?.type || "audio/mp4";
      const blob = new Blob(chunks, { type: effectiveMime });
      const durationMs = finalDurationMsRef.current;
      const reasonNotice = stopReasonNoticeRef.current;
      stopReasonNoticeRef.current = null;

      if (blob.size <= 0) {
        setCustomErrorText(labelsRef.current.emptyRecordingError);
        setErrorKind("error");
        setPhase("error");
        return;
      }

      if (blob.size > effectiveMaxBytes) {
        setCustomErrorText(labelsRef.current.tooLargeError);
        setErrorKind("error");
        setPhase("error");
        return;
      }

      recordedBlobRef.current = blob;
      recordedMimeRef.current = effectiveMime;
      setSizeBytes(blob.size);
      setElapsedMs(durationMs);

      if (stopActionRef.current === "send") {
        if (durationMs < MIN_VOICE_DURATION_MS) {
          revokePreviewUrl();
          ensurePreviewUrlForBlob(blob);
          setSendFailed(false);
          setNotice(labelsRef.current.tooShortHint);
          setPhase("preview");
          return;
        }
        void submitVoiceBlob(blob, effectiveMime, durationMs, sessionId);
        return;
      }

      revokePreviewUrl();
      ensurePreviewUrlForBlob(blob);
      setSendFailed(false);
      setNotice(
        durationMs < MIN_VOICE_DURATION_MS
          ? labelsRef.current.tooShortHint
          : reasonNotice,
      );
      setPhase("preview");
    };

    // Handle external microphone disconnect cleanly mid-recording.
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (!mountedRef.current || sessionId !== sessionIdRef.current) {
          return;
        }
        if (recorderRef.current && recorderRef.current.state !== "inactive") {
          if (recordedBytesRef.current > 0) {
            stopRecorderGracefully("preview", null);
          } else {
            releaseCaptureResources();
            setErrorKind("not_found");
            setPhase("error");
          }
        }
      };
    }

    try {
      recorder.start(RECORDER_TIMESLICE_MS);
    } catch (err) {
      releaseCaptureResources();
      if (!mountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      setErrorKind(classifyMicError(err));
      setPhase("error");
      onErrorRef.current?.(err);
      return;
    }

    accumulatedMsRef.current = 0;
    segmentStartMsRef.current = Date.now();
    setPhase("recording");
    startSamplingInterval(sessionId);
  }, [
    barCount,
    clearSampleTimer,
    closeAudioGraph,
    effectiveMaxBytes,
    ensurePreviewUrlForBlob,
    releaseCaptureResources,
    revokePreviewUrl,
    startSamplingInterval,
    stopRecorderGracefully,
    submitVoiceBlob,
    teardownAll,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    void startRecording();
    return () => {
      mountedRef.current = false;
      teardownAll();
    };
  }, [startRecording, teardownAll]);

  const handleCancel = useCallback(() => {
    if (sendingRef.current) return;
    teardownAll();
    onCancelRef.current();
  }, [teardownAll]);

  useEffect(() => {
    if (!isLocked) return;
    if (phase === "recording" || phase === "paused") {
      stopRecorderGracefully("preview", null);
    } else if (phase === "initializing") {
      handleCancel();
    }
  }, [handleCancel, isLocked, phase, stopRecorderGracefully]);

  useEffect(() => {
    if (isLocked || hasBlockingOverlay) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key !== "Escape" || sendingRef.current) return;
      if (
        document.querySelector(
          '[role="dialog"], [aria-modal="true"], [data-teza-floating-popup]',
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      handleCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleCancel, hasBlockingOverlay, isLocked]);

  const handleTogglePause = () => {
    const recorder = recorderRef.current;
    if (!recorder || disabled || isLocked) return;

    if (phase === "recording" && recorder.state === "recording") {
      try {
        recorder.pause();
      } catch {
        return;
      }
      const frozen = Math.min(effectiveMaxDurationMs, getCurrentElapsedMs());
      accumulatedMsRef.current = frozen;
      segmentStartMsRef.current = null;
      clearSampleTimer();
      if (audioCtxRef.current && audioCtxRef.current.state === "running") {
        void audioCtxRef.current.suspend().catch(() => {});
      }
      setElapsedMs(frozen);
      setPhase("paused");
      return;
    }

    if (phase === "paused" && recorder.state === "paused") {
      try {
        recorder.resume();
      } catch {
        return;
      }
      segmentStartMsRef.current = Date.now();
      if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
        void audioCtxRef.current.resume().catch(() => {});
      }
      setNotice(null);
      setPhase("recording");
      startSamplingInterval(sessionIdRef.current);
    }
  };

  const handleStopToPreview = () => {
    if (disabled || isLocked) return;
    if (phase !== "recording" && phase !== "paused") return;
    stopRecorderGracefully("preview", null);
  };

  const handleSend = () => {
    if (disabled || isLocked || sendingRef.current) return;

    if (phase === "recording" || phase === "paused") {
      const current = getCurrentElapsedMs();
      if (current < MIN_VOICE_DURATION_MS) {
        setNotice(l.tooShortHint);
        return;
      }
      setNotice(null);
      stopRecorderGracefully("send", null);
      return;
    }

    if (phase === "preview") {
      const blob = recordedBlobRef.current;
      if (!blob) {
        setCustomErrorText(l.emptyRecordingError);
        setErrorKind("error");
        setPhase("error");
        return;
      }
      if (elapsedMs < MIN_VOICE_DURATION_MS) {
        setNotice(l.tooShortHint);
        return;
      }
      void submitVoiceBlob(
        blob,
        recordedMimeRef.current,
        Math.min(effectiveMaxDurationMs, elapsedMs),
        sessionIdRef.current,
      );
    }
  };

  const errorCopy = useMemo(() => {
    if (customErrorText) {
      return {
        title: customErrorText,
        hint: customErrorText === l.tooLargeError ? "" : l.errorGenericHint,
        retryable: true,
      };
    }
    switch (errorKind) {
      case "denied":
        return {
          title: l.errorDeniedTitle,
          hint: l.errorDeniedHint,
          retryable: true,
        };
      case "not_found":
        return {
          title: l.errorNotFoundTitle,
          hint: l.errorNotFoundHint,
          retryable: true,
        };
      case "busy":
        return {
          title: l.errorBusyTitle,
          hint: l.errorBusyHint,
          retryable: true,
        };
      case "unsupported":
        return {
          title: l.errorUnsupportedTitle,
          hint: l.errorUnsupportedHint,
          retryable: false,
        };
      default:
        return {
          title: l.errorGenericTitle,
          hint: l.errorGenericHint,
          retryable: true,
        };
    }
  }, [customErrorText, errorKind, l]);

  if (phase === "error") {
    return (
      <div
        role="alert"
        data-testid="voice-recorder-error"
        className="teza-anim-pop flex w-full flex-col gap-2 rounded-xl px-3.5 py-2.5"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div className="flex items-start gap-2.5">
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0"
            style={{ color: "var(--danger-text, #f87171)" }}
          />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold leading-snug">
              {errorCopy.title}
            </div>
            {errorCopy.hint && (
              <div
                className="mt-0.5 text-[12px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {errorCopy.hint}
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {errorCopy.retryable && (
              <button
                type="button"
                disabled={disabled || isLocked}
                onClick={() => {
                  void startRecording();
                }}
                className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition disabled:opacity-45"
                style={{
                  background: "var(--accent)",
                  color: "var(--text-on-accent, #171208)",
                }}
              >
                {l.retryButtonLabel}
              </button>
            )}
            <button
              type="button"
              onClick={handleCancel}
              className="hover-surface rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              {l.closeButtonLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isBusy = phase === "sending" || phase === "initializing";
  const isTooShort = phase === "preview" && elapsedMs < MIN_VOICE_DURATION_MS;
  const canSend =
    !disabled &&
    !isLocked &&
    !isBusy &&
    (phase === "recording" ||
      phase === "paused" ||
      (phase === "preview" && Boolean(previewUrl) && !isTooShort));

  const statusLabel =
    phase === "initializing"
      ? l.initializingStatus
      : phase === "recording"
        ? l.recordingStatus
        : phase === "paused"
          ? l.pausedStatus
          : phase === "sending"
            ? l.sendingStatus
            : l.previewStatus;

  return (
    <div
      data-testid="voice-recorder-bar"
      aria-live="polite"
      className="teza-anim-pop flex w-full flex-col gap-1.5 rounded-xl px-3 py-2"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex min-h-[36px] items-center gap-2">
        {/* Delete / Cancel */}
        <button
          type="button"
          disabled={phase === "sending"}
          onClick={handleCancel}
          title={l.cancelButtonTitle}
          aria-label={l.cancelButtonTitle}
          className="hover-surface flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-40"
          style={{ color: "var(--danger-text, #f87171)" }}
        >
          <Trash2 className="h-4 w-4" />
        </button>

        {/* Middle Stage: Initializing | Recording/Paused Waveform | Audio Preview */}
        {phase === "initializing" ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin"
              style={{ color: "var(--accent)" }}
            />
            <span className="truncate" style={{ color: "var(--text-secondary)" }}>
              {l.initializingStatus}
            </span>
          </div>
        ) : phase === "preview" && previewUrl ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <audio
              ref={audioElRef}
              controls
              preload="metadata"
              src={previewUrl}
              aria-label={l.audioPreviewLabel}
              className="h-8 min-w-0 flex-1"
            />
            <div
              className="hidden shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium tabular-nums @[540px]:flex"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <span>{formatVoiceDuration(elapsedMs)}</span>
              {sizeBytes > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatFileSizeLimit(sizeBytes)}</span>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {/* Live mic indicator + duration counter */}
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`inline-flex h-2 w-2 rounded-full ${
                  phase === "recording" ? "animate-pulse" : ""
                }`}
                style={{
                  background:
                    phase === "recording"
                      ? "var(--danger-text, #ef4444)"
                      : "var(--text-secondary)",
                }}
              />
              <Mic
                className="h-4 w-4 shrink-0"
                style={{
                  color:
                    phase === "recording"
                      ? "var(--accent)"
                      : "var(--text-secondary)",
                }}
              />
              <span
                className="text-[13px] font-semibold tabular-nums"
                title={statusLabel}
              >
                {formatVoiceDuration(elapsedMs)}
              </span>
              <span
                className="hidden text-[11px] tabular-nums @[540px]:inline"
                style={{ color: "var(--text-secondary)" }}
              >
                / {formatVoiceDuration(effectiveMaxDurationMs)}
              </span>
            </div>

            {/* Live waveform bars */}
            <div
              aria-label={statusLabel}
              className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden rounded-lg px-2"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {waveform.map((level, idx) => {
                const heightPct = Math.round(14 + Math.max(0, Math.min(1, level)) * 86);
                return (
                  <span
                    key={idx}
                    aria-hidden="true"
                    className="w-[3px] shrink-0 rounded-full transition-[height] duration-75"
                    style={{
                      height: `${heightPct}%`,
                      background:
                        phase === "recording"
                          ? "var(--accent)"
                          : "var(--text-secondary)",
                      opacity: phase === "recording" ? 0.9 : 0.5,
                    }}
                  />
                );
              })}
            </div>
          </div>
        )}

        {/* Recording controls: Pause/Resume & Stop-to-Preview */}
        {(phase === "recording" || phase === "paused") && (
          <div className="flex shrink-0 items-center gap-1">
            {canPause && (
              <button
                type="button"
                disabled={disabled || isLocked}
                onClick={handleTogglePause}
                title={
                  phase === "recording" ? l.pauseButtonTitle : l.resumeButtonTitle
                }
                aria-label={
                  phase === "recording" ? l.pauseButtonTitle : l.resumeButtonTitle
                }
                className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-40"
                style={{ color: "var(--text-primary)" }}
              >
                {phase === "recording" ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
              </button>
            )}
            <button
              type="button"
              disabled={disabled || isLocked}
              onClick={handleStopToPreview}
              title={l.stopButtonTitle}
              aria-label={l.stopButtonTitle}
              className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-40"
              style={{ color: "var(--text-primary)" }}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          </div>
        )}

        {/* Send Voice button */}
        <button
          type="button"
          disabled={!canSend}
          onClick={handleSend}
          title={phase === "sending" ? l.sendingStatus : l.sendButtonTitle}
          aria-label={phase === "sending" ? l.sendingStatus : l.sendButtonTitle}
          className="tf-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-40"
        >
          {phase === "sending" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Subtle status / validation notice row */}
      {(notice || phase === "sending") && (
        <div
          className="flex items-center justify-between gap-2 px-1 text-[11px]"
          style={{
            color:
              sendFailed && phase === "preview"
                ? "var(--danger-text, #f87171)"
                : "var(--text-secondary)",
          }}
        >
          <span className="truncate" title={notice ?? undefined}>
            {phase === "sending" ? l.sendingStatus : notice}
          </span>
          {phase === "preview" && (sendFailed || isTooShort) && (
            <button
              type="button"
              data-testid={
                sendFailed && !isTooShort
                  ? "voice-recorder-retry-send-btn"
                  : "voice-recorder-rerecord-btn"
              }
              disabled={disabled || isLocked}
              onClick={() => {
                if (sendFailed && !isTooShort) {
                  handleSend();
                } else {
                  void startRecording();
                }
              }}
              className="shrink-0 font-medium underline-offset-2 hover:underline disabled:opacity-40"
              style={{ color: "var(--accent)" }}
            >
              {l.retryButtonLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
