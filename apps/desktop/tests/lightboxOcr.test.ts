import test from "node:test";
import assert from "node:assert/strict";
import {
  LightboxOcrCache,
  lightboxPackPrompt,
  sanitizeOcrOverlayBoxes,
  shouldAutoScanLightboxImage,
} from "../src/utils/lightboxOcr.ts";
import type { OcrResultDto } from "../src/types.ts";

function makeResult(text: string): OcrResultDto {
  return {
    text,
    lines: [text],
    boxes: [{ text, x: 0.1, y: 0.2, width: 0.5, height: 0.1 }],
    language_tag: "vi",
    available_languages: [],
    engine: "local_vi_onnx",
    engine_label: "PP-OCRv5",
    ai_available: false,
    local_vi_installed: true,
    warning: null,
  };
}

test("LightboxOcrCache enforces LRU capacity and promotes recent hits", () => {
  const cache = new LightboxOcrCache(2);
  cache.set("img-1", makeResult("Một"));
  cache.set("img-2", makeResult("Hai"));
  assert.equal(cache.get("img-1")?.text, "Một");
  cache.set("img-3", makeResult("Ba"));
  assert.equal(cache.has("img-2"), false);
  assert.equal(cache.get("img-1")?.text, "Một");
  assert.equal(cache.get("img-3")?.text, "Ba");
  assert.equal(cache.size, 2);
});

test("shouldAutoScanLightboxImage only enables silent scan for loaded images with local_vi installed", () => {
  assert.equal(
    shouldAutoScanLightboxImage({
      isVideo: false,
      imageLoaded: true,
      localViInstalled: true,
      textLayerEnabled: true,
    }),
    true,
  );
  for (const override of [
    { isVideo: true },
    { imageLoaded: false },
    { localViInstalled: false },
    { textLayerEnabled: false },
  ]) {
    assert.equal(
      shouldAutoScanLightboxImage({
        isVideo: false,
        imageLoaded: true,
        localViInstalled: true,
        textLayerEnabled: true,
        ...override,
      }),
      false,
    );
  }
});

test("sanitizeOcrOverlayBoxes filters empty/invalid entries and clamps bounds into [0, 1]", () => {
  const cleaned = sanitizeOcrOverlayBoxes([
    { text: "  Xin chào  ", x: -0.05, y: 0.2, width: 0.4, height: 0.1 },
    { text: "   ", x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    { text: "NaN", x: Number.NaN, y: 0.1, width: 0.2, height: 0.1 },
    { text: "Overflow", x: 0.8, y: 0.9, width: 0.5, height: 0.3 },
    { text: "Tiny", x: 0.1, y: 0.1, width: 0.0005, height: 0.1 },
  ]);
  assert.equal(cleaned.length, 2);
  assert.deepEqual(cleaned[0], { text: "Xin chào", x: 0, y: 0.2, width: 0.4, height: 0.1 });
  assert.equal(cleaned[1].text, "Overflow");
  assert.equal(cleaned[1].x, 0.8);
  assert.equal(cleaned[1].y, 0.9);
  assert.ok(Math.abs(cleaned[1].width - 0.2) < 1e-6);
  assert.ok(Math.abs(cleaned[1].height - 0.1) < 1e-6);
});

test("lightbox waits for a visible image and a confirmed missing pack", () => {
  const missing = { installed: false, downloading: false, version: "v1" };
  assert.equal(lightboxPackPrompt(false, missing, null, false, false), null);
  assert.equal(lightboxPackPrompt(true, null, null, false, false), null);
  assert.equal(lightboxPackPrompt(true, missing, null, false, false), "offer");
  assert.equal(lightboxPackPrompt(true, { ...missing, installed: true }, null, true, false), null);
});

test("deferring hides the prompt until explicit request or a new pack version", () => {
  const missing = { installed: false, downloading: false, version: "v1" };
  assert.equal(lightboxPackPrompt(true, missing, "v1", false, false), null);
  assert.equal(lightboxPackPrompt(true, missing, "v1", true, false), "offer");
  assert.equal(lightboxPackPrompt(true, missing, "v0", false, false), "offer");
});

test("only the current image shows progress and failed downloads can be retried", () => {
  const busy = { installed: false, downloading: true, version: "v1" };
  assert.equal(lightboxPackPrompt(false, busy, null, true, false), null);
  assert.equal(lightboxPackPrompt(true, busy, "v1", false, false), "progress");
  assert.equal(lightboxPackPrompt(true, { ...busy, downloading: false }, null, true, true), "retry");
});
