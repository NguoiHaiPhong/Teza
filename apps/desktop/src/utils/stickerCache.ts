import { bridge } from "../bridge";
import {
  createStickerDetailCache,
  hasStickerAnimMeta,
  type SeedStickerCacheOptions,
} from "./stickerCacheCore";

const defaultStickerCache = createStickerDetailCache((stickerId) =>
  bridge.stickerDetailGet(stickerId),
);

export { hasStickerAnimMeta, type SeedStickerCacheOptions };

export const clearStickerDetailCache = defaultStickerCache.clearStickerDetailCache;
export const seedStickerDetailCache = defaultStickerCache.seedStickerDetailCache;
export const getCachedStickerDetail = defaultStickerCache.getCachedStickerDetail;
export const isStickerDetailHydrated = defaultStickerCache.isStickerDetailHydrated;
export const fetchStickerDetailCached = defaultStickerCache.fetchStickerDetailCached;
