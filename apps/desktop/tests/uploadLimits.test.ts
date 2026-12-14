import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeUploadPercent,
  DEFAULT_SHARE_FILE_LIMITS,
  DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES,
  extractFileExtension,
  formatFileSizeLimit,
  isTerminalUploadStage,
  MAX_SHARE_CHUNK_BYTES,
  MAX_SHARE_FILE_SIZE_MB,
  MIN_SHARE_CHUNK_BYTES,
  MIN_SHARE_FILE_SIZE_MB,
  MIN_SHAREFILE_CHUNK_SIZE_BYTES,
  normalizeShareFileLimits,
  removeUploadProgress,
  upsertUploadProgress,
  validateFileAgainstLimits,
  type ShareFileLimitsDto,
  type UploadProgressEntry,
} from "../src/utils/uploadLimits.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

test("DEFAULT_SHARE_FILE_LIMITS matches 100 MiB / 256 KB chunk / 64 KB min / 10 files baseline", () => {
  assert.equal(DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES, 256_000);
  assert.equal(MIN_SHAREFILE_CHUNK_SIZE_BYTES, 64_000);
  assert.equal(MIN_SHARE_CHUNK_BYTES, 64_000);
  assert.equal(DEFAULT_SHARE_FILE_LIMITS.max_size_mb, 100);
  assert.equal(DEFAULT_SHARE_FILE_LIMITS.max_bytes, 100 * MB);
  assert.equal(DEFAULT_SHARE_FILE_LIMITS.chunk_size_bytes, 256_000);
  assert.equal(DEFAULT_SHARE_FILE_LIMITS.max_file, 10);
  assert.deepEqual(DEFAULT_SHARE_FILE_LIMITS.restricted_ext, []);
});

test("normalizeShareFileLimits clamps bounds, photo limit, and normalizes restricted extensions", () => {
  const defFromNull = normalizeShareFileLimits(null);
  assert.deepEqual(defFromNull, DEFAULT_SHARE_FILE_LIMITS);
  assert.notEqual(defFromNull.restricted_ext, DEFAULT_SHARE_FILE_LIMITS.restricted_ext);

  const clampedHigh = normalizeShareFileLimits({
    max_size_mb: 2048,
    max_bytes: 9999 * MB,
    chunk_size_bytes: 64 * MB,
    max_file: 25,
    max_size_photo_mb: 250,
    enable_new_endpoint_upload_photo: true,
    restricted_ext: [".EXE", "  ..Bat ", "exe", "", "   ", ".PS1", "cmd"],
  });
  assert.equal(clampedHigh.max_size_mb, 2048);
  assert.equal(clampedHigh.max_bytes, 2048 * MB);
  assert.equal(clampedHigh.chunk_size_bytes, MAX_SHARE_CHUNK_BYTES);
  assert.equal(clampedHigh.max_file, 25);
  assert.equal(clampedHigh.max_size_photo_mb, 100);
  assert.equal(clampedHigh.enable_new_endpoint_upload_photo, true);
  assert.deepEqual(clampedHigh.restricted_ext, ["exe", "bat", "ps1", "cmd"]);

  const clampedLow = normalizeShareFileLimits({
    max_size_mb: 0,
    chunk_size_bytes: 1024,
    max_file: 0,
    max_size_photo_mb: 15,
  });
  assert.equal(clampedLow.max_size_mb, MIN_SHARE_FILE_SIZE_MB);
  assert.equal(clampedLow.max_bytes, 1 * MB);
  assert.equal(clampedLow.chunk_size_bytes, MIN_SHAREFILE_CHUNK_SIZE_BYTES);
  assert.equal(clampedLow.max_file, 10);
  assert.equal(clampedLow.max_size_photo_mb, 15);

  const fromMaxBytesOnly = normalizeShareFileLimits({
    max_bytes: 300 * MB,
  });
  assert.equal(fromMaxBytesOnly.max_size_mb, 300);
  assert.equal(fromMaxBytesOnly.max_bytes, 300 * MB);

  const nonFinite = normalizeShareFileLimits({
    max_size_mb: Number.NaN,
    chunk_size_bytes: Number.POSITIVE_INFINITY,
    max_file: Number.NaN,
  });
  assert.deepEqual(nonFinite, DEFAULT_SHARE_FILE_LIMITS);
});

test("extractFileExtension handles Windows/POSIX paths, multi-dot names, and dotfiles", () => {
  assert.equal(extractFileExtension("report.PDF"), "pdf");
  assert.equal(extractFileExtension("archive.tar.gz"), "gz");
  assert.equal(extractFileExtension("C:\\Users\\Teza\\Downloads\\setup.EXE"), "exe");
  assert.equal(extractFileExtension("/tmp/scripts/run.Sh"), "sh");
  assert.equal(extractFileExtension(".gitignore"), "");
  assert.equal(extractFileExtension("README"), "");
  assert.equal(extractFileExtension("trailing."), "");
  assert.equal(extractFileExtension("   "), "");
});

test("validateFileAgainstLimits blocks restricted extensions and oversized files", () => {
  const limits: ShareFileLimitsDto = normalizeShareFileLimits({
    max_size_mb: 300,
    restricted_ext: [".exe", "BAT", ".msi"],
  });

  assert.deepEqual(validateFileAgainstLimits("presentation.pptx", 12 * MB, limits), {
    ok: true,
  });
  assert.deepEqual(validateFileAgainstLimits("exact.zip", 300 * MB, limits), {
    ok: true,
  });
  assert.deepEqual(validateFileAgainstLimits(".exe", 1024, limits), {
    ok: true,
  });

  assert.deepEqual(
    validateFileAgainstLimits("C:\\Temp\\Installer.EXE", 5 * MB, limits),
    { ok: false, reason: "restricted_ext", ext: "exe" },
  );

  // Restricted extension takes priority even when file also exceeds max_bytes
  assert.deepEqual(
    validateFileAgainstLimits("huge_tool.msi", 500 * MB, limits),
    { ok: false, reason: "restricted_ext", ext: "msi" },
  );

  // No artificial client-side upper cap: multi-GB files pass local validation.
  assert.deepEqual(
    validateFileAgainstLimits("video.mp4", 300 * MB + 1, limits),
    { ok: true },
  );
  assert.deepEqual(
    validateFileAgainstLimits("backup.tar.gz", 5 * GB, limits),
    { ok: true },
  );

  // Even unnormalized caller limits work safely
  const rawLimits: ShareFileLimitsDto = {
    max_size_mb: 100,
    max_bytes: 100 * MB,
    chunk_size_bytes: MB,
    max_file: 10,
    restricted_ext: [".BAT"],
  };
  assert.deepEqual(validateFileAgainstLimits("script.bat", 100, rawLimits), {
    ok: false,
    reason: "restricted_ext",
    ext: "bat",
  });
});

test("formatFileSizeLimit produces concise MB and GB limit labels", () => {
  assert.equal(formatFileSizeLimit(0), "0 B");
  assert.equal(formatFileSizeLimit(-50), "0 B");
  assert.equal(formatFileSizeLimit(Number.NaN), "0 B");
  assert.equal(formatFileSizeLimit(512), "512 B");
  assert.equal(formatFileSizeLimit(1536), "1.5 KB");
  assert.equal(formatFileSizeLimit(512 * 1024), "512 KB");
  assert.equal(formatFileSizeLimit(100 * MB), "100 MB");
  assert.equal(formatFileSizeLimit(300 * MB), "300 MB");
  assert.equal(formatFileSizeLimit(1.5 * MB), "1.5 MB");
  assert.equal(formatFileSizeLimit(1 * GB), "1 GB");
  assert.equal(formatFileSizeLimit(1.5 * GB), "1.5 GB");
  assert.equal(formatFileSizeLimit(1.25 * GB), "1.25 GB");
});

test("computeUploadPercent clamps 0..100 and caps finalizing at 99", () => {
  assert.equal(
    computeUploadPercent({ bytes_sent: 0, total_bytes: 1000, stage: "uploading" }),
    0,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: -10, total_bytes: 1000, stage: "uploading" }),
    0,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 250, total_bytes: 1000, stage: "uploading" }),
    25,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 1000, total_bytes: 1000, stage: "uploading" }),
    100,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 1500, total_bytes: 1000, stage: "uploading" }),
    100,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 100, total_bytes: 0, stage: "uploading" }),
    0,
  );

  // Finalizing stage distinguishes server assembly from finished (99 instead of 100)
  assert.equal(
    computeUploadPercent({ bytes_sent: 1000, total_bytes: 1000, stage: "finalizing" }),
    99,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 1200, total_bytes: 1000, stage: "finalizing" }),
    99,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 800, total_bytes: 1000, stage: "finalizing" }),
    80,
  );
  assert.equal(
    computeUploadPercent({ bytes_sent: 0, total_bytes: 0, stage: "finalizing" }),
    99,
  );
});

test("upsertUploadProgress and removeUploadProgress maintain active list immutably", () => {
  const first: UploadProgressEntry = {
    upload_id: "u1",
    thread_id: "t1",
    file_name: "big.zip",
    bytes_sent: 10 * MB,
    total_bytes: 500 * MB,
    stage: "uploading",
  };
  const second: UploadProgressEntry = {
    upload_id: "u2",
    thread_id: "t1",
    file_name: "deck.pdf",
    bytes_sent: 5 * MB,
    total_bytes: 20 * MB,
    stage: "uploading",
  };

  let list: UploadProgressEntry[] = [];
  list = upsertUploadProgress(list, first);
  list = upsertUploadProgress(list, second);
  assert.equal(list.length, 2);

  list = upsertUploadProgress(list, {
    ...first,
    bytes_sent: 500 * MB,
    stage: "finalizing",
  });
  assert.equal(list.length, 2);
  assert.equal(list[0].stage, "finalizing");
  assert.equal(computeUploadPercent(list[0]), 99);

  list = removeUploadProgress(list, "u1");
  assert.deepEqual(
    list.map((entry) => entry.upload_id),
    ["u2"],
  );

  // Terminal stages ("done" / "error" / "cancelled") clear finalizing 99% entries across all windows
  assert.equal(isTerminalUploadStage("uploading"), false);
  assert.equal(isTerminalUploadStage("finalizing"), false);
  assert.equal(isTerminalUploadStage("done"), true);
  assert.equal(isTerminalUploadStage("error"), true);
  assert.equal(isTerminalUploadStage("cancelled"), true);

  list = upsertUploadProgress(list, { ...second, bytes_sent: 20 * MB, stage: "finalizing" });
  assert.equal(computeUploadPercent(list[0]), 99);
  list = upsertUploadProgress(list, { ...second, bytes_sent: 0, total_bytes: 0, stage: "done" });
  assert.deepEqual(list, []);
});

test("ReplyThreadPanel & Composer wire dynamic upload limits, baseThreadId upload filtering, and @[540px] strip layout", () => {
  const replySrc = readFileSync(
    join(__dirname, "../src/components/ReplyThreadPanel.tsx"),
    "utf8",
  );
  for (const prop of [
    "shareFileLimits={shareFileLimits}",
    "activeUploads={activeUploads}",
    "onCancelUpload={onCancelUpload}",
    "draftTranslateConfig={draftTranslateConfig}",
    "onOpenTranslateSettings={onOpenTranslateSettings}",
    "onOpenAiSettings={onOpenAiSettings}",
  ]) {
    assert.ok(replySrc.includes(prop), `ReplyThreadPanel must forward ${prop} to Composer`);
  }

  const composerSrc = readFileSync(
    join(__dirname, "../src/components/Composer.tsx"),
    "utf8",
  );
  assert.ok(
    composerSrc.includes('const baseThreadId = threadKey?.split(":thread:")[0] ?? threadKey;'),
    "Composer must normalize :thread: suffix for upload filtering and outgoing translate language",
  );
  assert.ok(
    composerSrc.includes("entry.thread_id === baseThreadId"),
    "Composer activeUploads filter must compare against baseThreadId",
  );
  assert.ok(
    composerSrc.includes("readOutgoingTranslateLang(baseThreadId)"),
    "Composer must read outgoing translate language using baseThreadId",
  );
  assert.ok(
    composerSrc.includes("writeOutgoingTranslateLang(baseThreadIdRef.current, norm)"),
    "Composer must write outgoing translate language using baseThreadId",
  );
  assert.ok(
    composerSrc.includes('<span className="hidden @[540px]:inline">'),
    "Composer upload progress strip must use @[540px]:inline instead of sm:inline",
  );
});
