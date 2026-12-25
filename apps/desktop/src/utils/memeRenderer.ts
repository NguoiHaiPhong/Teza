import { encodeAnimatedGif, type GifFrameInput } from "./gifEncoder.ts";
import { MAX_PHOTO_BYTES } from "./imageNormalize.ts";
import { drawMemeArt } from "./memeArt.ts";

export type MemeTemplate = "panic" | "chill" | "wow" | "photo";
export type MemeEffect = "none" | "zoom" | "shake" | "reveal";
export type MemeStyle = "classic" | "pop" | "label";
export type MemePlacement = "both" | "bottom" | "top";
export interface MemeSettings {
  template: MemeTemplate;
  effect: MemeEffect;
  style?: MemeStyle;
  fontScale?: number;
  placement?: MemePlacement;
  top: string;
  bottom: string;
  photo?: ImageBitmap | null;
}

export function getMemeCanvasSize(
  settings: Pick<MemeSettings, "template" | "photo">,
  maxSide: number,
): { width: number; height: number } {
  const img = settings.template === "photo" ? settings.photo : null;
  if (!img || img.width <= 0 || img.height <= 0) {
    return { width: maxSide, height: maxSide };
  }
  const aspect = img.width / img.height;
  if (aspect >= 1) {
    return { width: maxSide, height: Math.max(Math.round(maxSide * 0.45), Math.round(maxSide / aspect)) };
  }
  return { width: Math.max(Math.round(maxSide * 0.45), Math.round(maxSide * aspect)), height: maxSide };
}

export class MemeRenderError extends Error {
  readonly code: "photo" | "overflow" | "size" | "render";
  constructor(code: MemeRenderError["code"]) {
    super(code);
    this.code = code;
  }
}

const FRAME_COUNT = 18;
const FRAME_MS = 100;
export const MEME_DURATION_MS = FRAME_COUNT * FRAME_MS;
export const MEME_CAPTION_LIMIT = 100;
export const MEME_PHOTO_MAX_BYTES = 20 * 1024 * 1024;
export const MEME_PHOTO_MAX_SIDE = 8192;
export const MEME_PHOTO_MAX_PIXELS = 24_000_000;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const fonts = '"Arial Black", "Segoe UI Black", "Malgun Gothic", "Segoe UI Emoji", "Apple Color Emoji", system-ui, sans-serif';

function textWidth(m: TextMetrics) {
  return Math.max(m.width, 2 * (m.actualBoundingBoxLeft || 0), 2 * (m.actualBoundingBoxRight || 0));
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth = 436) {
  const fits = (value: string) => textWidth(ctx.measureText(value)) <= maxWidth;
  const lines: string[] = [];
  for (const paragraph of text.split(/\r\n?|[\n\u2028\u2029]/u)) {
    let line = "";
    for (const token of paragraph.trim().match(/\s*\S+/gu) ?? []) {
      if (fits(line + token)) {
        line += token;
        continue;
      }
      if (line) lines.push(line);
      line = token.trimStart();
      if (fits(line)) continue;
      let part = "";
      for (const { segment } of graphemes.segment(line)) {
        if (part && !fits(part + segment)) {
          lines.push(part);
          part = "";
        }
        part += segment;
      }
      line = part;
    }
    lines.push(line);
  }
  return lines;
}

function fitCaption(ctx: CanvasRenderingContext2D, source: string, fontScale = 1, maxWidth = 436, maxHeight = 128) {
  if (source.length > MEME_CAPTION_LIMIT) throw new MemeRenderError("overflow");
  const text = source.trim().normalize("NFC");
  if (!text) return null;
  const maxStart = Math.min(60, Math.max(22, Math.round(46 * fontScale)));
  for (let size = maxStart; size >= 16; size -= 2) {
    ctx.font = `900 ${size}px ${fonts}`;
    let height = 0;
    const rows = wrap(ctx, text, maxWidth).map((line) => {
      const m = ctx.measureText(line);
      const above = Math.max(size * .75, m.actualBoundingBoxAscent ?? size);
      const below = Math.max(size * .14, m.actualBoundingBoxDescent ?? size * .25);
      const step = above + below + Math.max(8, size * .28);
      const baseline = height + (step + above - below) / 2;
      const offset = height;
      height += step;
      return { line, width: textWidth(m), baseline, offset, step };
    });
    if (height <= maxHeight && rows.every((row) => row.width <= maxWidth)) return { font: ctx.font, size, height, rows };
  }
  throw new MemeRenderError("overflow");
}

type Caption = ReturnType<typeof fitCaption>;
const layouts = new WeakMap<CanvasRenderingContext2D, { top: string; bottom: string; fontScale: number; cw: number; ch: number; upper: Caption; lower: Caption }>();

function drawCaption(ctx: CanvasRenderingContext2D, caption: Caption, cx: number, y: number, style: MemeStyle, visible: number) {
  if (!caption || visible <= 0) return;
  ctx.save();
  ctx.translate(cx, y);
  ctx.globalAlpha = visible;
  const scale = .65 + .35 * visible;
  ctx.scale(scale, scale);
  ctx.font = caption.font;
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(3, caption.size * .18);
  ctx.strokeStyle = style === "pop" ? "#391343" : "#131222";
  for (const { line, width, baseline, offset, step } of caption.rows) {
    if (!line) continue;
    const rowY = baseline - caption.height / 2;
    if (style === "label") {
      ctx.fillStyle = "rgba(15, 15, 30, .90)";
      ctx.beginPath();
      ctx.roundRect(-width / 2 - 10, offset - caption.height / 2, width + 20, step, 7);
      ctx.fill();
    } else {
      ctx.strokeText(line, 0, rowY + 2);
      ctx.strokeText(line, 0, rowY);
    }
    ctx.fillStyle = style === "pop" ? "#fff163" : "#ffffff";
    ctx.fillText(line, 0, rowY);
  }
  ctx.restore();
}

function drawPhoto(
  ctx: CanvasRenderingContext2D,
  image: ImageBitmap | null | undefined,
  cw: number,
  ch: number,
  dx: number,
  dy: number,
  scale: number,
) {
  const validSide = (n: number) => Number.isInteger(n) && n > 0 && n <= MEME_PHOTO_MAX_SIDE;
  if (!image || !validSide(image.width) || !validSide(image.height) || image.width * image.height > MEME_PHOTO_MAX_PIXELS) {
    throw new MemeRenderError("photo");
  }
  const { width, height } = image;
  const fit = Math.min(cw / width, ch / height);
  const maxScaleX = Math.max(0.1, (cw - 2 * Math.abs(dx)) / (width * fit));
  const maxScaleY = Math.max(0.1, (ch - 2 * Math.abs(dy)) / (height * fit));
  const drawScale = fit * Math.min(scale, maxScaleX, maxScaleY);
  const drawW = width * drawScale;
  const drawH = height * drawScale;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#171627";
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(image, cw / 2 + dx - drawW / 2, ch / 2 + dy - drawH / 2, drawW, drawH);
}

function paint(ctx: CanvasRenderingContext2D, settings: MemeSettings, phase = 0) {
  const { template, top, bottom, effect, style = "classic", fontScale = 1, placement = "both" } = settings;
  const effTop = placement === "bottom" ? "" : top;
  const effBottom = placement === "top" ? "" : bottom;
  ctx.save();
  try {
    const logical = getMemeCanvasSize(settings, 480);
    const sx = ctx.canvas.width / logical.width;
    const sy = ctx.canvas.height / logical.height;
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    ctx.clearRect(0, 0, logical.width, logical.height);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    let layout = layouts.get(ctx);
    const maxW = Math.max(200, logical.width - 36);
    const maxH = Math.min(128, Math.max(72, Math.round(logical.height * 0.34)));
    if (!layout || layout.top !== effTop || layout.bottom !== effBottom || layout.fontScale !== fontScale || layout.cw !== logical.width || layout.ch !== logical.height) {
      layout = {
        top: effTop,
        bottom: effBottom,
        fontScale,
        cw: logical.width,
        ch: logical.height,
        upper: fitCaption(ctx, effTop, fontScale, maxW, maxH),
        lower: fitCaption(ctx, effBottom, fontScale, maxW, maxH),
      };
      layouts.set(ctx, layout);
    }
    const t = phase - Math.floor(phase);
    const angle = 2 * Math.PI * t;
    const pulse = effect === "zoom" ? (1 - Math.cos(angle)) / 2 : 0;
    const dx = effect === "shake" ? 7 * Math.sin(angle * 5) : 0;
    const dy = effect === "shake" ? 5 * Math.sin(angle * 7) : 0;
    if (template === "photo") {
      drawPhoto(ctx, settings.photo, logical.width, logical.height, dx, dy, 1 - 0.14 * pulse);
    } else {
      drawMemeArt(ctx, template, dx, dy, 1 + .13 * pulse);
    }
    const reveal = effect === "reveal" ? Math.min(1, Math.max(0, (Math.abs(t - .55) - .1) * 8)) : 1;
    const topY = Math.max(46, Math.round(logical.height * 0.14));
    const botY = Math.min(logical.height - 46, Math.round(logical.height * 0.86));
    drawCaption(ctx, layout.upper, logical.width / 2, topY, style, layout.lower ? 1 : reveal);
    drawCaption(ctx, layout.lower, logical.width / 2, botY, style, reveal);
  } catch (error) {
    throw error instanceof MemeRenderError ? error : new MemeRenderError("render");
  } finally {
    ctx.restore();
  }
}

function context(canvas: HTMLCanvasElement, w: number, h: number, read = false) {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: read });
  if (!ctx) throw new MemeRenderError("render");
  return ctx;
}

export function drawMemeFrame(canvas: HTMLCanvasElement, settings: MemeSettings, phase?: number) {
  const { width, height } = getMemeCanvasSize(settings, 480);
  paint(context(canvas, width, height), settings, phase);
}

function encodeGif(frames: GifFrameInput[], signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof Worker === "undefined") return Promise.resolve(encodeAnimatedGif(frames).slice());
  const worker = new Worker(new URL("./memeGif.worker.ts", import.meta.url), { type: "module" });
  let abort: () => void;
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    abort = () => reject(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = (event) => resolve(event.data);
    worker.onerror = worker.onmessageerror = () => reject(new MemeRenderError("render"));
    worker.postMessage(frames, frames.map((frame) => frame.rgba.buffer));
  }).finally(() => {
    signal?.removeEventListener("abort", abort);
    worker.terminate();
  });
}

export async function renderMeme(
  settings: MemeSettings, format: "png" | "gif", signal?: AbortSignal, progress?: (pct: number) => void,
): Promise<File> {
  signal?.throwIfAborted();
  const spec = { ...settings };
  const animated = format === "gif";
  if ((!spec.top.trim() && !spec.bottom.trim()) || (animated && spec.effect === "none")) throw new MemeRenderError("render");
  const canvas = document.createElement("canvas");
  const outSize = getMemeCanvasSize(spec, animated ? 480 : 960);
  const ctx = context(canvas, outSize.width, outSize.height, animated);
  try {
    let data: Blob | Uint8Array<ArrayBuffer>;
    if (animated) {
      const frames: GifFrameInput[] = [];
      const { width, height } = canvas;
      for (let i = 0; i < FRAME_COUNT; i++) {
        signal?.throwIfAborted();
        paint(ctx, spec, i / FRAME_COUNT);
        const rgba = ctx.getImageData(0, 0, width, height).data;
        frames.push({ width, height, rgba, delayCs: FRAME_MS / 10 });
        progress?.(Math.round(75 * (i + 1) / FRAME_COUNT));
        if (i % 3 === 2) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      signal?.throwIfAborted();
      data = await encodeGif(frames, signal);
    } else {
      paint(ctx, spec);
      data = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new MemeRenderError("render")), "image/png");
      });
    }
    signal?.throwIfAborted();
    const file = new File([data], `teza-meme-${Date.now()}.${format}`, { type: `image/${format}` });
    if (file.size > MAX_PHOTO_BYTES) throw new MemeRenderError("size");
    if (!file.size) throw new MemeRenderError("render");
    progress?.(100);
    signal?.throwIfAborted();
    return file;
  } catch (error) {
    signal?.throwIfAborted();
    throw error instanceof MemeRenderError ? error : new MemeRenderError("render");
  }
}
