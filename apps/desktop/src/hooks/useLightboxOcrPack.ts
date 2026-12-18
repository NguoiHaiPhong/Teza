import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { bridge, isTauri } from "../bridge";
import type { LocalOcrDownloadProgressDto, LocalOcrStatusDto } from "../types";
import { lightboxPackPrompt } from "../utils/lightboxOcr";

const DISMISSED = "teza.lightbox.ocr.deferred";

function readDismissedVersion() {
  try {
    return localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
}

export function useLightboxOcrPack(active: boolean, imageLoaded: boolean) {
  const [status, setStatus] = useState<LocalOcrStatusDto | null>(null);
  const [deferred, setDeferred] = useState(readDismissedVersion);
  const [requested, setRequested] = useState(false);
  const [percent, setPercent] = useState(0);
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const epoch = useRef(0);
  const installing = useRef(false);
  const enabled = active && isTauri();

  useEffect(() => {
    const id = ++epoch.current;
    installing.current = false;
    setStatus(null);
    setPercent(0);
    setFailed(false);
    if (!enabled) {
      setRequested(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const next = await bridge.captureLocalOcrStatus();
        if (id !== epoch.current || installing.current) return;
        timer = undefined;
        setStatus(next);
        // The install may have started in another window before this one opened.
        if (next.downloading && !next.installed) timer = setTimeout(check, 1000);
      } catch {
        if (id === epoch.current) setFailed(true);
      }
    };
    void check();
    const subscription = listen<LocalOcrDownloadProgressDto>("teza://local-ocr-progress", ({ payload }) => {
      if (id !== epoch.current || !payload) return;
      setPercent(payload.percent);
      if (installing.current) return;
      if (payload.stage === "ready") refresh((value) => value + 1);
      else if (timer === undefined) {
        // Poll only while an external download is active, including failures.
        setStatus((s) => s && { ...s, downloading: true });
        timer = setTimeout(check, 1000);
      }
    }).catch(() => undefined);
    return () => {
      ++epoch.current;
      clearTimeout(timer);
      void subscription.then((stop) => stop?.());
    };
  }, [enabled, revision]);

  const request = useCallback(() => setRequested(true), []);
  const recheck = useCallback(() => refresh((value) => value + 1), []);
  const defer = () => {
    setRequested(false);
    setFailed(false);
    if (!status) return;
    setDeferred(status.version);
    try {
      localStorage.setItem(DISMISSED, status.version);
    } catch {
      // The current viewer can still remember the choice.
    }
  };
  const install = async () => {
    if (!enabled || !imageLoaded || installing.current) return;
    if (!status) {
      recheck();
      return;
    }
    if (status.installed || status.downloading) return;
    const id = epoch.current;
    installing.current = true;
    setFailed(false);
    setRequested(true);
    setPercent(0);
    setStatus({ ...status, downloading: true });
    try {
      const next = await bridge.captureLocalOcrInstall();
      if (id !== epoch.current) return;
      setStatus(next);
      setFailed(!next.installed);
      setRequested(!next.installed);
    } catch {
      if (id === epoch.current) {
        setStatus({ ...status, downloading: false });
        setFailed(true);
      }
    } finally {
      if (id === epoch.current) installing.current = false;
    }
  };

  return {
    installed: enabled && Boolean(status?.installed),
    prompt: lightboxPackPrompt(enabled && imageLoaded, status, deferred, requested, failed),
    sizeMb: Math.ceil((status?.total_bytes ?? 0) / 1_000_000),
    percent, request, recheck, defer, install,
  };
}
