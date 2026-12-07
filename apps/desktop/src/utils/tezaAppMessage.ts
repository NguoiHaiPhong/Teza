export const TEZA_APP_EVENT_PREFIX = "[TezaApp|v1|";
export const TEZA_APP_APPROVE_PREFIX = "[TezaApp-Approve|";
export const BULLETIN_BOARD_APP_ID = "vn.teza.bulletin-board";

export type TezaAppEventOp = "put" | "delete";

export interface ParsedTezaAppEventMessage {
  kind: "event";
  appId: string;
  op: TezaAppEventOp;
  collection: string;
  recordId: string;
  eventId: string;
  tsMs: number;
  payload: unknown;
  readableLine: string;
}

export interface ParsedTezaAppApproveMessage {
  kind: "approve";
  appId: string;
  version: string;
  sha256: string;
  readableLine: string;
}

export type ParsedTezaAppMessage =
  | ParsedTezaAppEventMessage
  | ParsedTezaAppApproveMessage;

export type BulletinCategoryId = "notice" | "important" | "policy" | "doc" | "plan";

export const BULLETIN_CATEGORY_LABELS: Record<BulletinCategoryId, string> = {
  notice: "Thông báo",
  important: "Quan trọng",
  policy: "Quy định",
  doc: "Tài liệu",
  plan: "Kế hoạch",
};

export interface BulletinCardPostView {
  variant: "bulletin";
  bulletinId: string;
  title: string;
  content: string;
  category: BulletinCategoryId;
  categoryLabel: string;
  pinnedTop: boolean;
  archived: boolean;
  dueDate: string;
  note: string;
  sourceSender: string;
  sourceMsgId: string;
}

export interface BulletinCardCommentView {
  variant: "comment";
  commentId: string;
  bulletinId: string;
  bulletinTitle: string;
  text: string;
  authorName: string;
}

export interface BulletinCardSettingsView {
  variant: "settings";
  adminOnlyPost: boolean;
  summaryText: string;
}

export interface BulletinCardDeleteView {
  variant: "delete";
  collection: string;
  recordId: string;
  summaryText: string;
}

export type BulletinCardView =
  | BulletinCardPostView
  | BulletinCardCommentView
  | BulletinCardSettingsView
  | BulletinCardDeleteView;

const SAFE_APP_ID_RE = /^[a-z0-9][a-z0-9.-]{1,63}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

function decodeBase64UrlUtf8(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return "";
  if (!/^[A-Za-z0-9_-]+$/.test(clean)) return null;
  let std = clean.replace(/-/g, "+").replace(/_/g, "/");
  const mod = std.length % 4;
  if (mod === 1) return null;
  if (mod === 2) std += "==";
  else if (mod === 3) std += "=";
  try {
    const binary = atob(std);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (!val || typeof val !== "object" || Array.isArray(val)) return null;
  return val as Record<string, unknown>;
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v.trim() : "";
}

function normalizeCategory(raw: string): BulletinCategoryId {
  if (raw === "important" || raw === "policy" || raw === "doc" || raw === "plan") {
    return raw;
  }
  return "notice";
}

function truncateLine(input: string, maxChars: number): string {
  const clean = input.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Parses a Zalo group message produced by `ZaloNativeDriver`:
 * - `[TezaApp|v1|<app_id>|<op>|<collection>|<record_id>|<event_id>|<ts_ms>|<payload_b64>]`
 * - `[TezaApp-Approve|<app_id>|<version>|<sha256>]`
 */
export function parseTezaAppMessage(rawText: string | null | undefined): ParsedTezaAppMessage | null {
  if (!rawText) return null;
  if (
    !rawText.includes(TEZA_APP_EVENT_PREFIX) &&
    !rawText.includes(TEZA_APP_APPROVE_PREFIX)
  ) {
    return null;
  }

  const lines = rawText.split(/\r?\n/);
  const readableLines: string[] = [];
  let matchedEvent: Omit<ParsedTezaAppEventMessage, "readableLine"> | null = null;
  let matchedApprove: Omit<ParsedTezaAppApproveMessage, "readableLine"> | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!matchedEvent && line.startsWith(TEZA_APP_EVENT_PREFIX) && line.endsWith("]")) {
      const inner = line.slice(TEZA_APP_EVENT_PREFIX.length, -1);
      const parts = inner.split("|");
      if (parts.length === 7) {
        const appId = parts[0].trim();
        const opRaw = parts[1].trim().toLowerCase();
        const collection = parts[2].trim();
        const recordId = parts[3].trim();
        const eventId = parts[4].trim();
        const tsParsed = Number.parseInt(parts[5].trim(), 10);
        const payloadB64 = parts[6].trim();

        if (
          SAFE_APP_ID_RE.test(appId) &&
          (opRaw === "put" || opRaw === "delete") &&
          SAFE_SEGMENT_RE.test(collection) &&
          SAFE_SEGMENT_RE.test(recordId) &&
          SAFE_SEGMENT_RE.test(eventId)
        ) {
          let payload: unknown = null;
          let validPayload = true;
          if (opRaw === "put") {
            const decoded = decodeBase64UrlUtf8(payloadB64);
            if (decoded === null) {
              validPayload = false;
            } else if (decoded) {
              try {
                payload = JSON.parse(decoded);
              } catch {
                validPayload = false;
              }
            }
          }
          if (validPayload) {
            matchedEvent = {
              kind: "event",
              appId,
              op: opRaw,
              collection,
              recordId,
              eventId,
              tsMs: Number.isFinite(tsParsed) ? tsParsed : 0,
              payload,
            };
            continue;
          }
        }
      }
    }

    if (!matchedApprove && line.startsWith(TEZA_APP_APPROVE_PREFIX) && line.endsWith("]")) {
      const inner = line.slice(TEZA_APP_APPROVE_PREFIX.length, -1);
      const parts = inner.split("|");
      if (parts.length === 3) {
        const appId = parts[0].trim();
        const version = parts[1].trim();
        const sha256 = parts[2].trim().toLowerCase();
        if (SAFE_APP_ID_RE.test(appId) && version && SHA256_RE.test(sha256)) {
          matchedApprove = {
            kind: "approve",
            appId,
            version,
            sha256,
          };
          continue;
        }
      }
    }

    if (line) {
      readableLines.push(line);
    }
  }

  const readableLine = readableLines.join("\n").trim();
  if (matchedEvent) {
    return { ...matchedEvent, readableLine };
  }
  if (matchedApprove) {
    return { ...matchedApprove, readableLine };
  }
  return null;
}

/**
 * Extracts a structured Bulletin Board UI view model when a parsed event belongs to `vn.teza.bulletin-board`.
 */
export function extractBulletinCardView(parsed: ParsedTezaAppMessage): BulletinCardView | null {
  if (parsed.kind !== "event" || parsed.appId !== BULLETIN_BOARD_APP_ID) {
    return null;
  }

  if (parsed.op === "delete") {
    const isComment = parsed.collection === "bulletin_comments";
    const fallback = isComment
      ? "Đã xóa một bình luận trên Bảng tin Ghim"
      : "Đã xóa một tin khỏi Bảng tin Ghim";
    return {
      variant: "delete",
      collection: parsed.collection,
      recordId: parsed.recordId,
      summaryText:
        parsed.readableLine && !parsed.readableLine.includes("/bb_")
          ? parsed.readableLine
          : fallback,
    };
  }

  const obj = asRecord(parsed.payload);
  if (!obj) return null;

  if (parsed.collection === "bulletins") {
    const category = normalizeCategory(readStr(obj, "category"));
    const title = readStr(obj, "title");
    const content = readStr(obj, "content");
    return {
      variant: "bulletin",
      bulletinId: readStr(obj, "id") || parsed.recordId,
      title,
      content: content || title || parsed.readableLine,
      category,
      categoryLabel: BULLETIN_CATEGORY_LABELS[category],
      pinnedTop: Boolean(obj.pinnedTop),
      archived: Boolean(obj.archived),
      dueDate: readStr(obj, "dueDate"),
      note: readStr(obj, "note"),
      sourceSender: readStr(obj, "sourceSender"),
      sourceMsgId: readStr(obj, "sourceMsgId"),
    };
  }

  if (parsed.collection === "bulletin_comments") {
    const text = readStr(obj, "text") || readStr(obj, "content");
    if (!text) return null;
    return {
      variant: "comment",
      commentId: readStr(obj, "id") || parsed.recordId,
      bulletinId: readStr(obj, "bulletinId"),
      bulletinTitle: readStr(obj, "bulletinTitle"),
      text,
      authorName: readStr(obj, "authorName"),
    };
  }

  if (parsed.collection === "board_settings") {
    const adminOnlyPost = Boolean(obj.adminOnlyPost);
    return {
      variant: "settings",
      adminOnlyPost,
      summaryText: adminOnlyPost
        ? "Đã bật chế độ: Chỉ Trưởng/Phó nhóm đăng tin ghim"
        : "Đã tắt chế độ khóa đăng tin: Mọi thành viên có thể đăng tin ghim",
    };
  }

  return null;
}

/**
 * Formats a clean human-readable 1-line preview for ThreadList, QuickSearch, Quotes, and Copy fallback.
 * Never leaks `[TezaApp|v1|...]` or `[TezaApp-Approve|...]` Base64/hash payloads — even if truncated!
 */
export function formatTezaAppPreview(rawText: string | null | undefined): string {
  if (!rawText) return "";
  const hasEventTag = rawText.includes(TEZA_APP_EVENT_PREFIX);
  const hasApproveTag = rawText.includes(TEZA_APP_APPROVE_PREFIX);
  if (!hasEventTag && !hasApproveTag) {
    return rawText;
  }

  // Preserve leading sender prefix used in thread list previews (e.g. "Bạn: " or "An: ")
  let leadingPrefix = "";
  let body = rawText;
  const tagIdx = Math.min(
    hasEventTag ? rawText.indexOf(TEZA_APP_EVENT_PREFIX) : Number.POSITIVE_INFINITY,
    hasApproveTag ? rawText.indexOf(TEZA_APP_APPROVE_PREFIX) : Number.POSITIVE_INFINITY,
  );
  const beforeTag = rawText.slice(0, tagIdx);
  const prefixMatch = /^([^:\n]{1,36}:\s+)/.exec(beforeTag);
  if (prefixMatch && !beforeTag.startsWith("[Mini App:")) {
    leadingPrefix = prefixMatch[1];
    body = rawText.slice(leadingPrefix.length);
  }

  const parsed = parseTezaAppMessage(body);
  if (parsed) {
    if (parsed.kind === "approve") {
      const label = parsed.readableLine || `Đã duyệt Mini App ${parsed.appId} (v${parsed.version})`;
      return `${leadingPrefix}${truncateLine(label, 120)}`;
    }

    const bb = extractBulletinCardView(parsed);
    if (bb) {
      if (bb.variant === "bulletin") {
        const headline = bb.title && bb.content && bb.title !== bb.content
          ? `${bb.title} — ${bb.content}`
          : bb.title || bb.content;
        const prefixIcon = bb.archived ? "📦" : "📌";
        return `${leadingPrefix}${prefixIcon} ${truncateLine(headline, 120)}`;
      }
      if (bb.variant === "comment") {
        const subject = bb.bulletinTitle ? `[${truncateLine(bb.bulletinTitle, 32)}] ` : "";
        return `${leadingPrefix}💬 ${subject}${truncateLine(bb.text, 100)}`;
      }
      if (bb.variant === "settings") {
        return `${leadingPrefix}${bb.adminOnlyPost ? "🔒" : "🔓"} ${bb.summaryText}`;
      }
      return `${leadingPrefix}📌 ${truncateLine(bb.summaryText, 120)}`;
    }

    if (parsed.readableLine) {
      return `${leadingPrefix}${truncateLine(parsed.readableLine, 120)}`;
    }
    const obj = asRecord(parsed.payload);
    if (obj) {
      const snippet = readStr(obj, "title") || readStr(obj, "content") || readStr(obj, "text") || readStr(obj, "name");
      if (snippet) {
        return `${leadingPrefix}[Mini App] ${truncateLine(snippet, 110)}`;
      }
    }
    return `${leadingPrefix}[Mini App: ${parsed.appId}] ${parsed.op === "delete" ? "Đã xóa mục" : "Đã cập nhật"}`;
  }

  // Fallback for truncated thread previews where the closing `]` was clipped
  const stripped = body
    .slice(0, Math.max(0, body.indexOf(hasEventTag ? TEZA_APP_EVENT_PREFIX : TEZA_APP_APPROVE_PREFIX)))
    .trim();
  if (stripped) {
    return `${leadingPrefix}${truncateLine(stripped, 120)}`;
  }
  return `${leadingPrefix}${hasApproveTag ? "[Mini App] Đã duyệt ứng dụng nhóm" : "[Mini App] Đã cập nhật dữ liệu nhóm"}`;
}
