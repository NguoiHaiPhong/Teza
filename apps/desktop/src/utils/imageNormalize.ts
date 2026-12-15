/**
 * Client-side HD photo preparation matching Zalo PC `DEFAULT_SEND_PHOTO_CONFIG`.
 * Scales oversized images to fit within 2560x2560, converts non-JPEG/PNG formats
 * (WebP/BMP/HEIC/JFIF) to JPEG, and steps down JPEG quality until <= 5 MiB.
 * Gracefully falls back to pass-through in non-DOM environments (Node tests)
 * or if browser decoding fails so sending is never blocked.
 */

export const MAX_PHOTO_DIMENSION = 2560;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const OPAQUE_PNG_JPEG_THRESHOLD_BYTES = 350 * 1024;
export const PHOTO_JPEG_QUALITY_STEPS = [0.92, 0.85, 0.78, 0.7] as const;

export type DetectedImageFormat = "jpeg" | "png" | "gif" | "webp" | "bmp" | "other" | null;

export interface NormalizedPhotoResult {
  bytes: Uint8Array;
  fileName: string;
  normalized: boolean;
  width?: number;
  height?: number;
}

export interface ScaledDimensions {
  width: number;
  height: number;
  scaled: boolean;
}

export interface PassThroughPhotoCheck {
  format: DetectedImageFormat;
  byteLength: number;
  width?: number;
  height?: number;
  maxDimension?: number;
  maxBytes?: number;
}

function hasAsciiAt(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (bytes.byteLength < offset + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Inspect magic bytes to identify common raster image formats.
 */
export function detectImageFormatFromBytes(bytes: Uint8Array): DetectedImageFormat {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (hasAsciiAt(bytes, 0, "GIF87a") || hasAsciiAt(bytes, 0, "GIF89a")) {
    return "gif";
  }
  if (bytes.byteLength >= 12 && hasAsciiAt(bytes, 0, "RIFF") && hasAsciiAt(bytes, 8, "WEBP")) {
    return "webp";
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "bmp";
  }
  // ISO BMFF (HEIC / HEIF / AVIF): `....ftyp<brand>`
  if (bytes.byteLength >= 12 && hasAsciiAt(bytes, 4, "ftyp")) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (
      brand === "heic" ||
      brand === "heix" ||
      brand === "hevc" ||
      brand === "hevx" ||
      brand === "heim" ||
      brand === "heis" ||
      brand === "mif1" ||
      brand === "msf1" ||
      brand === "avif" ||
      brand === "avis"
    ) {
      return "other";
    }
  }
  return null;
}

/**
 * Detect image format from magic bytes first, then MIME type, then file extension.
 */
export function detectImageFormat(
  bytes: Uint8Array,
  fileName: string,
  mimeType?: string,
): DetectedImageFormat {
  const fromBytes = detectImageFormatFromBytes(bytes);
  if (fromBytes) return fromBytes;

  const cleanMime = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (cleanMime === "image/gif") return "gif";
  if (cleanMime === "image/jpeg" || cleanMime === "image/jpg" || cleanMime === "image/jfif") {
    return "jpeg";
  }
  if (cleanMime === "image/png" || cleanMime === "image/x-png") return "png";
  if (cleanMime === "image/webp") return "webp";
  if (cleanMime === "image/bmp" || cleanMime === "image/x-ms-bmp") return "bmp";
  if (cleanMime.startsWith("image/") && cleanMime !== "image/svg+xml") return "other";

  const cleanName = (fileName || "").trim();
  if (/\.gif$/i.test(cleanName)) return "gif";
  if (/\.(?:jpe?g|jfif)$/i.test(cleanName)) return "jpeg";
  if (/\.png$/i.test(cleanName)) return "png";
  if (/\.webp$/i.test(cleanName)) return "webp";
  if (/\.bmp$/i.test(cleanName)) return "bmp";
  if (/\.(?:heic|heif|avif|tiff?)$/i.test(cleanName)) return "other";

  return null;
}

/**
 * Returns `true` for GIF bytes/MIME/filenames so animated GIFs are never flattened
 * into static JPEGs by client-side photo preparation.
 */
export function isAnimatedGifBytes(
  bytes: Uint8Array,
  fileName?: string,
  mimeType?: string,
): boolean {
  if (hasAsciiAt(bytes, 0, "GIF87a") || hasAsciiAt(bytes, 0, "GIF89a")) {
    return true;
  }
  const cleanMime = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (cleanMime === "image/gif") {
    return true;
  }
  if (fileName && /\.gif$/i.test(fileName.trim())) {
    return true;
  }
  return false;
}

/**
 * Proportionally scale dimensions so neither axis exceeds `maxDim`.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxDim: number = MAX_PHOTO_DIMENSION,
): ScaledDimensions {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(maxDim) ||
    maxDim <= 0
  ) {
    return { width: 0, height: 0, scaled: false };
  }
  const roundedW = Math.round(width);
  const roundedH = Math.round(height);
  if (roundedW <= maxDim && roundedH <= maxDim) {
    return { width: roundedW, height: roundedH, scaled: false };
  }
  const scale = maxDim / Math.max(roundedW, roundedH);
  return {
    width: Math.max(1, Math.round(roundedW * scale)),
    height: Math.max(1, Math.round(roundedH * scale)),
    scaled: true,
  };
}

/**
 * Replace a filename's extension with `.jpg` (or append `.jpg` if missing).
 */
export function replaceExtensionWithJpg(fileName: string): string {
  const trimmed = (fileName || "").trim();
  if (!trimmed) return "photo.jpg";
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const dotIdx = trimmed.lastIndexOf(".");
  if (dotIdx > slashIdx + 1 && dotIdx < trimmed.length - 1) {
    return `${trimmed.slice(0, dotIdx)}.jpg`;
  }
  if (dotIdx === trimmed.length - 1 && dotIdx > slashIdx + 1) {
    return `${trimmed.slice(0, dotIdx)}.jpg`;
  }
  return `${trimmed}.jpg`;
}

/**
 * Returns `true` when an image is already JPEG or PNG, within the byte ceiling,
 * and within `maxDimension x maxDimension` so it can be uploaded untouched.
 */
export function shouldPassThroughPhoto(params: PassThroughPhotoCheck): boolean {
  if (params.format !== "jpeg" && params.format !== "png") {
    return false;
  }
  const maxBytes = params.maxBytes ?? MAX_PHOTO_BYTES;
  const maxDim = params.maxDimension ?? MAX_PHOTO_DIMENSION;
  if (!Number.isFinite(params.byteLength) || params.byteLength <= 0 || params.byteLength > maxBytes) {
    return false;
  }
  if (
    typeof params.width !== "number" ||
    typeof params.height !== "number" ||
    !Number.isFinite(params.width) ||
    !Number.isFinite(params.height) ||
    params.width <= 0 ||
    params.height <= 0
  ) {
    return false;
  }
  return params.width <= maxDim && params.height <= maxDim;
}

function formatToMimeType(format: DetectedImageFormat, fallbackMime?: string): string {
  switch (format) {
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "gif":
      return "image/gif";
    default: {
      const clean = (fallbackMime || "").split(";")[0].trim();
      return clean || "application/octet-stream";
    }
  }
}

interface DecodedImageHandle {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decodeImageForCanvas(
  bytes: Uint8Array,
  mime: string,
): Promise<DecodedImageHandle | null> {
  if (typeof Blob === "undefined") return null;
  const blobPart =
    bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      : new Uint8Array(bytes).buffer;
  const blob = new Blob([blobPart], { type: mime });

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      const width = bitmap.width;
      const height = bitmap.height;
      if (width > 0 && height > 0) {
        return {
          source: bitmap,
          width,
          height,
          release: () => {
            try {
              bitmap.close();
            } catch {
              // Ignore close failures
            }
          },
        };
      }
      try {
        bitmap.close();
      } catch {
        // Ignore close failures
      }
    } catch {
      // Fall through to HTMLImageElement fallback
    }
  }

  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      URL.revokeObjectURL(objectUrl);
      return null;
    }
    return {
      source: img,
      width,
      height,
      release: () => {
        URL.revokeObjectURL(objectUrl);
      },
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    return null;
  }
}

function encodeCanvasAsJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array | null> {
  return new Promise<Uint8Array | null>((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob(
      (blob) => {
        if (!blob || blob.size <= 0) {
          resolve(null);
          return;
        }
        blob
          .arrayBuffer()
          .then((buf) => resolve(new Uint8Array(buf)))
          .catch(() => resolve(null));
      },
      "image/jpeg",
      quality,
    );
  });
}

/**
 * Read pixel dimensions directly from PNG IHDR or JPEG SOF header bytes in < 0.05ms,
 * avoiding a full `createImageBitmap` decode whenever an image can pass through untouched.
 */
export function readImageDimensionsFromBytes(
  bytes: Uint8Array,
  format: DetectedImageFormat,
): { width: number; height: number } | null {
  if (!bytes || bytes.byteLength < 16) return null;
  if (format === "png") {
    // PNG signature (8 bytes) + IHDR length (4) + "IHDR" (4) + width (4 BE) + height (4 BE)
    if (
      bytes.byteLength >= 24 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[12] === 0x49 &&
      bytes[13] === 0x48 &&
      bytes[14] === 0x44 &&
      bytes[15] === 0x52
    ) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const width = view.getUint32(16, false);
      const height = view.getUint32(20, false);
      if (width > 0 && height > 0) {
        return { width, height };
      }
    }
    return null;
  }

  if (format === "jpeg") {
    if (bytes.byteLength < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return null;
    }
    let offset = 2;
    const len = bytes.byteLength;
    while (offset + 4 <= len) {
      while (offset < len && bytes[offset] !== 0xff) {
        offset += 1;
      }
      while (offset < len && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= len) break;
      const marker = bytes[offset];
      offset += 1;
      // Standalone markers without payload length (TEM, RST0..7, SOI, EOI)
      if (
        marker === 0x01 ||
        marker === 0xd8 ||
        marker === 0xd9 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        if (marker === 0xd9) break;
        continue;
      }
      if (offset + 2 > len) break;
      const segLen = (bytes[offset] << 8) | bytes[offset + 1];
      if (segLen < 2 || offset + segLen > len) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7 && offset + 7 <= len) {
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        if (width > 0 && height > 0) {
          return { width, height };
        }
        return null;
      }
      offset += segLen;
    }
    return null;
  }
  return null;
}

export function shouldCompressLargePngCandidate(
  format: DetectedImageFormat,
  byteLength: number,
  thresholdBytes = OPAQUE_PNG_JPEG_THRESHOLD_BYTES,
): boolean {
  return format === "png" && Number.isFinite(byteLength) && byteLength > thresholdBytes;
}

function canvasHasTransparency(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  try {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    const totalPixels = width * height;
    // Sample up to ~16,384 pixels evenly across the image (< 2ms on Full HD / 2K).
    const stridePixels = Math.max(1, Math.floor(totalPixels / 16_384));
    for (let px = 0; px < totalPixels; px += stridePixels) {
      if (data[px * 4 + 3] < 250) {
        return true;
      }
    }
    // Always verify the 4 corners as well.
    const corners = [
      0,
      width - 1,
      (height - 1) * width,
      height * width - 1,
    ];
    for (const c of corners) {
      if (c >= 0 && c < totalPixels && data[c * 4 + 3] < 250) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Prepare raw image bytes for upload:
 * - Passes through non-images and GIFs untouched.
 * - Uses instant header parsing to pass through compliant JPEGs and small PNGs (<= 350 KiB)
 *   without decoding pixels.
 * - Compresses large opaque PNGs (> 350 KiB, such as pasted desktop screenshots) to high-quality
 *   JPEG when that saves >= 28% size, while preserving transparent PNGs losslessly.
 * - Scales oversized images proportionally and converts WebP/BMP/HEIC/oversized PNG/JPEG
 *   to JPEG using quality step-down `[0.92, 0.85, 0.78, 0.70]` until <= 5 MiB.
 * - Falls back gracefully to original bytes in Node or on any decode/canvas error.
 */
export async function normalizePhotoBytesForUpload(
  bytes: Uint8Array,
  fileName: string,
  mimeType?: string,
): Promise<NormalizedPhotoResult> {
  if (!bytes || bytes.byteLength === 0) {
    return { bytes, fileName, normalized: false };
  }
  if (isAnimatedGifBytes(bytes, fileName, mimeType)) {
    return { bytes, fileName, normalized: false };
  }
  const format = detectImageFormat(bytes, fileName, mimeType);
  if (!format || format === "gif") {
    return { bytes, fileName, normalized: false };
  }

  // Fast header-only pass-through: skips expensive full-image `createImageBitmap` decode
  // for compliant JPEGs and small crisp PNGs (<= 350 KiB).
  const headerDims = readImageDimensionsFromBytes(bytes, format);
  const tryOpaquePngCompress = shouldCompressLargePngCandidate(format, bytes.byteLength);
  if (
    headerDims &&
    !tryOpaquePngCompress &&
    shouldPassThroughPhoto({
      format,
      byteLength: bytes.byteLength,
      width: headerDims.width,
      height: headerDims.height,
    })
  ) {
    if (format === "jpeg" && /\.jfif$/i.test(fileName.trim())) {
      return {
        bytes,
        fileName: replaceExtensionWithJpg(fileName),
        normalized: true,
        width: headerDims.width,
        height: headerDims.height,
      };
    }
    return {
      bytes,
      fileName,
      normalized: false,
      width: headerDims.width,
      height: headerDims.height,
    };
  }

  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return { bytes, fileName, normalized: false };
  }

  let decoded: DecodedImageHandle | null = null;
  try {
    const mime = formatToMimeType(format, mimeType);
    decoded = await decodeImageForCanvas(bytes, mime);
    if (!decoded) {
      return { bytes, fileName, normalized: false };
    }

    const { width, height } = decoded;
    const withinStandardLimits = shouldPassThroughPhoto({
      format,
      byteLength: bytes.byteLength,
      width,
      height,
    });
    if (withinStandardLimits && !tryOpaquePngCompress) {
      if (format === "jpeg" && /\.jfif$/i.test(fileName.trim())) {
        return {
          bytes,
          fileName: replaceExtensionWithJpg(fileName),
          normalized: true,
          width,
          height,
        };
      }
      return { bytes, fileName, normalized: false, width, height };
    }

    const target = computeScaledDimensions(width, height, MAX_PHOTO_DIMENSION);
    if (target.width <= 0 || target.height <= 0) {
      return { bytes, fileName, normalized: false, width, height };
    }

    const canvas = document.createElement("canvas");
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return { bytes, fileName, normalized: false, width, height };
    }

    if (withinStandardLimits && tryOpaquePngCompress) {
      // Draw without white matte first to detect whether this large PNG truly uses alpha.
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
      if (canvasHasTransparency(ctx, target.width, target.height)) {
        return { bytes, fileName, normalized: false, width, height };
      }
    } else {
      // White matte background so transparent PNG/WebP images don't flatten to black in JPEG.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
    }

    let bestEncoded: Uint8Array | null = null;
    for (const quality of PHOTO_JPEG_QUALITY_STEPS) {
      const encoded = await encodeCanvasAsJpeg(canvas, quality);
      if (!encoded || encoded.byteLength === 0) continue;
      bestEncoded = encoded;
      if (encoded.byteLength <= MAX_PHOTO_BYTES) {
        break;
      }
    }

    if (!bestEncoded || bestEncoded.byteLength === 0) {
      return { bytes, fileName, normalized: false, width, height };
    }

    // For compliant opaque PNGs, only convert to JPEG when it meaningfully reduces upload size.
    if (
      withinStandardLimits &&
      tryOpaquePngCompress &&
      bestEncoded.byteLength >= bytes.byteLength * 0.72
    ) {
      return { bytes, fileName, normalized: false, width, height };
    }

    const nextFileName = /\.jpe?g$/i.test(fileName.trim())
      ? fileName
      : replaceExtensionWithJpg(fileName);

    return {
      bytes: bestEncoded,
      fileName: nextFileName,
      normalized: true,
      width: target.width,
      height: target.height,
    };
  } catch {
    return { bytes, fileName, normalized: false };
  } finally {
    decoded?.release();
  }
}

/**
 * Decode a `data:<mime>;base64,<payload>` URL into raw bytes and MIME type.
 * Returns `null` if the input is not a valid base64 data URL.
 */
export function decodeBase64DataUrl(
  dataUrl: string,
): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const mimeType = match[1].trim().toLowerCase();
  const cleanB64 = match[2].replace(/\s+/g, "");
  if (!cleanB64) return null;
  try {
    if (typeof globalThis.atob !== "function") {
      return null;
    }
    const bin = globalThis.atob(cleanB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { bytes, mimeType };
  } catch {
    return null;
  }
}
