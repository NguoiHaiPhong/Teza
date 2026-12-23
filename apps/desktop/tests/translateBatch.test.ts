import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_TRANSLATE_WAVE_MAX_CHARS,
  AI_TRANSLATE_WAVE_MAX_ITEMS,
  DEEPL_TRANSLATE_WAVE_MAX_ITEMS,
  GOOGLE_TRANSLATE_WAVE_MAX_ITEMS,
  formatTranslateProviderLabel,
  splitNewestFirstTranslateWaves,
} from "../src/utils/translateBatch.ts";

test("splitNewestFirstTranslateWaves packs up to 80 short AI messages into one chronological wave", () => {
  const items = Array.from({ length: 60 }, (_, i) => ({
    id: i,
    text: `Message ${i}`,
  }));
  const waves = splitNewestFirstTranslateWaves(items, "ai");
  assert.equal(waves.length, 1);
  assert.deepEqual(
    waves[0].map((x) => x.id),
    items.map((x) => x.id),
  );
});

test("splitNewestFirstTranslateWaves prioritizes newest messages while keeping chronological order inside each wave", () => {
  const items = Array.from({ length: 130 }, (_, i) => ({
    id: i,
    text: `Short line ${i}`,
  }));
  const waves = splitNewestFirstTranslateWaves(items, "ai");
  assert.equal(waves.length, 2);
  assert.equal(waves[0].length, AI_TRANSLATE_WAVE_MAX_ITEMS);
  assert.equal(waves[0][0].id, 50);
  assert.equal(waves[0][waves[0].length - 1].id, 129);
  assert.equal(waves[1].length, 50);
  assert.equal(waves[1][0].id, 0);
  assert.equal(waves[1][waves[1].length - 1].id, 49);
});

test("splitNewestFirstTranslateWaves respects 16k char AI budget and 100-item DeepL wave cap", () => {
  const longItems = Array.from({ length: 6 }, (_, i) => ({
    id: i,
    text: "x".repeat(5_000),
  }));
  const aiWaves = splitNewestFirstTranslateWaves(longItems, "ai");
  assert.equal(aiWaves.length, 2);
  assert.deepEqual(
    aiWaves[0].map((x) => x.id),
    [3, 4, 5],
  );
  assert.deepEqual(
    aiWaves[1].map((x) => x.id),
    [0, 1, 2],
  );

  const huge = [{ id: 0, text: "y".repeat(AI_TRANSLATE_WAVE_MAX_CHARS + 5_000) }];
  const hugeWaves = splitNewestFirstTranslateWaves(huge, "ai");
  assert.equal(hugeWaves.length, 1);
  assert.equal(hugeWaves[0].length, 1);

  const deeplItems = Array.from({ length: 145 }, (_, i) => ({
    id: i,
    text: `DeepL item ${i}`,
  }));
  const deeplWaves = splitNewestFirstTranslateWaves(deeplItems, "deepl");
  assert.equal(deeplWaves.length, 2);
  assert.equal(deeplWaves[0].length, DEEPL_TRANSLATE_WAVE_MAX_ITEMS);
  assert.equal(deeplWaves[0][0].id, 45);
  assert.equal(deeplWaves[0][deeplWaves[0].length - 1].id, 144);
  assert.equal(deeplWaves[1].length, 45);
  assert.equal(deeplWaves[1][0].id, 0);
  assert.equal(deeplWaves[1][44].id, 44);

  const googleItems = Array.from({ length: 55 }, (_, i) => ({
    id: i,
    text: `Google item ${i}`,
  }));
  const googleWaves = splitNewestFirstTranslateWaves(googleItems, "google");
  assert.equal(googleWaves.length, 2);
  assert.equal(googleWaves[0].length, GOOGLE_TRANSLATE_WAVE_MAX_ITEMS);
  assert.equal(googleWaves[0][0].id, 15);
  assert.equal(googleWaves[0][googleWaves[0].length - 1].id, 54);
  assert.equal(googleWaves[1].length, 15);
  assert.equal(googleWaves[1][0].id, 0);
  assert.equal(googleWaves[1][14].id, 14);
});

test("formatTranslateProviderLabel formats Google Translate default, DeepL, and configured AI backends", () => {
  assert.equal(formatTranslateProviderLabel("google", null), "Google Translate");
  assert.equal(formatTranslateProviderLabel(undefined, null), "Google Translate");
  assert.equal(formatTranslateProviderLabel("deepl", null), "DeepL");
  assert.equal(
    formatTranslateProviderLabel("ai", {
      enabled: true,
      backend: "antigravity",
    } as never),
    "AI · Antigravity CLI",
  );
  assert.equal(
    formatTranslateProviderLabel("ai", {
      enabled: true,
      backend: "cloud_api",
    } as never),
    "AI · Cloud API",
  );
});
