import { detectImageFormatFromBytes, MAX_PHOTO_BYTES, readImageDimensionsFromBytes } from "./imageNormalize.ts";
import { decodeMemePhoto } from "./memePhoto.ts";
import { MEME_PHOTO_MAX_BYTES } from "./memeRenderer.ts";

export type MemeImage = { bitmap: ImageBitmap; png: Blob };

function invalid(): never {
  throw new Error("MEME_IMAGE_OUTPUT");
}

const nativeMaxBytes = 8 * 1024 * 1024;

export function checkMemeImage(bytes: Uint8Array, fileName?: string) {
  const manual = fileName !== undefined;
  if (bytes.length > (manual ? MEME_PHOTO_MAX_BYTES : nativeMaxBytes)) invalid();
  const format = detectImageFormatFromBytes(bytes);
  if (format !== "png" && format !== "jpeg") invalid();
  if (manual && !(format === "png" ? /\.png$/i : /\.jpe?g$/i).test(fileName)) invalid();
  const size = readImageDimensionsFromBytes(bytes.subarray(0, 512 * 1024), format);
  if (!size || size.width > 4096 || size.height > 4096) invalid();
  if (format === "jpeg") {
    if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217) invalid();
    return { ...size, format };
  }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pixels = false;
  let offset = 8;
  for (let count = 0; count < 8192 && offset + 12 <= bytes.length; count++) {
    const length = data.getUint32(offset);
    const tag = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const end = offset + 12 + length;
    if (end > bytes.length || tag === "acTL" || tag === "fcTL" || tag === "fdAT") invalid();
    if (count === 0 ? tag !== "IHDR" || length !== 13 : tag === "IHDR") invalid();
    if (tag === "IDAT" && length) pixels = true;
    if (tag === "IEND") {
      if (!pixels || length !== 0 || end !== bytes.length) invalid();
      return { ...size, format };
    }
    offset = end;
  }
  return invalid();
}

async function reencode(source: ImageBitmap, canvas: HTMLCanvasElement, signal: AbortSignal): Promise<Blob> {
  const ctx = canvas.getContext("2d");
  if (!ctx) invalid();
  try {
    for (const side of [2048, 1440, 1024]) {
      signal.throwIfAborted();
      const scale = Math.min(1, side / Math.max(source.width, source.height));
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      if (png?.size && png.type === "image/png" && png.size <= MAX_PHOTO_BYTES) return png;
    }
    return invalid();
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function readMemeImage(
  input: ArrayBuffer | File, signal: AbortSignal, decode = decodeMemePhoto, makeCanvas = () => document.createElement("canvas"),
): Promise<MemeImage> {
  signal.throwIfAborted();
  const manual = input instanceof File;
  if (manual ? input.size > MEME_PHOTO_MAX_BYTES :
    !(input instanceof ArrayBuffer) || input.byteLength > nativeMaxBytes) invalid();
  const bytes = new Uint8Array(manual ? await input.arrayBuffer() : input);
  signal.throwIfAborted();
  const { width, height, format } = checkMemeImage(bytes, manual ? input.name : undefined);
  const bitmap = await decode(new Blob([bytes], { type: `image/${format}` }), signal);
  const dimsMatch = (width === bitmap.width && height === bitmap.height)
    || (format === "jpeg" && width === bitmap.height && height === bitmap.width);
  if (signal.aborted || !dimsMatch) {
    bitmap.close();
    signal.throwIfAborted();
    invalid();
  }
  try {
    const clean = await reencode(bitmap, makeCanvas(), signal);
    signal.throwIfAborted();
    const result = await decode(clean, signal);
    if (signal.aborted || result.width > 2048 || result.height > 2048) {
      result.close();
      signal.throwIfAborted();
      invalid();
    }
    return { bitmap: result, png: clean };
  } finally {
    bitmap.close();
  }
}
