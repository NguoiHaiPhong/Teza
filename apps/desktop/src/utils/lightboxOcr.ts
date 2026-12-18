import type { LocalOcrStatusDto, OcrBoxDto, OcrResultDto } from "../types";

export const LIGHTBOX_OCR_CACHE_LIMIT = 24;
export const LIGHTBOX_OCR_AUTO_SCAN_DEBOUNCE_MS = 220;
export const LIGHTBOX_OCR_MAX_DIMENSION = 2200;

export class LightboxOcrCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, OcrResultDto>();

  constructor(maxEntries = LIGHTBOX_OCR_CACHE_LIMIT) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get(key: string): OcrResultDto | null {
    const found = this.map.get(key);
    if (!found) return null;
    this.map.delete(key);
    this.map.set(key, found);
    return found;
  }

  set(key: string, value: OcrResultDto): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) {
        this.map.delete(oldest);
      }
    }
    this.map.set(key, value);
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

export const sharedLightboxOcrCache = new LightboxOcrCache();

export function shouldAutoScanLightboxImage(params: {
  isVideo: boolean;
  imageLoaded: boolean;
  localViInstalled: boolean;
  textLayerEnabled: boolean;
}): boolean {
  return (
    !params.isVideo &&
    params.imageLoaded &&
    params.localViInstalled &&
    params.textLayerEnabled
  );
}

export function sanitizeOcrOverlayBoxes(boxes: readonly OcrBoxDto[] | undefined): OcrBoxDto[] {
  if (!boxes || boxes.length === 0) return [];
  const out: OcrBoxDto[] = [];
  for (const box of boxes) {
    const text = (box.text ?? "").trim();
    if (!text) continue;
    if (
      !Number.isFinite(box.x) ||
      !Number.isFinite(box.y) ||
      !Number.isFinite(box.width) ||
      !Number.isFinite(box.height)
    ) {
      continue;
    }
    const x = Math.max(0, Math.min(1, box.x));
    const y = Math.max(0, Math.min(1, box.y));
    const width = Math.max(0, Math.min(1 - x, box.width));
    const height = Math.max(0, Math.min(1 - y, box.height));
    if (width <= 0.001 || height <= 0.001) continue;
    out.push({ text, x, y, width, height });
  }
  return out;
}

export function extractSelectedTextInsideContainer(containerEl: Element | null): string {
  if (!containerEl || typeof window === "undefined") return "";
  const sel = window.getSelection?.();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  const raw = sel.toString().trim();
  if (!raw) return "";
  for (let i = 0; i < sel.rangeCount; i += 1) {
    const range = sel.getRangeAt(i);
    if (
      containerEl.contains(range.commonAncestorContainer) ||
      containerEl.contains(range.startContainer) ||
      containerEl.contains(range.endContainer)
    ) {
      return raw;
    }
  }
  return "";
}

export function extractImageElementRgba(
  imgEl: HTMLImageElement,
  maxDimension = LIGHTBOX_OCR_MAX_DIMENSION,
): { width: number; height: number; rgba: Uint8Array } | null {
  const natW = imgEl.naturalWidth || imgEl.width;
  const natH = imgEl.naturalHeight || imgEl.height;
  if (!natW || !natH) return null;
  const longest = Math.max(natW, natH);
  const scale = longest > maxDimension ? maxDimension / longest : 1;
  const width = Math.max(1, Math.round(natW * scale));
  const height = Math.max(1, Math.round(natH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(imgEl, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height);
  return {
    width,
    height,
    rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
  };
}

export function lightboxPackPrompt(
  imageVisible: boolean,
  status: Pick<LocalOcrStatusDto, "installed" | "downloading" | "version"> | null,
  deferred: string | null,
  requested: boolean,
  failed: boolean,
): "offer" | "progress" | "retry" | null {
  if (!imageVisible || status?.installed) return null;
  if (failed && requested) return "retry";
  if (!status) return null;
  if (status.downloading) return "progress";
  return requested || deferred !== status.version ? "offer" : null;
}
