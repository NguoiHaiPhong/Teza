import test from "node:test";
import assert from "node:assert/strict";
import { buildTezaMediaUrl } from "../src/utils/mediaCache.ts";
import {
  clearLoadedFullPhotos,
  DEFAULT_NETWORK_HEALTH,
  getNetworkHealthState,
  isFullPhotoLoaded,
  markFullPhotoLoaded,
  MAX_LOADED_FULL_PHOTOS,
  resolvePhotoBubbleStrategy,
  setNetworkHealthState,
  subscribeNetworkHealth,
} from "../src/utils/networkHealth.ts";

test("resolvePhotoBubbleStrategy uses 2-stage progressive load on normal network and thumb-only on slow network", () => {
  const full = "https://f1.zdn.vn/full.jpg";
  const thumb = "https://f1.zdn.vn/thumb.jpg";

  const normal = resolvePhotoBubbleStrategy({
    fullUrl: full,
    thumbUrl: thumb,
    isSlowNetwork: false,
    fullAlreadyCached: false,
  });
  assert.deepEqual(normal, {
    initialUrl: thumb,
    initialKind: "thumb",
    upgradeUrl: full,
    usingThumbOnly: false,
  });

  const slow = resolvePhotoBubbleStrategy({
    fullUrl: full,
    thumbUrl: thumb,
    isSlowNetwork: true,
    fullAlreadyCached: false,
  });
  assert.deepEqual(slow, {
    initialUrl: thumb,
    initialKind: "thumb",
    upgradeUrl: null,
    usingThumbOnly: true,
  });

  const cached = resolvePhotoBubbleStrategy({
    fullUrl: full,
    thumbUrl: thumb,
    isSlowNetwork: true,
    fullAlreadyCached: true,
  });
  assert.deepEqual(cached, {
    initialUrl: full,
    initialKind: "image",
    upgradeUrl: null,
    usingThumbOnly: false,
  });
});

test("resolvePhotoBubbleStrategy bypasses thumb for GIF, doodle, identical URL, or local previews", () => {
  const full = "https://f1.zdn.vn/anim.gif";
  const thumb = "https://f1.zdn.vn/anim_t.jpg";

  const gif = resolvePhotoBubbleStrategy({
    fullUrl: full,
    thumbUrl: thumb,
    isGif: true,
    isSlowNetwork: true,
    fullAlreadyCached: false,
  });
  assert.equal(gif.initialUrl, full);
  assert.equal(gif.initialKind, "image");
  assert.equal(gif.upgradeUrl, null);
  assert.equal(gif.usingThumbOnly, false);

  const doodle = resolvePhotoBubbleStrategy({
    fullUrl: "https://f1.zdn.vn/doodle.png",
    thumbUrl: "https://f1.zdn.vn/doodle_t.png",
    isDoodle: true,
    isSlowNetwork: true,
    fullAlreadyCached: false,
  });
  assert.equal(doodle.initialUrl, "https://f1.zdn.vn/doodle.png");
  assert.equal(doodle.usingThumbOnly, false);

  const same = resolvePhotoBubbleStrategy({
    fullUrl: "https://f1.zdn.vn/only.jpg",
    thumbUrl: "https://f1.zdn.vn/only.jpg",
    isSlowNetwork: true,
    fullAlreadyCached: false,
  });
  assert.equal(same.initialUrl, "https://f1.zdn.vn/only.jpg");
  assert.equal(same.upgradeUrl, null);

  const localBlob = resolvePhotoBubbleStrategy({
    fullUrl: "blob:http://localhost/abc",
    thumbUrl: "https://f1.zdn.vn/t.jpg",
    isSlowNetwork: true,
    fullAlreadyCached: false,
  });
  assert.equal(localBlob.initialUrl, "blob:http://localhost/abc");
  assert.equal(localBlob.usingThumbOnly, false);
});

test("loadedFullPhotos tracker marks, caps LRU size, and clears", () => {
  clearLoadedFullPhotos();
  assert.equal(isFullPhotoLoaded("https://a.test/1.jpg"), false);
  markFullPhotoLoaded("https://a.test/1.jpg");
  assert.equal(isFullPhotoLoaded("https://a.test/1.jpg"), true);

  for (let i = 0; i < MAX_LOADED_FULL_PHOTOS + 15; i += 1) {
    markFullPhotoLoaded(`https://a.test/item-${i}.jpg`);
  }
  assert.equal(isFullPhotoLoaded("https://a.test/1.jpg"), false);
  assert.equal(isFullPhotoLoaded(`https://a.test/item-${MAX_LOADED_FULL_PHOTOS + 14}.jpg`), true);

  clearLoadedFullPhotos();
  assert.equal(isFullPhotoLoaded(`https://a.test/item-${MAX_LOADED_FULL_PHOTOS + 14}.jpg`), false);
});

test("networkHealth store notifies subscribers on state changes and deduplicates identical updates", () => {
  setNetworkHealthState(DEFAULT_NETWORK_HEALTH);
  let calls = 0;
  const unsub = subscribeNetworkHealth(() => {
    calls += 1;
  });

  setNetworkHealthState({
    tier: "slow",
    is_slow: true,
    ewma_bytes_per_sec: 120_000,
    recent_timeouts: 2,
    reason: "low_throughput",
    updated_at_ms: 1000,
  });
  assert.equal(calls, 1);
  assert.equal(getNetworkHealthState().is_slow, true);

  // Duplicate payload (only updated_at_ms differs) should not fire extra notifications
  setNetworkHealthState({
    tier: "slow",
    is_slow: true,
    ewma_bytes_per_sec: 120_000,
    recent_timeouts: 2,
    reason: "low_throughput",
    updated_at_ms: 2000,
  });
  assert.equal(calls, 1);

  setNetworkHealthState(DEFAULT_NETWORK_HEALTH);
  assert.equal(calls, 2);
  assert.equal(getNetworkHealthState().is_slow, false);
  unsub();
});

test("buildTezaMediaUrl appends p=urgent only for urgent priority requests", () => {
  const normalUrl = buildTezaMediaUrl("https://f1.zdn.vn/pic.jpg", "image", "tok123", {
    threadId: "t1",
    platform: "Win32",
  });
  assert.ok(!normalUrl.includes("p=urgent"));

  const urgentUrl = buildTezaMediaUrl("https://f1.zdn.vn/pic.jpg", "image", "tok123", {
    threadId: "t1",
    platform: "Win32",
    priority: "urgent",
  });
  assert.ok(urgentUrl.includes("&p=urgent"));
});
