import test from "node:test";
import assert from "node:assert/strict";
import {
  EXTENDED_REACTION_EMOJIS,
  HOVER_REACTION_HIDE_DELAY_MS,
  HOVER_REACTION_MOVE_RESET_PX,
  HOVER_REACTION_SHOW_DELAY_MS,
  MAX_RECENT_REACTIONS,
  PINNED_POPOVER_REACTIONS,
  PRIMARY_HOVER_REACTIONS,
  REACTION_POPOVER_CLICK_GUARD_MS,
  REACTION_POPOVER_HOVER_CLOSE_DELAY_MS,
  REACTION_POPOVER_HOVER_OPEN_DELAY_MS,
  RECENT_REACTIONS_STORAGE_KEY,
  ZALO_NATIVE_REACTION_EMOJIS,
  computeReactionPopoverPosition,
  exceededHoverDwellThreshold,
  filterReactionEmojis,
  loadRecentReactions,
  recordRecentReaction,
  shouldToggleCloseReactionPopoverOnClick,
  shouldTriggerBubbleDoubleClickReply,
  type ReactionStorageLike,
} from "../src/utils/reactionPicker.ts";

function makeMemoryStorage(): ReactionStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
}

test("reaction catalog exposes Heart/Like hover buttons, 36 unique Zalo native reactions, and rich non-overlapping extended emojis", () => {
  assert.deepEqual([...PRIMARY_HOVER_REACTIONS], ["❤️", "👍"]);
  assert.deepEqual([...PINNED_POPOVER_REACTIONS], ["❤️", "👍", "😆", "😮", "😢", "😠"]);
  assert.equal(ZALO_NATIVE_REACTION_EMOJIS.length, 36);
  assert.equal(new Set(ZALO_NATIVE_REACTION_EMOJIS).size, 36);

  // Extended catalog must be rich (Telegram-style) and never duplicate native Zalo entries.
  assert.ok(EXTENDED_REACTION_EMOJIS.length >= 150);
  const nativeSet = new Set<string>(ZALO_NATIVE_REACTION_EMOJIS);
  for (const emoji of EXTENDED_REACTION_EMOJIS) {
    assert.ok(!nativeSet.has(emoji), `extended reaction ${emoji} duplicated native set`);
  }
  assert.equal(new Set(EXTENDED_REACTION_EMOJIS).size, EXTENDED_REACTION_EMOJIS.length);
});

test("recordRecentReaction normalizes Zalo shortcodes, deduplicates, moves newest first, and caps at MAX_RECENT_REACTIONS", () => {
  const storage = makeMemoryStorage();
  assert.deepEqual(loadRecentReactions(storage), []);

  assert.deepEqual(recordRecentReaction("/-heart", storage), ["❤️"]);
  assert.deepEqual(recordRecentReaction("🔥", storage), ["🔥", "❤️"]);
  assert.deepEqual(recordRecentReaction("❤️", storage), ["❤️", "🔥"]);

  for (let i = 0; i < MAX_RECENT_REACTIONS + 5; i++) {
    recordRecentReaction(EXTENDED_REACTION_EMOJIS[i], storage);
  }
  const recent = loadRecentReactions(storage);
  assert.equal(recent.length, MAX_RECENT_REACTIONS);
  assert.equal(recent[0], EXTENDED_REACTION_EMOJIS[MAX_RECENT_REACTIONS + 4]);

  // Corrupt JSON in storage degrades safely to empty list.
  storage.setItem(RECENT_REACTIONS_STORAGE_KEY, "{broken");
  assert.deepEqual(loadRecentReactions(storage), []);
});

test("filterReactionEmojis matches Vietnamese accent-free, English keywords, and literal emoji", () => {
  assert.deepEqual(filterReactionEmojis("   "), []);
  assert.ok(filterReactionEmojis("tim").includes("❤️"));
  assert.ok(filterReactionEmojis("vo tay").includes("👏"));
  assert.ok(filterReactionEmojis("bia").includes("🍺"));
  assert.ok(filterReactionEmojis("lua").includes("🔥"));
  assert.ok(filterReactionEmojis("fire").includes("🔥"));
  assert.ok(filterReactionEmojis("🚀").includes("🚀"));
});

test("computeReactionPopoverPosition opens above by default, flips below near top edge, and clamps inside narrow viewports", () => {
  const mid = computeReactionPopoverPosition(
    { left: 600, top: 500, right: 624, bottom: 524, width: 24, height: 24 },
    { width: 1280, height: 800 },
  );
  assert.equal(mid.placement, "above");
  assert.ok(mid.left >= 12 && mid.left + mid.width <= 1280 - 12);
  assert.ok(mid.top >= 12 && mid.top + mid.maxHeight <= 500);

  const nearTop = computeReactionPopoverPosition(
    { left: 400, top: 40, right: 424, bottom: 64, width: 24, height: 24 },
    { width: 1280, height: 800 },
  );
  assert.equal(nearTop.placement, "below");
  assert.ok(nearTop.top >= 64);

  const narrow = computeReactionPopoverPosition(
    { left: 10, top: 400, right: 34, bottom: 424, width: 24, height: 24 },
    { width: 320, height: 640 },
  );
  assert.ok(narrow.left >= 12);
  assert.ok(narrow.left + narrow.width <= 320 - 12);
});

test("shouldTriggerBubbleDoubleClickReply replies on row background and non-selected bubble area without hijacking text selection or buttons", () => {
  // Empty row background beside bubble -> always reply
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      isRowBackground: true,
      selectedText: "stale selection",
    }),
    true,
  );

  // Bubble padding / image with no text selected -> reply
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      isRowBackground: false,
      selectedText: "",
    }),
    true,
  );

  // Double-clicking a word inside readable text -> preserve word selection
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      isRowBackground: false,
      selectedText: "xin chào",
    }),
    false,
  );

  // Interactive buttons (hover reaction pill, links, quote, reactions) -> never reply
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: true,
      isRowBackground: false,
      selectedText: "",
    }),
    false,
  );

  // Select mode / recalled / pending send -> never reply
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: true,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      isRowBackground: true,
      selectedText: "",
    }),
    false,
  );
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: true,
      hasSendStatus: false,
      isInteractiveTarget: false,
      isRowBackground: true,
      selectedText: "",
    }),
    false,
  );
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: true,
      isInteractiveTarget: false,
      isRowBackground: true,
      selectedText: "",
    }),
    false,
  );
});

test("hover reaction dwell timing and movement threshold prevent accidental flicker while passing over bubbles", () => {
  assert.equal(HOVER_REACTION_SHOW_DELAY_MS, 250);
  assert.equal(HOVER_REACTION_HIDE_DELAY_MS, 100);
  assert.equal(HOVER_REACTION_MOVE_RESET_PX, 12);

  // First point with no origin always arms dwell timer.
  assert.equal(exceededHoverDwellThreshold(null, { x: 100, y: 200 }), true);

  // Subtle hand tremor inside 12px radius must NOT reset dwell timer.
  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 108, y: 206 }), false);
  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 112, y: 200 }), false);

  // Active travel beyond 12px resets dwell timer until the cursor settles.
  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 113, y: 200 }), true);
  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 110, y: 210 }), true);
});

test("hover-opened reaction popover timings and click guard prevent accidental immediate close", () => {
  assert.equal(REACTION_POPOVER_HOVER_OPEN_DELAY_MS, 100);
  assert.equal(REACTION_POPOVER_HOVER_CLOSE_DELAY_MS, 220);
  assert.equal(REACTION_POPOVER_CLICK_GUARD_MS, 350);

  // Never toggle-close when already closed.
  assert.equal(shouldToggleCloseReactionPopoverOnClick(false, null, 1000), false);
  // Click-opened popover closes immediately on second click.
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, null, 1000), true);
  // Hover-opened popover ignores click inside the 350ms guard window.
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, 1000, 1200), false);
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, 1000, 1349), false);
  // Once past the guard window, clicking toggles it closed cleanly.
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, 1000, 1350), true);
});
