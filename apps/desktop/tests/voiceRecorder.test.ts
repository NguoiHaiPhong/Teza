import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendWaveformBar,
  blobToBase64,
  classifyMicError,
  DEFAULT_WAVEFORM_BARS,
  formatVoiceDuration,
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_MS,
  MIN_VOICE_DURATION_MS,
  pickSupportedVoiceMime,
  sampleWaveformLevel,
  uint8ArrayToBase64,
  VOICE_MIME_CANDIDATES,
} from "../src/utils/voiceRecorder.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("voice recorder constants match protocol ceilings and MIME priority", () => {
  assert.equal(MAX_VOICE_DURATION_MS, 5 * 60 * 1000);
  assert.equal(MIN_VOICE_DURATION_MS, 400);
  assert.equal(MAX_VOICE_BYTES, 25 * 1024 * 1024);
  assert.equal(DEFAULT_WAVEFORM_BARS, 36);
  assert.deepEqual([...VOICE_MIME_CANDIDATES], [
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4",
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
  ]);
});

test("pickSupportedVoiceMime selects first supported MIME in priority order", () => {
  assert.equal(
    pickSupportedVoiceMime((m) => m === "audio/mp4;codecs=mp4a.40.2" || m === "audio/webm"),
    "audio/mp4;codecs=mp4a.40.2",
  );
  assert.equal(
    pickSupportedVoiceMime((m) => m === "audio/webm;codecs=opus" || m === "audio/ogg;codecs=opus"),
    "audio/webm;codecs=opus",
  );
  assert.equal(
    pickSupportedVoiceMime((m) => m === "audio/ogg;codecs=opus"),
    "audio/ogg;codecs=opus",
  );
  assert.equal(pickSupportedVoiceMime(() => false), "");

  // Gracefully skips candidates whose probe throws
  assert.equal(
    pickSupportedVoiceMime((m) => {
      if (m.startsWith("audio/mp4")) {
        throw new TypeError("invalid codec");
      }
      return m === "audio/webm";
    }),
    "audio/webm",
  );

  // In Node without global MediaRecorder, returns empty string cleanly
  assert.equal(pickSupportedVoiceMime(), "");
});

test("formatVoiceDuration formats milliseconds from 00:00 up to 05:00 cleanly", () => {
  assert.equal(formatVoiceDuration(0), "00:00");
  assert.equal(formatVoiceDuration(-500), "00:00");
  assert.equal(formatVoiceDuration(Number.NaN), "00:00");
  assert.equal(formatVoiceDuration(Number.POSITIVE_INFINITY), "00:00");
  assert.equal(formatVoiceDuration(400), "00:00");
  assert.equal(formatVoiceDuration(999), "00:00");
  assert.equal(formatVoiceDuration(1000), "00:01");
  assert.equal(formatVoiceDuration(59_999), "00:59");
  assert.equal(formatVoiceDuration(60_000), "01:00");
  assert.equal(formatVoiceDuration(125_400), "02:05");
  assert.equal(formatVoiceDuration(MAX_VOICE_DURATION_MS), "05:00");
});

test("sampleWaveformLevel computes normalized monotonic 0..1 level", () => {
  assert.equal(sampleWaveformLevel(new Uint8Array(0)), 0);

  const silence = new Uint8Array(64).fill(128);
  assert.equal(sampleWaveformLevel(silence), 0);

  const quiet = new Uint8Array([120, 136, 120, 136]);
  const medium = new Uint8Array([96, 160, 96, 160]);
  const loud = new Uint8Array([64, 192, 64, 192]);
  const maxSwing = new Uint8Array([0, 255, 0, 255]);
  const allZero = new Uint8Array([0, 0, 0, 0]);

  const lQuiet = sampleWaveformLevel(quiet);
  const lMedium = sampleWaveformLevel(medium);
  const lLoud = sampleWaveformLevel(loud);
  const lMax = sampleWaveformLevel(maxSwing);
  const lZero = sampleWaveformLevel(allZero);

  assert.ok(lQuiet > 0 && lQuiet < lMedium);
  assert.ok(lMedium < lLoud);
  assert.ok(lLoud < lMax && lMax <= 1);
  assert.equal(lZero, 1);
});

test("appendWaveformBar enforces sliding window and clamps values immutably", () => {
  const original = [0.1, 0.2, 0.3];
  const next = appendWaveformBar(original, 1.5, 3);
  assert.deepEqual(original, [0.1, 0.2, 0.3]);
  assert.deepEqual(next, [0.2, 0.3, 1]);

  assert.deepEqual(appendWaveformBar([0.5], -0.4, 4), [0.5, 0]);
  assert.deepEqual(appendWaveformBar([0.5], Number.NaN, 4), [0.5, 0]);
  assert.deepEqual(appendWaveformBar([0.5], 0.8, 0), []);

  // Default maxBars = 36
  let bars: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    bars = appendWaveformBar(bars, i / 50);
  }
  assert.equal(bars.length, 36);
  assert.ok(Math.abs(bars[0] - 14 / 50) < 1e-9);
  assert.ok(Math.abs(bars[35] - 49 / 50) < 1e-9);
});

test("classifyMicError maps DOMException names and fallback messages accurately", () => {
  const named = (name: string, message = "") => {
    const err = new Error(message);
    err.name = name;
    return err;
  };

  assert.equal(classifyMicError(named("NotAllowedError")), "denied");
  assert.equal(classifyMicError(named("PermissionDeniedError")), "denied");
  assert.equal(classifyMicError(named("SecurityError")), "denied");
  assert.equal(classifyMicError({ name: "NotAllowedError" }), "denied");
  assert.equal(classifyMicError(new Error("Permission denied by user")), "denied");

  assert.equal(classifyMicError(named("NotFoundError")), "not_found");
  assert.equal(classifyMicError(named("DevicesNotFoundError")), "not_found");
  assert.equal(classifyMicError(named("OverconstrainedError")), "not_found");
  assert.equal(classifyMicError("Requested device not found"), "not_found");

  assert.equal(classifyMicError(named("NotReadableError")), "busy");
  assert.equal(classifyMicError(named("TrackStartError")), "busy");
  assert.equal(classifyMicError(new Error("Could not start audio source")), "busy");

  assert.equal(classifyMicError(named("NotSupportedError")), "unsupported");
  assert.equal(classifyMicError(new Error("MediaRecorder is not supported")), "unsupported");
  assert.equal(classifyMicError("getUserMedia unsupported"), "unsupported");

  assert.equal(classifyMicError(new Error("Unexpected stream failure")), "error");
  assert.equal(classifyMicError(null), "error");
  assert.equal(classifyMicError(undefined), "error");
});

test("uint8ArrayToBase64 roundtrips boundary lengths and multi-KB payloads safely", () => {
  assert.equal(uint8ArrayToBase64(new Uint8Array(0)), "");

  // Test edge sizes around the 6144-byte chunk boundary and mod-3 padding cases
  const edgeSizes = [1, 2, 3, 4, 5, 6143, 6144, 6145, 6146, 6147, 12288, 12289];
  for (const size of edgeSizes) {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) {
      bytes[i] = (i * 37 + 13) & 0xff;
    }
    const actual = uint8ArrayToBase64(bytes);
    const expected = Buffer.from(bytes).toString("base64");
    assert.equal(actual, expected, `mismatch for length ${size}`);
  }

  // Multi-KB audio-sized payload (320 KiB + 7 bytes) — must not overflow call stack
  const largeLen = 320 * 1024 + 7;
  const large = new Uint8Array(largeLen);
  for (let i = 0; i < largeLen; i += 1) {
    large[i] = (i * 131 + (i >> 8)) & 0xff;
  }
  const encoded = uint8ArrayToBase64(large);
  const decoded = new Uint8Array(Buffer.from(encoded, "base64"));
  assert.equal(decoded.byteLength, large.byteLength);
  assert.deepEqual(decoded, large);
});

test("blobToBase64 encodes Blob contents identically to uint8ArrayToBase64", async () => {
  const bytes = new Uint8Array(18_500);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = (i * 73 + 5) & 0xff;
  }
  const blob = new Blob([bytes], { type: "audio/mp4" });
  const b64 = await blobToBase64(blob);
  assert.equal(b64, Buffer.from(bytes).toString("base64"));
});

test("VoiceRecorderBar preserves recording on send retry, extracts Tauri string errors, guards Escape, and uses container queries", () => {
  const src = readFileSync(
    join(__dirname, "../src/components/VoiceRecorderBar.tsx"),
    "utf8",
  );

  // P1 #1: Tauri plain-string rejection extraction + sendFailed retry calls handleSend()
  assert.ok(
    src.includes('typeof err === "string" && err.trim()'),
    "VoiceRecorderBar must extract plain string Tauri errors",
  );
  assert.ok(
    src.includes("if (sendFailed && !isTooShort) {\n                  handleSend();"),
    "VoiceRecorderBar preview Retry must call handleSend() after send failure instead of wiping recording",
  );

  // P1 #3: Escape must not hijack open dialogs/modals in capture phase
  assert.equal(
    src.includes('window.addEventListener("keydown", onKeyDown, true)'),
    false,
    "VoiceRecorderBar Escape listener must not use capture phase",
  );
  assert.ok(
    src.includes('[role="dialog"], [aria-modal="true"], [data-teza-floating-popup]'),
    "VoiceRecorderBar Escape listener must ignore keypresses while modals/popups are open",
  );

  // P1 #7: Container-query responsive classes instead of viewport sm:
  assert.equal(src.includes("sm:flex"), false, "VoiceRecorderBar should use @[540px]:flex");
  assert.equal(src.includes("sm:inline"), false, "VoiceRecorderBar should use @[540px]:inline");
  assert.ok(src.includes("@[540px]:flex"));
  assert.ok(src.includes("@[540px]:inline"));

  // P2 polish: AudioContext resume, tooLargeError hint decoupling, notice title tooltip
  assert.ok(src.includes('ctx.state === "suspended"'));
  assert.ok(src.includes("customErrorText === l.tooLargeError"));
  assert.ok(src.includes("title={notice ?? undefined}"));
});
