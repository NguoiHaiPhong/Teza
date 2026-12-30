import { useEffect, useState } from "react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import {
    DEFAULT_CAPTURE_HIDE_HOTKEY,
    DEFAULT_CAPTURE_INCLUDE_HOTKEY, recordCaptureHotkeyFromEvent
} from "../../utils/captureHotkeys";
import {
    loadQuickReactShortcutPref, subscribeQuickReactShortcutPref, type QuickReactShortcutPref
} from "../../utils/reactionPicker";
import type {
    CaptureHotkeysStatusDto
} from "../../types";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";

interface Options {
  open: SettingsModalProps["open"];
  activeTab: CanonicalSettingsTab;
  mountedRef: React.RefObject<boolean>;
}

export function useShortcutsSettings({
  open, activeTab, mountedRef,
}: Options) {
  const { t } = useI18n();
  const [quickReactPref, setQuickReactPref] = useState<QuickReactShortcutPref>(() =>
    loadQuickReactShortcutPref(),
  );
  useEffect(() => subscribeQuickReactShortcutPref(setQuickReactPref), []);

  const [captureHotkeys, setCaptureHotkeys] = useState<CaptureHotkeysStatusDto>({
    hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY,
    include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY,
    hide_registered: true,
    include_registered: true,
    hide_conflict: false,
    include_conflict: false,
    default_hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY,
    default_include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY,
  });
  const [recordingCaptureKey, setRecordingCaptureKey] = useState<"hide" | "include" | null>(null);
  const [captureHotkeySaving, setCaptureHotkeySaving] = useState(false);
  const [captureHotkeyError, setCaptureHotkeyError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || activeTab !== "shortcuts") return;
    let cancelled = false;
    setCaptureHotkeyError(null);
    void bridge
      .captureGetHotkeys()
      .then((st) => {
        if (!cancelled && mountedRef.current) setCaptureHotkeys(st);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, activeTab]);

  const saveCaptureHotkeys = async (nextHide: string, nextInclude: string) => {
    if (captureHotkeySaving) return;
    setCaptureHotkeySaving(true);
    setCaptureHotkeyError(null);
    try {
      const updated = await bridge.captureSetHotkeys(nextHide, nextInclude);
      if (mountedRef.current) {
        setCaptureHotkeys(updated);
        setRecordingCaptureKey(null);
      }
    } catch (err) {
      if (mountedRef.current) {
        setCaptureHotkeyError(String(err));
      }
    } finally {
      if (mountedRef.current) {
        setCaptureHotkeySaving(false);
      }
    }
  };

  useEffect(() => {
    if (!open || !recordingCaptureKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingCaptureKey(null);
        setCaptureHotkeyError(null);
        return;
      }
      if (!e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === "Backspace" || e.key === "Delete")) {
        const nextHide = recordingCaptureKey === "hide" ? "" : captureHotkeys.hide_hotkey;
        const nextInclude = recordingCaptureKey === "include" ? "" : captureHotkeys.include_hotkey;
        void saveCaptureHotkeys(nextHide, nextInclude);
        return;
      }
      const res = recordCaptureHotkeyFromEvent(e);
      if (res.ignored) return;
      if (res.error === "meta_unsupported") {
        setCaptureHotkeyError(t("captureHotkeyErrMeta"));
        return;
      }
      if (res.error === "modifier_required") {
        setCaptureHotkeyError(t("captureHotkeyErrModifier"));
        return;
      }
      if (res.error === "unsupported_key" || !res.hotkey) {
        setCaptureHotkeyError(t("captureHotkeyErrKey"));
        return;
      }
      const nextHide = recordingCaptureKey === "hide" ? res.hotkey : captureHotkeys.hide_hotkey;
      const nextInclude =
        recordingCaptureKey === "include" ? res.hotkey : captureHotkeys.include_hotkey;
      if (nextHide && nextInclude && nextHide === nextInclude) {
        setCaptureHotkeyError(t("captureHotkeyErrDuplicate"));
        return;
      }
      void saveCaptureHotkeys(nextHide, nextInclude);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, recordingCaptureKey, captureHotkeys, captureHotkeySaving, t]);

  return {
    setRecordingCaptureKey, setCaptureHotkeyError, captureHotkeySaving, captureHotkeys,
    saveCaptureHotkeys, recordingCaptureKey, captureHotkeyError, quickReactPref,
    setQuickReactPref,
  };
}
