import assert from "node:assert/strict";
import test from "node:test";
import { encodeAnimatedGif } from "../src/utils/gifEncoder.ts";

function solidFrame(width: number, height: number, r: number, g: number, b: number, delayCs: number) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba, delayCs };
}

test("encodeAnimatedGif emits valid GIF89a binary with NETSCAPE2.0 loop and trailer", () => {
  const gif = encodeAnimatedGif([
    solidFrame(16, 12, 220, 40, 40, 10),
    solidFrame(16, 12, 250, 200, 40, 10),
    solidFrame(16, 12, 40, 160, 240, 10),
  ]);
  const magic = String.fromCharCode(...gif.slice(0, 6));
  assert.equal(magic, "GIF89a");
  assert.equal(gif[gif.length - 1], 0x3b);
  const fullAscii = Array.from(gif, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
  assert.ok(fullAscii.includes("NETSCAPE2.0"));
  assert.ok(gif.length > 800);
});
