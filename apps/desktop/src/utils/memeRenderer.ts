import { encodeAnimatedGif, type GifFrameInput } from "./gifEncoder.ts";
import { MAX_PHOTO_BYTES } from "./imageNormalize.ts";
import { drawMemeArt } from "./memeArt.ts";

export type MemeTemplate = "panic" | "chill" | "wow" | "photo";
export type MemeEffect = "none" | "zoom" | "shake" | "reveal";
export type MemeStyle = "classic" | "pop" | "label";
export interface MemeSettings {
  template: MemeTemplate;
  effect: MemeEffect;
  style?: MemeStyle;
  top: string;
  bottom: string;
  photo?: ImageBitmap | null;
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

function wrap(ctx: CanvasRenderingContext2D, text: string) {
  const fits = (value: string) => textWidth(ctx.measureText(value)) <= 436;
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

function fitCaption(ctx: CanvasRenderingContext2D, source: string) {
  if (source.length > MEME_CAPTION_LIMIT) throw new MemeRenderError("overflow");
  const text = source.trim().normalize("NFC");
  if (!text) return null;
  for (let size = 46; size >= 18; size -= 2) {
    ctx.font = `900 ${size}px ${fonts}`;
    let height = 0;
    const rows = wrap(ctx, text).map((line) => {
      const m = ctx.measureText(line);
      const above = Math.max(size * .75, m.actualBoundingBoxAscent ?? size);
      const below = Math.max(size * .14, m.actualBoundingBoxDescent ?? size * .25);
      const step = above + below + Math.max(8, size * .28);
      const baseline = height + (step + above - below) / 2;
      const offset = height;
      height += step;
      return { line, width: textWidth(m), baseline, offset, step };
    });
    if (height <= 116 && rows.every((row) => row.width <= 436)) return { font: ctx.font, size, height, rows };
  }
  throw new MemeRenderError("overflow");
}

type Caption = ReturnType<typeof fitCaption>;
const layouts = new WeakMap<CanvasRenderingContext2D, { top: string; bottom: string; upper: Caption; lower: Caption }>();

function drawCaption(ctx: CanvasRenderingContext2D, caption: Caption, y: number, style: MemeStyle, visible: number) {
  if (!caption || visible <= 0) return;
  ctx.save();
  ctx.translate(240, y);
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

function drawPhoto(ctx: CanvasRenderingContext2D, image: ImageBitmap | null | undefined, dx: number, dy: number, scale: number) {
  const validSide = (n: number) => Number.isInteger(n) && n > 0 && n <= MEME_PHOTO_MAX_SIDE;
  if (!image || !validSide(image.width) || !validSide(image.height) || image.width * image.height > MEME_PHOTO_MAX_PIXELS) {
    throw new MemeRenderError("photo");
  }
  const { width, height } = image;
  const fit = 480 * scale / Math.max(width, height);
  ctx.imageSmoothingQuality = "high";
  const matte = ctx.createLinearGradient(0, 0, 480, 480);
  matte.addColorStop(0, "#171627");
  matte.addColorStop(.5, "#35425e");
  matte.addColorStop(1, "#151426");
  ctx.fillStyle = matte;
  ctx.fillRect(0, 0, 480, 480);
  ctx.drawImage(image, 240 + dx - width * fit / 2, 240 + dy - height * fit / 2, width * fit, height * fit);
}

function paint(ctx: CanvasRenderingContext2D, settings: MemeSettings, phase = 0) {
  const { template, top, bottom, effect, style = "classic" } = settings;
  ctx.save();
  try {
    const ratio = ctx.canvas.width / 480;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, 480, 480);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    let layout = layouts.get(ctx);
    if (!layout || layout.top !== top || layout.bottom !== bottom) {
      layout = { top, bottom, upper: fitCaption(ctx, top), lower: fitCaption(ctx, bottom) };
      layouts.set(ctx, layout);
    }
    const t = phase - Math.floor(phase);
    const angle = 2 * Math.PI * t;
    const pulse = effect === "zoom" ? (1 - Math.cos(angle)) / 2 : 0;
    const dx = effect === "shake" ? 7 * Math.sin(angle * 5) : 0;
    const dy = effect === "shake" ? 5 * Math.sin(angle * 7) : 0;
    if (template === "photo") {
      drawPhoto(ctx, settings.photo, dx, dy, 1 - .16 * pulse - Math.max(Math.abs(dx), Math.abs(dy)) / 240);
    } else {
      drawMemeArt(ctx, template, dx, dy, 1 + .13 * pulse);
    }
    const reveal = effect === "reveal" ? Math.min(1, Math.max(0, (Math.abs(t - .55) - .1) * 8)) : 1;
    drawCaption(ctx, layout.upper, 66, style, layout.lower ? 1 : reveal);
    drawCaption(ctx, layout.lower, 414, style, reveal);
  } catch (error) {
    throw error instanceof MemeRenderError ? error : new MemeRenderError("render");
  } finally {
    ctx.restore();
  }
}

function context(canvas: HTMLCanvasElement, side: number, read = false) {
  if (canvas.width !== side) canvas.width = side;
  if (canvas.height !== side) canvas.height = side;
  const ctx = canvas.getContext("2d", { willReadFrequently: read });
  if (!ctx) throw new MemeRenderError("render");
  return ctx;
}

export function drawMemeFrame(canvas: HTMLCanvasElement, settings: MemeSettings, phase?: number) {
  paint(context(canvas, 480), settings, phase);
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
  const ctx = context(canvas, animated ? 480 : 960, animated);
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
