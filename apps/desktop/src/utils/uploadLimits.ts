/**
 * Dynamic file upload limits & streaming upload progress helpers (Gói 3).
 * Mirrors `ShareFileLimitsDto` and `UploadProgressPayload` from the Rust backend.
 */

export const MIN_SHARE_FILE_SIZE_MB = 1;
export const MAX_SHARE_FILE_SIZE_MB = 1024;
export const DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES = 256_000;
export const MIN_SHAREFILE_CHUNK_SIZE_BYTES = 64_000;
export const MIN_SHARE_CHUNK_BYTES = MIN_SHAREFILE_CHUNK_SIZE_BYTES;
export const MAX_SHARE_CHUNK_BYTES = 8 * 1024 * 1024;
export const MIN_SHARE_PHOTO_SIZE_MB = 1;
export const MAX_SHARE_PHOTO_SIZE_MB = 100;

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_GB = 1024 * 1024 * 1024;

export const DEFAULT_TIME_UNDOMSG_SECS = 86_400;

export interface ShareFileLimitsDto {
  max_size_mb: number;
  max_bytes: number;
  chunk_size_bytes: number;
  max_file: number;
  restricted_ext: string[];
  max_size_photo_mb?: number;
  enable_new_endpoint_upload_photo?: boolean;
  time_undomsg_secs?: number;
}

export const DEFAULT_SHARE_FILE_LIMITS: ShareFileLimitsDto = {
  max_size_mb: 100,
  max_bytes: 100 * BYTES_PER_MB,
  chunk_size_bytes: DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES,
  max_file: 10,
  restricted_ext: [],
};

export type UploadProgressStage = "uploading" | "finalizing";

export interface UploadProgressEntry {
  upload_id: string;
  thread_id: string;
  file_name: string;
  bytes_sent: number;
  total_bytes: number;
  stage: UploadProgressStage;
}

export type FileLimitValidationResult =
  | { ok: true }
  | { ok: false; reason: "restricted_ext"; ext: string }
  | { ok: false; reason: "too_large"; maxBytes: number; maxMb: number };

function normalizeExtensionList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().replace(/^\.+/, "").toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/**
 * Extract the normalized lowercase extension (without leading dot) from a filename or path.
 * Dotfiles like `.gitignore` or names without an extension return `""`.
 */
export function extractFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) {
    return "";
  }
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx >= base.length - 1) {
    return "";
  }
  return base.slice(dotIdx + 1).toLowerCase();
}

/**
 * Normalize raw/partial server `ShareFileLimitsDto` into safe clamped limits.
 * - Clamps `max_size_mb` to `1..1024` (hard 1 GiB ceiling) and keeps `max_bytes` synchronized.
 * - Clamps `chunk_size_bytes` to `64_000..8 MiB` (default `256_000`, matching Zalo PC & Rust).
 * - Preserves optional `max_size_photo_mb` (`1..100`) and `enable_new_endpoint_upload_photo` when provided.
 * - Normalizes `restricted_ext` to lowercase deduplicated extensions without leading dots.
 */
export function normalizeShareFileLimits(
  raw?: Partial<ShareFileLimitsDto> | null,
): ShareFileLimitsDto {
  if (!raw) {
    return {
      ...DEFAULT_SHARE_FILE_LIMITS,
      restricted_ext: [],
    };
  }

  let maxSizeMb = DEFAULT_SHARE_FILE_LIMITS.max_size_mb;
  if (typeof raw.max_size_mb === "number" && Number.isFinite(raw.max_size_mb)) {
    maxSizeMb = Math.max(MIN_SHARE_FILE_SIZE_MB, Math.floor(raw.max_size_mb));
  } else if (
    typeof raw.max_bytes === "number" &&
    Number.isFinite(raw.max_bytes) &&
    raw.max_bytes > 0
  ) {
    maxSizeMb = Math.max(MIN_SHARE_FILE_SIZE_MB, Math.floor(raw.max_bytes / BYTES_PER_MB));
  }

  let chunkSizeBytes = DEFAULT_SHARE_FILE_LIMITS.chunk_size_bytes;
  if (
    typeof raw.chunk_size_bytes === "number" &&
    Number.isFinite(raw.chunk_size_bytes) &&
    raw.chunk_size_bytes > 0
  ) {
    chunkSizeBytes = Math.min(
      MAX_SHARE_CHUNK_BYTES,
      Math.max(MIN_SHARE_CHUNK_BYTES, Math.floor(raw.chunk_size_bytes)),
    );
  }

  let maxFile = DEFAULT_SHARE_FILE_LIMITS.max_file;
  if (
    typeof raw.max_file === "number" &&
    Number.isFinite(raw.max_file) &&
    raw.max_file > 0
  ) {
    maxFile = Math.max(1, Math.floor(raw.max_file));
  }

  const normalized: ShareFileLimitsDto = {
    max_size_mb: maxSizeMb,
    max_bytes: maxSizeMb * BYTES_PER_MB,
    chunk_size_bytes: chunkSizeBytes,
    max_file: maxFile,
    restricted_ext: normalizeExtensionList(raw.restricted_ext),
  };

  if (
    typeof raw.max_size_photo_mb === "number" &&
    Number.isFinite(raw.max_size_photo_mb) &&
    raw.max_size_photo_mb > 0
  ) {
    normalized.max_size_photo_mb = Math.min(
      MAX_SHARE_PHOTO_SIZE_MB,
      Math.max(MIN_SHARE_PHOTO_SIZE_MB, Math.floor(raw.max_size_photo_mb)),
    );
  }

  if (typeof raw.enable_new_endpoint_upload_photo === "boolean") {
    normalized.enable_new_endpoint_upload_photo = raw.enable_new_endpoint_upload_photo;
  }

  if (
    typeof raw.time_undomsg_secs === "number" &&
    Number.isFinite(raw.time_undomsg_secs) &&
    raw.time_undomsg_secs > 0
  ) {
    normalized.time_undomsg_secs = Math.floor(raw.time_undomsg_secs);
  }

  return normalized;
}

/**
 * Validate a candidate upload file against dynamic share-file limits.
 * Checks blocked extensions only — no artificial client-side file size cap.
 */
export function validateFileAgainstLimits(
  fileName: string,
  _sizeBytes: number,
  limits: ShareFileLimitsDto,
): FileLimitValidationResult {
  const normalized = normalizeShareFileLimits(limits);
  const ext = extractFileExtension(fileName);
  if (ext && normalized.restricted_ext.includes(ext)) {
    return { ok: false, reason: "restricted_ext", ext };
  }
  return { ok: true };
}

function formatTrimmedDecimal(value: number, maxDecimals: number): string {
  return value
    .toFixed(maxDecimals)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?[1-9])0+$/, "$1");
}

/**
 * Format a byte size limit into a concise human-readable string (e.g. `"100 MB"`, `"1 GB"`).
 */
export function formatFileSizeLimit(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < BYTES_PER_KB) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < BYTES_PER_MB) {
    return `${formatTrimmedDecimal(bytes / BYTES_PER_KB, 1)} KB`;
  }
  if (bytes < BYTES_PER_GB) {
    return `${formatTrimmedDecimal(bytes / BYTES_PER_MB, 1)} MB`;
  }
  return `${formatTrimmedDecimal(bytes / BYTES_PER_GB, 2)} GB`;
}

/**
 * Compute upload progress percentage clamped to `0..100`.
 * Caps at `99` during `"finalizing"` so the UI distinguishes server assembly from completion.
 */
export function computeUploadPercent(
  entry: Pick<UploadProgressEntry, "bytes_sent" | "total_bytes" | "stage">,
): number {
  const isFinalizing = entry.stage === "finalizing";
  if (!Number.isFinite(entry.total_bytes) || entry.total_bytes <= 0) {
    return isFinalizing ? 99 : 0;
  }
  const safeSent = Number.isFinite(entry.bytes_sent)
    ? Math.max(0, entry.bytes_sent)
    : 0;
  const rawPct = Math.round((safeSent / entry.total_bytes) * 100);
  const clamped = Math.max(0, Math.min(100, rawPct));
  if (isFinalizing) {
    return Math.min(99, clamped);
  }
  return clamped;
}

/**
 * Returns `true` when an upload progress event signals that the upload has finished
 * (completed, failed, or cancelled) and should be cleared across all open windows.
 */
export function isTerminalUploadStage(stage: string | null | undefined): boolean {
  return stage === "done" || stage === "error" || stage === "cancelled";
}

/**
 * Immutably upsert an active upload entry into the progress list by `upload_id`.
 * Terminal stages (`"done"`, `"error"`, `"cancelled"`) automatically remove the entry.
 */
export function upsertUploadProgress(
  list: readonly UploadProgressEntry[],
  entry: UploadProgressEntry,
): UploadProgressEntry[] {
  if (isTerminalUploadStage(entry.stage)) {
    return removeUploadProgress(list, entry.upload_id);
  }
  const idx = list.findIndex((item) => item.upload_id === entry.upload_id);
  if (idx === -1) {
    return [...list, entry];
  }
  return list.map((item, i) => (i === idx ? entry : item));
}

/**
 * Immutably remove a finished or cancelled upload entry from the progress list.
 */
export function removeUploadProgress(
  list: readonly UploadProgressEntry[],
  uploadId: string,
): UploadProgressEntry[] {
  return list.filter((item) => item.upload_id !== uploadId);
}
