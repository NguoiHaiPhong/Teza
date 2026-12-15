import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PHOTO_BYTES,
  MAX_PHOTO_DIMENSION,
  OPAQUE_PNG_JPEG_THRESHOLD_BYTES,
  computeScaledDimensions,
  decodeBase64DataUrl,
  detectImageFormat,
  detectImageFormatFromBytes,
  isAnimatedGifBytes,
  normalizePhotoBytesForUpload,
  readImageDimensionsFromBytes,
  replaceExtensionWithJpg,
  shouldCompressLargePngCandidate,
  shouldPassThroughPhoto,
} from "../src/utils/imageNormalize.ts";

test("computeScaledDimensions preserves small images and scales oversized images proportionally to <= 2560", () => {
  assert.equal(MAX_PHOTO_DIMENSION, 2560);
  assert.equal(MAX_PHOTO_BYTES, 5 * 1024 * 1024);

  assert.deepEqual(computeScaledDimensions(1920, 1080), {
    width: 1920,
    height: 1080,
    scaled: false,
  });
  assert.deepEqual(computeScaledDimensions(2560, 2560), {
    width: 2560,
    height: 2560,
    scaled: false,
  });

  // Landscape 4000x3000 -> 2560x1920
  assert.deepEqual(computeScaledDimensions(4000, 3000), {
    width: 2560,
    height: 1920,
    scaled: true,
  });

  // Portrait 3000x6000 -> 1280x2560
  assert.deepEqual(computeScaledDimensions(3000, 6000), {
    width: 1280,
    height: 2560,
    scaled: true,
  });

  // Invalid dimensions fail safely
  assert.deepEqual(computeScaledDimensions(0, 100), { width: 0, height: 0, scaled: false });
  assert.deepEqual(computeScaledDimensions(-50, Number.NaN), { width: 0, height: 0, scaled: false });
});

test("isAnimatedGifBytes detects GIF87a/GIF89a magic bytes, MIME type, and .gif filenames", () => {
  const gif89a = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
  const gif87a = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00]);
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  assert.equal(isAnimatedGifBytes(gif89a, "anim.bin"), true);
  assert.equal(isAnimatedGifBytes(gif87a), true);
  assert.equal(isAnimatedGifBytes(jpegBytes, "meme.GIF"), true);
  assert.equal(isAnimatedGifBytes(jpegBytes, "blob", "image/gif"), true);
  assert.equal(isAnimatedGifBytes(jpegBytes, "photo.jpg", "image/jpeg"), false);
});

test("replaceExtensionWithJpg updates non-jpg extensions cleanly", () => {
  assert.equal(replaceExtensionWithJpg("shot.webp"), "shot.jpg");
  assert.equal(replaceExtensionWithJpg("camera.BMP"), "camera.jpg");
  assert.equal(replaceExtensionWithJpg("download.jfif"), "download.jpg");
  assert.equal(replaceExtensionWithJpg("my.vacation.png"), "my.vacation.jpg");
  assert.equal(replaceExtensionWithJpg("clipboard_image"), "clipboard_image.jpg");
  assert.equal(replaceExtensionWithJpg("C:\\Users\\Me\\pic.heic"), "C:\\Users\\Me\\pic.jpg");
  assert.equal(replaceExtensionWithJpg("   "), "photo.jpg");
});

test("detectImageFormat identifies JPEG, PNG, GIF, WebP, BMP, HEIC, and skips non-images", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  const bmp = new Uint8Array([0x42, 0x4d, 0x00, 0x00]);
  const heic = new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
  ]);
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

  assert.equal(detectImageFormatFromBytes(jpeg), "jpeg");
  assert.equal(detectImageFormatFromBytes(png), "png");
  assert.equal(detectImageFormatFromBytes(webp), "webp");
  assert.equal(detectImageFormatFromBytes(bmp), "bmp");
  assert.equal(detectImageFormatFromBytes(heic), "other");
  assert.equal(detectImageFormatFromBytes(pdf), null);

  assert.equal(detectImageFormat(pdf, "report.pdf", "application/pdf"), null);
  assert.equal(detectImageFormat(new Uint8Array([1, 2, 3]), "photo.jfif"), "jpeg");
});

test("shouldPassThroughPhoto passes small JPEG/PNG and rejects oversized or WebP/BMP images", () => {
  assert.equal(
    shouldPassThroughPhoto({
      format: "jpeg",
      byteLength: 1_200_000,
      width: 1920,
      height: 1080,
    }),
    true,
  );
  assert.equal(
    shouldPassThroughPhoto({
      format: "png",
      byteLength: MAX_PHOTO_BYTES,
      width: 2560,
      height: 1440,
    }),
    true,
  );
  assert.equal(
    shouldPassThroughPhoto({
      format: "png",
      byteLength: MAX_PHOTO_BYTES + 1,
      width: 1200,
      height: 900,
    }),
    false,
  );
  assert.equal(
    shouldPassThroughPhoto({
      format: "jpeg",
      byteLength: 2_000_000,
      width: 4000,
      height: 3000,
    }),
    false,
  );
  assert.equal(
    shouldPassThroughPhoto({
      format: "webp",
      byteLength: 200_000,
      width: 800,
      height: 600,
    }),
    false,
  );
  assert.equal(
    shouldPassThroughPhoto({
      format: "bmp",
      byteLength: 200_000,
      width: 800,
      height: 600,
    }),
    false,
  );
  assert.equal(
    shouldPassThroughPhoto({
      format: "jpeg",
      byteLength: 200_000,
    }),
    false,
  );
});

test("normalizePhotoBytesForUpload safely falls back to passthrough in Node and skips GIF/non-image", async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const resJpeg = await normalizePhotoBytesForUpload(jpeg, "shot.jpg", "image/jpeg");
  assert.equal(resJpeg.normalized, false);
  assert.equal(resJpeg.bytes, jpeg);
  assert.equal(resJpeg.fileName, "shot.jpg");

  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
  const resGif = await normalizePhotoBytesForUpload(gif, "dance.gif", "image/gif");
  assert.equal(resGif.normalized, false);
  assert.equal(resGif.bytes, gif);
  assert.equal(resGif.fileName, "dance.gif");

  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  const resPdf = await normalizePhotoBytesForUpload(pdf, "doc.pdf", "application/pdf");
  assert.equal(resPdf.normalized, false);
  assert.equal(resPdf.bytes, pdf);
  assert.equal(resPdf.fileName, "doc.pdf");
});

test("decodeBase64DataUrl decodes valid image data URLs and rejects invalid inputs", () => {
  const decoded = decodeBase64DataUrl("data:image/jpeg;base64,/9j/4AAQ");
  assert.ok(decoded);
  assert.equal(decoded.mimeType, "image/jpeg");
  assert.deepEqual(Array.from(decoded.bytes), [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  assert.equal(decodeBase64DataUrl("https://example.com/photo.jpg"), null);
  assert.equal(decodeBase64DataUrl("data:image/png;base64,"), null);
});

test("readImageDimensionsFromBytes parses PNG IHDR and JPEG SOF0 headers instantly", () => {
  // Minimal 24-byte PNG signature + IHDR for 1920x1080
  const pngHeader = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x07, 0x80, // 1920
    0x00, 0x00, 0x04, 0x38, // 1080
  ]);
  assert.deepEqual(readImageDimensionsFromBytes(pngHeader, "png"), {
    width: 1920,
    height: 1080,
  });

  // Minimal JPEG SOI + APP0 (length 4) + SOF0 for 1280x720
  const jpegHeader = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    0x02, 0xd0, // height = 720
    0x05, 0x00, // width = 1280
    0x03, 0x01, 0x11, 0x00,
  ]);
  assert.deepEqual(readImageDimensionsFromBytes(jpegHeader, "jpeg"), {
    width: 1280,
    height: 720,
  });

  assert.equal(readImageDimensionsFromBytes(new Uint8Array([1, 2, 3]), "png"), null);

  // Large opaque PNG compression gate (> 350 KiB)
  assert.equal(shouldCompressLargePngCandidate("png", OPAQUE_PNG_JPEG_THRESHOLD_BYTES), false);
  assert.equal(shouldCompressLargePngCandidate("png", OPAQUE_PNG_JPEG_THRESHOLD_BYTES + 1), true);
  assert.equal(shouldCompressLargePngCandidate("jpeg", 2_000_000), false);
});
