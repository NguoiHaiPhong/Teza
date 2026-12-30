import assert from "node:assert/strict";
import test from "node:test";
import {
  changeUiZoom,
  getActiveUiZoom,
  installUiZoom,
  readUiZoom,
  scaleDomRectToWindowBounds,
  subscribeActiveUiZoom,
  UI_ZOOM_KEY,
} from "../src/utils/uiZoom.ts";

test("UI zoom validates saved values, calls the current WebView, and rolls back failed saves", async (t) => {
  let saved: string | null = null;
  let writeBlocked = false;
  const calls: number[] = [];
  let changeEvents = 0;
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
  const stop = subscribeActiveUiZoom(() => {
    changeEvents += 1;
  });

  assert.equal(readUiZoom(), 100);
  assert.equal(getActiveUiZoom(), 100);
  assert.deepEqual(calls, []);
  await changeUiZoom(125);
  assert.equal(readUiZoom(), 125);
  assert.equal(getActiveUiZoom(), 125);
  assert.equal(changeEvents, 1);
  assert.deepEqual(calls, [1.25]);

  writeBlocked = true;
  await assert.rejects(changeUiZoom(150), /storage blocked/);
  assert.equal(readUiZoom(), 125);
  assert.equal(getActiveUiZoom(), 125);
  assert.deepEqual(calls, [1.25, 1.5, 1.25]);

  const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
  const notify = (key: string | null) => target.dispatchEvent(Object.assign(new Event("storage"), { key }));
  saved = "80";
  notify("litechat.theme");
  assert.equal(calls.length, 3);
  notify(UI_ZOOM_KEY);
  await settled();
  assert.equal(calls.at(-1), 0.8);
  assert.equal(getActiveUiZoom(), 80);
  saved = "500";
  notify(UI_ZOOM_KEY);
  await settled();
  assert.equal(calls.at(-1), 1);
  assert.equal(getActiveUiZoom(), 100);
  saved = null;
  notify(null);
  await settled();
  assert.equal(calls.at(-1), 1);
  assert.equal(getActiveUiZoom(), 100);
  stop();
});

test("scaleDomRectToWindowBounds maps zoomed CSS rects back to native logical bounds", () => {
  const rect = { left: 64, top: 44, width: 736, height: 489 };
  assert.deepEqual(scaleDomRectToWindowBounds(rect, 100), { x: 64, y: 44, width: 736, height: 489 });
  assert.deepEqual(scaleDomRectToWindowBounds(rect, 150), { x: 96, y: 66, width: 1104, height: 734 });
  assert.deepEqual(scaleDomRectToWindowBounds(rect, 125), { x: 80, y: 55, width: 920, height: 611 });
  assert.deepEqual(scaleDomRectToWindowBounds(rect, 80), { x: 51, y: 35, width: 589, height: 391 });
  assert.deepEqual(scaleDomRectToWindowBounds(rect, 999), { x: 64, y: 44, width: 736, height: 489 });
});
