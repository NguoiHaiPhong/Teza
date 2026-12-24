import test from "node:test";
import assert from "node:assert/strict";
import type { AiConfigDto, TranslateConfigSummary } from "../src/types.ts";
import { ocrTranslationLabels } from "../src/i18n/ocrTranslation.ts";
import {
  MAX_OCR_TRANSLATE_CHARS,
  OcrTranslationCache,
  ocrProvider,
  selectedOcrText,
  splitOcrText,
  translateOcrParts,
} from "../src/utils/ocrTranslation.ts";

const config: TranslateConfigSummary = {
  provider: "ai", target_lang: "VI", has_deepl_key: true, deepl_preview: "", detect_mode: "api_cache",
};
const ai = { backend: "cloud_api", enabled: true, has_api_key: true, model: "model" } as AiConfigDto;

test("capture OCR translates only the selected edited text; empty selection never falls back to all", () => {
  const input = { value: "Không gửi: 한글 👋 tên riêng", selectionStart: 11, selectionEnd: 16 };
  const snapshot = selectedOcrText(input);
  input.selectionEnd = input.selectionStart;
  assert.equal(snapshot, "한글 👋");
  assert.equal(selectedOcrText(input), "");
  assert.equal(selectedOcrText(null), "");
  assert.equal(selectedOcrText({ ...input, selectionStart: -1 }), "");
  assert.equal(selectedOcrText({ ...input, selectionStart: Number.NaN }), "");
  assert.equal(selectedOcrText({ ...input, selectionEnd: 180 }), "");
  assert.deepEqual(splitOcrText(snapshot), [{ text: snapshot, separator: "" }]);
});

test("OCR uses Rust's Unicode scalar limit without cutting accented letters or emoji clusters", () => {
  assert.equal(splitOcrText("🙂".repeat(4000)).length, 1);
  for (const cluster of ["a\u0301", "👩‍💻", "👍🏽"]) {
    const text = "안".repeat(3999) + cluster + "끝";
    const parts = splitOcrText(text);
    assert.equal(parts.length, 2);
    assert.equal(parts[1].text, cluster + "끝");
    assert.equal(parts.map(({ text, separator }) => text + separator).join(""), text);
  }
});

test("long OCR respects line breaks, preserves separators, and never truncates oversized input", () => {
  const text = "A".repeat(3275) + "  \r\n\n  " + "한 글 ".repeat(3000).trim();
  const parts = splitOcrText(text);
  assert.equal(parts[0].text.length, 3275);
  assert.equal(parts[0].separator, "  \r\n\n  ");
  assert.equal(parts.map(({ text, separator }) => text + separator).join(""), text);
  assert.ok(parts.every(({ text }) => text.trim() && [...text].length <= 4000));
  assert.equal(splitOcrText("a".repeat(MAX_OCR_TRANSLATE_CHARS)).length, 4);
  assert.deepEqual(splitOcrText("a".repeat(MAX_OCR_TRANSLATE_CHARS + 1)), []);
  assert.deepEqual(splitOcrText("x" + "\u0301".repeat(4000)), []);
  assert.deepEqual(splitOcrText("  \n  "), []);
});

test("provider choice stays explicit and never redirects AI text to DeepL under a relay", () => {
  const deepl = { ...config, provider: "deepl" as const };
  assert.equal(ocrProvider(config, true, ai).blocked, "translateAiRelayBlocked");
  assert.equal(ocrProvider(config, true, ai).provider, "ai");
  assert.ok(ocrProvider(config, false, { ...ai, enabled: false }).blocked);
  assert.ok(ocrProvider(config, false, { ...ai, has_api_key: false }).blocked);
  assert.equal(ocrProvider(config, false, ai).blocked, null);
  assert.equal(ocrProvider(config, false, ai).label, "AI · Cloud API");
  assert.equal(ocrProvider(deepl, true, null).blocked, null);
  assert.ok(ocrProvider({ ...deepl, has_deepl_key: false }, false, null).blocked);
  assert.equal(ocrProvider(config, false, null, true).blocked, null);
});

test("cloud provider label identifies the destination without exposing the whole URL", () => {
  const cloud = { ...ai, api_base_url: "https://translation.example.com/v1?example=hidden" };
  assert.equal(ocrProvider(config, false, cloud).label, "AI · translation.example.com");
  assert.ok(ocrProvider(config, false, { ...ai, api_base_url: "malformed" }).blocked);
});

test("session cache is bounded, specific to provider/model, language and exact source, and clearable", () => {
  const cache = new OcrTranslationCache();
  const id = ocrProvider(config, false, ai).identity;
  cache.put(id, "VI", "한글", "Chữ Hàn");
  assert.equal(cache.get(id, "VI", "한글"), "Chữ Hàn");
  assert.equal(cache.get(id, "VI", "한글2"), undefined);
  assert.equal(cache.get(id, "EN", "한글"), undefined);
  assert.equal(cache.get(ocrProvider(config, false, { ...ai, model: "new" }).identity, "VI", "한글"), undefined);
  for (let i = 0; i < 8; i++) cache.put(id, "VI", `${i}`, "text");
  assert.equal(cache.get(id, "VI", "한글"), undefined);
  assert.equal(cache.get(id, "VI", "7"), "text");
  cache.clear();
  assert.equal(cache.get(id, "VI", "7"), undefined);
});

const parts = [{ text: "one", separator: "\n\n" }, { text: "two", separator: "" }];

test("checks permissions before each part and again before returning only the complete result", async () => {
  const events: string[] = [];
  const translated = await translateOcrParts(parts, new AbortController().signal,
    async () => { events.push("check"); },
    async (text) => { events.push(text); return text.toUpperCase(); },
  );
  assert.equal(translated, "ONE\n\nTWO");
  assert.deepEqual(events, ["check", "one", "check", "two", "check"]);
});

test("locking or canceling while checking or translating drops stale results and sends no further parts", async () => {
  for (const stop of ["before", "during", "after"]) {
    const controller = new AbortController();
    let sent = 0;
    await assert.rejects(translateOcrParts(parts, controller.signal, async () => {
      if (stop === "before" || (stop === "after" && sent === 2)) controller.abort();
    }, async () => {
      sent++;
      if (stop === "during") controller.abort();
      return "stale";
    }), { name: "AbortError" });
    assert.equal(sent, stop === "before" ? 0 : stop === "during" ? 1 : 2);
  }
});

test("empty response, lock check failure and network errors never return a partial OCR translation", async () => {
  for (const failure of ["empty", "permission", "network"]) {
    let sent = 0;
    await assert.rejects(translateOcrParts(parts, new AbortController().signal, async () => {
      if (failure === "permission") throw new Error("locked");
    }, async () => {
      sent++;
      if (failure === "network") throw new Error("offline");
      return " ";
    }));
    assert.equal(sent, failure === "permission" ? 0 : 1);
  }
});

test("all OCR languages distinguish selected from full text and provide a privacy notice", () => {
  for (const labels of Object.values(ocrTranslationLabels)) {
    assert.notEqual(labels.selection, labels.all);
    assert.ok(labels.notice.length > 0);
    assert.deepEqual(Object.keys(labels), Object.keys(ocrTranslationLabels.vi));
  }
});
