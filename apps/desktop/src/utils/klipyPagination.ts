import type { KlipyMediaItem } from "../types.ts";

export const KLIPY_PAGE_SIZE = 24;
export const KLIPY_MAX_PAGES = 20;
export const LIBRARY_PAGE_STEP = 120;
export const LIBRARY_MAX_LIMIT = 500;

export function klipyItemUniqueKey(item: Pick<KlipyMediaItem, "kind" | "id" | "url">): string {
  const id = (item.id || "").trim();
  return `${item.kind}:${id || item.url}`;
}

export function mergeKlipyPageItems(
  existing: readonly KlipyMediaItem[],
  incoming: readonly KlipyMediaItem[],
): { items: KlipyMediaItem[]; addedCount: number } {
  if (incoming.length === 0) {
    return { items: existing.slice(), addedCount: 0 };
  }
  const seen = new Set<string>();
  const out: KlipyMediaItem[] = [];
  for (const item of existing) {
    const key = klipyItemUniqueKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  let addedCount = 0;
  for (const item of incoming) {
    const key = klipyItemUniqueKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    addedCount += 1;
  }
  return { items: out, addedCount };
}

export function shouldTriggerScrollLoadMore(metrics: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  thresholdPx?: number;
}): boolean {
  const threshold = metrics.thresholdPx ?? 96;
  if (metrics.scrollHeight <= 0 || metrics.clientHeight <= 0) return false;
  return metrics.scrollHeight - (metrics.scrollTop + metrics.clientHeight) <= threshold;
}

export function nextLibraryLimit(currentLimit: number): number {
  return Math.min(LIBRARY_MAX_LIMIT, Math.max(LIBRARY_PAGE_STEP, currentLimit) + LIBRARY_PAGE_STEP);
}
