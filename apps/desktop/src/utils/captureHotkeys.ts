export const DEFAULT_CAPTURE_HIDE_HOTKEY = "Ctrl+Shift+S";
export const DEFAULT_CAPTURE_INCLUDE_HOTKEY = "Ctrl+Alt+D";

export interface ParsedCaptureHotkey {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string; // "A"-"Z", "0"-"9", "F1"-"F12", "PrintScreen"
  code: string; // e.g. "KeyS", "Digit1", "F9", "PrintScreen"
  canonical: string; // e.g. "Ctrl+Shift+S"
}

export interface CaptureHotkeyRecordResult {
  hotkey: string | null;
  ignored?: boolean;
  error?: "modifier_required" | "meta_unsupported" | "unsupported_key";
}

function keyToCode(key: string): string {
  if (/^[A-Z]$/.test(key)) return `Key${key}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return key;
  if (key === "PrintScreen") return "PrintScreen";
  return "";
}

function normalizeMainKeyToken(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  if (/^[A-Z0-9]$/.test(upper)) return upper;
  if (/^F(?:[1-9]|1[0-2])$/.test(upper)) return upper;
  if (upper === "PRINTSCREEN" || upper === "PRTSC" || upper === "PRTSCN" || upper === "SNAPSHOT") {
    return "PrintScreen";
  }
  return null;
}

export function parseCaptureHotkey(raw: string | null | undefined): ParsedCaptureHotkey | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let mainKey: string | null = null;

  for (const part of trimmed.split("+")) {
    const tok = part.trim();
    if (!tok) return null;
    const upper = tok.toUpperCase();
    if (upper === "CTRL" || upper === "CONTROL") {
      ctrl = true;
    } else if (upper === "ALT" || upper === "OPTION") {
      alt = true;
    } else if (upper === "SHIFT") {
      shift = true;
    } else if (
      upper === "WIN" ||
      upper === "META" ||
      upper === "SUPER" ||
      upper === "CMD" ||
      upper === "COMMAND"
    ) {
      return null;
    } else {
      if (mainKey !== null) return null;
      const norm = normalizeMainKeyToken(tok);
      if (!norm) return null;
      mainKey = norm;
    }
  }

  if (!mainKey || (!ctrl && !alt)) return null;
  const code = keyToCode(mainKey);
  if (!code) return null;

  const parts: string[] = [];
  if (ctrl) parts.push("Ctrl");
  if (alt) parts.push("Alt");
  if (shift) parts.push("Shift");
  parts.push(mainKey);

  return {
    ctrl,
    alt,
    shift,
    key: mainKey,
    code,
    canonical: parts.join("+"),
  };
}

/**
 * Check whether a browser KeyboardEvent matches a configured hotkey string.
 * Checks both `e.code` and `e.key` so Vietnamese IME layouts (UniKey/EVKey) remain reliable.
 */
export function matchesCaptureHotkeyEvent(
  e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code" | "key">,
  hotkeyRaw: string | null | undefined,
): boolean {
  const parsed = parseCaptureHotkey(hotkeyRaw);
  if (!parsed) return false;
  const hasCtrl = Boolean(e.ctrlKey || e.metaKey);
  if (hasCtrl !== parsed.ctrl) return false;
  if (Boolean(e.altKey) !== parsed.alt) return false;
  if (Boolean(e.shiftKey) !== parsed.shift) return false;
  if (e.code === parsed.code) return true;
  const normKey = normalizeMainKeyToken(e.key || "");
  return normKey === parsed.key;
}

/**
 * Convert a live KeyboardEvent from the Settings hotkey recorder into a canonical shortcut string.
 */
export function recordCaptureHotkeyFromEvent(
  e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code" | "key">,
): CaptureHotkeyRecordResult {
  const rawKey = (e.key || "").trim();
  if (
    rawKey === "Control" ||
    rawKey === "Shift" ||
    rawKey === "Alt" ||
    rawKey === "AltGraph" ||
    rawKey === "Meta" ||
    rawKey === "OS"
  ) {
    return { hotkey: null, ignored: true };
  }
  if (e.metaKey) {
    return { hotkey: null, error: "meta_unsupported" };
  }
  if (!e.ctrlKey && !e.altKey) {
    return { hotkey: null, error: "modifier_required" };
  }

  let mainKey: string | null = null;
  if (/^Key[A-Z]$/.test(e.code || "")) {
    mainKey = e.code.slice(3);
  } else if (/^Digit[0-9]$/.test(e.code || "")) {
    mainKey = e.code.slice(5);
  } else if (/^F(?:[1-9]|1[0-2])$/.test(e.code || "")) {
    mainKey = e.code;
  } else if (e.code === "PrintScreen") {
    mainKey = "PrintScreen";
  } else {
    mainKey = normalizeMainKeyToken(rawKey);
  }

  if (!mainKey) {
    return { hotkey: null, error: "unsupported_key" };
  }

  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(mainKey);

  return { hotkey: parts.join("+") };
}

export function formatHotkeyDisplay(hotkey: string | null | undefined): string {
  const parsed = parseCaptureHotkey(hotkey);
  if (!parsed) return "";
  return parsed.canonical.split("+").join(" + ");
}
