import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { layoutCard } from "../src/utils/cardLayout.ts";
import {
  cardIssueMessage, cardMessageText, coupletDedication, createCardSpec,
  drawCardFrame, getCardDimensions, getCardIssue,
  renderCardToAnimatedGifFile, renderCardToPngFile,
} from "../src/utils/cardRenderer.ts";

const fresh = "Sáng họp ba giờ chưa chốt việc\nTrưa ăn một phút đã xong cơm";
const original = "Sáng ngủ quên giờ Phong vẫn tỉnh\nChiều ăn hết quán bụng còn vơi";

function mockCanvas() {
  const glyphs: { x: number; y: number; angle: number; font: string; text: string }[] = [];
  let state = { sx: 1, sy: 1, x: 0, y: 0, angle: 0 };
  const stack: (typeof state)[] = [];
  const ctx = {
    font: "",
    save() { stack.push({ ...state }); },
    restore() { state = stack.pop()!; },
    translate(x: number, y: number) { state.x += x * state.sx; state.y += y * state.sy; },
    rotate(angle: number) { state.angle += angle; },
    scale(x: number, y: number) { state.sx *= x; state.sy *= y; },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(text: string) {
      const size = Number(this.font.match(/([\d.]+)px/)![1]);
      const width = Array.from(text).length * size * .57;
      return { width, actualBoundingBoxAscent: size, actualBoundingBoxDescent: .23 * size };
    },
    fillText(text: string, x: number, y: number) {
      glyphs.push({ x: x * state.sx + state.x, y: y * state.sy + state.y, angle: state.angle, font: this.font, text });
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      return { data: new Uint8ClampedArray(w * h * 4) };
    },
    arc() {}, beginPath() {}, clearRect() {}, clip() {}, closePath() {}, ellipse() {}, fill() {},
    fillRect() {}, lineTo() {}, moveTo() {}, quadraticCurveTo() {}, rect() {}, roundRect() {}, stroke() {}, strokeRect() {},
  } as unknown as CanvasRenderingContext2D;
  const canvas = {
    width: 0, height: 0, getContext: () => ctx,
    toBlob(fn: (blob: Blob) => void) { fn(new Blob(["mock"], { type: "image/png" })); },
  };
  return { ctx, glyphs, canvas };
}

function mockDrawing(t: TestContext) {
  const drawing = mockCanvas();
  const prev = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, {
    Path2D: class { moveTo() {} lineTo() {} },
    document: { createElement: () => drawing.canvas },
  });
  t.after(() => {
    for (const key of ["Path2D", "document"]) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return drawing;
}

test("couplet preset retains supplied lines without injecting defaults, branding or a second greeting", () => {
  for (const raw of [original, fresh, "", "  Một   hai  \nBa bốn ", "một\nhai\nba", "một\n\nhai"]) {
    const spec = createCardSpec("couplet", " Phong ", raw);
    assert.equal(spec.headline, "Tặng Phong");
    assert.equal(spec.subtitle, "");
    assert.equal(spec.footer, "");
    assert.equal(cardMessageText(spec), raw);
  }
  assert.equal(coupletDedication("Phong", "en"), "For Phong");
  assert.equal(coupletDedication("Phong", "ko"), "Phong 님께");
  assert.equal(coupletDedication(""), "Đôi lời tặng bạn");
  assert.equal(cardMessageText(createCardSpec("couplet", "", original.replace("\n", "\r\n"))), original);
});

test("message presets preserve text, blank lines, manual signature and optional title", () => {
  const text = "Lời gửi bạn\n\nXin cảm ơn!\nHẹn gặp lại nhé.";
  for (const [id, template] of Object.entries({
    birthday: "birthday_gold", thanks: "nature_fresh", celebration: "celebration_fireworks",
    announcement: "minimal_elegant", custom: "minimal_elegant",
  })) {
    const spec = createCardSpec(id, "Phong", text);
    assert.equal(spec.templateId, template);
    assert.equal(cardMessageText(spec), text);
    assert.equal(cardMessageText({ ...spec, footer: "Minh" }), `${text}\nMinh`);
    assert.equal(spec.headline, id === "announcement" ? "Lời gửi bạn" : "");
    assert.equal(cardMessageText(createCardSpec(id, "Phong", "")), "");
    assert.equal(cardMessageText(createCardSpec(id, "Phong", "Nội dung\n")), "Nội dung\n");
    if (id !== "custom") assert.ok(createCardSpec(id, "Phong").bodyLines[0]);
  }
});

test("both approved couplets render whole NFC words, upper right first, aligned with lower left in all output sizes", (t) => {
  const { ctx, glyphs } = mockDrawing(t);
  for (const text of [fresh, original.normalize("NFD")]) {
    const spec = createCardSpec("couplet", "Phong", text);
    for (const mode of ["preview", "png", "gif"] as const) {
      const { width, height } = getCardDimensions(spec.templateId, mode);
      assert.equal(height * 480, width * 536);
      assert.ok(height > width);
      const scale = width / 480;
      const draw = (phase: number) => {
        glyphs.length = 0;
        drawCardFrame(ctx, width, height, spec, phase);
        return glyphs.slice();
      };
      const frame = draw(0);
      assert.deepEqual(frame, draw(.25));
      assert.deepEqual(frame, draw(1));
      assert.equal(frame.length, 16);
      assert.equal(frame[0].text, "Tặng Phong");
      assert.ok(frame.every((glyph) => glyph.font.includes("Times New Roman")));
      assert.equal(frame.at(-1)!.text, "P");
      const right = frame.slice(1, 8);
      const left = frame.slice(8, 15);
      for (const [i, word] of right.entries()) {
        assert.equal(word.x, 320 * scale);
        assert.equal(left[i].x, 160 * scale);
        assert.equal(word.y, left[i].y);
        assert.equal(word.font, left[i].font);
        assert.equal(word.angle, 0);
        assert.equal(left[i].angle, 0);
        assert.ok(word.y > 129 * scale && word.y < 414 * scale);
        if (i) assert.ok(word.y > right[i - 1].y);
      }
      assert.deepEqual([...right, ...left].map((g) => g.text), text.normalize("NFC").split(/\s+/u));
    }
  }
});

test("one to ten rows use the same measured font and fit inside both silk borders", () => {
  const { ctx } = mockCanvas();
  for (let count = 1; count <= 10; count++) {
    const line = Array.from({ length: count }, (_, i) => i % 2 ? "nghiêng" : "thương").join(" ");
    const spec = createCardSpec("couplet", "Phong", `${line}\n${line}`);
    const layout = layoutCard(ctx, spec);
    assert.ok(typeof layout !== "string" && layout.kind === "couplet");
    assert.equal(layout.words.length, 2 * count);
    ctx.font = layout.type.font;
    for (const word of layout.words) {
      const m = ctx.measureText(word.text);
      assert.ok(m.width <= 78);
      assert.ok(word.y + layout.type.baseline - m.actualBoundingBoxAscent >= 129);
      assert.ok(word.y + layout.type.baseline + m.actualBoundingBoxDescent <= 414);
    }
  }
});

test("invalid input stays editable and cannot export as PNG or GIF", async (t) => {
  const { ctx, glyphs } = mockDrawing(t);
  const cases = [
    ["", "pair"], ["một\n", "pair"], ["một\nhai\nba", "pair"], ["trên dưới\ntrái", "unbalanced"],
    ["Sáng │ Chiều\ntrên │ dưới", "plain"], ["Vế trên: xuân\nVế dưới: thu", "plain"],
    ["một hai ba bốn năm sáu bảy tám chín mười mười\ndưới", "tooMany"], ["rấtdàikhôngthểvừa\ndưới", "word"],
  ];
  for (const [text, code] of cases) {
    const spec = createCardSpec("couplet", "Phong", text);
    const issue = getCardIssue(spec, ctx);
    assert.equal(issue, code);
    assert.equal(cardMessageText(spec), text);
    for (const lang of ["vi", "en", "ko"]) assert.ok(cardIssueMessage(issue!, lang));
    await assert.rejects(renderCardToPngFile(spec), { message: cardIssueMessage(issue!) });
    await assert.rejects(renderCardToAnimatedGifFile(spec), { message: cardIssueMessage(issue!) });
  }
  assert.equal(getCardIssue(createCardSpec("couplet", "M".repeat(60), fresh), ctx), "title");
  assert.equal(glyphs.length, 0);
});

test("message cards draw all lines instead of clipping at the former five-line limit", () => {
  const { ctx, glyphs } = mockCanvas();
  const body = Array.from({ length: 9 }, (_, i) => `Dòng ${i + 1}`).join("\n");
  const spec = createCardSpec("thanks", "", body);
  assert.equal(getCardIssue(spec, ctx), null);
  drawCardFrame(ctx, 960, 640, spec, 0);
  assert.deepEqual(glyphs.map((g) => g.text), body.split("\n"));
  assert.equal(getCardIssue(createCardSpec("custom", "", "a".repeat(300)), ctx), "overflow");
  assert.equal(getCardIssue(createCardSpec("custom", "", body.repeat(9)), ctx), "overflow");
  assert.equal(getCardIssue(createCardSpec("birthday", "Phong", ""), ctx), "empty");
});

test("PNG canvas and encoded GIF header use portrait dimensions; other templates remain landscape", async (t) => {
  const { canvas } = mockDrawing(t);
  const spec = createCardSpec("couplet", "Phong", original);
  const png = await renderCardToPngFile(spec);
  assert.equal(png.type, "image/png");
  assert.deepEqual([canvas.width, canvas.height], [960, 1072]);
  const gif = await renderCardToAnimatedGifFile(spec);
  const bytes = new DataView(await gif.arrayBuffer());
  assert.equal(gif.type, "image/gif");
  assert.deepEqual([bytes.getUint16(6, true), bytes.getUint16(8, true)], [480, 536]);
  assert.deepEqual(getCardDimensions("nature_fresh", "png"), { width: 960, height: 640 });
  assert.deepEqual(getCardDimensions("birthday_gold", "gif"), { width: 480, height: 320 });
});
