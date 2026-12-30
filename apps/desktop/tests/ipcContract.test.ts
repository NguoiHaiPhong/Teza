import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge } from "../src/bridge.ts";

test("the compatibility bridge preserves Tauri command names and arguments", async () => {
  const calls: Array<[string, unknown]> = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        async invoke(command: string, payload: unknown) {
          calls.push([command, payload]);
          return {};
        },
      },
    },
  });
  try {
    const items = [{ msg_id: "m1", text: "Hello" }];
    await bridge.translateMessages(items, "VI", undefined, true);
    await bridge.aiGetConfig();
    await bridge.callSetDevices("mic", null);
    await bridge.gdriveGetStatus();
    await bridge.phoneSyncStart();
    assert.deepEqual(calls, [
      ["translate_messages", { items, targetLang: "VI", provider: null, forceRefresh: true }],
      ["ai_get_config", {}],
      ["call_set_devices", { inputDevice: "mic", outputDevice: null }],
      ["gdrive_get_status", {}],
      ["phone_sync_start", { options: null }],
    ]);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
