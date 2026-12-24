import type { StickerItem } from "../types.ts";

const MAX_STICKER_DETAIL_CACHE = 800;
const FAILED_RETRY_COOLDOWN_MS = 60_000;

export interface SeedStickerCacheOptions {
  hydrated?: boolean;
}

export function hasStickerAnimMeta(item: StickerItem | null | undefined): boolean {
  if (!item) return false;
  return Boolean(
    (item.sticker_sprite_url ?? "").trim() ||
      (item.sticker_webp_url ?? "").trim() ||
      (typeof item.total_frames === "number" && item.total_frames > 0) ||
      (typeof item.ext === "number" && item.ext > 0),
  );
}

export function createStickerDetailCache(
  fetchDetail: (stickerId: number) => Promise<StickerItem | null | undefined>,
  opts?: {
    maxEntries?: number;
    failedRetryCooldownMs?: number;
    now?: () => number;
  },
) {
  const maxEntries = opts?.maxEntries ?? MAX_STICKER_DETAIL_CACHE;
  const failedRetryCooldownMs = opts?.failedRetryCooldownMs ?? FAILED_RETRY_COOLDOWN_MS;
  const now = opts?.now ?? (() => Date.now());

  const stickerDetailCache = new Map<number, StickerItem>();
  const hydratedStickerIds = new Set<number>();
  const inFlightRequests = new Map<number, Promise<StickerItem | null>>();
  const failedLookupTimestamps = new Map<number, number>();
  let generation = 0;

  function clearStickerDetailCache(): void {
    generation += 1;
    stickerDetailCache.clear();
    hydratedStickerIds.clear();
    inFlightRequests.clear();
    failedLookupTimestamps.clear();
  }

  function seedStickerDetailCache(
    items: ReadonlyArray<StickerItem>,
    seedOpts?: SeedStickerCacheOptions,
  ): void {
    const explicitlyHydrated = Boolean(seedOpts?.hydrated);
    for (const item of items) {
      if (!item || !Number.isSafeInteger(item.id) || item.id <= 0) continue;
      const itemHasMeta = hasStickerAnimMeta(item);
      if (!explicitlyHydrated && !itemHasMeta) {
        continue;
      }
      const prev = stickerDetailCache.get(item.id);
      if (prev && hasStickerAnimMeta(prev) && !itemHasMeta) {
        if (explicitlyHydrated) {
          hydratedStickerIds.add(item.id);
        }
        continue;
      }
      if (stickerDetailCache.size >= maxEntries && !prev) {
        const oldestKey = stickerDetailCache.keys().next().value;
        if (oldestKey !== undefined) {
          stickerDetailCache.delete(oldestKey);
          hydratedStickerIds.delete(oldestKey);
        }
      }
      stickerDetailCache.set(item.id, item);
      hydratedStickerIds.add(item.id);
      failedLookupTimestamps.delete(item.id);
    }
  }

  function getCachedStickerDetail(stickerId: number | null | undefined): StickerItem | null {
    if (!stickerId || !Number.isSafeInteger(stickerId) || stickerId <= 0) return null;
    const hit = stickerDetailCache.get(stickerId) ?? null;
    if (hit) {
      stickerDetailCache.delete(stickerId);
      stickerDetailCache.set(stickerId, hit);
    }
    return hit;
  }

  function isStickerDetailHydrated(stickerId: number | null | undefined): boolean {
    if (!stickerId || !Number.isSafeInteger(stickerId) || stickerId <= 0) return false;
    return hydratedStickerIds.has(stickerId);
  }

  async function fetchStickerDetailCached(stickerId: number): Promise<StickerItem | null> {
    if (!Number.isSafeInteger(stickerId) || stickerId <= 0) return null;

    const cached = getCachedStickerDetail(stickerId);
    if (hydratedStickerIds.has(stickerId) && cached) {
      return cached;
    }

    const lastFail = failedLookupTimestamps.get(stickerId);
    if (lastFail !== undefined && now() - lastFail < failedRetryCooldownMs) {
      return cached;
    }

    const pending = inFlightRequests.get(stickerId);
    if (pending) return pending;

    const started = generation;
    const promise = Promise.resolve()
      .then(() => started === generation ? fetchDetail(stickerId) : null)
      .then((detail) => {
        if (started !== generation) return null;
        if (detail && detail.id > 0) {
          seedStickerDetailCache([detail], { hydrated: true });
          return getCachedStickerDetail(detail.id) ?? detail;
        }
        return cached;
      })
      .catch(() => {
        if (started !== generation) return null;
        failedLookupTimestamps.set(stickerId, now());
        return cached;
      })
      .finally(() => {
        if (started === generation) inFlightRequests.delete(stickerId);
      });

    inFlightRequests.set(stickerId, promise);
    return promise;
  }

  return {
    seedStickerDetailCache,
    clearStickerDetailCache,
    getCachedStickerDetail,
    isStickerDetailHydrated,
    fetchStickerDetailCached,
  };
}
