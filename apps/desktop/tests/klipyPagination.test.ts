import test from "node:test";
import assert from "node:assert/strict";
import type { KlipyMediaItem } from "../src/types.ts";
import {
  klipyItemUniqueKey,
  LIBRARY_MAX_LIMIT,
  LIBRARY_PAGE_STEP,
  mergeKlipyPageItems,
  nextLibraryLimit,
  shouldTriggerScrollLoadMore,
} from "../src/utils/klipyPagination.ts";

function makeItem(id: string, kind: KlipyMediaItem["kind"] = "gif"): KlipyMediaItem {
  return {
    id,
    slug: `slug-${id}`,
    title: `Title ${id}`,
    kind,
    url: `https://static.klipy.com/${kind}/${id}.gif`,
    preview_url: `https://static.klipy.com/${kind}/${id}.webp`,
    width: 220,
    height: 180,
    byte_size: 40_000,
  };
}

test("mergeKlipyPageItems appends new pages and deduplicates overlapping items", () => {
  const page1 = mergeKlipyPageItems([], [makeItem("1"), makeItem("2"), makeItem("2")]);
  assert.equal(page1.addedCount, 2);
  assert.deepEqual(
    page1.items.map((x) => x.id),
    ["1", "2"],
  );

  const page2 = mergeKlipyPageItems(page1.items, [makeItem("2"), makeItem("3"), makeItem("4")]);
  assert.equal(page2.addedCount, 2);
  assert.deepEqual(
    page2.items.map((x) => x.id),
    ["1", "2", "3", "4"],
  );

  // Same ID under different media kinds stays distinct
  const mixed = mergeKlipyPageItems(page2.items, [makeItem("1", "sticker")]);
  assert.equal(mixed.addedCount, 1);
  assert.equal(klipyItemUniqueKey(mixed.items[0]), "gif:1");
  assert.equal(klipyItemUniqueKey(mixed.items[4]), "sticker:1");

  // Pure duplicate page reports addedCount = 0 so pagination stops cleanly
  const dup = mergeKlipyPageItems(page2.items, [makeItem("1"), makeItem("4")]);
  assert.equal(dup.addedCount, 0);
  assert.equal(dup.items.length, 4);
});

test("shouldTriggerScrollLoadMore fires only near the scroll bottom", () => {
  assert.equal(
    shouldTriggerScrollLoadMore({ scrollTop: 0, clientHeight: 208, scrollHeight: 1200 }),
    false,
  );
  assert.equal(
    shouldTriggerScrollLoadMore({ scrollTop: 850, clientHeight: 208, scrollHeight: 1200 }),
    false,
  );
  assert.equal(
    shouldTriggerScrollLoadMore({ scrollTop: 900, clientHeight: 208, scrollHeight: 1200 }),
    true,
  );
  assert.equal(
    shouldTriggerScrollLoadMore({ scrollTop: 992, clientHeight: 208, scrollHeight: 1200 }),
    true,
  );
  assert.equal(
    shouldTriggerScrollLoadMore({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 }),
    false,
  );
});

test("nextLibraryLimit steps cleanly up to LIBRARY_MAX_LIMIT", () => {
  assert.equal(nextLibraryLimit(LIBRARY_PAGE_STEP), 240);
  assert.equal(nextLibraryLimit(240), 360);
  assert.equal(nextLibraryLimit(480), LIBRARY_MAX_LIMIT);
  assert.equal(nextLibraryLimit(LIBRARY_MAX_LIMIT), LIBRARY_MAX_LIMIT);
});
