import assert from "node:assert/strict";
import test from "node:test";
import {
  computeBottomActionToolbarLayout,
  computeFloatingToolbarLayout,
  computeMagnifierPosition,
  computeOcrPopoverPosition,
  computeRightDrawingToolbarLayout,
  findMonitorBoxForPoint,
  findSnappedWindowRect,
  rgbToHex,
} from "../src/utils/captureOverlay.ts";
import { renderAnnotationOp } from "../src/utils/screenshotEditor.ts";
import {
  DEFAULT_CAPTURE_HIDE_HOTKEY,
  DEFAULT_CAPTURE_INCLUDE_HOTKEY,
  formatHotkeyDisplay,
  matchesCaptureHotkeyEvent,
  parseCaptureHotkey,
  recordCaptureHotkeyFromEvent,
} from "../src/utils/captureHotkeys.ts";
import type { MonitorInfoDto, WindowSnapRectDto } from "../src/types.ts";

test("findSnappedWindowRect returns front-most matching window in z-order", () => {
  const rects: WindowSnapRectDto[] = [
    { x: 100, y: 100, w: 300, h: 200, title: "Front Modal" },
    { x: 50, y: 50, w: 800, h: 600, title: "Behind Browser" },
  ];
  const hitFront = findSnappedWindowRect(rects, 150, 150);
  assert.equal(hitFront?.title, "Front Modal");

  const hitBehind = findSnappedWindowRect(rects, 70, 70);
  assert.equal(hitBehind?.title, "Behind Browser");

  const miss = findSnappedWindowRect(rects, 10, 10);
  assert.equal(miss, null);
});

test("findMonitorBoxForPoint handles negative left monitor coordinates and nearest fallback", () => {
  const monitors: MonitorInfoDto[] = [
    { index: 0, label: "Left", left: -1920, top: 0, width: 1920, height: 1080, is_primary: false },
    { index: 1, label: "Primary", left: 0, top: 0, width: 2560, height: 1440, is_primary: true },
  ];
  const vx = -1920;
  const vy = 0;
  const vw = 1920 + 2560;
  const vh = 1440;

  // Point on left monitor (virtual x=400 -> screen x=-1520)
  const leftHit = findMonitorBoxForPoint(monitors, vx, vy, vw, vh, 400, 500);
  assert.equal(leftHit.index, 0);
  assert.deepEqual(leftHit.box, { x: 0, y: 0, w: 1920, h: 1080 });

  // Point on primary monitor (virtual x=2200 -> screen x=280)
  const rightHit = findMonitorBoxForPoint(monitors, vx, vy, vw, vh, 2200, 1200);
  assert.equal(rightHit.index, 1);
  assert.deepEqual(rightHit.box, { x: 1920, y: 0, w: 2560, h: 1440 });

  // Point in dead zone beneath shorter left monitor snaps to nearest monitor
  const deadZone = findMonitorBoxForPoint(monitors, vx, vy, vw, vh, 200, 1250);
  assert.equal(deadZone.index, 0);
});

test("computeFloatingToolbarLayout places below, flips above with sub-bar, and docks on full screen", () => {
  const monitor = { x: 0, y: 0, w: 1920, h: 1080 };

  // Plenty of room below
  const normal = computeFloatingToolbarLayout({ x: 300, y: 200, w: 600, h: 300 }, monitor, 520, 44, 40);
  assert.equal(normal.subBarPlacement, "below");
  assert.equal(normal.top, 508);
  assert.equal(normal.left, 380);

  // Near bottom of screen -> flips cleanly above selection without overlapping it
  const nearBottom = computeFloatingToolbarLayout(
    { x: 300, y: 700, w: 600, h: 350 },
    monitor,
    520,
    44,
    40,
  );
  assert.equal(nearBottom.subBarPlacement, "above");
  // totalH = 44 + 40 + 6 = 90; container ends at sel.y - 8 = 692 -> top = 602
  assert.equal(nearBottom.top, 602);

  // Full-monitor selection -> docks inside bottom-right cleanly inside margins
  const full = computeFloatingToolbarLayout({ x: 0, y: 0, w: 1920, h: 1080 }, monitor, 520, 44, 40);
  assert.equal(full.subBarPlacement, "above");
  assert.ok(full.top >= 10 && full.top + 90 <= 1070);
  assert.ok(full.left >= 10 && full.left + 520 <= 1910);
});

test("computeMagnifierPosition flips away from right and bottom screen edges", () => {
  const monitor = { x: 0, y: 0, w: 1920, h: 1080 };

  const mid = computeMagnifierPosition(500, 400, monitor, 148, 152);
  assert.equal(mid.left, 518);
  assert.equal(mid.top, 418);

  const corner = computeMagnifierPosition(1900, 1060, monitor, 148, 152);
  assert.ok(corner.left + 148 <= 1910);
  assert.ok(corner.top + 152 <= 1070);
  assert.ok(corner.left < 1900);
  assert.ok(corner.top < 1060);
});

test("computeOcrPopoverPosition prefers right, then left, then centered inside monitor", () => {
  const monitor = { x: 0, y: 0, w: 1920, h: 1080 };

  const rightSide = computeOcrPopoverPosition({ x: 100, y: 120, w: 500, h: 300 }, monitor, 340, 310);
  assert.equal(rightSide.left, 612);
  assert.equal(rightSide.top, 120);

  const leftSide = computeOcrPopoverPosition({ x: 1400, y: 200, w: 480, h: 300 }, monitor, 340, 310);
  assert.equal(leftSide.left, 1048);

  const centered = computeOcrPopoverPosition({ x: 20, y: 20, w: 1880, h: 1000 }, monitor, 340, 310);
  assert.equal(centered.left, Math.round((1920 - 340) / 2));
});

test("rgbToHex formats and clamps RGB components cleanly", () => {
  assert.equal(rgbToHex(0, 104, 255), "#0068FF");
  assert.equal(rgbToHex(255, 255, 255), "#FFFFFF");
  assert.equal(rgbToHex(-5, 16, 300), "#0010FF");
});

test("computeBottomActionToolbarLayout and computeRightDrawingToolbarLayout match Zalo PC right+bottom edges without collision", () => {
  const monitor = { x: 0, y: 0, w: 1920, h: 1080 };

  // Normal mid-screen selection: right edge vertical draw bar + bottom edge horizontal action bar
  const sel = { x: 400, y: 200, w: 600, h: 400 };
  const bottom = computeBottomActionToolbarLayout(sel, monitor, 400, 42);
  assert.equal(bottom.placement, "below");
  assert.equal(bottom.top, 608);
  assert.equal(bottom.left, 600);

  const right = computeRightDrawingToolbarLayout(sel, monitor, 42, 326, 38, 246, bottom);
  assert.equal(right.placement, "right");
  assert.equal(right.left, 1008);
  assert.equal(right.top, 274); // bottom-aligned to sel.y + sel.h = 600 -> 600 - 326
  assert.equal(right.subBar.side, "right");
  assert.equal(right.subBar.left, 1056);

  // Near right edge: vertical draw bar flips to left edge of selection
  const rightEdgeSel = { x: 1400, y: 200, w: 500, h: 400 };
  const flipped = computeRightDrawingToolbarLayout(rightEdgeSel, monitor, 42, 326, 38, 246, bottom);
  assert.equal(flipped.placement, "left");
  assert.equal(flipped.left, 1350);
  assert.equal(flipped.subBar.side, "left");

  // Full-monitor selection: both bars dock inside without overlapping vertically
  const fullSel = { x: 0, y: 0, w: 1920, h: 1080 };
  const fullBottom = computeBottomActionToolbarLayout(fullSel, monitor, 400, 42);
  const fullRight = computeRightDrawingToolbarLayout(fullSel, monitor, 42, 326, 38, 246, fullBottom);
  assert.equal(fullBottom.placement, "inside");
  assert.equal(fullRight.placement, "inside");
  assert.ok(fullRight.top + 326 <= fullBottom.top, "vertical bar must sit above docked bottom bar");
  assert.ok(fullRight.subBar.left >= 10 && fullRight.subBar.left + 38 <= 1910);
});

test("renderAnnotationOp mosaic respects active CanvasRenderingContext2D translation transform", () => {
  // Simulate a 400x300 backing canvas translated by (100, 80) for a 100x100 selection crop
  const backingW = 400;
  const backingH = 300;
  const calls: { kind: "get" | "put"; x: number; y: number; w: number; h: number }[] = [];
  const fakeCtx = {
    canvas: { width: backingW, height: backingH },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 100, f: 80 }),
    getImageData: (x: number, y: number, w: number, h: number) => {
      calls.push({ kind: "get", x, y, w, h });
      const data = new Uint8ClampedArray(w * h * 4);
      // Fill checkerboard pixels so averaging alters pixel values
      for (let i = 0; i < w * h; i += 1) {
        const v = i % 2 === 0 ? 20 : 220;
        data[i * 4] = v;
        data[i * 4 + 1] = v;
        data[i * 4 + 2] = v;
        data[i * 4 + 3] = 255;
      }
      return { data, width: w, height: h };
    },
    putImageData: (imgData: { data: Uint8ClampedArray; width: number; height: number }, x: number, y: number) => {
      calls.push({ kind: "put", x, y, w: imgData.width, h: imgData.height });
      // Verify pixels were actually averaged to ~120 instead of raw 20/220
      assert.equal(imgData.data[0], 120);
      assert.equal(imgData.data[4], 120);
    },
  } as unknown as CanvasRenderingContext2D;

  renderAnnotationOp(fakeCtx, 100, 100, {
    kind: "mosaic",
    size: 16,
    x1: 10,
    y1: 20,
    x2: 50,
    y2: 60,
  });

  assert.deepEqual(calls, [
    { kind: "get", x: 110, y: 100, w: 40, h: 40 },
    { kind: "put", x: 110, y: 100, w: 40, h: 40 },
  ]);
});

test("captureHotkeys defaults avoid Zalo PC Ctrl+Alt+S and validate/match/record shortcuts cleanly", () => {
  assert.equal(DEFAULT_CAPTURE_HIDE_HOTKEY, "Ctrl+Shift+S");
  assert.equal(DEFAULT_CAPTURE_INCLUDE_HOTKEY, "Ctrl+Alt+D");
  assert.equal(formatHotkeyDisplay("shift+ctrl+s"), "Ctrl + Shift + S");
  assert.equal(parseCaptureHotkey("Shift+S"), null);
  assert.equal(parseCaptureHotkey("Win+Shift+S"), null);

  assert.equal(
    matchesCaptureHotkeyEvent(
      { ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, code: "KeyD", key: "đ" },
      "Ctrl+Alt+D",
    ),
    true,
  );
  assert.equal(
    matchesCaptureHotkeyEvent(
      { ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, code: "KeyS", key: "s" },
      "Ctrl+Alt+D",
    ),
    false,
  );

  assert.deepEqual(
    recordCaptureHotkeyFromEvent({
      ctrlKey: true,
      metaKey: false,
      altKey: true,
      shiftKey: false,
      code: "KeyD",
      key: "d",
    }),
    { hotkey: "Ctrl+Alt+D" },
  );
  assert.deepEqual(
    recordCaptureHotkeyFromEvent({
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      code: "KeyD",
      key: "D",
    }),
    { hotkey: null, error: "modifier_required" },
  );
  assert.deepEqual(
    recordCaptureHotkeyFromEvent({
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      code: "ControlLeft",
      key: "Control",
    }),
    { hotkey: null, ignored: true },
  );
});
