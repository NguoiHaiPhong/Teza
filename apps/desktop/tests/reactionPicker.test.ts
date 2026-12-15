import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DIRECT_HOVER_REACTIONS,
  EXTENDED_REACTION_EMOJIS,
  HOVER_REACTION_HIDE_DELAY_MS,
  HOVER_REACTION_MOVE_RESET_PX,
  HOVER_REACTION_SHOW_DELAY_MS,
  MAX_DIRECT_HOVER_REACTIONS,
  MAX_RECENT_REACTIONS,
  PINNED_POPOVER_REACTIONS,
  PRIMARY_HOVER_REACTIONS,
  REACTION_DETAIL_POPOVER_HEIGHT,
  REACTION_DETAIL_POPOVER_WIDTH,
  REACTION_POPOVER_CLICK_GUARD_MS,
  REACTION_POPOVER_HOVER_CLOSE_DELAY_MS,
  REACTION_POPOVER_HOVER_OPEN_DELAY_MS,
  RECENT_REACTIONS_STORAGE_KEY,
  ZALO_NATIVE_REACTION_EMOJIS,
  computeHoverReactionBarPlacement,
  computeReactionPopoverPosition,
  exceededHoverDwellThreshold,
  filterReactionEmojis,
  getDirectHoverReactions,
  loadRecentReactions,
  recordRecentReaction,
  shouldToggleCloseReactionPopoverOnClick,
  shouldTriggerBubbleCtrlClickReply,
  shouldTriggerBubbleDoubleClickReply,
  subscribeRecentReactions,
  summarizeBubbleReactions,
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

test("shouldTriggerBubbleDoubleClickReply only replies on empty row background so bubble text selection is never hijacked", () => {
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

  // Inside bubble (even with no selection yet) -> do NOT trigger double-click reply
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      isRowBackground: false,
      selectedText: "",
    }),
    false,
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

test("shouldTriggerBubbleCtrlClickReply triggers on plain Ctrl+Left-Click without conflicting with links, selection, or selectMode", () => {
  assert.equal(
    shouldTriggerBubbleCtrlClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      button: 0,
      selectedText: "",
    }),
    true,
  );

  // Plain click without Ctrl -> false
  assert.equal(
    shouldTriggerBubbleCtrlClickReply({
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
      isInteractiveTarget: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      button: 0,
      selectedText: "",
    }),
    false,
  );

  // Ctrl+Click on link/button, active text selection, selectMode, or recalled -> false
  for (const override of [
    { isInteractiveTarget: true },
    { selectedText: "selected" },
    { selectMode: true },
    { isRecalled: true },
    { hasSendStatus: true },
    { shiftKey: true },
    { button: 2 },
  ]) {
    assert.equal(
      shouldTriggerBubbleCtrlClickReply({
        selectMode: false,
        isRecalled: false,
        hasSendStatus: false,
        isInteractiveTarget: false,
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        button: 0,
        selectedText: "",
        ...override,
      }),
      false,
    );
  }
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

test("getDirectHoverReactions returns 7 classic Zalo defaults, prioritizes normalized MRU reactions, deduplicates, and caps at MAX_DIRECT_HOVER_REACTIONS", () => {
  assert.equal(MAX_DIRECT_HOVER_REACTIONS, 7);
  assert.deepEqual([...DEFAULT_DIRECT_HOVER_REACTIONS], [
    "❤️",
    "👍",
    "😆",
    "😮",
    "😢",
    "😠",
    "🙏",
  ]);

  // Empty recent list backfills all 7 defaults in order.
  assert.deepEqual(getDirectHoverReactions([]), [...DEFAULT_DIRECT_HOVER_REACTIONS]);

  // MRU extended Unicode reactions lead, followed by remaining non-duplicate defaults.
  assert.deepEqual(getDirectHoverReactions(["🔥", "🎉"]), [
    "🔥",
    "🎉",
    "❤️",
    "👍",
    "😆",
    "😮",
    "😢",
  ]);

  // Zalo shortcodes normalize and deduplicate against Unicode emojis and defaults.
  assert.deepEqual(
    getDirectHoverReactions(["/-heart", "❤️", "🔥", "/-strong", "  ", "/-none", "🙏"]),
    ["❤️", "🔥", "👍", "🙏", "😆", "😮", "😢"],
  );

  // More than 7 MRU reactions are capped strictly at 7.
  const tenRecent = ["🔥", "🎉", "💯", "🚀", "🫶", "✨", "☕", "📌", "🏆", "🎯"];
  assert.deepEqual(getDirectHoverReactions(tenRecent), [
    "🔥",
    "🎉",
    "💯",
    "🚀",
    "🫶",
    "✨",
    "☕",
  ]);
  assert.equal(getDirectHoverReactions(tenRecent).length, MAX_DIRECT_HOVER_REACTIONS);

  // Explicit maxCount overrides cap cleanly.
  assert.deepEqual(getDirectHoverReactions(["🔥"], 3), ["🔥", "❤️", "👍"]);
  assert.deepEqual(getDirectHoverReactions(["🔥"], 0), []);
});

test("subscribeRecentReactions live-syncs all mounted bubbles on default storage updates and isolates custom storage", () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const mockLocalStorage = makeMemoryStorage();
  (globalThis as { window?: unknown }).window = { localStorage: mockLocalStorage };

  const bubbleAUpdates: string[][] = [];
  const bubbleBUpdates: string[][] = [];
  const unsubA = subscribeRecentReactions((next) => bubbleAUpdates.push(next));
  const unsubThrowing = subscribeRecentReactions(() => {
    throw new Error("simulated listener error");
  });
  const unsubB = subscribeRecentReactions((next) => bubbleBUpdates.push(next));

  try {
    // Picking 🔥 on Message A immediately syncs Message B's 7-emoji hover bar.
    const next1 = recordRecentReaction("🔥");
    assert.deepEqual(next1, ["🔥"]);
    assert.deepEqual(bubbleAUpdates, [["🔥"]]);
    assert.deepEqual(bubbleBUpdates, [["🔥"]]);
    assert.equal(getDirectHoverReactions(bubbleBUpdates[0])[0], "🔥");

    const next2 = recordRecentReaction("/-heart");
    assert.deepEqual(next2, ["❤️", "🔥"]);
    assert.deepEqual(bubbleBUpdates[1], ["❤️", "🔥"]);
    assert.deepEqual(loadRecentReactions(), ["❤️", "🔥"]);

    // Invalid/empty emoji does not emit spurious notifications.
    recordRecentReaction("/-none");
    assert.equal(bubbleBUpdates.length, 2);

    // Explicit custom storage does not broadcast to global UI listeners.
    const isolatedStorage = makeMemoryStorage();
    assert.deepEqual(recordRecentReaction("🚀", isolatedStorage), ["🚀"]);
    assert.equal(bubbleBUpdates.length, 2);

    // Unsubscribing stops future updates cleanly.
    unsubB();
    recordRecentReaction("🎉");
    assert.equal(bubbleAUpdates.length, 3);
    assert.equal(bubbleBUpdates.length, 2);
  } finally {
    unsubA();
    unsubThrowing();
    unsubB();
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test("summarizeBubbleReactions sorts by count desc with me tie-break, caps top 3 icons, totals counts, and builds breakdownLabel", () => {
  assert.deepEqual(summarizeBubbleReactions([]), {
    sorted: [],
    topEmojis: [],
    totalCount: 0,
    distinctCount: 0,
    hasMine: false,
    myEmojis: [],
    breakdownLabel: "",
  });

  const summary = summarizeBubbleReactions([
    { emoji: "😆", count: 3, me: false },
    { emoji: "👍", count: 4, me: false },
    { emoji: "/-heart", count: 2, me: false },
    { emoji: "❤️", count: 3, me: true },
    { emoji: "🔥", count: 4, me: true },
    { emoji: "😢", count: 1, me: false },
  ]);

  // ❤️ merged to 5 (me), 🔥 tied at 4 with 👍 so 🔥 (me) precedes 👍, then 😆 (3), 😢 (1).
  assert.deepEqual(
    summary.sorted.map((r) => [r.emoji, r.count, r.me]),
    [
      ["❤️", 5, true],
      ["🔥", 4, true],
      ["👍", 4, false],
      ["😆", 3, false],
      ["😢", 1, false],
    ],
  );
  assert.deepEqual(summary.topEmojis, ["❤️", "🔥", "👍"]);
  assert.equal(summary.totalCount, 17);
  assert.equal(summary.distinctCount, 5);
  assert.equal(summary.hasMine, true);
  assert.deepEqual(summary.myEmojis, ["❤️", "🔥"]);
  assert.equal(summary.breakdownLabel, "❤️ 5 · 🔥 4 · 👍 4 · 😆 3 · 😢 1");

  // Simple 3-reaction breakdown matches Zalo PC hover tooltip format exactly.
  const simple = summarizeBubbleReactions([
    { emoji: "❤️", count: 5, me: false },
    { emoji: "👍", count: 4, me: false },
    { emoji: "😆", count: 3, me: false },
  ]);
  assert.equal(simple.hasMine, false);
  assert.deepEqual(simple.myEmojis, []);
  assert.equal(simple.totalCount, 12);
  assert.equal(simple.breakdownLabel, "❤️ 5 · 👍 4 · 😆 3");
});

test("computeHoverReactionBarPlacement places 7-emoji bar beside short bubbles and over outer corner on wide bubbles without clipping", () => {
  assert.equal(REACTION_DETAIL_POPOVER_WIDTH, 304);
  assert.equal(REACTION_DETAIL_POPOVER_HEIGHT, 320);

  // Incoming short bubble has plenty of right space -> beside on the right.
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: false,
      rowWidth: 800,
      bubbleLeftInRow: 36,
      bubbleRightInRow: 220,
      bubbleTopInViewport: 300,
      pillWidth: 224,
    }),
    { mode: "beside", side: "left", offsetPx: 228 },
  );

  // Incoming wide bubble leaves < pillWidth -> anchors flush to bubble's right corner without clipping.
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: false,
      rowWidth: 640,
      bubbleLeftInRow: 36,
      bubbleRightInRow: 500,
      bubbleTopInViewport: 300,
      pillWidth: 224,
    }),
    { mode: "above-corner", side: "right", offsetPx: 140 },
  );

  // Incoming medium-wide bubble just shy of pillWidth (spaceRight=224 < 228) stays attached to bubble corner (no gap).
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: false,
      rowWidth: 640,
      bubbleLeftInRow: 36,
      bubbleRightInRow: 408,
      bubbleTopInViewport: 300,
      pillWidth: 228,
    }),
    { mode: "above-corner", side: "right", offsetPx: 232 },
  );

  // Outgoing short bubble -> beside on the left.
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: true,
      rowWidth: 800,
      bubbleLeftInRow: 600,
      bubbleRightInRow: 800,
      bubbleTopInViewport: 300,
      pillWidth: 224,
    }),
    { mode: "beside", side: "right", offsetPx: 208 },
  );

  // Outgoing medium-wide bubble just shy of pillWidth (spaceLeft=224 < 228) anchors flush to bubble's left corner (x=232).
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: true,
      rowWidth: 640,
      bubbleLeftInRow: 232,
      bubbleRightInRow: 640,
      bubbleTopInViewport: 300,
      pillWidth: 228,
    }),
    { mode: "above-corner", side: "left", offsetPx: 232 },
  );

  // Outgoing wide bubble near top of viewport -> flips to below-corner aligned to bubble's left edge so it never clips under header.
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: true,
      rowWidth: 600,
      bubbleLeftInRow: 168,
      bubbleRightInRow: 600,
      bubbleTopInViewport: 60,
      pillWidth: 224,
    }),
    { mode: "below-corner", side: "left", offsetPx: 168 },
  );

  // Ultra-narrow pane clamps corner offset to [0, rowWidth - pillWidth] so the pill never overflows either row edge.
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: true,
      rowWidth: 240,
      bubbleLeftInRow: 100,
      bubbleRightInRow: 240,
      bubbleTopInViewport: 300,
      pillWidth: 224,
    }),
    { mode: "above-corner", side: "left", offsetPx: 16 },
  );
  assert.deepEqual(
    computeHoverReactionBarPlacement({
      isOutgoing: false,
      rowWidth: 240,
      bubbleLeftInRow: 36,
      bubbleRightInRow: 140,
      bubbleTopInViewport: 300,
      pillWidth: 224,
    }),
    { mode: "above-corner", side: "right", offsetPx: 16 },
  );
});
