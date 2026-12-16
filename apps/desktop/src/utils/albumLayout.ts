import type { MessageDto } from "../types.ts";
import {
  isBlobUrl,
  isDataImageUrl,
  isExternalLinkMessage,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
} from "./mediaCache.ts";
import { getDisplayBodyText } from "./threadState.ts";
import { isSpecialCardAttachmentName } from "./specialCards.ts";

export const MAX_ALBUM_SIZE = 10;

export const ALBUM_GROUP_WINDOW_MS = 90_000;

export interface AlbumTileCorners {
  tl: boolean;
  tr: boolean;
  br: boolean;
  bl: boolean;
}

export interface AlbumTileSpec {
  index: number;
  colStart: number;
  colSpan: number;
  rowStart: number;
  rowSpan: number;
  heightPx: number;
  corners: AlbumTileCorners;
}

export interface AlbumMosaicLayout {
  columns: number;
  rows: number;
  tiles: AlbumTileSpec[];
}

export type TimelineEntry =
  | {
      kind: "message";
      msg: MessageDto;
      index: number;
    }
  | {
      kind: "album";
      id: string;
      messages: MessageDto[];
      firstIndex: number;
      lastIndex: number;
    };

export interface AlbumGroupingOptions {
  firstUnreadMsgId?: string | null;
  unreadDividerCount?: number;
  replyCountByMsg?: Record<string, number>;
  dayKeyFn?: (ts: number) => string;
}

function defaultDayKey(ts: number): string {
  const d = new Date(ts > 1e12 ? ts : ts * 1000);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function isStickerOrAnimatedGif(msg: MessageDto, normalizedUrl: string): boolean {
  const t = (msg.msg_type || "").toLowerCase();
  if (t.includes("sticker") || t === "4" || t === "13" || t === "35" || t === "36") return true;
  if (t.includes("gif") || t === "7" || t === "49" || /\.gif(\?|$)/i.test(normalizedUrl)) return true;
  return false;
}

export function isAlbumPhotoCandidate(
  msg: MessageDto,
  replyCount = 0,
  allowCaptionForGroupedLayout = false,
): boolean {
  if (
    msg.is_recalled ||
    msg.is_pinned ||
    Boolean(msg.send_status) ||
    Boolean(msg.quote) ||
    replyCount > 0
  ) {
    return false;
  }
  const normalizedUrl = normalizeMediaRequestUrl(msg.attachment_url);
  if (!normalizedUrl) return false;
  if (isSpecialCardAttachmentName(msg.attachment_name)) return false;
  if (isExternalLinkMessage(msg)) return false;
  if (isStickerOrAnimatedGif(msg, normalizedUrl)) return false;

  const t = (msg.msg_type || "").toLowerCase();
  if (
    t.includes("voice") ||
    t === "3" ||
    t === "31" ||
    t.includes("video") ||
    t === "18" ||
    t === "44"
  ) {
    return false;
  }

  const isPhotoUrl =
    t.includes("photo") ||
    t === "2" ||
    t === "11" ||
    t === "32" ||
    t.includes("doodle") ||
    t === "5" ||
    t === "37" ||
    isDataImageUrl(normalizedUrl) ||
    (isRemoteMediaUrl(normalizedUrl) && /\.(png|jpe?g|webp|bmp)(\?|$)/i.test(normalizedUrl));

  if (!isPhotoUrl) return false;
  if (!isRemoteMediaUrl(normalizedUrl) && !isDataImageUrl(normalizedUrl) && !isBlobUrl(normalizedUrl)) {
    return false;
  }

  if (!allowCaptionForGroupedLayout && getDisplayBodyText(msg).trim().length > 0) {
    return false;
  }

  return true;
}

function normalizedGroupLayoutId(msg: MessageDto): string | null {
  const raw = (msg.group_layout_id ?? "").trim();
  return raw && raw !== "0" ? raw : null;
}

export function groupTimelineEntries(
  messages: readonly MessageDto[],
  options: AlbumGroupingOptions = {},
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const dayKeyFn = options.dayKeyFn ?? defaultDayKey;
  const firstUnreadMsgId =
    options.unreadDividerCount && options.unreadDividerCount > 0
      ? options.firstUnreadMsgId ?? null
      : null;
  const replyCountByMsg = options.replyCountByMsg;

  let i = 0;
  while (i < messages.length) {
    const start = messages[i];
    const startReplyCount = replyCountByMsg?.[start.msg_id] ?? 0;
    const startLayoutId = normalizedGroupLayoutId(start);
    const nextLayoutId =
      i + 1 < messages.length ? normalizedGroupLayoutId(messages[i + 1]) : null;
    const isExplicitLayoutGroup = Boolean(startLayoutId && nextLayoutId === startLayoutId);

    if (!isAlbumPhotoCandidate(start, startReplyCount, isExplicitLayoutGroup)) {
      entries.push({ kind: "message", msg: start, index: i });
      i += 1;
      continue;
    }

    const run: MessageDto[] = [start];
    let j = i + 1;
    while (j < messages.length && run.length < MAX_ALBUM_SIZE) {
      const prev = run[run.length - 1];
      const cand = messages[j];
      if (firstUnreadMsgId && cand.msg_id === firstUnreadMsgId) break;
      if (cand.sender_id !== prev.sender_id || cand.is_outgoing !== prev.is_outgoing) break;

      const candLayoutId = normalizedGroupLayoutId(cand);
      const sameExplicitLayout = Boolean(startLayoutId && candLayoutId === startLayoutId);
      if (isExplicitLayoutGroup) {
        if (!sameExplicitLayout) break;
      } else {
        if (candLayoutId) break;
        if (dayKeyFn(prev.ts) !== dayKeyFn(cand.ts)) break;
        if (cand.ts - prev.ts > ALBUM_GROUP_WINDOW_MS || cand.ts < prev.ts) break;
      }

      const candReplyCount = replyCountByMsg?.[cand.msg_id] ?? 0;
      if (!isAlbumPhotoCandidate(cand, candReplyCount, sameExplicitLayout)) break;

      run.push(cand);
      j += 1;
    }

    if (run.length >= 2) {
      entries.push({
        kind: "album",
        id: `album-${start.msg_id}`,
        messages: run,
        firstIndex: i,
        lastIndex: j - 1,
      });
    } else {
      entries.push({ kind: "message", msg: start, index: i });
    }
    i = j;
  }

  return entries;
}

interface RawTileDef {
  colStart: number;
  colSpan: number;
  rowStart: number;
  rowSpan: number;
  heightPx: number;
}

function finalizeLayout(columns: number, rows: number, raw: RawTileDef[]): AlbumMosaicLayout {
  const tiles: AlbumTileSpec[] = raw.map((tile, index) => {
    const touchesTop = tile.rowStart === 1;
    const touchesBottom = tile.rowStart + tile.rowSpan - 1 === rows;
    const touchesLeft = tile.colStart === 1;
    const touchesRight = tile.colStart + tile.colSpan - 1 === columns;
    return {
      index,
      ...tile,
      corners: {
        tl: touchesTop && touchesLeft,
        tr: touchesTop && touchesRight,
        br: touchesBottom && touchesRight,
        bl: touchesBottom && touchesLeft,
      },
    };
  });
  return { columns, rows, tiles };
}

function buildRowBandSpecs(rowSizes: number[], rowHeightPx: number): AlbumMosaicLayout {
  const columns = 6;
  const rows = rowSizes.length;
  const raw: RawTileDef[] = [];
  rowSizes.forEach((countInRow, rowIdx) => {
    const span = Math.floor(columns / countInRow);
    for (let c = 0; c < countInRow; c += 1) {
      raw.push({
        colStart: 1 + c * span,
        colSpan: span,
        rowStart: rowIdx + 1,
        rowSpan: 1,
        heightPx: rowHeightPx,
      });
    }
  });
  return finalizeLayout(columns, rows, raw);
}

export function computeAlbumMosaicLayout(photoCount: number): AlbumMosaicLayout {
  const n = Math.max(1, Math.min(MAX_ALBUM_SIZE, Math.floor(photoCount)));

  switch (n) {
    case 1:
      return finalizeLayout(1, 1, [
        { colStart: 1, colSpan: 1, rowStart: 1, rowSpan: 1, heightPx: 240 },
      ]);
    case 2:
      return finalizeLayout(2, 1, [
        { colStart: 1, colSpan: 1, rowStart: 1, rowSpan: 1, heightPx: 196 },
        { colStart: 2, colSpan: 1, rowStart: 1, rowSpan: 1, heightPx: 196 },
      ]);
    case 3:
      return finalizeLayout(3, 2, [
        { colStart: 1, colSpan: 2, rowStart: 1, rowSpan: 2, heightPx: 256 },
        { colStart: 3, colSpan: 1, rowStart: 1, rowSpan: 1, heightPx: 126 },
        { colStart: 3, colSpan: 1, rowStart: 2, rowSpan: 1, heightPx: 126 },
      ]);
    case 4:
      return finalizeLayout(2, 2, [
        { colStart: 1, colSpan: 1, rowStart: 1, rowSpan: 1, heightPx: 152 },
        { colStart: 2, colSpan: 1, rowStart: 1, rowSpan: 1, heightPx: 152 },
        { colStart: 1, colSpan: 1, rowStart: 2, rowSpan: 1, heightPx: 152 },
        { colStart: 2, colSpan: 1, rowStart: 2, rowSpan: 1, heightPx: 152 },
      ]);
    case 5:
      return buildRowBandSpecs([2, 3], 136);
    case 6:
      return buildRowBandSpecs([3, 3], 124);
    case 7:
      return buildRowBandSpecs([2, 2, 3], 116);
    case 8:
      return buildRowBandSpecs([2, 3, 3], 114);
    case 9:
      return buildRowBandSpecs([3, 3, 3], 112);
    case 10:
    default:
      return buildRowBandSpecs([2, 2, 3, 3], 104);
  }
}

export function buildAlbumTileBorderRadius(
  corners: AlbumTileCorners,
  outerPx = 12,
  innerPx = 3,
): string {
  const tl = corners.tl ? outerPx : innerPx;
  const tr = corners.tr ? outerPx : innerPx;
  const br = corners.br ? outerPx : innerPx;
  const bl = corners.bl ? outerPx : innerPx;
  return `${tl}px ${tr}px ${br}px ${bl}px`;
}
