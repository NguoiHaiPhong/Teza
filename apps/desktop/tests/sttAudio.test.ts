import assert from "node:assert/strict";
import test from "node:test";
import {
  computeRmsLevel,
  float32ToPcm16Base64,
  formatSttBytes,
  formatSttDuration,
  resampleFloat32Linear,
} from "../src/utils/sttAudio.ts";

test("resampleFloat32Linear preserves duration and smooths sample values", () => {
  const in48k = new Float32Array(4800); // 100 ms @ 48 kHz
  for (let i = 0; i < in48k.length; i++) {
    in48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
  }
  const out16k = resampleFloat32Linear(in48k, 48000, 16000);
  assert.equal(out16k.length, 1600);
  const rms = computeRmsLevel(out16k);
  assert.ok(rms > 0.5 && rms <= 1.0, `unexpected rms=${rms}`);
});

test("float32ToPcm16Base64 clamps extrema and roundtrips little-endian i16", () => {
  const input = new Float32Array([-1.5, -0.5, 0, 0.5, 1.5, Number.NaN]);
  const b64 = float32ToPcm16Base64(input);
  const buf = Buffer.from(b64, "base64");
  assert.equal(buf.length, input.length * 2);
  assert.equal(buf.readInt16LE(0), -32768);
  assert.equal(buf.readInt16LE(2), -16384);
  assert.equal(buf.readInt16LE(4), 0);
  assert.equal(buf.readInt16LE(6), 16384);
  assert.equal(buf.readInt16LE(8), 32767);
  assert.equal(buf.readInt16LE(10), 0);
});

test("formatSttDuration and formatSttBytes format human-readable strings", () => {
  assert.equal(formatSttDuration(0), "00:00");
  assert.equal(formatSttDuration(65_000), "01:05");
  assert.equal(formatSttDuration(3_661_000), "1:01:01");
  assert.equal(formatSttBytes(0), "0 KB");
  assert.equal(formatSttBytes(36_800_000), "35.1 MB");
});
