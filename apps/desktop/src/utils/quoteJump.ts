import type { MessageDto } from "../types.ts";

export interface QuoteJumpHint {
  cliMsgId?: string | null;
  thumbUrl?: string | null;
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

interface MediaUrlMatchKeys {
  full: string;
  path: string;
  uniqueStem: string | null;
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
  const lowerFull = normalized.toLowerCase();
  const withoutFrag = lowerFull.split("#", 1)[0] ?? lowerFull;
  const withoutQuery = withoutFrag.split("?", 1)[0] ?? withoutFrag;

  let path = "";
  const schemeIdx = withoutQuery.indexOf("://");
  if (schemeIdx >= 0) {
    const rest = withoutQuery.slice(schemeIdx + 3);
    const slashIdx = rest.indexOf("/");
    path = slashIdx >= 0 ? rest.slice(slashIdx) : "";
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

  if (!path && !uniqueStem && !lowerFull) return null;
  return { full: lowerFull, path, uniqueStem };
}

function scoreMediaUrlKeys(target: MediaUrlMatchKeys, candidate: MediaUrlMatchKeys): number {
  if (target.full && candidate.full && target.full === candidate.full) {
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

  const targetKeys = extractMediaUrlMatchKeys(hint?.thumbUrl);
  if (!targetKeys) return null;

  const cutoff = hint?.replyTs && hint.replyTs > 0 ? hint.replyTs : 0;
  const passes = cutoff > 0 ? [cutoff, 0] : [0];
  for (const tsLimit of passes) {
    let best: { score: number; ts: number; msg: MessageDto } | null = null;
    for (const m of messages) {
      if (tsLimit > 0 && m.ts > tsLimit) continue;
      let score = 0;
      for (const candidateUrl of [m.thumb_url, m.attachment_url]) {
        const keys = extractMediaUrlMatchKeys(candidateUrl);
        if (!keys) continue;
        const s = scoreMediaUrlKeys(targetKeys, keys);
        if (s > score) score = s;
      }
      if (score === 0) continue;
      if (!best || score > best.score || (score === best.score && m.ts > best.ts)) {
        best = { score, ts: m.ts, msg: m };
      }
    }
    if (best) return best.msg;
  }

  return null;
}
