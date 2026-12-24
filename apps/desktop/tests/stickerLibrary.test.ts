import assert from "node:assert/strict";
import test from "node:test";
import type { StickerItem } from "../src/types.ts";
import { createStickerDetailCache } from "../src/utils/stickerCacheCore.ts";
import { promoteRecentSticker, stickerExclusions, stickerPreviewUrls } from "../src/utils/stickerLibrary.ts";
import { normalizeBlockedStickersConfig } from "../src/utils/blockedStickers.ts";

const item = (id: number): StickerItem => ({
  id, cate_id: 123, url: `https://stk.zdn.vn/thumb/${id}.png`, sticker_type: 1,
});

test("picker keeps the latest use first, including before the initial load, without duplicating IDs", () => {
  const first = promoteRecentSticker(null, item(42));
  assert.equal(first[0].category, "Gần đây");
  const existing = Array.from({ length: 40 }, (_, i) => ({ ...item(i + 1), category: "Gần đây" }));
  const next = promoteRecentSticker([...existing, { ...item(42), cate_id: 0 }, item(88)], item(42));
  assert.equal(next[0].id, 42);
  assert.equal(next.filter((s) => s.id === 42).length, 1);
  assert.equal(next.filter((s) => s.category === "Gần đây").length, 40);
  assert.equal(next.at(-1)?.id, 88);
});

test("idle exclusions cover every scope; picker exclusions only match current and global rules", () => {
  const { rules } = normalizeBlockedStickersConfig({ rules: [
    { kind: "sticker", value: "42", scopeThreadId: "a" },
    { kind: "sticker", value: item(99).url },
    { kind: "category", value: "123", scopeThreadId: "b" },
  ] });
  assert.equal(stickerExclusions(rules).allows(item(1)), false);
  const threadA = stickerExclusions(rules, "a");
  assert.equal(threadA.allows(item(42)), false);
  assert.equal(threadA.allows(item(99)), false);
  assert.equal(threadA.allows(item(1)), true);
  assert.equal(stickerExclusions(rules, "b").allows(item(1)), false);
});

test("picker uses the thumbnail, not the sprite or GIF, before replay", () => {
  const sprite = "https://stk.zdn.vn/sprite/77.webp";
  const sticker = { ...item(77), sticker_sprite_url: sprite, total_frames: 16 };
  assert.deepEqual(stickerPreviewUrls(sticker), { preview: item(77).url, sprite });
  assert.equal(stickerPreviewUrls({ ...sticker, url: sprite }).preview, "");
  assert.equal(stickerPreviewUrls({ ...sticker, url: "https://stk.zdn.vn/77.gif?x=1" }, item(77).url).preview, item(77).url);
});

test("prior account responses cannot re-seed the sticker cache after logout", async () => {
  let deliver!: (value: StickerItem) => void;
  const cache = createStickerDetailCache(() => new Promise((resolve) => { deliver = resolve; }));
  const pending = cache.fetchStickerDetailCached(42);
  await Promise.resolve();
  cache.clearStickerDetailCache();
  const current = { ...item(42), cate_id: 9 };
  cache.seedStickerDetailCache([current], { hydrated: true });
  deliver(item(42));
  assert.equal(await pending, null);
  assert.equal(cache.getCachedStickerDetail(42), current);
});
