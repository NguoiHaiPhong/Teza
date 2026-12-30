import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge } from "../src/bridge.ts";
import { translationIpc } from "../src/infrastructure/ipc/translation.ts";

test("translation preferences and demo batches work through both entry points", async () => {
  const saved = await translationIpc.saveTranslateConfig({
    target_lang: "EN", provider: "deepl", deepl_key: "demo-only", detect_mode: "api_cache",
  });
  assert.equal(saved.deepl_preview, "demo****");
  assert.deepEqual(await bridge.getTranslateConfig(), saved);
  const result = await bridge.translateMessages([{ msg_id: "1", text: "Xin chào" }], "EN");
  assert.equal(result[0].msg_id, "1");
  assert.match(result[0].translated_text, /EN/);
});
