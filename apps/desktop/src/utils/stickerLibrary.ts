import type { StickerItem } from "../types.ts";
import type { BlockedStickerRule } from "./blockedStickers.ts";
import { normalizeStickerFallbackUrl } from "./blockedStickers.ts";

export const STICKER_FIRST_VIEW = 12;

export function stickerExclusions(rules: readonly BlockedStickerRule[], threadId?: string) {
  const stickers = new Set<string>();
  const packs = new Set<number>();
  for (const rule of rules) {
    if (threadId !== undefined && rule.scopeThreadId && rule.scopeThreadId !== threadId) continue;
    if (rule.kind === "category") packs.add(Number(rule.value));
    else stickers.add(rule.value);
  }
  return {
    stickers,
    packs,
    allows(item: StickerItem) {
      return !packs.has(item.cate_id) && !stickers.has(String(item.id)) &&
        (!stickers.size || !stickers.has(normalizeStickerFallbackUrl(item.url) ?? item.url));
    },
  };
}

export function promoteRecentSticker(previous: StickerItem[] | null, item: StickerItem): StickerItem[] {
  let recent = 1;
  return [
    { ...item, category: "Gần đây" },
    ...(previous ?? []).filter((s) => {
      if (s.id === item.id) return false;
      return s.category !== "Gần đây" || ++recent <= 40;
    }),
  ];
}

export function stickerPreviewUrls(item: StickerItem | null | undefined, fallbackUrl?: string) {
  const sprite = item?.sticker_sprite_url?.trim() ?? "";
  const preview = [item?.url, fallbackUrl, item?.sticker_webp_url]
    .find((url) => url && url !== sprite && !/\.gif(?:$|[?#])/i.test(url));
  return { sprite, preview: preview ?? "" };
}
