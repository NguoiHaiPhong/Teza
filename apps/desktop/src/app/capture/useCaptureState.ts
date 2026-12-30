import { useRef, useState } from "react";
import {
  DEFAULT_CAPTURE_HIDE_HOTKEY, DEFAULT_CAPTURE_INCLUDE_HOTKEY,
} from "../../utils/captureHotkeys";
import type { MonitorInfoDto } from "../../types";

export function useCaptureState() {
  const [capturingScreen, setCapturingScreen] = useState(false);
  const [captureHotkeys, setCaptureHotkeys] = useState({
    hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY,
    include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY,
    hide_registered: false,
    include_registered: false,
  });
  const captureHotkeysRef = useRef(captureHotkeys);
  captureHotkeysRef.current = captureHotkeys;
  const [hideWindowOnCapture, setHideWindowOnCapture] = useState(
    () => localStorage.getItem("teza.screenshotHideWindow") !== "0",
  );

  const [screenshotEditor, setScreenshotEditor] = useState<{
    sourceUrl: string;
    revokeUrl?: string;
    initialMode: "crop" | "annotate";
    editingAttachmentId?: string | null;
    monitors: MonitorInfoDto[];
    activeMonitorIndex: number | null;
    canRecapture: boolean;
  } | null>(null);

  const capturingScreenRef = useRef<boolean>(capturingScreen);
  const screenshotEditorRef = useRef(screenshotEditor);
  const handleCaptureScreenRef = useRef<(opts?: { hideWindow?: boolean }) => void>(() => {});

  capturingScreenRef.current = capturingScreen;
  screenshotEditorRef.current = screenshotEditor;

  return {
    capturingScreen, setCapturingScreen, captureHotkeys, setCaptureHotkeys, captureHotkeysRef,
    hideWindowOnCapture, setHideWindowOnCapture, screenshotEditor, setScreenshotEditor,
    capturingScreenRef, screenshotEditorRef, handleCaptureScreenRef,
  };
}

export type CaptureStateModel = ReturnType<typeof useCaptureState>;
