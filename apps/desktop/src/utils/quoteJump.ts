import type { MessageDto } from "../types.ts";

export interface QuoteJumpHint {
  cliMsgId?: string | null;
  thumbUrl?: string | null;
  attachmentUrl?: string | null;
  textHint?: string | null;
  targetTs?: number | null;
  replyTs?: number | null;
}

const GENERIC_MEDIA_STEMS = new Set([
  "photo.jpg",
  "photo.jpeg",
  "photo.png",
  "photo.webp",
  "image.jpg",
  "image.jpeg",
  "image.png",
  "image.webp",
  "thumb.jpg",
  "thumb.jpeg",
  "thumb.png",
  "thumbnail.jpg",
  "thumbnail.jpeg",
  "thumbnail.png",
  "media.jpg",
  "media.png",
  "default.jpg",
  "default.png",
]);

const GENERIC_TEXT_HINTS = new Set([
  "",
  "[hình ảnh]",
  "[ảnh]",
  "[photo]",
  "[image]",
  "[video]",
  "[tập tin]",
  "[tệp]",
  "[file]",
  "[tin nhắn thoại]",
  "[voice]",
  "[nhãn dán]",
  "[sticker]",
  "[liên kết]",
  "[link]",
  "[ảnh gif]",
  "[gif]",
  "[tin nhắn đính kèm]",
  "[tệp đính kèm]",
  "[đính kèm]",
  "[attachment]",
]);

interface MediaUrlMatchKeys {
  full: string;
  hostAndPath: string;
  path: string;
  uniqueStem: string | null;
}

export function extractHttpUrlsFromText(text: string | null | undefined): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  const out: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)\]}]+$/g, "").trim();
    if (cleaned.length >= 10 && !out.includes(cleaned)) {
      out.push(cleaned);
    }
  }
  return out;
}

function normalizeHintText(raw: string | null | undefined): string {
  return (raw || "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function buildJumpHintFromMessage(item: {
  cli_msg_id?: string | null;
  thumb_url?: string | null;
  attachment_url?: string | null;
  attachment_name?: string | null;
  text?: string | null;
  ts?: number | null;
}): QuoteJumpHint {
  const textUrl =
    extractHttpUrlsFromText(item.text)[0] ??
    extractHttpUrlsFromText(item.attachment_name)[0] ??
    null;
  const attachmentUrl = (item.attachment_url || "").trim() || textUrl;
  const textHint = (item.text || "").trim() || (item.attachment_name || "").trim() || null;
  return {
    cliMsgId: (item.cli_msg_id || "").trim() || null,
    thumbUrl: (item.thumb_url || "").trim() || null,
    attachmentUrl,
    textHint,
    targetTs: item.ts && item.ts > 0 ? item.ts : null,
  };
}

export function extractMediaUrlMatchKeys(raw: string | null | undefined): MediaUrlMatchKeys | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  let normalized = trimmed;
  if (normalized.startsWith("//")) {
    normalized = `https:${normalized}`;
  } else if (normalized.startsWith("http://")) {
    normalized = `https://${normalized.slice("http://".length)}`;
  }
  let lowerFull = normalized.toLowerCase();
  const schemeIdxFull = lowerFull.indexOf("://");
  if (schemeIdxFull >= 0) {
    const rest = lowerFull.slice(schemeIdxFull + 3);
    if (rest.startsWith("www.")) {
      lowerFull = `${lowerFull.slice(0, schemeIdxFull)}://${rest.slice(4)}`;
    }
  }
  while (lowerFull.endsWith("/") && lowerFull.length > 9) {
    lowerFull = lowerFull.slice(0, -1);
  }
  const withoutFrag = lowerFull.split("#", 1)[0] ?? lowerFull;
  const withoutQuery = (withoutFrag.split("?", 1)[0] ?? withoutFrag).replace(/\/+$/, "");

  let hostAndPath = "";
  let path = "";
  const schemeIdx = withoutQuery.indexOf("://");
  if (schemeIdx >= 0) {
    const rest = withoutQuery.slice(schemeIdx + 3).replace(/^www\./, "").replace(/\/+$/, "");
    hostAndPath = rest;
    const slashIdx = rest.indexOf("/");
    path = slashIdx >= 0 ? rest.slice(slashIdx).replace(/\/+$/, "") : "";
  } else if (withoutQuery.startsWith("/")) {
    path = withoutQuery;
  }

  let uniqueStem: string | null = null;
  if (path) {
    const segments = path.split("/").filter(Boolean);
    const last = segments[segments.length - 1] ?? "";
    if (last.length >= 14 && !GENERIC_MEDIA_STEMS.has(last)) {
      uniqueStem = last;
    }
  }

  if (!path && !uniqueStem && !hostAndPath && !lowerFull) return null;
  return { full: lowerFull, hostAndPath, path, uniqueStem };
}

function scoreMediaUrlKeys(target: MediaUrlMatchKeys, candidate: MediaUrlMatchKeys): number {
  if (target.full && candidate.full && target.full === candidate.full) {
    return 4;
  }
  if (
    target.hostAndPath &&
    candidate.hostAndPath &&
    target.hostAndPath === candidate.hostAndPath &&
    (target.hostAndPath.includes(".") || target.hostAndPath.includes(":"))
  ) {
    return 3;
  }
  if (target.path.length >= 8 && target.path === candidate.path) {
    return 2;
  }
  if (target.uniqueStem && candidate.uniqueStem && target.uniqueStem === candidate.uniqueStem) {
    return 1;
  }
  return 0;
}

function scoreMessageAgainstHints(
  m: MessageDto,
  targetUrlKeys: readonly MediaUrlMatchKeys[],
  normTextHint: string,
): number {
  let bestUrlScore = 0;
  if (targetUrlKeys.length > 0) {
    const candidateUrls: string[] = [];
    if (m.thumb_url) candidateUrls.push(m.thumb_url);
    if (m.attachment_url) candidateUrls.push(m.attachment_url);
    if (m.attachment_name && /https?:\/\//i.test(m.attachment_name)) {
      candidateUrls.push(...extractHttpUrlsFromText(m.attachment_name));
    }
    if (m.text && /https?:\/\//i.test(m.text)) {
      candidateUrls.push(...extractHttpUrlsFromText(m.text));
    }
    for (const rawUrl of candidateUrls) {
      const keys = extractMediaUrlMatchKeys(rawUrl);
      if (!keys) continue;
      for (const tk of targetUrlKeys) {
        const s = scoreMediaUrlKeys(tk, keys);
        if (s > bestUrlScore) bestUrlScore = s;
      }
    }
  }
  if (bestUrlScore > 0) {
    return bestUrlScore + 4;
  }
  if (normTextHint) {
    for (const rawField of [m.text, m.attachment_name, m.attachment_url]) {
      const fieldNorm = normalizeHintText(rawField);
      if (!fieldNorm) continue;
      if (fieldNorm === normTextHint) return 3;
      if (
        normTextHint.length >= 6 &&
        (fieldNorm.includes(normTextHint) || normTextHint.includes(fieldNorm))
      ) {
        return 2;
      }
    }
  }
  return 0;
}

export function resolveLocalQuoteTarget(
  messages: readonly MessageDto[],
  msgId: string,
  hint?: QuoteJumpHint,
): MessageDto | null {
  const targetId = (msgId || "").trim();
  const cleanCli = (hint?.cliMsgId || "").trim();

  if (targetId && targetId !== "0") {
    const byMsgId = messages.find((m) => m.msg_id === targetId);
    if (byMsgId) return byMsgId;
    const byCliFromTarget = messages.find((m) => m.cli_msg_id === targetId);
    if (byCliFromTarget) return byCliFromTarget;
  }

  if (cleanCli && cleanCli !== "0") {
    const byHintCli = messages.find((m) => m.msg_id === cleanCli || m.cli_msg_id === cleanCli);
    if (byHintCli) return byHintCli;
  }

  const targetUrlKeys: MediaUrlMatchKeys[] = [];
  const pushUrl = (raw?: string | null) => {
    const k = extractMediaUrlMatchKeys(raw);
    if (k && !targetUrlKeys.some((existing) => existing.full === k.full)) {
      targetUrlKeys.push(k);
    }
  };
  pushUrl(hint?.thumbUrl);
  pushUrl(hint?.attachmentUrl);
  for (const u of extractHttpUrlsFromText(hint?.textHint)) {
    pushUrl(u);
  }

  const rawNormHint = normalizeHintText(hint?.textHint);
  const normTextHint = GENERIC_TEXT_HINTS.has(rawNormHint) ? "" : rawNormHint;
  const targetTs =
    hint?.targetTs && hint.targetTs >= 1_000_000_000_000 ? hint.targetTs : 0;

  if (targetUrlKeys.length === 0 && !normTextHint && targetTs === 0) {
    return null;
  }

  if (targetTs > 0) {
    let best: { score: number; delta: number; msg: MessageDto } | null = null;
    for (const m of messages) {
      const delta = Math.abs(m.ts - targetTs);
      if (delta > 5_000) continue;
      const hintScore = scoreMessageAgainstHints(m, targetUrlKeys, normTextHint);
      const score =
        hintScore > 0
          ? hintScore
          : delta <= 1_000 && targetUrlKeys.length === 0 && !normTextHint
            ? 1
            : 0;
      if (score === 0) continue;
      if (!best || score > best.score || (score === best.score && delta < best.delta)) {
        best = { score, delta, msg: m };
      }
    }
    if (best) return best.msg;
  }

  if (targetUrlKeys.length === 0 && !normTextHint) {
    return null;
  }

  const cutoff = hint?.replyTs && hint.replyTs > 0 ? hint.replyTs : 0;
  const passes = cutoff > 0 ? [cutoff, 0] : [0];
  for (const tsLimit of passes) {
    let best: { score: number; ts: number; msg: MessageDto } | null = null;
    for (const m of messages) {
      if (tsLimit > 0 && m.ts > tsLimit) continue;
      const score = scoreMessageAgainstHints(m, targetUrlKeys, normTextHint);
      if (score === 0) continue;
      if (!best || score > best.score || (score === best.score && m.ts > best.ts)) {
        best = { score, ts: m.ts, msg: m };
      }
    }
    if (best) return best.msg;
  }

  return null;
}
