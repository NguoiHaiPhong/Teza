import type {
  GifItem,
  MessageDto,
  OutgoingMention,
  PendingAttachment,
  PhotoAlbumBundle,
  TextStyleSpanDto,
} from "../types.ts";
import { compareMessages } from "./threadState.ts";
import { applyTezaClientIdWatermark, loadTezaPresenceShareEnabled } from "./tezaPresence.ts";

export const MAX_STAGED_ATTACHMENTS = 20;
export const ATTACHMENT_AUTO_RETRY_MAX = 2;
export const ATTACHMENT_AUTO_RETRY_DELAYS_MS = [2_000, 5_000] as const;

const NON_RETRYABLE_ATTACHMENT_ERROR_PATTERNS = [
  "chưa đăng nhập",
  "phiên đăng nhập đã hết hạn",
  "quét lại mã qr",
  "session expired",
  "đã hủy tải tệp lên",
  "upload canceled",
  "upload cancelled",
  "user canceled",
  "user cancelled",
  "không hỗ trợ gửi trực tiếp",
  "không được hỗ trợ gửi trực tiếp",
  "restricted ext",
  "định dạng .",
  "tệp đính kèm rỗng",
  "dữ liệu tệp đính kèm trống",
  "empty file",
  "0 byte",
  "tệp quá lớn",
  "file too large",
  "vượt quá giới hạn",
  "size limit exceeded",
  "file size limit",
  "tin nhắn thoại quá lớn",
  "dữ liệu tin nhắn thoại trống",
  "đường dẫn tệp trống",
  "đường dẫn không phải tệp",
  "không nằm trong danh sách tệp",
  "base64 không hợp lệ",
  "invalid mime",
  "invalid param",
  "tham số không hợp lệ",
  "unsupported format",
  "unsupported media type",
  "định dạng không hỗ trợ",
  "không hỗ trợ định dạng",
  "payload too large",
  "http 400",
  "http 401",
  "http 403",
  "http 404",
  "http 405",
  "http 413",
  "http 414",
  "http 415",
  "http 422",
  "status 400",
  "status 401",
  "status 403",
  "status 404",
  "status 405",
  "status 413",
  "status 414",
  "status 415",
  "status 422",
  "từ chối upload tới host",
  "từ chối gửi cookie",
  "url không hợp lệ",
  "thiếu mã hội thoại",
  "407",
  "proxy authentication",
  "proxy authorization",
  "not allowed by ruleset",
  "connection not allowed",
  "enoent",
  "no such file",
  "permission denied",
];

export function isRetryableAttachmentSendError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.trim().toLowerCase();
  if (!lower) return true;
  if (isDuplicateClientIdError(err)) return true;
  return !NON_RETRYABLE_ATTACHMENT_ERROR_PATTERNS.some((needle) => lower.includes(needle));
}

export const isRetryableAttachmentError = isRetryableAttachmentSendError;

/**
 * Detect Rust `DuplicateNeedsNewClientId` errors (Zalo `error_code == 1` collision where
 * no reusable URL/photoId/fileId could be recovered), signaling the caller to regenerate
 * `clientId` before retrying.
 */
export function isDuplicateClientIdError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes("cần tạo clientid mới") ||
    lower.includes("duplicateneedsnewclientid") ||
    lower.includes("duplicate_client_id")
  );
}

/**
 * Determine whether retrying a failed attachment upload should mint a fresh `clientId`:
 * - Always on duplicate-clientId collisions or mid-upload file size shifts.
 * - Always on upload-stage protocol `112`/`201`/`220`/`272` (`[upload ...]`), since `asyncfile/msg`
 *   / `photo_original/send` never ran and rotating `clientId` avoids poisoned partial upload state
 *   while cleanly pairing with stepped-down Wi-Fi chunk sizes.
 * - On explicit manual retry (`manual: true`) for protocol `112`/`201`/`220`/`272` failures so a
 *   poisoned server-side `clientId` never traps the user when clicking "Thử lại".
 */
export function shouldRegenerateAttachmentClientIdOnRetry(
  err: unknown,
  opts?: { manual?: boolean },
): boolean {
  if (isDuplicateClientIdError(err)) return true;
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.trim().toLowerCase();
  if (!lower) return false;
  if (lower.includes("kích thước tệp thay đổi")) return true;
  const hasTransientProtoCode = /\b(?:112|201|220|272)\b/.test(lower);
  if (lower.includes("[upload ") && hasTransientProtoCode) {
    return true;
  }
  if (
    opts?.manual &&
    /(?:lỗi giao thức\s*\((?:112|201|220|272)\)|protocol\s*\(?(?:112|201|220|272)\)?)/.test(lower)
  ) {
    return true;
  }
  return false;
}

export interface AttachmentAutoRetryOptions {
  maxRetries?: number;
  delaysMs?: readonly number[];
  isRetryable?: (err: unknown) => boolean;
  shouldContinue?: () => boolean;
  onBeforeRetry?: (retryNumber: number, maxRetries: number, err: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });

export async function runAttachmentSendWithAutoRetry<T>(
  sendAttempt: (attempt: number) => Promise<T>,
  opts?: AttachmentAutoRetryOptions,
): Promise<T> {
  const maxRetries = Math.max(0, opts?.maxRetries ?? ATTACHMENT_AUTO_RETRY_MAX);
  const delaysMs = opts?.delaysMs ?? ATTACHMENT_AUTO_RETRY_DELAYS_MS;
  const isRetryable = opts?.isRetryable ?? isRetryableAttachmentSendError;
  const shouldContinue = opts?.shouldContinue;
  const sleep = opts?.sleep ?? defaultSleep;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0 && shouldContinue && !shouldContinue()) {
      throw lastErr;
    }
    try {
      return await sendAttempt(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries || !isRetryable(err)) {
        throw err;
      }
      if (shouldContinue && !shouldContinue()) {
        throw err;
      }
      const retryNumber = attempt + 1;
      opts?.onBeforeRetry?.(retryNumber, maxRetries, err);
      const delayMs = delaysMs[Math.min(attempt, Math.max(0, delaysMs.length - 1))] ?? 550;
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }
  throw lastErr;
}

export interface OutboxAttachmentPayload {
  att: PendingAttachment;
  caption: string;
  ownedPreviewUrl: string | null;
  rootMsgId?: string;
  normalizedBytes?: Uint8Array;
  normalizedFileName?: string;
  album?: PhotoAlbumBundle | null;
}

export interface OutboxGifPayload {
  item: GifItem;
  rootMsgId?: string;
}

export interface OutboxEntry {
  msg: MessageDto;
  clientId?: number;
  quoteTarget?: MessageDto | null;
  mentions?: OutgoingMention[];
  urgency?: number;
  textStyles?: TextStyleSpanDto[];
  attachment?: OutboxAttachmentPayload;
  gif?: OutboxGifPayload;
}

export type OutboxItem = OutboxEntry;

export type OutboxByThread = Record<string, OutboxEntry[]>;

let lastStableClientId = 0;

/**
 * Generates a monotonically increasing 13-digit ms timestamp `clientId`
 * safe to reuse across automatic and manual retries of a single logical send.
 */
export function generateStableClientId(
  nowMs: number = Date.now(),
  opts?: { watermark?: boolean },
): number {
  const base =
    Number.isFinite(nowMs) && nowMs >= 1_000_000_000_000
      ? Math.floor(nowMs)
      : Math.max(1_000_000_000_000, Date.now());
  const watermark = opts?.watermark ?? loadTezaPresenceShareEnabled();
  const minNext = base > lastStableClientId ? base : lastStableClientId + 1;
  const next = applyTezaClientIdWatermark(minNext, watermark);
  lastStableClientId = next;
  return next;
}

export interface ThreadOutboxSummary {
  failedCount: number;
  sendingCount: number;
  latestFailed: MessageDto | null;
  latestSending: MessageDto | null;
}

export interface StageAttachmentsResult {
  next: PendingAttachment[];
  addedCount: number;
  duplicateCount: number;
  overflowCount: number;
  rejectedUrls: string[];
}

export interface AttachmentSendItem {
  att: PendingAttachment;
  caption: string;
}

export function isOutboxTempId(msgId: string): boolean {
  return msgId.startsWith("opt-");
}

export function isRevocableBlobUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && url.startsWith("blob:");
}

export function normalizeAttachmentPathKey(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")) {
    return trimmed.replace(/\\/g, "/").toLowerCase();
  }
  return trimmed;
}

export function upsertOutboxEntry(
  outbox: OutboxByThread,
  entry: OutboxEntry,
): OutboxByThread {
  const threadId = entry.msg.thread_id;
  if (!threadId) return outbox;
  const existing = outbox[threadId] ?? [];
  const idx = existing.findIndex((item) => item.msg.msg_id === entry.msg.msg_id);
  const nextList =
    idx >= 0
      ? existing.map((item, i) => (i === idx ? entry : item))
      : [...existing, entry];
  nextList.sort((a, b) => a.msg.ts - b.msg.ts);
  return {
    ...outbox,
    [threadId]: nextList,
  };
}

export function findOutboxEntry(
  outbox: OutboxByThread,
  tempId: string,
  threadId?: string,
): OutboxEntry | null {
  if (threadId) {
    const list = outbox[threadId];
    return list?.find((item) => item.msg.msg_id === tempId) ?? null;
  }
  for (const list of Object.values(outbox)) {
    const hit = list.find((item) => item.msg.msg_id === tempId);
    if (hit) return hit;
  }
  return null;
}

export function updateOutboxRetryState(
  outbox: OutboxByThread,
  threadId: string,
  tempId: string,
  retryAttempt: number,
  retryMax: number,
): { next: OutboxByThread; updated: OutboxEntry | null } {
  const list = outbox[threadId];
  if (!list || list.length === 0) {
    return { next: outbox, updated: null };
  }
  const idx = list.findIndex((item) => item.msg.msg_id === tempId);
  if (idx < 0) {
    return { next: outbox, updated: null };
  }
  const prevEntry = list[idx];
  const updated: OutboxEntry = {
    ...prevEntry,
    msg: {
      ...prevEntry.msg,
      send_status: "sending",
      send_error: undefined,
      send_retry_attempt: retryAttempt,
      send_retry_max: retryMax,
    },
  };
  const nextList = list.map((item, i) => (i === idx ? updated : item));
  return {
    next: {
      ...outbox,
      [threadId]: nextList,
    },
    updated,
  };
}

export function markOutboxFailed(
  outbox: OutboxByThread,
  threadId: string,
  tempId: string,
  errorMsg: string,
): { next: OutboxByThread; updated: OutboxEntry | null } {
  const list = outbox[threadId];
  if (!list || list.length === 0) {
    return { next: outbox, updated: null };
  }
  const idx = list.findIndex((item) => item.msg.msg_id === tempId);
  if (idx < 0) {
    return { next: outbox, updated: null };
  }
  const prevEntry = list[idx];
  const updated: OutboxEntry = {
    ...prevEntry,
    msg: {
      ...prevEntry.msg,
      send_status: "failed",
      send_error: errorMsg,
      send_retry_attempt: undefined,
      send_retry_max: undefined,
    },
  };
  const nextList = list.map((item, i) => (i === idx ? updated : item));
  return {
    next: {
      ...outbox,
      [threadId]: nextList,
    },
    updated,
  };
}

export function removeOutboxEntry(
  outbox: OutboxByThread,
  tempId: string,
  threadId?: string,
): { next: OutboxByThread; removed: OutboxEntry | null } {
  const candidateThreads = threadId ? [threadId] : Object.keys(outbox);
  for (const tid of candidateThreads) {
    const list = outbox[tid];
    if (!list || list.length === 0) continue;
    const idx = list.findIndex((item) => item.msg.msg_id === tempId);
    if (idx < 0) continue;
    const removed = list[idx];
    const remaining = [...list.slice(0, idx), ...list.slice(idx + 1)];
    const next: OutboxByThread = { ...outbox };
    if (remaining.length === 0) {
      delete next[tid];
    } else {
      next[tid] = remaining;
    }
    return { next, removed };
  }
  return { next: outbox, removed: null };
}

export function removeOutboxEntriesForThread(
  outbox: OutboxByThread,
  threadId: string,
): { next: OutboxByThread; removed: OutboxEntry[] } {
  const existing = outbox[threadId];
  if (!existing || existing.length === 0) {
    return { next: outbox, removed: [] };
  }
  const next: OutboxByThread = { ...outbox };
  delete next[threadId];
  return { next, removed: existing };
}

export function collectAllOutboxEntries(outbox: OutboxByThread): OutboxEntry[] {
  const all: OutboxEntry[] = [];
  for (const list of Object.values(outbox)) {
    for (const entry of list) {
      all.push(entry);
    }
  }
  return all;
}

export function getOutboxMessages(
  outbox: OutboxByThread,
  threadId: string,
): MessageDto[] {
  const list = outbox[threadId];
  if (!list || list.length === 0) return [];
  return list.map((entry) => entry.msg);
}

type OutboxMediaClass = "photo" | "gif" | "video" | "file";

function classifyOutboxMediaClass(
  msg: Pick<MessageDto, "msg_type" | "attachment_name">,
  entry?: Pick<OutboxEntry, "attachment" | "gif">,
): OutboxMediaClass | null {
  const mt = (msg.msg_type || "").trim().toLowerCase();
  const attName = (msg.attachment_name || "").trim().toLowerCase();

  if (entry?.gif || mt.includes("gif") || mt === "49" || mt === "7" || /\.gif$/i.test(attName)) {
    return "gif";
  }
  if (
    mt.includes("video") ||
    mt === "18" ||
    mt === "44" ||
    /\.(?:mp4|mov|mkv|webm|avi|m4v)$/i.test(attName)
  ) {
    return "video";
  }
  if (mt.includes("photo") || mt === "2" || mt === "32" || entry?.attachment?.att.isImage) {
    return "photo";
  }
  if (mt.includes("file") || mt === "19" || mt === "46" || Boolean(entry?.attachment)) {
    return "file";
  }
  return null;
}

function areMediaClassesCompatible(
  entryClass: OutboxMediaClass,
  incomingClass: OutboxMediaClass,
  entryAttName: string,
): boolean {
  if (entryClass === incomingClass) return true;
  // Local file picker sends videos as `chat.file`; Zalo server may echo them as `chat.video`.
  if (entryClass === "file" && incomingClass === "video") return true;
  // Animated GIFs sent through attachment picker may echo as `chat.gif` or `chat.photo`.
  if (
    (entryClass === "gif" && incomingClass === "photo") ||
    (entryClass === "photo" && incomingClass === "gif" && /\.gif$/i.test(entryAttName))
  ) {
    return true;
  }
  return false;
}

function isPlaceholderMediaText(text: string): boolean {
  const clean = text.trim();
  return !clean || clean === "[Hình ảnh]" || clean === "[Ảnh GIF]" || clean === "[Video]";
}

/**
 * Reconcile an incoming outgoing WS echo (`core://message-new`) against a thread's
 * outbox entries so an already-delivered photo/GIF/file never leaves behind a duplicate
 * or phantom `"failed"` bubble when its HTTP send promise resolves/rejects late.
 *
 * Matching priority:
 * 1. Exact `cli_msg_id` match against `entry.clientId` (or `entry.msg.cli_msg_id`).
 * 2. Fallback for `"sending"` (window `[-15s, +90s]`) or recent `"failed"` (window `[-15s, +60s]`)
 *    media/photo/gif/file/video entries in the same thread matching media class and timestamp
 *    adjusted by `clockOffsetMs` (`serverTs - localTs`).
 */
export function reconcileOutboxWithIncomingMessage(
  entries: OutboxItem[],
  incoming: MessageDto,
  clockOffsetMs = 0,
): { entries: OutboxItem[]; matchedEntry: OutboxItem | null } {
  if (!entries || entries.length === 0) {
    return { entries, matchedEntry: null };
  }
  if (!incoming.is_outgoing || isOutboxTempId(incoming.msg_id)) {
    return { entries, matchedEntry: null };
  }

  // 1. Exact clientId / cli_msg_id match (highest priority, covers sending & failed)
  const incomingCliId = incoming.cli_msg_id?.trim() ?? "";
  if (incomingCliId) {
    const exactIdx = entries.findIndex((entry) => {
      if (entry.msg.thread_id !== incoming.thread_id) return false;
      if (entry.clientId !== undefined && String(entry.clientId) === incomingCliId) {
        return true;
      }
      const entryCliId = entry.msg.cli_msg_id?.trim() ?? "";
      return Boolean(entryCliId && entryCliId === incomingCliId);
    });
    if (exactIdx >= 0) {
      const matchedEntry = entries[exactIdx];
      return {
        entries: [...entries.slice(0, exactIdx), ...entries.slice(exactIdx + 1)],
        matchedEntry,
      };
    }
  }

  // 2. Media class + clock-adjusted timestamp window fallback
  const incomingClass = classifyOutboxMediaClass(incoming);
  if (!incomingClass) {
    return { entries, matchedEntry: null };
  }

  const safeOffset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const incomingAttName = (incoming.attachment_name || "").trim().toLowerCase();
  const incomingText = incoming.text.trim();

  let bestIdx = -1;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.msg.thread_id !== incoming.thread_id) continue;
    const status = entry.msg.send_status;
    if (status !== "sending" && status !== "failed") continue;

    // Never fuzzy-match two messages carrying distinct non-empty client IDs (prevents a
    // back-to-back photo B echo from falsely reconciling still-uploading photo A).
    const entryCliId =
      entry.clientId !== undefined
        ? String(entry.clientId)
        : (entry.msg.cli_msg_id?.trim() ?? "");
    if (incomingCliId && entryCliId && incomingCliId !== entryCliId) {
      continue;
    }

    const entryClass = classifyOutboxMediaClass(entry.msg, entry);
    if (!entryClass) continue;
    const entryAttName = (entry.msg.attachment_name || "").trim().toLowerCase();
    if (!areMediaClassesCompatible(entryClass, incomingClass, entryAttName)) continue;

    const expectedServerTs = entry.msg.ts + safeOffset;
    const deltaMs = incoming.ts - expectedServerTs;
    const maxForwardMs = status === "failed" ? 60_000 : 90_000;
    if (deltaMs < -15_000 || deltaMs > maxForwardMs) continue;

    let score = status === "sending" ? 1000 : 500;
    if (entryClass === incomingClass) {
      score += 100;
    }
    if (entryAttName && incomingAttName && entryAttName === incomingAttName) {
      score += 300;
    }
    const entryText = entry.msg.text.trim();
    if (
      !isPlaceholderMediaText(entryText) &&
      !isPlaceholderMediaText(incomingText) &&
      entryText === incomingText
    ) {
      score += 200;
    }
    score -= Math.min(400, Math.abs(deltaMs) / 250);

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) {
    return { entries, matchedEntry: null };
  }

  const matchedEntry = entries[bestIdx];
  return {
    entries: [...entries.slice(0, bestIdx), ...entries.slice(bestIdx + 1)],
    matchedEntry,
  };
}

function isLikelyReconciledSendingEntry(
  entry: OutboxEntry,
  candidate: MessageDto,
  clockOffsetMs = 0,
): boolean {
  if (entry.msg.send_status !== "sending") return false;
  if (!candidate.is_outgoing) return false;
  if (isOutboxTempId(candidate.msg_id)) return false;
  if (candidate.thread_id !== entry.msg.thread_id) return false;

  const candCliId = candidate.cli_msg_id?.trim() ?? "";
  const entryCliId =
    entry.clientId !== undefined
      ? String(entry.clientId)
      : (entry.msg.cli_msg_id?.trim() ?? "");
  if (candCliId && entryCliId) {
    if (candCliId === entryCliId) {
      return true;
    }
    return false;
  }

  // Allow modest clock skew (both calibrated and pre-calibration local clock) while preventing
  // an earlier identical message from hiding a new send.
  const safeOffset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const rawMatch = candidate.ts >= entry.msg.ts - 5_000 && candidate.ts <= entry.msg.ts + 30_000;
  const offsetBase = entry.msg.ts + safeOffset;
  const offsetMatch =
    safeOffset !== 0 && candidate.ts >= offsetBase - 5_000 && candidate.ts <= offsetBase + 30_000;
  if (!rawMatch && !offsetMatch) {
    return false;
  }

  const entryAttName = (entry.msg.attachment_name || "").trim();
  const candAttName = (candidate.attachment_name || "").trim();
  if (entry.attachment || entry.gif || entryAttName) {
    if (entryAttName && candAttName && entryAttName === candAttName) {
      return true;
    }
    const entryClass = classifyOutboxMediaClass(entry.msg, entry);
    const candClass = classifyOutboxMediaClass(candidate);
    if (entryClass && candClass && areMediaClassesCompatible(entryClass, candClass, entryAttName)) {
      if (
        entryClass === "gif" ||
        candidate.text.trim() === entry.msg.text.trim() ||
        (isPlaceholderMediaText(entry.msg.text) && isPlaceholderMediaText(candidate.text))
      ) {
        return true;
      }
    }
    return false;
  }

  return candidate.text.trim() === entry.msg.text.trim();
}

export function mergeOutboxIntoMessages(
  threadId: string,
  baseMessages: MessageDto[],
  outbox: OutboxByThread,
  clockOffsetMs = 0,
): MessageDto[] {
  const entries = outbox[threadId];
  if (!entries || entries.length === 0) {
    return baseMessages;
  }

  const merged = [...baseMessages];
  const usedRealIds = new Set<string>();
  let changed = false;

  for (const entry of entries) {
    const exactIdx = merged.findIndex((m) => m.msg_id === entry.msg.msg_id);

    // Never drop failed entries based on heuristic content matching — only reconcile in-flight
    // sending entries that already have an unmatched real server echo in baseMessages (including
    // when both the optimistic sending bubble and the WS server echo are present).
    if (entry.msg.send_status === "sending") {
      const matchedReal = merged.find(
        (m) => !usedRealIds.has(m.msg_id) && isLikelyReconciledSendingEntry(entry, m, clockOffsetMs),
      );
      if (matchedReal) {
        usedRealIds.add(matchedReal.msg_id);
        if (exactIdx >= 0) {
          merged.splice(exactIdx, 1);
          changed = true;
        }
        continue;
      }
    }

    if (exactIdx >= 0) {
      if (merged[exactIdx] !== entry.msg) {
        merged[exactIdx] = entry.msg;
        changed = true;
      }
      continue;
    }

    merged.push(entry.msg);
    changed = true;
  }

  if (!changed) {
    return baseMessages;
  }

  return merged.sort(compareMessages);
}

export function summarizeThreadOutbox(
  outbox: OutboxByThread,
  threadId: string,
): ThreadOutboxSummary {
  const entries = outbox[threadId];
  if (!entries || entries.length === 0) {
    return {
      failedCount: 0,
      sendingCount: 0,
      latestFailed: null,
      latestSending: null,
    };
  }
  let failedCount = 0;
  let sendingCount = 0;
  let latestFailed: MessageDto | null = null;
  let latestSending: MessageDto | null = null;

  for (const entry of entries) {
    if (entry.msg.send_status === "failed") {
      failedCount += 1;
      if (!latestFailed || entry.msg.ts >= latestFailed.ts) {
        latestFailed = entry.msg;
      }
    } else if (entry.msg.send_status === "sending") {
      sendingCount += 1;
      if (!latestSending || entry.msg.ts >= latestSending.ts) {
        latestSending = entry.msg;
      }
    }
  }

  return {
    failedCount,
    sendingCount,
    latestFailed,
    latestSending,
  };
}

export function appendStagedAttachments(
  existing: PendingAttachment[],
  incoming: PendingAttachment[],
  maxItems = MAX_STAGED_ATTACHMENTS,
): StageAttachmentsResult {
  if (incoming.length === 0) {
    return {
      next: existing,
      addedCount: 0,
      duplicateCount: 0,
      overflowCount: 0,
      rejectedUrls: [],
    };
  }

  const safeMax = Math.max(1, maxItems);
  const seenPaths = new Set<string>();
  for (const item of existing) {
    if (item.kind === "path") {
      seenPaths.add(normalizeAttachmentPathKey(item.path));
    }
  }

  const next = [...existing];
  let addedCount = 0;
  let duplicateCount = 0;
  let overflowCount = 0;
  const rejectedUrls: string[] = [];

  for (const item of incoming) {
    if (item.kind === "path") {
      const key = normalizeAttachmentPathKey(item.path);
      if (seenPaths.has(key)) {
        duplicateCount += 1;
        continue;
      }
      if (next.length >= safeMax) {
        overflowCount += 1;
        continue;
      }
      seenPaths.add(key);
      next.push(item);
      addedCount += 1;
    } else {
      if (next.length >= safeMax) {
        overflowCount += 1;
        if (isRevocableBlobUrl(item.previewUrl)) {
          rejectedUrls.push(item.previewUrl);
        }
        continue;
      }
      next.push(item);
      addedCount += 1;
    }
  }

  return {
    next: addedCount > 0 ? next : existing,
    addedCount,
    duplicateCount,
    overflowCount,
    rejectedUrls,
  };
}

export function removeStagedAttachmentAt(
  existing: PendingAttachment[],
  index: number,
): { next: PendingAttachment[]; removed: PendingAttachment | null; revokedUrls: string[] } {
  if (index < 0 || index >= existing.length) {
    return { next: existing, removed: null, revokedUrls: [] };
  }
  const removed = existing[index];
  const next = [...existing.slice(0, index), ...existing.slice(index + 1)];
  const remainingUrls = new Set(collectRevocableAttachmentUrls(next));
  const revokedUrls =
    removed.kind === "raw" &&
    isRevocableBlobUrl(removed.previewUrl) &&
    !remainingUrls.has(removed.previewUrl)
      ? [removed.previewUrl]
      : [];
  return { next, removed, revokedUrls };
}

export function collectRevocableAttachmentUrls(items: PendingAttachment[]): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.kind === "raw" && isRevocableBlobUrl(item.previewUrl) && !seen.has(item.previewUrl)) {
      seen.add(item.previewUrl);
      urls.push(item.previewUrl);
    }
  }
  return urls;
}

export function diffRevocableAttachmentUrls(
  prev: PendingAttachment[],
  next: PendingAttachment[],
): string[] {
  const kept = new Set(collectRevocableAttachmentUrls(next));
  return collectRevocableAttachmentUrls(prev).filter((url) => !kept.has(url));
}

export function buildAttachmentSendBatch(
  items: PendingAttachment[],
  caption: string,
): AttachmentSendItem[] {
  return items.map((att, idx) => ({
    att,
    caption: idx === 0 ? caption : "",
  }));
}
