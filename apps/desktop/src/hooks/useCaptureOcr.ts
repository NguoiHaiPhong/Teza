import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { bridge, isTauri } from "../bridge";
import type {
  CaptureOcrMode,
  LocalOcrDownloadProgressDto,
  OcrResultDto,
} from "../types";
import { createCaptureOcrGuard, runGuardedOcrRequest } from "../utils/captureOcrGuard";

export interface CaptureOcrImagePayload {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface RunCaptureOcrOptions {
  preferredLang?: string | null;
  mode?: CaptureOcrMode;
}

export function useCaptureOcr(
  extractImage: () => CaptureOcrImagePayload | null,
  options?: {
    onBeforeStart?: () => void;
    updateLangOnlyWhenUnset?: boolean;
  },
) {
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrResult, setOcrResult] = useState<OcrResultDto | null>(null);
  const [ocrText, setOcrText] = useState("");
  const [ocrLang, setOcrLang] = useState("");
  const [ocrMode, setOcrMode] = useState<CaptureOcrMode>("auto");
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [localOcrProgress, setLocalOcrProgress] =
    useState<LocalOcrDownloadProgressDto | null>(null);

  const guardRef = useRef(createCaptureOcrGuard());
  const ocrLangRef = useRef(ocrLang);
  ocrLangRef.current = ocrLang;
  const ocrModeRef = useRef(ocrMode);
  ocrModeRef.current = ocrMode;
  const extractImageRef = useRef(extractImage);
  extractImageRef.current = extractImage;
  const onBeforeStartRef = useRef(options?.onBeforeStart);
  onBeforeStartRef.current = options?.onBeforeStart;
  const updateLangOnlyWhenUnset = Boolean(options?.updateLangOnlyWhenUnset);

  useEffect(() => {
    const guard = guardRef.current;
    return () => {
      guard.invalidate();
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<LocalOcrDownloadProgressDto>("teza://local-ocr-progress", (ev) => {
      if (disposed || !ev.payload) return;
      if (ev.payload.stage === "ready") {
        setLocalOcrProgress(null);
      } else {
        setLocalOcrProgress(ev.payload);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const closeOcr = useCallback(() => {
    guardRef.current.invalidate();
    setOcrOpen(false);
    setOcrLoading(false);
    setLocalOcrProgress(null);
  }, []);

  const resetOcr = useCallback(() => {
    guardRef.current.invalidate();
    setOcrOpen(false);
    setOcrLoading(false);
    setOcrResult(null);
    setOcrText("");
    setOcrMode("auto");
    setOcrError(null);
    setLocalOcrProgress(null);
  }, []);

  const runOcr = useCallback(
    async (opts?: RunCaptureOcrOptions) => {
      onBeforeStartRef.current?.();
      const payload = extractImageRef.current();
      if (!payload) return;
      const effectiveMode = opts?.mode ?? ocrModeRef.current;
      const effectiveLang = opts?.preferredLang ?? (ocrLangRef.current || null);
      if (opts?.mode) {
        setOcrMode(opts.mode);
      }
      if (typeof opts?.preferredLang === "string") {
        setOcrLang(opts.preferredLang);
      }
      await runGuardedOcrRequest(
        guardRef.current,
        () =>
          bridge.captureOcrRgba(
            payload.width,
            payload.height,
            payload.rgba,
            effectiveLang,
            effectiveMode,
          ),
        {
          onStart: () => {
            setOcrOpen(true);
            setOcrLoading(true);
            setOcrError(null);
            setLocalOcrProgress(null);
          },
          onSuccess: (res) => {
            setOcrResult(res);
            setOcrText(res.text);
            setLocalOcrProgress(null);
            if (
              res.language_tag &&
              res.engine === "windows_ocr" &&
              (!updateLangOnlyWhenUnset || !opts?.preferredLang)
            ) {
              setOcrLang(res.language_tag);
            }
          },
          onError: (err) => {
            setLocalOcrProgress(null);
            setOcrError(String(err));
          },
          onSettledCurrent: () => {
            setOcrLoading(false);
          },
        },
      );
    },
    [updateLangOnlyWhenUnset],
  );

  return {
    ocrOpen,
    ocrLoading,
    ocrResult,
    ocrText,
    setOcrText,
    ocrLang,
    setOcrLang,
    ocrMode,
    setOcrMode,
    ocrError,
    localOcrProgress,
    runOcr,
    closeOcr,
    resetOcr,
  };
}
