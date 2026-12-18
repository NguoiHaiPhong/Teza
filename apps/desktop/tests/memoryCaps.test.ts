import test from "node:test";
import assert from "node:assert/strict";
import {
  clearResolvedMediaCache,
  getResolvedMediaCacheStats,
  invalidateCachedMediaUrl,
  MAX_MEDIA_CACHE_BYTES,
  MAX_SINGLE_CACHED_MEDIA_BYTES,
  putCachedMediaDataUrl,
  trimResolvedMediaCache,
} from "../src/utils/mediaCache.ts";
import {
  enforceRecordCap,
  setBoundedMapEntry,
  setBoundedRecordEntry,
  trimBoundedMap,
} from "../src/utils/memoryCaps.ts";

test("setBoundedRecordEntry maintains recency order and evicts oldest keys past cap", () => {
  let rec: Record<string, number> = {};
  rec = setBoundedRecordEntry(rec, "a", 1, 3);
  rec = setBoundedRecordEntry(rec, "b", 2, 3);
  rec = setBoundedRecordEntry(rec, "c", 3, 3);
  assert.deepEqual(Object.keys(rec), ["a", "b", "c"]);

  rec = setBoundedRecordEntry(rec, "a", 10, 3);
  assert.deepEqual(Object.keys(rec), ["b", "c", "a"]);
  assert.equal(rec.a, 10);

  rec = setBoundedRecordEntry(rec, "d", 4, 3);
  assert.deepEqual(Object.keys(rec), ["c", "a", "d"]);
});

test("enforceRecordCap keeps active key while dropping oldest entries and returns same reference if under cap", () => {
  const small = { a: 1, b: 2 };
  assert.equal(enforceRecordCap(small, 5, "a"), small);

  const big = { a: 1, b: 2, c: 3, d: 4 };
  const trimmed = enforceRecordCap(big, 2, "a");
  assert.deepEqual(Object.keys(trimmed), ["d", "a"]);
  assert.equal(trimmed.a, 1);
  assert.equal(trimmed.d, 4);

  const single = enforceRecordCap(big, 1, "b");
  assert.deepEqual(Object.keys(single), ["b"]);
});

test("setBoundedMapEntry and trimBoundedMap enforce LRU eviction", () => {
  const m = new Map<string, number>();
  setBoundedMapEntry(m, "k1", 1, 3);
  setBoundedMapEntry(m, "k2", 2, 3);
  setBoundedMapEntry(m, "k3", 3, 3);
  setBoundedMapEntry(m, "k1", 11, 3);
  setBoundedMapEntry(m, "k4", 4, 3);
  assert.deepEqual([...m.keys()], ["k2", "k3", "k1", "k4"].slice(1));
  assert.equal(m.get("k1"), 11);

  const removed = trimBoundedMap(m, 1);
  assert.equal(removed, 2);
  assert.deepEqual([...m.keys()], ["k4"]);
});

test("resolved media cache enforces byte budget, rejects oversized items, and trims accurately", () => {
  clearResolvedMediaCache();
  assert.deepEqual(getResolvedMediaCacheStats(), { count: 0, bytes: 0 });

  const expectedMaxItems = Math.floor(MAX_MEDIA_CACHE_BYTES / (2 * 1024 * 1024));
  const twoMbChars = 1024 * 1024;
  const payload2Mb = "data:image/png;base64," + "A".repeat(twoMbChars - 22);

  for (let i = 0; i < expectedMaxItems + 6; i += 1) {
    assert.equal(putCachedMediaDataUrl(`https://cdn.example.com/img-${i}.png`, payload2Mb), true);
  }
  const stats = getResolvedMediaCacheStats();
  assert.ok(stats.bytes <= MAX_MEDIA_CACHE_BYTES);
  assert.equal(stats.count, expectedMaxItems);

  const giantPayload = "data:image/png;base64," + "B".repeat(MAX_SINGLE_CACHED_MEDIA_BYTES / 2 + 100);
  assert.equal(putCachedMediaDataUrl("https://cdn.example.com/giant.png", giantPayload), false);
  assert.equal(getResolvedMediaCacheStats().count, expectedMaxItems);

  invalidateCachedMediaUrl(`https://cdn.example.com/img-${expectedMaxItems + 5}.png`);
  assert.equal(getResolvedMediaCacheStats().count, expectedMaxItems - 1);

  trimResolvedMediaCache(8 * 1024 * 1024);
  const afterTrim = getResolvedMediaCacheStats();
  assert.ok(afterTrim.bytes <= 8 * 1024 * 1024);
  assert.equal(afterTrim.count, 4);

  clearResolvedMediaCache();
  assert.deepEqual(getResolvedMediaCacheStats(), { count: 0, bytes: 0 });
});
