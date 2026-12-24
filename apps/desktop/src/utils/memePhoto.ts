import { detectImageFormatFromBytes, readImageDimensionsFromBytes } from "./imageNormalize.ts";
import { MEME_PHOTO_MAX_BYTES, MEME_PHOTO_MAX_PIXELS, MEME_PHOTO_MAX_SIDE } from "./memeRenderer.ts";

function withinBounds({ width, height }: { width: number; height: number }) {
  return width > 0 && height > 0 && width <= MEME_PHOTO_MAX_SIDE && height <= MEME_PHOTO_MAX_SIDE &&
    width * height <= MEME_PHOTO_MAX_PIXELS;
}

function photoDimensions(bytes: Uint8Array, format: ReturnType<typeof detectImageFormatFromBytes>) {
  if (bytes.length < 10) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => data.getUint16(at, true);
  const u24 = (at: number) => u16(at) | (bytes[at + 2] << 16);
  if (format === "gif") return { width: u16(6), height: u16(8) };
  if (format === "bmp" && bytes.length >= 26) {
    if (data.getUint32(14, true) === 12) return { width: u16(18), height: u16(20) };
    return { width: data.getInt32(18, true), height: Math.abs(data.getInt32(22, true)) };
  }
  if (format === "webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunk === "VP8X") return { width: u24(24) + 1, height: u24(27) + 1 };
    if (chunk === "VP8 ") return { width: u16(26) & 0x3fff, height: u16(28) & 0x3fff };
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      return { width: (u16(21) & 0x3fff) + 1, height: ((u24(22) >> 6) & 0x3fff) + 1 };
    }
  }
  return readImageDimensionsFromBytes(bytes, format);
}

export async function decodeMemePhoto(blob: Blob, signal: AbortSignal, decode = createImageBitmap) {
  signal.throwIfAborted();
  if (!blob.size || blob.size > MEME_PHOTO_MAX_BYTES) throw new Error("meme-photo-size");
  const header = new Uint8Array(await blob.slice(0, 512 * 1024).arrayBuffer());
  signal.throwIfAborted();
  const format = detectImageFormatFromBytes(header);
  const size = photoDimensions(header, format);
  if (!size) throw new Error("meme-photo-format");
  if (!withinBounds(size)) throw new Error("meme-photo-size");
  const photo = await decode(blob.slice(0, blob.size, `image/${format}`));
  if (signal.aborted || !withinBounds(photo)) {
    photo.close();
    signal.throwIfAborted();
    throw new Error("meme-photo-size");
  }
  return photo;
}
