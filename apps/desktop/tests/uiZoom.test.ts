import assert from "node:assert/strict";
import test from "node:test";
import { changeUiZoom, installUiZoom, readUiZoom, UI_ZOOM_KEY } from "../src/utils/uiZoom.ts";

test("UI zoom validates saved values, calls the current WebView, and rolls back failed saves", async (t) => {
  let saved: string | null = null;
  let writeBlocked = false;
  const calls: number[] = [];
  const target = Object.assign(new EventTarget(), {
    localStorage: {
      getItem(key: string) {
        assert.equal(key, UI_ZOOM_KEY);
        return saved;
      },
      setItem(key: string, value: string) {
        assert.equal(key, UI_ZOOM_KEY);
        if (writeBlocked) throw new Error("storage blocked");
        saved = value;
      },
    },
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      async invoke(command: string, args: { label: string; value: number }) {
        assert.equal(command, "plugin:webview|set_webview_zoom");
        assert.equal(args.label, "main");
        calls.push(args.value);
      },
    },
  });
  Object.assign(globalThis, { window: target, isTauri: true });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "isTauri");
  });

  installUiZoom();
  assert.equal(readUiZoom(), 100);
  assert.deepEqual(calls, []);
  await changeUiZoom(125);
  assert.equal(readUiZoom(), 125);
  assert.deepEqual(calls, [1.25]);

  writeBlocked = true;
  await assert.rejects(changeUiZoom(150), /storage blocked/);
  assert.equal(readUiZoom(), 125);
  assert.deepEqual(calls, [1.25, 1.5, 1.25]);

  const notify = (key: string | null) => target.dispatchEvent(Object.assign(new Event("storage"), { key }));
  saved = "80";
  notify("litechat.theme");
  assert.equal(calls.length, 3);
  notify(UI_ZOOM_KEY);
  assert.equal(calls.at(-1), 0.8);
  saved = "500";
  notify(UI_ZOOM_KEY);
  assert.equal(calls.at(-1), 1);
  saved = null;
  notify(null);
  assert.equal(calls.at(-1), 1);
});
