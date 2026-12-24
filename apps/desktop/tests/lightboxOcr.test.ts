import test from "node:test";
import assert from "node:assert/strict";
import {
  LightboxOcrCache,
  extractSelectedTextInsideContainer,
  sanitizeOcrOverlayBoxes,
  shouldAutoScanLightboxImage,
} from "../src/utils/lightboxOcr.ts";
import type { OcrResultDto } from "../src/types.ts";

function makeOverlay(ranges: [boolean, boolean][], text = "  Xin chào 안녕!  ", isCollapsed = false) {
  const selection = {
    rangeCount: ranges.length,
    isCollapsed,
    getRangeAt(index: number) {
      return { startContainer: ranges[index][0], endContainer: ranges[index][1] };
    },
    toString: () => text,
  };
  return {
    ownerDocument: { getSelection: () => selection },
    contains: (inside: boolean) => inside,
  } as unknown as Element;
}

test("lightbox OCR uses only text selected entirely inside its own SVG", () => {
  assert.equal(extractSelectedTextInsideContainer(makeOverlay([[true, true]])), "Xin chào 안녕!");
  assert.equal(extractSelectedTextInsideContainer(makeOverlay([[true, true]], "   ")), "");
  assert.equal(extractSelectedTextInsideContainer(makeOverlay([[true, true]], "x", true)), "");
  assert.equal(extractSelectedTextInsideContainer(makeOverlay([])), "");
  assert.equal(extractSelectedTextInsideContainer(null), "");
});

test("lightbox OCR refuses mixed, crossing or entirely unrelated selection ranges", () => {
  for (const range of [[true, false], [false, true], [false, false]] as [boolean, boolean][]) {
    assert.equal(extractSelectedTextInsideContainer(makeOverlay([range])), "");
    assert.equal(extractSelectedTextInsideContainer(makeOverlay([[true, true], range])), "");
  }
});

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
      scanStarted: false,
      imageLoaded: true,
      localViInstalled: true,
      textLayerEnabled: true,
    }),
    true,
  );
  for (const override of [
    { isVideo: true },
    { scanStarted: true },
    { imageLoaded: false },
    { localViInstalled: false },
    { textLayerEnabled: false },
  ]) {
    assert.equal(
      shouldAutoScanLightboxImage({
        isVideo: false,
        scanStarted: false,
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
