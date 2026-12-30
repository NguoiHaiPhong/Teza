import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauri } from "@tauri-apps/api/core";

export const UI_ZOOM_STEPS = [80, 90, 100, 110, 120, 125, 135, 150] as const;
export const UI_ZOOM_KEY = "litechat.uiZoom";
const UI_ZOOM_CHANGED_EVENT = "teza:ui-zoom-changed";

let activeZoomPercent = 100;

function storedZoom() {
  try {
    return window.localStorage.getItem(UI_ZOOM_KEY);
  } catch {
    return null;
  }
}

export function readUiZoom(): number {
  return normalizeZoom(Number(storedZoom()));
}

export function getActiveUiZoom(): number {
  return activeZoomPercent;
}

function normalizeZoom(percent: number) {
  return UI_ZOOM_STEPS.find((step) => step === percent) ?? 100;
}

export function scaleDomRectToWindowBounds(
  rect: { left: number; top: number; width: number; height: number },
  zoomPercent = activeZoomPercent,
) {
  const scale = normalizeZoom(zoomPercent) / 100;
  return {
    x: Math.round(rect.left * scale),
    y: Math.round(rect.top * scale),
    width: Math.round(rect.width * scale),
    height: Math.round(rect.height * scale),
  };
}

export function subscribeActiveUiZoom(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(UI_ZOOM_CHANGED_EVENT, listener);
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener(UI_ZOOM_CHANGED_EVENT, listener);
    }
  };
}

async function applyZoom(percent: number) {
  if (isTauri()) {
    // Native zoom keeps viewport breakpoints, hit testing and popup coordinates in CSS pixels.
    await getCurrentWebview().setZoom(percent / 100);
  } else {
    document.documentElement.style.zoom = String(percent / 100);
  }
  activeZoomPercent = percent;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(UI_ZOOM_CHANGED_EVENT));
  }
}

export async function changeUiZoom(requested: number) {
  const percent = normalizeZoom(requested);
  const previous = readUiZoom();
  await applyZoom(percent);
  try {
    window.localStorage.setItem(UI_ZOOM_KEY, String(percent));
  } catch (error) {
    await applyZoom(previous);
    throw error;
  }
}

// Installed once at startup for main, detached conversations and the media viewer.
// Capture, pin and toast windows have fixed pixel geometry.
export function installUiZoom() {
  activeZoomPercent = 100;
  const sync = () => {
    void applyZoom(readUiZoom()).catch((error) => console.warn("Teza zoom", error));
  };
  if (storedZoom() !== null) sync();
  window.addEventListener("storage", (event) => {
    if (event.key === UI_ZOOM_KEY || event.key === null) sync();
  });
}
