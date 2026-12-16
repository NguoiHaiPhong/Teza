import type {
  CallCardPayload,
  ContactCardPayload,
  MessageDto,
  PollDto,
  ReminderPayload,
} from "../types.ts";

export const REMINDER_PREFIX = "teza-reminder:";
export const POLL_PREFIX = "teza-poll:";
export const CALL_PREFIX = "teza-call:";
export const CONTACT_CARD_PREFIX = "teza-card:";

export function isReminderThumbUrl(url?: string | null): boolean {
  if (!url) return false;
  return /\/reminder[_-]/i.test(url);
}

export function parseVietnameseScheduleTime(text: string, fallbackTsMs: number): number {
  const cleaned = (text || "").trim();
  if (!cleaned) return 0;
  const fallbackDate = new Date(
    fallbackTsMs > 1e12 ? fallbackTsMs : fallbackTsMs > 0 ? fallbackTsMs * 1000 : Date.now(),
  );
  const fallbackYear = fallbackDate.getFullYear();

  const buildLocalTs = (year: number, month: number, day: number, hour: number, minute: number) => {
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return 0;
    const d = new Date(year, month - 1, day, hour, minute, 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : 0;
  };

  const viLong = cleaned.match(
    /(\d{1,2})\s+tháng\s+(\d{1,2})(?:[,\s/.-]*(?:năm\s*)?(\d{4}))?(?:[^\d]+|\s+lúc\s+)(\d{1,2}):(\d{2})/i,
  );
  if (viLong) {
    const day = Number.parseInt(viLong[1], 10);
    const month = Number.parseInt(viLong[2], 10);
    const year = viLong[3] ? Number.parseInt(viLong[3], 10) : fallbackYear;
    const hour = Number.parseInt(viLong[4], 10);
    const minute = Number.parseInt(viLong[5], 10);
    return buildLocalTs(year, month, day, hour, minute);
  }

  const dmyTime = cleaned.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2})/);
  if (dmyTime) {
    const day = Number.parseInt(dmyTime[1], 10);
    const month = Number.parseInt(dmyTime[2], 10);
    const year = dmyTime[3] ? Number.parseInt(dmyTime[3], 10) : fallbackYear;
    const hour = Number.parseInt(dmyTime[4], 10);
    const minute = Number.parseInt(dmyTime[5], 10);
    return buildLocalTs(year, month, day, hour, minute);
  }

  const timeDmy = cleaned.match(/(\d{1,2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/);
  if (timeDmy) {
    const hour = Number.parseInt(timeDmy[1], 10);
    const minute = Number.parseInt(timeDmy[2], 10);
    const day = Number.parseInt(timeDmy[3], 10);
    const month = Number.parseInt(timeDmy[4], 10);
    const year = timeDmy[5] ? Number.parseInt(timeDmy[5], 10) : fallbackYear;
    return buildLocalTs(year, month, day, hour, minute);
  }

  return 0;
}

export function isReminderMessage(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "attachment_url" | "text">,
): boolean {
  const mt = (msg.msg_type || "").toLowerCase();
  if (mt.includes("reminder")) return true;
  if (msg.attachment_name?.startsWith(REMINDER_PREFIX)) return true;
  if (isReminderThumbUrl(msg.attachment_url)) return true;
  if ((msg.attachment_name || "").trim().startsWith("⏰")) return true;
  const trimmed = (msg.text || "").trim();
  return trimmed.startsWith("[Nhắc hẹn]") || trimmed.startsWith("Nhắc hẹn:");
}

const SYNTHETIC_POLL_MSG_ID_RE = /^(?:local-|demo-)?poll-(\d+)$/;

export function isPollMessage(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "text"> & { msg_id?: string },
): boolean {
  if (msg.attachment_name?.startsWith(POLL_PREFIX)) return true;
  if (msg.msg_id && SYNTHETIC_POLL_MSG_ID_RE.test(msg.msg_id.trim())) return true;
  return false;
}

export function isCallMessage(msg: Pick<MessageDto, "msg_type" | "attachment_name">): boolean {
  const mt = (msg.msg_type || "").trim().toLowerCase();
  if (
    mt === "chat.call" ||
    mt === "chat.voip" ||
    mt === "call" ||
    mt === "voip" ||
    mt.startsWith("call.")
  ) {
    return true;
  }
  return Boolean(msg.attachment_name?.startsWith(CALL_PREFIX));
}

export function parseCallPayload(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "text" | "is_outgoing">,
): CallCardPayload | null {
  if (!isCallMessage(msg)) return null;
  if (msg.attachment_name?.startsWith(CALL_PREFIX)) {
    try {
      const raw = JSON.parse(msg.attachment_name.slice(CALL_PREFIX.length)) as Partial<CallCardPayload>;
      const callType = raw.callType === "video" ? "video" : "voice";
      const durationSecs =
        typeof raw.durationSecs === "number" && Number.isFinite(raw.durationSecs) && raw.durationSecs > 0
          ? Math.floor(raw.durationSecs)
          : 0;
      const validOutcome =
        raw.outcome === "completed" ||
        raw.outcome === "missed" ||
        raw.outcome === "cancelled" ||
        raw.outcome === "declined"
          ? raw.outcome
          : durationSecs > 0
            ? "completed"
            : msg.is_outgoing
              ? "cancelled"
              : "missed";
      return {
        callType,
        outcome: validOutcome,
        durationSecs,
      };
    } catch {
    }
  }

  const mt = (msg.msg_type || "").toLowerCase();
  const txt = (msg.text || "").trim();
  const lowTxt = txt.toLowerCase();
  const callType: "voice" | "video" =
    mt.includes("video") || lowTxt.includes("video") ? "video" : "voice";
  const mmss = txt.match(/(\d+):(\d{2})/);
  const durationSecs = mmss
    ? Number.parseInt(mmss[1], 10) * 60 + Number.parseInt(mmss[2], 10)
    : 0;

  let outcome: CallCardPayload["outcome"];
  if (durationSecs > 0) {
    outcome = "completed";
  } else if (/nhỡ|bỏ lỡ|miss|no_answer|không trả lời/i.test(lowTxt)) {
    outcome = "missed";
  } else if (/hủy|cancel/i.test(lowTxt)) {
    outcome = "cancelled";
  } else if (/từ chối|bận|reject|declin|busy/i.test(lowTxt)) {
    outcome = "declined";
  } else {
    outcome = msg.is_outgoing ? "cancelled" : "missed";
  }

  return {
    callType,
    outcome,
    durationSecs,
  };
}

function isZaloAvatarUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    const isZaloCdn = host.endsWith(".zdn.vn") || host.endsWith(".zadn.vn");
    return (
      isZaloCdn &&
      (host.includes("ava-talk") || host.includes("ava-grp") || host.includes("avatar"))
    );
  } catch {
    return false;
  }
}

function isStrictZaloProfileQrUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    return (
      host === "qr-talk.zdn.vn" ||
      host === "qr-talk.zadn.vn" ||
      host === "qr.zdn.vn" ||
      host === "qr.zadn.vn" ||
      host === "qr.zaloapp.com" ||
      host === "qr.zalo.me" ||
      host.endsWith(".qr-talk.zdn.vn") ||
      host.endsWith(".qr-talk.zadn.vn") ||
      ((host === "zaloapp.com" || host === "www.zaloapp.com") &&
        (path === "/qr" || path.startsWith("/qr/")))
    );
  } catch {
    return false;
  }
}

function isZaloContactOrQrUrl(urlStr: string): boolean {
  if (isStrictZaloProfileQrUrl(urlStr) || isZaloAvatarUrl(urlStr)) {
    return true;
  }
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      host === "zalo.me" ||
      host === "www.zalo.me" ||
      host === "me.zalo.me" ||
      host === "chat.zalo.me" ||
      host === "zaloapp.com" ||
      host === "www.zaloapp.com" ||
      host.endsWith(".zaloapp.com") ||
      host.endsWith(".zdn.vn") ||
      host.endsWith(".zadn.vn")
    );
  } catch {
    return false;
  }
}

function isZaloQrImageUrl(urlStr: string): boolean {
  if (isZaloAvatarUrl(urlStr)) return false;
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (
      host === "qr-talk.zdn.vn" ||
      host === "qr-talk.zadn.vn" ||
      host === "qr.zdn.vn" ||
      host === "qr.zadn.vn" ||
      host === "qr.zaloapp.com" ||
      host.endsWith(".qr-talk.zdn.vn") ||
      host.endsWith(".qr-talk.zadn.vn")
    ) {
      return true;
    }
    const isZaloCdn = host.endsWith(".zdn.vn") || host.endsWith(".zadn.vn");
    if (!isZaloCdn) return false;
    return (
      host.includes("zpg") ||
      host.includes("qr") ||
      path.includes("/qr") ||
      /\.(?:png|jpe?g|webp)$/i.test(path)
    );
  } catch {
    return false;
  }
}

function extractFirstHttpUrl(text: string): string {
  const m = text.match(/https?:\/\/[^\s<>]+/i);
  return m ? m[0].replace(/[),.;]+$/, "") : "";
}

function extractUidFromZaloUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr.trim());
    for (const key of ["contactUid", "uid", "userId", "user_id"]) {
      const raw = parsed.searchParams.get(key)?.trim() ?? "";
      const base = raw.split("_")[0]?.trim() ?? "";
      if (/^\d{5,24}$/.test(base)) return base;
    }
    return "";
  } catch {
    return "";
  }
}

function isNonCardRecommendedHint(
  msg: Pick<MessageDto, "attachment_name" | "attachment_url" | "text">,
): boolean {
  const attName = (msg.attachment_name || "").trim().toLowerCase();
  const attUrl = (msg.attachment_url || "").trim().toLowerCase();
  const text = (msg.text || "").trim().toLowerCase();
  const nonCardTokenRe =
    /(?:^|[.\s:/?=&_-])(?:recommened\.|recommended\.)?(?:calling|receivecall|stickerset|misscall|calltime|gcall)(?:$|[.\s:/?=&_-])/i;
  if (attName && nonCardTokenRe.test(attName)) return true;
  if (attUrl && nonCardTokenRe.test(attUrl)) return true;
  if (
    text &&
    (/(?:^|[.\s:/?=&_-])(?:recommened\.|recommended\.)(?:calling|receivecall|stickerset|misscall|calltime|gcall)(?:$|[.\s:/?=&_-])/i.test(
      text,
    ) ||
      text === "calling" ||
      text === "receivecall" ||
      text === "stickerset")
  ) {
    return true;
  }
  return false;
}

export interface PhoneNumberMatch {
  raw: string;
  normalized: string;
  start: number;
  end: number;
}

export interface TextPhonePart {
  text: string;
  phone?: string;
}

export interface CopyableNumberMatch {
  raw: string;
  normalized: string;
  start: number;
  end: number;
}

export interface TextPhoneOrNumberPart {
  text: string;
  phone?: string;
  copyableNumber?: {
    raw: string;
    normalized: string;
  };
}

export interface TextLinkOrPhonePart {
  text: string;
  url?: string;
  phone?: string;
}

export const PHONE_NUMBER_REGEX =
  /(?:\(\+[1-9]\d{0,2}\)|\+[1-9]\d{0,2})(?:(?:[ .-]?\(\d{1,4}\))?(?:(?:\s*-\s*|[ .])\d{2,4}(?![\d:])){1,5}|\d{7,13})|84(?:(?:\s*-\s*|[ .])[1-9]\d{1,3}(?:(?:\s*-\s*|[ .])\d{2,4}(?![\d:])){1,4}|[1-9]\d{7,9})|\(0[2-9]\d{0,2}\)(?:\s*-\s*|[ .])?\d{3,4}(?:(?:\s*-\s*|[ .])\d{2,4}(?![\d:])){1,3}|0[235789]\d{0,2}(?:(?:\s*-\s*|[ .])\d{2,4}(?![\d:])){2,5}|0[235789]\d{7,9}|1[89]00(?:(?:(?:\s*-\s*|[ .])\d{2,4}(?![\d:])){1,2}|\d{4,6})/g;

export function normalizePhoneNumber(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const hasLeadingPlus = /^\(?\+/.test(trimmed);
  const digits = trimmed.replace(/\D+/g, "");
  if (!digits) return "";
  return hasLeadingPlus ? `+${digits}` : digits;
}

function isValidNumberBoundary(text: string, start: number, end: number): boolean {
  if (start > 0) {
    const prev = text[start - 1];
    if (/[0-9A-Za-z_\p{L}+/@]/u.test(prev)) return false;
    if (prev === "." && start >= 2 && /[0-9A-Za-z\p{L}]/u.test(text[start - 2])) return false;
    if (prev === "-" && start >= 2 && /\d/.test(text[start - 2])) return false;
    if (prev === ":" && start >= 2 && /\d/.test(text[start - 2])) return false;
  }

  if (end < text.length) {
    const next = text[end];
    if (/[0-9A-Za-z_\p{L}/@]/u.test(next)) return false;
    if (next === "." && end + 1 < text.length && /[0-9A-Za-z\p{L}]/u.test(text[end + 1])) {
      return false;
    }
    if (next === "-" && end + 1 < text.length && /\d/.test(text[end + 1])) {
      return false;
    }
    if (next === ":" && end + 1 < text.length && /\d/.test(text[end + 1])) {
      return false;
    }
  }

  return true;
}

function isDateLikeSequence(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^(?:19|20)\d{2}\s*[-./]\s*(?:0?[1-9]|1[0-2])\s*[-./]\s*(?:0?[1-9]|[12]\d|3[01])$/.test(trimmed)) {
    return true;
  }
  if (/^(?:0?[1-9]|[12]\d|3[01])\s*[-./]\s*(?:0?[1-9]|1[0-2])\s*[-./]\s*(?:19|20)\d{2}$/.test(trimmed)) {
    return true;
  }
  return false;
}

function isIpv4LikeSequence(raw: string): boolean {
  const trimmed = raw.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isValidPhoneMatch(text: string, raw: string, start: number, end: number): boolean {
  if (!raw) return false;
  if (!isValidNumberBoundary(text, start, end)) return false;
  if (isDateLikeSequence(raw) || isIpv4LikeSequence(raw)) return false;

  const normalized = normalizePhoneNumber(raw);
  const hasPlus = normalized.startsWith("+");
  const digits = hasPlus ? normalized.slice(1) : normalized;

  if (!hasPlus && /\d{12,}/.test(raw)) {
    return false;
  }

  if (hasPlus) {
    if (digits.startsWith("84")) {
      const rest = digits.slice(2);
      const local = rest.startsWith("0") ? rest.slice(1) : rest;
      if (/^[35789]\d{8}$/.test(local)) return true;
      if (/^2\d{8,9}$/.test(local)) return true;
      return false;
    }
    return digits.length >= 9 && digits.length <= 15;
  }

  if (digits.startsWith("1800") || digits.startsWith("1900")) {
    return digits.length >= 8 && digits.length <= 10;
  }

  if (digits.startsWith("84")) {
    const local = digits.slice(2);
    if (/^[35789]\d{8}$/.test(local)) return true;
    if (/^2\d{8,9}$/.test(local)) return true;
    return false;
  }

  if (digits.startsWith("0")) {
    if (/^0[35789]\d{8}$/.test(digits)) return true;
    if (/^02\d{8,9}$/.test(digits)) return true;
    return false;
  }

  return false;
}

export function findPhoneNumbersInText(text: string): PhoneNumberMatch[] {
  if (!text) return [];
  const urlSpans: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const s = m.index ?? 0;
    urlSpans.push({ start: s, end: s + m[0].length });
  }

  const matches: PhoneNumberMatch[] = [];
  const re = new RegExp(PHONE_NUMBER_REGEX.source, "g");
  let cursor = 0;

  while (cursor < text.length) {
    re.lastIndex = cursor;
    const m = re.exec(text);
    if (!m) break;

    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    if (urlSpans.some((u) => start < u.end && end > u.start)) {
      cursor = end;
      continue;
    }

    let acceptedRaw: string | null = null;
    let acceptedEnd = end;

    if (isValidPhoneMatch(text, raw, start, end)) {
      acceptedRaw = raw;
    } else {
      const sepPositions: number[] = [];
      for (const sep of raw.matchAll(/\s*-\s*|[ .]/g)) {
        if (typeof sep.index === "number" && sep.index > 0) {
          sepPositions.push(sep.index);
        }
      }
      for (let i = sepPositions.length - 1; i >= 0; i -= 1) {
        const prefix = raw.slice(0, sepPositions[i]).trimEnd();
        const candidateEnd = start + prefix.length;
        if (prefix && isValidPhoneMatch(text, prefix, start, candidateEnd)) {
          acceptedRaw = prefix;
          acceptedEnd = candidateEnd;
          break;
        }
      }
    }

    if (acceptedRaw) {
      const normalized = normalizePhoneNumber(acceptedRaw);
      if (normalized) {
        matches.push({ raw: acceptedRaw, normalized, start, end: acceptedEnd });
      }
      cursor = acceptedEnd;
    } else {
      cursor = Math.max(start + 1, end);
    }
  }
  return matches;
}

const COPYABLE_NUMBER_CANDIDATE_REGEX =
  /(?:\(\+[1-9]\d{0,2}\)|\+[1-9]\d{0,2}|\d+)(?:(?:\s*-\s*|[ .])\d+(?![\d:]))*/g;

export function findCopyableNumbersInText(text: string): CopyableNumberMatch[] {
  if (!text) return [];
  const urlSpans: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const s = m.index ?? 0;
    urlSpans.push({ start: s, end: s + m[0].length });
  }

  const matches: CopyableNumberMatch[] = [];
  const re = new RegExp(COPYABLE_NUMBER_CANDIDATE_REGEX.source, "g");
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    const start = m.index ?? 0;
    const end = start + raw.length;
    if (!raw) continue;
    if (urlSpans.some((u) => start < u.end && end > u.start)) continue;
    if (!isValidNumberBoundary(text, start, end)) continue;
    if (isDateLikeSequence(raw) || isIpv4LikeSequence(raw)) continue;

    const normalized = normalizePhoneNumber(raw);
    const digits = normalized.startsWith("+") ? normalized.slice(1) : normalized;
    if (digits.length < 4) continue;
    matches.push({ raw, normalized, start, end });
  }
  return matches;
}

export function splitTextPhonesAndCopyableNumbers(text: string): TextPhoneOrNumberPart[] {
  if (!text) return [];
  const phoneHits = findPhoneNumbersInText(text);
  const parts: TextPhoneOrNumberPart[] = [];

  const pushNonPhoneSegment = (segment: string) => {
    if (!segment) return;
    const numHits = findCopyableNumbersInText(segment);
    if (numHits.length === 0) {
      parts.push({ text: segment });
      return;
    }
    let segCursor = 0;
    for (const hit of numHits) {
      if (hit.start > segCursor) {
        parts.push({ text: segment.slice(segCursor, hit.start) });
      }
      parts.push({
        text: hit.raw,
        copyableNumber: { raw: hit.raw, normalized: hit.normalized },
      });
      segCursor = hit.end;
    }
    if (segCursor < segment.length) {
      parts.push({ text: segment.slice(segCursor) });
    }
  };

  if (phoneHits.length === 0) {
    pushNonPhoneSegment(text);
    return parts.length > 0 ? parts : [{ text }];
  }

  let cursor = 0;
  for (const hit of phoneHits) {
    if (hit.start > cursor) {
      pushNonPhoneSegment(text.slice(cursor, hit.start));
    }
    parts.push({
      text: hit.raw,
      phone: hit.normalized,
      copyableNumber: { raw: hit.raw, normalized: hit.normalized },
    });
    cursor = hit.end;
  }
  if (cursor < text.length) {
    pushNonPhoneSegment(text.slice(cursor));
  }
  return parts;
}

export function splitTextPhoneNumbers(text: string): TextPhonePart[] {
  if (!text) return [];
  const hits = findPhoneNumbersInText(text);
  if (hits.length === 0) return [{ text }];

  const parts: TextPhonePart[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start > cursor) {
      parts.push({ text: text.slice(cursor, hit.start) });
    }
    parts.push({ text: hit.raw, phone: hit.normalized });
    cursor = hit.end;
  }
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor) });
  }
  return parts;
}

export function splitTextWithLinksAndPhones(input: string): TextLinkOrPhonePart[] {
  if (!input) return [];
  const urlRe = /https?:\/\/[^\s<>"']+/gi;
  const parts: TextLinkOrPhonePart[] = [];
  let lastIdx = 0;

  const pushPlainWithPhones = (segment: string) => {
    if (!segment) return;
    for (const part of splitTextPhoneNumbers(segment)) {
      parts.push(part);
    }
  };

  for (const match of input.matchAll(urlRe)) {
    const start = match.index ?? 0;
    let url = match[0];
    while (url.length > 0 && /[.,;:!?\]}]/.test(url[url.length - 1])) {
      url = url.slice(0, -1);
    }
    while (url.endsWith(")")) {
      const openCount = (url.match(/\(/g) || []).length;
      const closeCount = (url.match(/\)/g) || []).length;
      if (closeCount > openCount) {
        url = url.slice(0, -1);
      } else {
        break;
      }
    }
    if (start > lastIdx) {
      pushPlainWithPhones(input.slice(lastIdx, start));
    }
    if (url) {
      parts.push({ text: url, url });
      lastIdx = start + url.length;
    } else {
      pushPlainWithPhones(match[0]);
      lastIdx = start + match[0].length;
    }
  }
  if (lastIdx < input.length) {
    pushPlainWithPhones(input.slice(lastIdx));
  }
  return parts;
}

function extractStandalonePhoneCandidate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const hits = findPhoneNumbersInText(trimmed);
  if (hits.length === 1 && hits[0].start === 0 && hits[0].end === trimmed.length) {
    return hits[0].normalized;
  }
  return "";
}

function extractTrailingParenthesizedPhone(line: string): { name: string; phone: string } | null {
  const m = line.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  if (!m) return null;
  const phone = extractStandalonePhoneCandidate(m[2]);
  if (!phone) return null;
  return { name: m[1].trim(), phone };
}

export function isContactCardMessage(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "attachment_url" | "text">,
): boolean {
  const mt = (msg.msg_type || "").trim().toLowerCase();
  if (mt === "chat.card" || mt === "6") return true;
  if (msg.attachment_name?.startsWith(CONTACT_CARD_PREFIX)) return true;

  const text = (msg.text || "").trim();
  const attUrl = (msg.attachment_url || "").trim();
  const textUrl = extractFirstHttpUrl(text);

  if (mt === "chat.recommended" || mt === "recommended") {
    if (isNonCardRecommendedHint(msg)) {
      return false;
    }
    if (
      text === "[Danh thiếp]" ||
      text.startsWith("[Danh thiếp]") ||
      text.startsWith("Danh thiếp:")
    ) {
      return true;
    }
    if (textUrl) {
      return isZaloContactOrQrUrl(textUrl);
    }
    const attNameUrl = extractFirstHttpUrl(msg.attachment_name || "");
    if (attNameUrl) {
      return isZaloContactOrQrUrl(attNameUrl);
    }
    if (attUrl) {
      return isZaloAvatarUrl(attUrl) || isStrictZaloProfileQrUrl(attUrl);
    }
    return false;
  }

  if (mt === "chat.link" || mt === "link" || mt === "38" || mt === "share.link") {
    if (textUrl && isStrictZaloProfileQrUrl(textUrl)) {
      return true;
    }
    if (textUrl && isZaloContactOrQrUrl(textUrl) && attUrl && isZaloAvatarUrl(attUrl)) {
      return true;
    }
  }
  return false;
}

export function parseContactCardPayload(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "attachment_url" | "text">,
): ContactCardPayload | null {
  if (!isContactCardMessage(msg)) return null;

  if (msg.attachment_name?.startsWith(CONTACT_CARD_PREFIX)) {
    try {
      const raw = JSON.parse(
        msg.attachment_name.slice(CONTACT_CARD_PREFIX.length),
      ) as Partial<ContactCardPayload>;
      const userId = typeof raw.userId === "string" ? raw.userId.trim() : "";
      let phone = typeof raw.phone === "string" ? raw.phone.trim() : "";
      const rawDisplayName = typeof raw.displayName === "string" ? raw.displayName.trim() : "";
      const fallbackText = (msg.text || "")
        .replace(/^\[Danh thiếp\]\s*/i, "")
        .replace(/^Danh thiếp:\s*/i, "")
        .trim();

      let displayName = rawDisplayName;
      if (!displayName && fallbackText) {
        const paren = extractTrailingParenthesizedPhone(fallbackText);
        if (paren) {
          displayName = paren.name;
          if (!phone) phone = paren.phone;
        } else {
          const standalone = extractStandalonePhoneCandidate(fallbackText);
          if (standalone) {
            if (!phone) phone = standalone;
          } else {
            displayName = fallbackText;
          }
        }
      } else if (!phone && fallbackText) {
        const paren = extractTrailingParenthesizedPhone(fallbackText);
        if (paren) {
          phone = paren.phone;
        } else {
          const labelMatch = fallbackText.match(
            /(?:^|\n)\s*(?:sđt|sdt|điện\s*thoại|số\s*điện\s*thoại|phone|tel)\s*[:：-]?\s*([^\n]+)/i,
          );
          if (labelMatch) {
            const labelPhone = extractStandalonePhoneCandidate(labelMatch[1]);
            if (labelPhone) phone = labelPhone;
          }
        }
      }

      if (displayName && !phone) {
        const parenName = extractTrailingParenthesizedPhone(displayName);
        if (parenName && parenName.name) {
          displayName = parenName.name;
          phone = parenName.phone;
        }
      }

      const avatar = typeof raw.avatar === "string" ? raw.avatar.trim() : "";
      const rawQr = typeof raw.qrCodeUrl === "string" ? raw.qrCodeUrl.trim() : "";
      const qrCodeUrl = rawQr && isZaloQrImageUrl(rawQr) ? rawQr : "";
      return {
        userId,
        displayName: displayName || phone || "Danh thiếp",
        avatar,
        phone,
        qrCodeUrl,
      };
    } catch {
    }
  }

  const rawText = (msg.text || "").trim();
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let qrCodeUrl = "";
  let userId = "";
  let phone = "";
  let avatar = "";
  const nonUrlLines: string[] = [];

  for (const line of lines) {
    if (/^https?:\/\//i.test(line)) {
      if (!userId) {
        userId = extractUidFromZaloUrl(line);
      }
      if (!qrCodeUrl && isZaloQrImageUrl(line)) {
        qrCodeUrl = line;
      } else if (!avatar && isZaloAvatarUrl(line)) {
        avatar = line;
      } else if (isZaloContactOrQrUrl(line)) {
        const phoneMatch = line.match(/zalo\.me\/(\+?\d{8,15})(?:[/?#]|$)/i);
        if (phoneMatch && !phone) {
          phone = phoneMatch[1];
        }
      }
      continue;
    }
    const stripped = line
      .replace(/^\[Danh thiếp\]\s*/i, "")
      .replace(/^Danh thiếp:\s*/i, "")
      .trim();
    if (!stripped) continue;

    const labeledPhone = stripped.match(
      /^(?:sđt|sdt|điện\s*thoại|số\s*điện\s*thoại|phone|tel)\s*[:：-]?\s*(.+)$/i,
    );
    if (labeledPhone) {
      const candidate = extractStandalonePhoneCandidate(labeledPhone[1]);
      if (candidate) {
        if (!phone) phone = candidate;
        continue;
      }
    }

    const paren = extractTrailingParenthesizedPhone(stripped);
    if (paren) {
      if (!phone) phone = paren.phone;
      if (paren.name) nonUrlLines.push(paren.name);
      continue;
    }

    const standalonePhone = extractStandalonePhoneCandidate(stripped);
    if (standalonePhone) {
      if (!phone) phone = standalonePhone;
      continue;
    }

    if (/^\d{6,24}$/.test(stripped)) {
      if (!userId) {
        userId = stripped;
      }
      continue;
    }
    nonUrlLines.push(stripped);
  }

  const attUrl = (msg.attachment_url || "").trim();
  if (attUrl) {
    if (!avatar && isZaloAvatarUrl(attUrl)) {
      avatar = attUrl;
    } else if (!qrCodeUrl && isZaloQrImageUrl(attUrl)) {
      qrCodeUrl = attUrl;
    }
  }

  const rawAttName = (msg.attachment_name || "").trim();
  const rescuedAttName =
    rawAttName &&
    !rawAttName.startsWith("teza-") &&
    !/^https?:\/\//i.test(rawAttName) &&
    !/^\d{6,24}$/.test(rawAttName) &&
    rawAttName !== "[Danh thiếp]" &&
    !extractStandalonePhoneCandidate(rawAttName)
      ? rawAttName
      : "";

  const displayNameCandidate = nonUrlLines.find((l) => l !== phone) || rescuedAttName;

  return {
    userId,
    displayName: displayNameCandidate || phone || "Danh thiếp",
    avatar,
    phone,
    qrCodeUrl,
  };
}

export interface ContactCardCandidateLike {
  userId: string;
  displayName: string;
  avatar?: string;
}

const GENERIC_AVATAR_BASENAMES = new Set([
  "default",
  "avatar",
  "placeholder",
  "noavatar",
  "ic_default",
]);

const GENERIC_CONTACT_CARD_NAMES = new Set([
  "danh thiếp",
  "contact card",
  "연락처",
]);

function extractAvatarFileHash(url?: string | null): string {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = (segments[segments.length - 1] || "").toLowerCase();
    if (!last) return "";
    const stem = last.replace(/\.[a-z0-9]{1,5}$/i, "");
    if (stem.length < 12 || GENERIC_AVATAR_BASENAMES.has(stem)) {
      return "";
    }
    return stem;
  } catch {
    return "";
  }
}

export function enrichContactCardFromCandidates(
  card: ContactCardPayload,
  candidates?: ReadonlyArray<ContactCardCandidateLike>,
): ContactCardPayload {
  if (!candidates || candidates.length === 0) return card;

  const existingUid = card.userId.trim();
  const isGenericName =
    !card.displayName.trim() ||
    GENERIC_CONTACT_CARD_NAMES.has(card.displayName.trim().toLowerCase());

  if (existingUid) {
    if (card.avatar.trim() && !isGenericName) return card;
    const matched = candidates.find((c) => c.userId.trim() === existingUid);
    if (!matched) return card;
    const nextAvatar = card.avatar.trim() || (matched.avatar || "").trim();
    const nextName =
      !isGenericName
        ? card.displayName
        : matched.displayName.trim() || card.displayName;
    if (nextAvatar === card.avatar && nextName === card.displayName) return card;
    return {
      ...card,
      displayName: nextName,
      avatar: nextAvatar,
    };
  }

  const cardAvatar = card.avatar.trim();
  const cardHash = extractAvatarFileHash(cardAvatar);
  if (cardAvatar || cardHash) {
    const byAvatar = new Map<string, ContactCardCandidateLike>();
    for (const c of candidates) {
      const uid = c.userId.trim();
      const candAvatar = (c.avatar || "").trim();
      if (!uid || !candAvatar) continue;
      if (
        (cardAvatar && candAvatar === cardAvatar) ||
        (cardHash && extractAvatarFileHash(candAvatar) === cardHash)
      ) {
        if (!byAvatar.has(uid)) {
          byAvatar.set(uid, c);
        }
      }
    }
    if (byAvatar.size === 1) {
      const [matched] = byAvatar.values();
      return {
        ...card,
        userId: matched.userId.trim(),
        displayName:
          !isGenericName
            ? card.displayName
            : matched.displayName.trim() || card.displayName,
        avatar: cardAvatar || (matched.avatar || "").trim(),
      };
    }
  }

  const normName = card.displayName.trim().toLowerCase();
  if (normName && !GENERIC_CONTACT_CARD_NAMES.has(normName)) {
    const byName = new Map<string, ContactCardCandidateLike>();
    for (const c of candidates) {
      const uid = c.userId.trim();
      if (!uid) continue;
      if (c.displayName.trim().toLowerCase() === normName) {
        if (!byName.has(uid)) {
          byName.set(uid, c);
        }
      }
    }
    if (byName.size === 1) {
      const [matched] = byName.values();
      return {
        ...card,
        userId: matched.userId.trim(),
        avatar: cardAvatar || (matched.avatar || "").trim(),
      };
    }
  }

  return card;
}

export function parseReminderPayload(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "attachment_url" | "text" | "ts">,
): ReminderPayload | null {
  if (!isReminderMessage(msg)) return null;
  if (msg.attachment_name?.startsWith(REMINDER_PREFIX)) {
    try {
      const raw = JSON.parse(msg.attachment_name.slice(REMINDER_PREFIX.length)) as Partial<
        ReminderPayload & { eventId?: string | number; id?: string | number }
      >;
      const cleanTitle = (raw.title || "").replace(/^⏰\s*/, "").trim() || "Nhắc hẹn";
      const scheduleText =
        typeof raw.scheduleText === "string" && raw.scheduleText.trim()
          ? raw.scheduleText.trim()
          : undefined;
      let startTime = typeof raw.startTime === "number" && raw.startTime > 0 ? raw.startTime : 0;
      if (startTime <= 0 && scheduleText) {
        startTime = parseVietnameseScheduleTime(scheduleText, msg.ts);
      }
      if (startTime <= 0 && !scheduleText) {
        startTime = msg.ts;
      }
      const rawReminderId = raw.reminderId ?? raw.eventId ?? raw.id;
      const reminderId =
        typeof rawReminderId === "string"
          ? rawReminderId.trim()
          : typeof rawReminderId === "number" && Number.isFinite(rawReminderId)
            ? String(rawReminderId)
            : "";
      const payload: ReminderPayload = {
        title: cleanTitle,
        startTime,
        repeat: typeof raw.repeat === "number" ? raw.repeat : 0,
        reminderId,
      };
      if (scheduleText) {
        payload.scheduleText = scheduleText;
      }
      return payload;
    } catch {
    }
  }
  const rawName = (msg.attachment_name || "").replace(/^⏰\s*/, "").trim();
  const rawText = (msg.text || "")
    .replace(/^\[Nhắc hẹn\]\s*/i, "")
    .replace(/^Nhắc hẹn:\s*/i, "")
    .replace(/^⏰\s*/, "")
    .trim();
  if (rawName) {
    const parsedTime = parseVietnameseScheduleTime(rawText, msg.ts);
    const payload: ReminderPayload = {
      title: rawName,
      startTime: parsedTime > 0 ? parsedTime : msg.ts,
      repeat: 0,
      reminderId: "",
    };
    if (rawText && rawText !== rawName) {
      payload.scheduleText = rawText;
    }
    return payload;
  }
  return {
    title: rawText || "Nhắc hẹn",
    startTime: msg.ts,
    repeat: 0,
    reminderId: "",
  };
}

export function parsePollPayload(
  msg: Pick<MessageDto, "msg_id" | "msg_type" | "attachment_name" | "text">,
): PollDto | null {
  if (!isPollMessage(msg)) return null;
  if (msg.attachment_name?.startsWith(POLL_PREFIX)) {
    try {
      const raw = JSON.parse(msg.attachment_name.slice(POLL_PREFIX.length)) as Partial<PollDto>;
      return {
        poll_id: typeof raw.poll_id === "number" ? raw.poll_id : 0,
        question: (raw.question || "").trim() || "Bình chọn",
        options: Array.isArray(raw.options) ? raw.options : [],
        allow_multi: Boolean(raw.allow_multi),
        allow_add_option: Boolean(raw.allow_add_option),
        is_anonymous: Boolean(raw.is_anonymous),
        expired_time: typeof raw.expired_time === "number" ? raw.expired_time : 0,
        closed: Boolean(raw.closed),
      };
    } catch {
    }
  }
  const synMatch = SYNTHETIC_POLL_MSG_ID_RE.exec((msg.msg_id || "").trim());
  if (!synMatch) {
    return null;
  }
  const parsedId = Number.parseInt(synMatch[1], 10);
  const cleanQuestion = (msg.text || "")
    .replace(/^\[Bình chọn\]\s*/i, "")
    .replace(/^Bình chọn:\s*/i, "")
    .trim();
  return {
    poll_id: Number.isFinite(parsedId) ? parsedId : 0,
    question: cleanQuestion || "Bình chọn",
    options: [],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };
}

export function formatReminderCountdown(
  startTimeMs: number,
  nowMs: number = Date.now(),
  lang: "vi" | "en" | "ko" = "vi",
): string {
  if (!startTimeMs || startTimeMs <= 0) return "";
  const diff = startTimeMs - nowMs;
  if (diff <= -60_000) {
    return lang === "en" ? "Passed" : lang === "ko" ? "지남" : "Đã qua";
  }
  if (diff < 60_000) {
    return lang === "en" ? "Starting soon" : lang === "ko" ? "곧 시작" : "Sắp diễn ra";
  }
  const totalMins = Math.round(diff / 60_000);
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    if (lang === "en") return `In ${days}d${hours > 0 ? ` ${hours}h` : ""}`;
    if (lang === "ko") return `${days}일${hours > 0 ? ` ${hours}시간` : ""} 후`;
    return `Còn ${days} ngày${hours > 0 ? ` ${hours} giờ` : ""}`;
  }
  if (hours > 0) {
    if (lang === "en") return `In ${hours}h${mins > 0 ? ` ${mins}m` : ""}`;
    if (lang === "ko") return `${hours}시간${mins > 0 ? ` ${mins}분` : ""} 후`;
    return `Còn ${hours} giờ${mins > 0 ? ` ${mins} phút` : ""}`;
  }
  if (lang === "en") return `In ${mins}m`;
  if (lang === "ko") return `${mins}분 후`;
  return `Còn ${mins} phút`;
}
