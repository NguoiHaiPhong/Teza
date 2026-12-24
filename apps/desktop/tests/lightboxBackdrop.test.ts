import test from "node:test";
import assert from "node:assert/strict";
import { createLightboxBackdropGesture } from "../src/utils/lightboxBackdrop.ts";

const stage = new EventTarget();
const photo = new EventTarget();
const press = {
  target: stage,
  currentTarget: stage,
  pointerId: 1,
  clientX: 100,
  clientY: 110,
  button: 0,
  isPrimary: true,
};

test("lightbox backdrop consumes a primary background click only once, after release", () => {
  const gesture = createLightboxBackdropGesture();
  gesture.begin(press, false);
  assert.equal(gesture.consume(), null);
  gesture.begin(press, false);
  gesture.end({ ...press, clientX: 104 });
  assert.equal(gesture.consume()?.hadSelection, false);
  assert.equal(gesture.consume(), null);
});

test("background click remembers OCR selection before the browser clears it", () => {
  const gesture = createLightboxBackdropGesture();
  gesture.begin(press, true);
  gesture.end(press);
  assert.equal(gesture.consume()?.hadSelection, true);
});

test("background click rejects gestures touching a photo, child control or a second pointer", () => {
  const gesture = createLightboxBackdropGesture();
  for (const edge of [{ target: photo }, { button: 2 }, { button: 1 }, { isPrimary: false }]) {
    gesture.begin({ ...press, ...edge }, false);
    gesture.end(press);
    assert.equal(gesture.consume(), null);
    gesture.begin(press, false);
    gesture.end({ ...press, ...edge });
    assert.equal(gesture.consume(), null);
  }
  gesture.begin(press, false);
  gesture.end({ ...press, pointerId: 2 });
  assert.equal(gesture.consume(), null);
});

test("background click rejects drags, return-to-origin drags, interrupted or cancelled gestures", () => {
  const gesture = createLightboxBackdropGesture();
  const dragged = { ...press, clientX: 103, clientY: 113 };
  gesture.begin(press, false);
  gesture.end(dragged);
  assert.equal(gesture.consume(), null);
  gesture.begin(press, false);
  gesture.move(dragged);
  gesture.end(press);
  assert.equal(gesture.consume(), null);
  gesture.begin(press, false);
  gesture.cancel();
  gesture.end(press);
  assert.equal(gesture.consume(), null);
  gesture.begin(press, false);
  gesture.end(press);
  gesture.cancel();
  assert.equal(gesture.consume(), null);
});
