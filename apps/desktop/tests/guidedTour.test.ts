import test from "node:test";
import assert from "node:assert/strict";
import {
  clearCompletedTourScenes,
  clipRectToBounds,
  computeMultiSpotCardPosition,
  computeTourPopoverPosition,
  FEATURE_GUIDE_CATEGORIES,
  FEATURE_GUIDE_ITEMS,
  filterFeatureGuideItems,
  getNextTourScene,
  getPrevTourScene,
  getTourSceneById,
  getTourSceneIndex,
  GUIDED_TOUR_COMPLETED_SCENES_KEY,
  GUIDED_TOUR_SEEN_KEY,
  hasSeenGuidedTour,
  loadCompletedTourScenes,
  markGuidedTourSeen,
  markTourSceneCompleted,
  rectIntersectionArea,
  resetGuidedTourSeen,
  shouldAutoStartGuidedTour,
  TOUR_SCENES,
  tourSceneRequiresChatPane,
  tourStepRequiresChatPane,
  type SimpleStorage,
} from "../src/utils/guidedTour.ts";

function makeStorage(): SimpleStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

test("guided tour storage helpers persist, reset, and gate auto-start properly", () => {
  const storage = makeStorage();
  assert.equal(hasSeenGuidedTour(storage), false);
  assert.equal(
    shouldAutoStartGuidedTour({
      authed: false,
      locked: false,
      hasBlockingOverlay: false,
      storage,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartGuidedTour({
      authed: true,
      locked: true,
      hasBlockingOverlay: false,
      storage,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartGuidedTour({
      authed: true,
      locked: false,
      hasBlockingOverlay: true,
      storage,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartGuidedTour({
      authed: true,
      locked: false,
      hasBlockingOverlay: false,
      storage,
    }),
    true,
  );

  markGuidedTourSeen(storage);
  assert.equal(storage.map.get(GUIDED_TOUR_SEEN_KEY), "1");
  assert.equal(hasSeenGuidedTour(storage), true);
  assert.equal(
    shouldAutoStartGuidedTour({
      authed: true,
      locked: false,
      hasBlockingOverlay: false,
      storage,
    }),
    false,
  );

  resetGuidedTourSeen(storage);
  assert.equal(hasSeenGuidedTour(storage), false);
});

test("TOUR_SCENES defines 6 multi-spot map scenes / 21 unique localized spots with navigation helpers", () => {
  assert.equal(TOUR_SCENES.length, 6);

  const spotIds = new Set<string>();
  for (const scene of TOUR_SCENES) {
    assert.ok(scene.title.vi && scene.title.en && scene.title.ko);
    assert.ok(scene.shortTitle.vi && scene.shortTitle.en && scene.shortTitle.ko);
    assert.ok(scene.subtitle.vi && scene.subtitle.en && scene.subtitle.ko);
    assert.ok(scene.spots.length >= 3 && scene.spots.length <= 4);
    for (const spot of scene.spots) {
      assert.ok(!spotIds.has(spot.id), `duplicate spot id ${spot.id}`);
      spotIds.add(spot.id);
      assert.ok(spot.anchor);
      assert.ok(spot.label.vi && spot.label.en && spot.label.ko);
      assert.ok(spot.summary.vi && spot.summary.en && spot.summary.ko);
    }
  }
  assert.equal(spotIds.size, 21);

  assert.equal(getTourSceneById("gif-klipy").id, "gif-klipy");
  assert.equal(getTourSceneIndex("workspace"), 0);
  assert.equal(getTourSceneIndex("nav-drawer"), 5);
  assert.equal(getPrevTourScene("workspace"), null);
  assert.equal(getNextTourScene("workspace")?.id, "composer-bar");
  assert.equal(getNextTourScene("composer-bar")?.id, "plus-menu");
  assert.equal(getNextTourScene("plus-menu")?.id, "gif-klipy");
  assert.equal(getNextTourScene("gif-klipy")?.id, "msg-context");
  assert.equal(getNextTourScene("msg-context")?.id, "nav-drawer");
  assert.equal(getNextTourScene("nav-drawer"), null);
  assert.equal(getPrevTourScene("nav-drawer")?.id, "msg-context");
});

test("scenes declare exact tour stages and chat-pane requirements", () => {
  assert.equal(getTourSceneById("workspace").stage, "none");
  assert.equal(getTourSceneById("composer-bar").stage, "none");
  assert.equal(getTourSceneById("plus-menu").stage, "composer-actions");
  assert.equal(getTourSceneById("gif-klipy").stage, "composer-gif");
  assert.equal(getTourSceneById("msg-context").stage, "message-context");
  assert.equal(getTourSceneById("nav-drawer").stage, "nav-drawer");

  const msgCtx = getTourSceneById("msg-context");
  assert.ok(msgCtx.spots.some((s) => s.anchor === "msg-context-meme"));
  assert.ok(msgCtx.spots.some((s) => s.anchor === "msg-context-reply"));
  assert.ok(msgCtx.spots.some((s) => s.anchor === "photo-bubble"));

  assert.equal(tourSceneRequiresChatPane(getTourSceneById("workspace")), true);
  assert.equal(tourSceneRequiresChatPane(getTourSceneById("composer-bar")), true);
  assert.equal(tourSceneRequiresChatPane(getTourSceneById("plus-menu")), true);
  assert.equal(tourSceneRequiresChatPane(getTourSceneById("gif-klipy")), true);
  assert.equal(tourSceneRequiresChatPane(getTourSceneById("msg-context")), true);
  assert.equal(tourSceneRequiresChatPane(getTourSceneById("nav-drawer")), false);

  assert.equal(tourStepRequiresChatPane("composer-editor"), true);
  assert.equal(tourStepRequiresChatPane("photo-bubble"), true);
  assert.equal(tourStepRequiresChatPane("msg-context-menu", "message-context"), true);
  assert.equal(tourStepRequiresChatPane("nav-drawer-panel", "nav-drawer"), false);
  assert.equal(tourStepRequiresChatPane("sidebar-tools"), false);
});

test("clipRectToBounds rejects clipped/off-screen elements behind headers or outside scroll popups", () => {
  const timeline = { left: 320, top: 64, width: 700, height: 540 };

  assert.deepEqual(
    clipRectToBounds({ left: 400, top: 200, width: 240, height: 180 }, timeline),
    { left: 400, top: 200, width: 240, height: 180 },
  );

  // Half hidden behind Chat Header (35% visible < 55%) -> rejected
  assert.equal(
    clipRectToBounds({ left: 400, top: -40, width: 240, height: 160 }, timeline),
    null,
  );

  // Scrolled completely below Composer / popup bottom -> rejected
  assert.equal(
    clipRectToBounds({ left: 400, top: 620, width: 240, height: 160 }, timeline),
    null,
  );

  // Slightly clipped at bottom (80% visible) -> clamped strictly inside timeline
  assert.deepEqual(
    clipRectToBounds({ left: 400, top: 460, width: 240, height: 180 }, timeline),
    { left: 400, top: 460, width: 240, height: 144 },
  );
});

test("completed tour scenes storage persists, deduplicates, and ignores corrupt values", () => {
  const storage = makeStorage();
  assert.deepEqual(loadCompletedTourScenes(storage), []);

  storage.setItem(GUIDED_TOUR_COMPLETED_SCENES_KEY, "{not-json");
  assert.deepEqual(loadCompletedTourScenes(storage), []);

  storage.setItem(
    GUIDED_TOUR_COMPLETED_SCENES_KEY,
    JSON.stringify(["workspace", "unknown-scene", 123, "workspace"]),
  );
  assert.deepEqual(loadCompletedTourScenes(storage), ["workspace"]);

  const after1 = markTourSceneCompleted("plus-menu", storage);
  assert.deepEqual(after1, ["workspace", "plus-menu"]);
  assert.deepEqual(loadCompletedTourScenes(storage), ["workspace", "plus-menu"]);

  const afterDup = markTourSceneCompleted("workspace", storage);
  assert.deepEqual(afterDup, ["workspace", "plus-menu"]);

  clearCompletedTourScenes(storage);
  assert.deepEqual(loadCompletedTourScenes(storage), []);
});

test("FEATURE_GUIDE_ITEMS covers all 4 categories and accent-free search works including new features", () => {
  const cats = new Set(FEATURE_GUIDE_ITEMS.map((item) => item.category));
  for (const c of FEATURE_GUIDE_CATEGORIES) {
    assert.ok(cats.has(c.id), `missing category ${c.id}`);
  }
  assert.ok(FEATURE_GUIDE_ITEMS.length >= 19);
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "chup man hinh", "vi").some((x) => x.id === "smart-screenshot"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "meme", "vi").some((x) => x.id === "meme-studio"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "hen gio", "vi").some((x) => x.id === "scheduled-by-tag"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "lan", "vi").some((x) => x.id === "fast-file-share"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "klipy", "vi").some((x) => x.id === "klipy-offline-library"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "vietqr", "vi").some((x) => x.id === "polls-vietqr-rich"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "pop-out", "vi").some((x) => x.id === "popout-calls"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "mang cham", "vi").some((x) => x.id === "backup-drive-slownet"));
  assert.ok(filterFeatureGuideItems(FEATURE_GUIDE_ITEMS, "theme toi", "vi").some((x) => x.id === "theme-zalo-notify"));
});

test("computeTourPopoverPosition centers on missing rect and clamps inside viewport", () => {
  const vp = { width: 1200, height: 800 };
  const pop = { width: 340, height: 220 };

  const centered = computeTourPopoverPosition(null, vp, pop);
  assert.equal(centered.placement, "center");
  assert.ok(centered.left >= 16 && centered.left + pop.width <= vp.width - 16);
  assert.ok(centered.top >= 16 && centered.top + pop.height <= vp.height - 16);

  const right = computeTourPopoverPosition({ left: 0, top: 80, width: 78, height: 600 }, vp, pop);
  assert.equal(right.placement, "right");
  assert.ok(right.left >= 78);

  const left = computeTourPopoverPosition({ left: 1000, top: 680, width: 160, height: 80 }, vp, pop);
  assert.equal(left.placement, "left");
  assert.ok(left.top >= 16 && left.top + pop.height <= vp.height - 16);

  const bottom = computeTourPopoverPosition({ left: 200, top: 20, width: 360, height: 100 }, { width: 760, height: 600 }, pop);
  assert.equal(bottom.placement, "bottom");
  assert.ok(bottom.top >= 120);

  const top = computeTourPopoverPosition({ left: 300, top: 500, width: 300, height: 60 }, { width: 640, height: 580 }, pop);
  assert.equal(top.placement, "top");
  assert.ok(top.top + pop.height <= 500);
});

test("computeMultiSpotCardPosition avoids overlapping multiple simultaneous spotlight rects", () => {
  const vp = { width: 1400, height: 860 };
  const card = { width: 446, height: 360 };

  // 1. Left-anchored NavDrawer (3 vertical groups) -> card sits cleanly to the right
  const drawerSpots = [
    { left: 16, top: 80, width: 260, height: 150 },
    { left: 16, top: 245, width: 260, height: 150 },
    { left: 16, top: 410, width: 260, height: 180 },
  ];
  const drawerPos = computeMultiSpotCardPosition(drawerSpots, vp, card);
  const drawerCardBox = { left: drawerPos.left, top: drawerPos.top, width: card.width, height: card.height };
  for (const s of drawerSpots) {
    assert.equal(rectIntersectionArea(drawerCardBox, s), 0);
  }
  assert.ok(drawerPos.left >= 276);

  // 2. Bottom-anchored Composer bar (4 horizontal spots) -> card sits cleanly above
  const composerSpots = [
    { left: 380, top: 790, width: 44, height: 44 },
    { left: 432, top: 790, width: 44, height: 44 },
    { left: 484, top: 790, width: 44, height: 44 },
    { left: 536, top: 784, width: 760, height: 56 },
  ];
  const composerPos = computeMultiSpotCardPosition(composerSpots, vp, card);
  const composerCardBox = { left: composerPos.left, top: composerPos.top, width: card.width, height: card.height };
  for (const s of composerSpots) {
    assert.equal(rectIntersectionArea(composerCardBox, s), 0);
  }
  assert.ok(composerPos.top + card.height <= 784);

  // 3. 4-corner Workspace overview -> card sits cleanly in the center
  const workspaceSpots = [
    { left: 4, top: 10, width: 64, height: 400 },
    { left: 74, top: 10, width: 280, height: 64 },
    { left: 960, top: 10, width: 420, height: 52 },
    { left: 4, top: 680, width: 64, height: 160 },
  ];
  const wsPos = computeMultiSpotCardPosition(workspaceSpots, vp, card);
  const wsCardBox = { left: wsPos.left, top: wsPos.top, width: card.width, height: card.height };
  for (const s of workspaceSpots) {
    assert.equal(rectIntersectionArea(wsCardBox, s), 0);
  }
});
