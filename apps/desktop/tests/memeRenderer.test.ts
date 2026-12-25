import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  drawMemeFrame, getMemeCanvasSize, renderMeme, type MemeSettings,
  MEME_CAPTION_LIMIT, MEME_DURATION_MS, MEME_PHOTO_MAX_SIDE,
} from "../src/utils/memeRenderer.ts";

const settings: MemeSettings = { template: "panic", top: "Khi sếp hỏi", bottom: "Xong chưa?", effect: "zoom" };
const bitmap = (width: number, height: number) => ({ width, height }) as ImageBitmap;
const photo: MemeSettings = { ...settings, template: "photo", photo: bitmap(800, 400) };

function localGlobal(t: TestContext, key: string, value: unknown) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, key, saved);
    else Reflect.deleteProperty(globalThis, key);
  });
}

function drawing(t: TestContext) {
  const glyphs: { text: string; x: number; y: number; size: number; width: number; fill: string }[] = [];
  const images: { x: number; y: number; w: number; h: number }[] = [];
  const strokes: string[] = [];
  const shapes: string[] = [];
  const labels: number[] = [];
  let transform = { scale: 1, x: 0, y: 0 };
  const stack: (typeof transform)[] = [];
  const canvas = {
    width: 0, height: 0,
    getContext: () => ctx,
    toBlob(callback: (b: Blob | null) => void, mime: string) { callback(new Blob(["png fixture"], { type: mime })); },
  };
  const ctx = {
    canvas, font: "", fillStyle: "", strokeStyle: "",
    save() { stack.push({ ...transform }); },
    restore() { transform = stack.pop()!; },
    setTransform(scale: number) { transform = { scale, x: 0, y: 0 }; },
    translate(x: number, y: number) { transform.x += transform.scale * x; transform.y += transform.scale * y; },
    scale(n: number) { transform.scale *= n; },
    rotate() {}, clearRect() {}, fillRect() {}, beginPath() {}, fill() {}, stroke() {},
    roundRect(_x: number, _y: number, w: number) { labels.push(w); },
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(text: string) {
      const size = Number(this.font.match(/(\d+)px/)![1]);
      return { width: [...text].length * size * .57, actualBoundingBoxAscent: size, actualBoundingBoxDescent: size * .23 };
    },
    strokeText() { strokes.push(this.strokeStyle); },
    fillText(text: string, x: number, y: number) {
      const { width, actualBoundingBoxAscent } = this.measureText(text);
      const s = transform.scale;
      glyphs.push({ text, x: transform.x + x * s, y: transform.y + y * s, width: width * s, size: actualBoundingBoxAscent * s, fill: this.fillStyle });
    },
    drawImage(_image: ImageBitmap, x: number, y: number, w: number, h: number) { images.push({ x, y, w, h }); },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const data = new Uint8ClampedArray(w * h * 4);
      data[0] = images.at(-1)!.w > 460 ? 255 : 0;
      return { data };
    },
  };
  localGlobal(t, "document", { createElement: () => canvas });
  localGlobal(t, "Path2D", class {
    constructor(path: string) { if (path) shapes.push(path); }
    ellipse() {}
  });
  return { canvas: canvas as unknown as HTMLCanvasElement, ctx, glyphs, images, shapes, strokes, labels };
}

test("each illustrated scene has distinct local artwork and renders a clean thumbnail", (t) => {
  const { canvas, shapes, images, glyphs } = drawing(t);
  const scenes = new Set<string>();
  for (const template of ["chill", "panic", "wow"] as const) {
    shapes.length = 0;
    drawMemeFrame(canvas, { ...settings, template, top: "", bottom: "" });
    assert.ok(shapes.length > 10);
    scenes.add(shapes.join("|"));
  }
  assert.equal(scenes.size, 3);
  assert.equal(images.length + glyphs.length, 0);
  assert.deepEqual([canvas.width, canvas.height], [480, 480]);
});

test("fit respects manual breaks and never splits a Vietnamese, Korean or emoji grapheme", (t) => {
  const { canvas, glyphs, strokes } = drawing(t);
  const family = "👩🏽‍💻";
  const top = "Tiếng Việt\n오늘도 최고야";
  drawMemeFrame(canvas, { ...settings, top: top.normalize("NFD"), bottom: family.repeat(10) });
  assert.deepEqual(glyphs.slice(0, 2).map((g) => g.text), top.split("\n"));
  assert.equal(glyphs.slice(2).map((g) => g.text).join(""), family.repeat(10));
  assert.ok(glyphs.slice(2).every((g) => !g.text.replaceAll(family, "")));
  assert.ok(strokes.length >= glyphs.length);
  for (const g of glyphs) {
    assert.ok(g.size >= 18 && g.x - g.width / 2 >= 20 && g.x + g.width / 2 <= 460);
    assert.ok(g.y - g.size >= 8 && g.y + .23 * g.size <= 472);
    assert.ok(g.y < 124 || g.y > 356);
  }
});

test("long text wraps whole words and reveal keeps a full, readable first GIF frame", (t) => {
  const { canvas, glyphs, strokes, labels } = drawing(t);
  const top = "Thứ hai vừa họp xong đã có lịch họp tiếp vào chiều thứ ba";
  const spec: MemeSettings = { ...settings, top, effect: "reveal", style: "pop" };
  drawMemeFrame(canvas, spec, 0);
  assert.equal(glyphs.slice(0, -1).map((row) => row.text).join(" "), top);
  assert.equal(glyphs.at(-1)?.text, settings.bottom);
  assert.ok(glyphs.every((g) => g.fill === "#fff163"));
  assert.ok(strokes.includes("#391343"));
  glyphs.length = 0;
  drawMemeFrame(canvas, { ...spec, style: "label" }, .55);
  assert.equal(glyphs.map((row) => row.text).join(" "), top);
  assert.ok(labels.every((w) => w <= 460) && labels.length === glyphs.length);
});

test("photo aspect ratio and the full image survive every zoom and shake frame", (t) => {
  const { canvas, images } = drawing(t);
  for (const [width, height] of [[800, 400], [450, 800], [640, 640]]) {
    for (const effect of ["zoom", "shake"] as const) {
      images.length = 0;
      for (let i = 0; i < 18; i++) drawMemeFrame(canvas, { ...photo, photo: bitmap(width, height), effect }, i / 18);
      assert.ok(new Set(images.map((image) => image.x)).size > 2);
      for (const { x, y, w, h } of images) {
        assert.ok(Math.abs(w / h - width / height) < 1e-6);
        assert.ok(x > -1e-6 && y > -1e-6 && x + w <= 480.000001 && y + h <= 480.000001);
      }
    }
  }
});

test("getMemeCanvasSize preserves aspect ratios and placement toggles captions", (t) => {
  assert.deepEqual(getMemeCanvasSize({ template: "photo", photo: bitmap(1600, 900) }, 480), { width: 480, height: 270 });
  assert.deepEqual(getMemeCanvasSize({ template: "photo", photo: bitmap(900, 1600) }, 480), { width: 270, height: 480 });
  assert.deepEqual(getMemeCanvasSize({ template: "photo", photo: bitmap(640, 640) }, 480), { width: 480, height: 480 });
  const { canvas, glyphs } = drawing(t);
  drawMemeFrame(canvas, { ...settings, placement: "bottom" });
  assert.deepEqual(glyphs.map((g) => g.text), [settings.bottom]);
  glyphs.length = 0;
  drawMemeFrame(canvas, { ...settings, placement: "top" });
  assert.deepEqual(glyphs.map((g) => g.text), [settings.top]);
});

test("preview and both exports reject missing, detached, oversized or unfittable input before drawing", async (t) => {
  const { canvas, glyphs, images, ctx } = drawing(t);
  async function rejected(spec: MemeSettings, code: string) {
    assert.throws(() => drawMemeFrame(canvas, spec), { code });
    await assert.rejects(renderMeme(spec, "png"), { code });
    await assert.rejects(renderMeme(spec, "gif"), { code });
  }
  for (const image of [null, bitmap(0, 0), bitmap(5000, 5000), bitmap(MEME_PHOTO_MAX_SIDE + 1, 1)]) {
    await rejected({ ...photo, photo: image }, "photo");
  }
  await rejected({ ...settings, top: "x".repeat(MEME_CAPTION_LIMIT + 1) }, "overflow");
  await rejected({ ...settings, bottom: "Hello\n".repeat(9) }, "overflow");
  ctx.measureText = () => ({ width: 1, actualBoundingBoxLeft: 260, actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 1 });
  await rejected({ ...settings, top: "한" }, "overflow");
  assert.equal(glyphs.length + images.length, 0);
  await assert.rejects(renderMeme({ ...settings, effect: "none" }, "gif"), { code: "render" });
  await assert.rejects(renderMeme({ ...settings, top: "", bottom: "" }, "png"), { code: "render" });
});

test("PNG requests a 960 square static frame; null canvas, failed encoding and oversized output fail closed", async (t) => {
  const { canvas, glyphs } = drawing(t);
  const file = await renderMeme({ ...settings, effect: "reveal" }, "png");
  assert.deepEqual([canvas.width, canvas.height, file.type], [960, 960, "image/png"]);
  assert.match(file.name, /\.png$/);
  assert.equal(await file.text(), "png fixture");
  assert.deepEqual(glyphs.map((row) => row.text), [settings.top, settings.bottom]);
  assert.ok(glyphs.every((row) => row.x === 480));
  canvas.toBlob = (fn) => fn(null);
  await assert.rejects(renderMeme(settings, "png"), { code: "render" });
  canvas.toBlob = (fn) => fn(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]));
  await assert.rejects(renderMeme(settings, "png"), { code: "size" });
  canvas.getContext = () => null;
  await assert.rejects(renderMeme(settings, "png"), { code: "render" });
});

test("GIF encoder writes 18 changing 480px frames, each 100ms, with a loop extension and trailer", async (t) => {
  drawing(t);
  localGlobal(t, "Worker", undefined);
  const progress: number[] = [];
  const file = await renderMeme(photo, "gif", undefined, (pct) => progress.push(pct));
  assert.equal(file.type, "image/gif");
  assert.match(file.name, /\.gif$/);
  assert.equal(progress.at(-1), 100);
  assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.toString("ascii", 0, 6), "GIF89a");
  assert.deepEqual([bytes.readUInt16LE(6), bytes.readUInt16LE(8)], [480, 240]);
  let at = 13 + 3 * 256;
  assert.equal(bytes.toString("ascii", at + 3, at + 14), "NETSCAPE2.0");
  at += 19;
  const frames = new Set<string>();
  for (let frame = 0; frame < 18; frame++) {
    assert.equal(bytes.readUInt16BE(at), 0x21f9);
    assert.equal(bytes.readUInt16LE(at + 4), 10);
    assert.equal(bytes[at + 8], 0x2c);
    assert.deepEqual([bytes.readUInt16LE(at + 13), bytes.readUInt16LE(at + 15)], [480, 240]);
    at += 19;
    const start = at;
    while (bytes[at]) at += 1 + bytes[at];
    assert.ok(at > start);
    frames.add(bytes.toString("base64", start, at));
    at++;
  }
  assert.ok(frames.size > 1);
  assert.equal(MEME_DURATION_MS, 1800);
  assert.deepEqual(bytes.subarray(at), Buffer.from([0x3b]));
});

test("aborting before render, while collecting frames or in the worker never returns a stale file", async (t) => {
  const { images } = drawing(t);
  const controller = new AbortController();
  const error = { name: "AbortError" };
  await assert.rejects(renderMeme(photo, "png", AbortSignal.abort()), error);
  assert.equal(images.length, 0);
  await assert.rejects(renderMeme(photo, "gif", controller.signal, () => controller.abort()), error);
  assert.equal(images.length, 1);
  const encoding = new AbortController();
  let terminated = false;
  localGlobal(t, "Worker", class {
    postMessage(_frames: unknown, buffers: ArrayBuffer[]) {
      assert.equal(buffers.length, 18);
      encoding.abort();
    }
    terminate() { terminated = true; }
  });
  await assert.rejects(renderMeme(photo, "gif", encoding.signal), error);
  assert.ok(terminated);
});
