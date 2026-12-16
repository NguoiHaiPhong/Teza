import type { MessageDto, StickerItem } from "../types.ts";
import { extractStickerIdentity } from "./blockedStickers.ts";

export type StickerAnimMode = "webp" | "sprite" | "static";
export type SpriteSheetLayout = "pending" | "strip" | "single";

export interface SpriteFrameStyle {
  backgroundSize: string;
  backgroundPosition: string;
}

export function isNonSpriteAnimatedStickerUrl(rawUrl: string | null | undefined): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return false;
  const pathOnly = trimmed.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  return pathOnly.endsWith(".gif");
}

export function classifySpriteSheetDimensions(
  naturalWidth: number,
  naturalHeight: number,
  totalFrames: number,
): SpriteSheetLayout {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return "pending";
  }
  const safeFrames =
    Number.isFinite(totalFrames) && totalFrames >= 1 ? Math.floor(totalFrames) : 1;
  if (safeFrames < 2) {
    return "single";
  }
  const aspect = naturalWidth / naturalHeight;
  const frameAspect = aspect / safeFrames;
  if (aspect >= 1.45 && frameAspect >= 0.45 && frameAspect <= 2.2) {
    return "strip";
  }
  return "single";
}

export function clampStickerKeyframe(
  totalFrames: number | undefined,
  fkey: number | undefined,
): number {
  const safeTotal =
    typeof totalFrames === "number" && Number.isFinite(totalFrames) && totalFrames > 0
      ? Math.floor(totalFrames)
      : 1;
  const rawKey =
    typeof fkey === "number" && Number.isFinite(fkey) ? Math.floor(fkey) : 0;
  return Math.max(0, Math.min(safeTotal - 1, rawKey));
}

export function computeSpriteFrameStyle(
  totalFrames: number,
  frameIndex: number,
  size: number,
): SpriteFrameStyle {
  const safeTotal =
    Number.isFinite(totalFrames) && totalFrames >= 1 ? Math.floor(totalFrames) : 1;
  const safeSize = Number.isFinite(size) && size >= 1 ? Math.round(size) : 120;
  const safeIdx = Number.isFinite(frameIndex) ? Math.floor(frameIndex) : 0;
  const clampedFrame = Math.max(0, Math.min(safeTotal - 1, safeIdx));
  const offsetPx = clampedFrame * safeSize;
  return {
    backgroundSize: `${safeSize * safeTotal}px ${safeSize}px`,
    backgroundPosition: offsetPx === 0 ? "0px 0px" : `-${offsetPx}px 0px`,
  };
}

export function resolveStickerAnimMode(
  item?: Pick<
    StickerItem,
    "ext" | "sticker_sprite_url" | "sticker_webp_url" | "total_frames"
  > | null,
): StickerAnimMode {
  if (!item) return "static";
  const spriteUrl = (item.sticker_sprite_url ?? "").trim();
  const webpUrl = (item.sticker_webp_url ?? "").trim();
  if (item.ext === 2 && (spriteUrl || webpUrl)) {
    return "webp";
  }
  if (isNonSpriteAnimatedStickerUrl(spriteUrl)) {
    return "webp";
  }
  const frames =
    typeof item.total_frames === "number" && Number.isFinite(item.total_frames)
      ? Math.floor(item.total_frames)
      : 0;
  if (frames >= 2 && spriteUrl) {
    return "sprite";
  }
  return "static";
}

export function extractStickerIdsFromMessage(
  msg: Pick<MessageDto, "msg_type" | "attachment_name" | "attachment_url">,
): { stickerId: number | null; cateId: number | null } {
  const identity = extractStickerIdentity(msg);
  if (!identity.isSticker) {
    return { stickerId: null, cateId: null };
  }
  const parsedStickerId = identity.stickerId ? Number.parseInt(identity.stickerId, 10) : NaN;
  const parsedCateId = identity.cateId ? Number.parseInt(identity.cateId, 10) : NaN;
  return {
    stickerId: Number.isSafeInteger(parsedStickerId) && parsedStickerId > 0 ? parsedStickerId : null,
    cateId: Number.isSafeInteger(parsedCateId) && parsedCateId > 0 ? parsedCateId : null,
  };
}
