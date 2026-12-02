import test from "node:test";
import assert from "node:assert/strict";
import { formatMediaDuration, isVideoFileName } from "../src/utils/videoMeta.ts";

test("isVideoFileName detects common video extensions case-insensitively and rejects non-video files", () => {
  assert.equal(isVideoFileName("clip.mp4"), true);
  assert.equal(isVideoFileName("MOVIE.MOV"), true);
  assert.equal(isVideoFileName("  demo.webm  "), true);
  assert.equal(isVideoFileName("capture.mkv"), true);
  assert.equal(isVideoFileName("iphone.m4v"), true);
  assert.equal(isVideoFileName("legacy.avi"), true);

  assert.equal(isVideoFileName("photo.jpg"), false);
  assert.equal(isVideoFileName("voice.m4a"), false);
  assert.equal(isVideoFileName("report.pdf"), false);
  assert.equal(isVideoFileName("mp4"), false);
  assert.equal(isVideoFileName(""), false);
});

test("formatMediaDuration formats ms cleanly across seconds, minutes, hours, and empty/invalid inputs", () => {
  assert.equal(formatMediaDuration(null), "");
  assert.equal(formatMediaDuration(undefined), "");
  assert.equal(formatMediaDuration(0), "");
  assert.equal(formatMediaDuration(-500), "");
  assert.equal(formatMediaDuration(Number.NaN), "");

  assert.equal(formatMediaDuration(400), "0:01");
  assert.equal(formatMediaDuration(5_000), "0:05");
  assert.equal(formatMediaDuration(65_000), "1:05");
  assert.equal(formatMediaDuration(600_000), "10:00");
  assert.equal(formatMediaDuration(3_661_000), "1:01:01");
});
