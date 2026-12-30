import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DIRECT_HOVER_REACTIONS,
  DEFAULT_QUICK_REACT_SHORTCUT_PREF,
  EXTENDED_REACTION_EMOJIS,
  HOVER_REACTION_HIDE_DELAY_MS,
  HOVER_REACTION_MOVE_RESET_PX,
  HOVER_REACTION_SHOW_DELAY_MS,
  MAX_DIRECT_HOVER_REACTIONS,
  MAX_RECENT_REACTIONS,
  PINNED_POPOVER_REACTIONS,
  PRIMARY_HOVER_REACTIONS,
  QUICK_REACT_SHORTCUT_EMOJIS,
  QUICK_REACT_SHORTCUT_STORAGE_KEY,
  REACTION_DETAIL_POPOVER_HEIGHT,
  REACTION_DETAIL_POPOVER_WIDTH,
  REACTION_POPOVER_CLICK_GUARD_MS,
  REACTION_POPOVER_HOVER_CLOSE_DELAY_MS,
  REACTION_POPOVER_HOVER_OPEN_DELAY_MS,
  RECENT_REACTIONS_STORAGE_KEY,
  ZALO_NATIVE_REACTION_EMOJIS,
  canShowHoverReactionTrigger,
  computeHoverReactionBarPlacement,
  computeReactionPopoverPosition,
  exceededHoverDwellThreshold,
  filterReactionEmojis,
  formatReactionQuickTooltip,
  getDirectHoverReactions,
  groupReactionActorsByPerson,
  loadQuickReactShortcutPref,
  loadRecentReactions,
  normalizeQuickReactShortcutPref,
  normalizeReactionActors,
  recordRecentReaction,
  saveQuickReactShortcutPref,
  shouldToggleCloseReactionPopoverOnClick,
  shouldTriggerBubbleCtrlClickReply,
  shouldTriggerBubbleDoubleClickReply,
  buildQuickReactKeyframes,
  computeQuickReactFlight,
  shouldTriggerBubbleQuickReactClick,
  subscribeQuickReactShortcutPref,
  subscribeRecentReactions,
  summarizeBubbleReactions,
  type QuickReactShortcutPref,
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

  assert.equal(exceededHoverDwellThreshold(null, { x: 100, y: 200 }), true);

  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 108, y: 206 }), false);
  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 112, y: 200 }), false);

  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 113, y: 200 }), true);
  assert.equal(exceededHoverDwellThreshold({ x: 100, y: 200 }, { x: 110, y: 210 }), true);

  assert.equal(
    canShowHoverReactionTrigger({
      isOutgoing: false,
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
    }),
    true,
  );
  assert.equal(
    canShowHoverReactionTrigger({
      isOutgoing: true,
      selectMode: false,
      isRecalled: false,
      hasSendStatus: false,
    }),
    false,
  );
  assert.equal(
    canShowHoverReactionTrigger({
      isOutgoing: false,
      selectMode: true,
      isRecalled: false,
      hasSendStatus: false,
    }),
    false,
  );
  assert.equal(
    canShowHoverReactionTrigger({
      isOutgoing: false,
      selectMode: false,
      isRecalled: true,
      hasSendStatus: false,
    }),
    false,
  );
  assert.equal(
    canShowHoverReactionTrigger({
      isOutgoing: false,
      selectMode: false,
      isRecalled: false,
      hasSendStatus: true,
    }),
    false,
  );
});

test("hover-opened reaction popover timings and click guard prevent accidental immediate close", () => {
  assert.equal(REACTION_POPOVER_HOVER_OPEN_DELAY_MS, 100);
  assert.equal(REACTION_POPOVER_HOVER_CLOSE_DELAY_MS, 220);
  assert.equal(REACTION_POPOVER_CLICK_GUARD_MS, 350);

  assert.equal(shouldToggleCloseReactionPopoverOnClick(false, null, 1000), false);
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, null, 1000), true);
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, 1000, 1200), false);
  assert.equal(shouldToggleCloseReactionPopoverOnClick(true, 1000, 1349), false);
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

  assert.deepEqual(getDirectHoverReactions([]), [...DEFAULT_DIRECT_HOVER_REACTIONS]);

  assert.deepEqual(getDirectHoverReactions(["🔥", "🎉"]), [
    "🔥",
    "🎉",
    "❤️",
    "👍",
    "😆",
    "😮",
    "😢",
  ]);

  assert.deepEqual(
    getDirectHoverReactions(["/-heart", "❤️", "🔥", "/-strong", "  ", "/-none", "🙏"]),
    ["❤️", "🔥", "👍", "🙏", "😆", "😮", "😢"],
  );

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
    const next1 = recordRecentReaction("🔥");
    assert.deepEqual(next1, ["🔥"]);
    assert.deepEqual(bubbleAUpdates, [["🔥"]]);
    assert.deepEqual(bubbleBUpdates, [["🔥"]]);
    assert.equal(getDirectHoverReactions(bubbleBUpdates[0])[0], "🔥");

    const next2 = recordRecentReaction("/-heart");
    assert.deepEqual(next2, ["❤️", "🔥"]);
    assert.deepEqual(bubbleBUpdates[1], ["❤️", "🔥"]);
    assert.deepEqual(loadRecentReactions(), ["❤️", "🔥"]);

    recordRecentReaction("/-none");
    assert.equal(bubbleBUpdates.length, 2);

    const isolatedStorage = makeMemoryStorage();
    assert.deepEqual(recordRecentReaction("🚀", isolatedStorage), ["🚀"]);
    assert.equal(bubbleBUpdates.length, 2);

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

test("normalizeReactionActors, groupReactionActorsByPerson, and formatReactionQuickTooltip merge multi-emoji actors cleanly", () => {
  const normalized = normalizeReactionActors(
    [
      { actor_id: "u2", emoji: "❤️", count: 2, me: false },
      { actor_id: "u2", emoji: "😆", count: 1, me: false },
      { actor_id: "u1", emoji: "👍", count: 1, me: false },
      { actor_id: "u-me", emoji: "/-heart", count: 3, me: false },
      { actor_id: "me", emoji: "🔥", count: 1, me: true },
    ],
    "u-me",
  );
  const grouped = groupReactionActorsByPerson(normalized);
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].me, true);
  assert.equal(grouped[0].totalCount, 4);
  assert.deepEqual(grouped[0].emojis, [
    { emoji: "❤️", count: 3 },
    { emoji: "🔥", count: 1 },
  ]);
  assert.equal(grouped[1].actor_id, "u2");
  assert.equal(grouped[1].totalCount, 3);
  assert.deepEqual(grouped[1].emojis, [
    { emoji: "❤️", count: 2 },
    { emoji: "😆", count: 1 },
  ]);
  assert.equal(grouped[2].actor_id, "u1");
  assert.equal(grouped[2].totalCount, 1);

  const summary = summarizeBubbleReactions([
    { emoji: "❤️", count: 5, me: true },
    { emoji: "😆", count: 1, me: false },
    { emoji: "👍", count: 1, me: false },
    { emoji: "🔥", count: 1, me: true },
  ]);
  const names: Record<string, string> = { u1: "Lan", u2: "Minh Anh" };
  assert.equal(
    formatReactionQuickTooltip(
      grouped,
      summary,
      (id, me) => (me ? "Bạn" : names[id] || id),
      (n) => `và ${n} người khác`,
      2,
    ),
    "Bạn, Minh Anh và 1 người khác",
  );
  assert.equal(
    formatReactionQuickTooltip(
      [],
      summary,
      (id, me) => (me ? "Bạn" : id),
      (n) => `và ${n} người khác`,
    ),
    summary.breakdownLabel,
  );
});

test("quick-react shortcut pref persists, normalizes corrupt storage, and broadcasts live updates", () => {
  assert.deepEqual(DEFAULT_QUICK_REACT_SHORTCUT_PREF, { modifier: "shift", emoji: "❤️" });
  assert.deepEqual([...QUICK_REACT_SHORTCUT_EMOJIS], ["❤️", "👍", "😆", "😮", "😢", "😠"]);

  const storage = makeMemoryStorage();
  assert.deepEqual(loadQuickReactShortcutPref(storage), { modifier: "shift", emoji: "❤️" });

  const saved = saveQuickReactShortcutPref({ modifier: "alt", emoji: "/-strong" }, storage);
  assert.deepEqual(saved, { modifier: "alt", emoji: "👍" });
  assert.deepEqual(loadQuickReactShortcutPref(storage), { modifier: "alt", emoji: "👍" });
  assert.equal(storage.store.get(QUICK_REACT_SHORTCUT_STORAGE_KEY), '{"modifier":"alt","emoji":"👍"}');

  storage.store.set(QUICK_REACT_SHORTCUT_STORAGE_KEY, "{not-valid-json");
  assert.deepEqual(loadQuickReactShortcutPref(storage), { modifier: "shift", emoji: "❤️" });

  assert.deepEqual(normalizeQuickReactShortcutPref({ modifier: "weird", emoji: "   " }), {
    modifier: "shift",
    emoji: "❤️",
  });
  assert.deepEqual(normalizeQuickReactShortcutPref(null), { modifier: "shift", emoji: "❤️" });

  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const mockLocal = makeMemoryStorage();
  (globalThis as { localStorage?: unknown }).localStorage = mockLocal;
  const received: QuickReactShortcutPref[] = [];
  const unsubGood = subscribeQuickReactShortcutPref((p) => received.push(p));
  const unsubThrow = subscribeQuickReactShortcutPref(() => {
    throw new Error("boom");
  });
  try {
    saveQuickReactShortcutPref({ modifier: "off", emoji: "😆" });
    assert.deepEqual(received, [{ modifier: "off", emoji: "😆" }]);

    // Isolated custom storage does not emit to global listeners
    saveQuickReactShortcutPref({ modifier: "shift", emoji: "😮" }, storage);
    assert.deepEqual(received, [{ modifier: "off", emoji: "😆" }]);
  } finally {
    unsubGood();
    unsubThrow();
    if (prevLocalStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = prevLocalStorage;
    }
  }
});

test("shouldTriggerBubbleQuickReactClick respects modifier mode, selectMode, interactive targets, and text selection", () => {
  const baseShift = {
    modifier: "shift" as const,
    selectMode: false,
    isRecalled: false,
    hasSendStatus: false,
    isInteractiveTarget: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: true,
    button: 0,
    selectedText: "",
  };
  assert.equal(shouldTriggerBubbleQuickReactClick(baseShift), true);
  assert.equal(shouldTriggerBubbleQuickReactClick({ ...baseShift, selectedText: "   " }), true);

  assert.equal(
    shouldTriggerBubbleQuickReactClick({
      ...baseShift,
      modifier: "alt",
      shiftKey: false,
      altKey: true,
    }),
    true,
  );

  const blockedCases = [
    { modifier: "off" as const },
    { modifier: "alt" as const, shiftKey: true, altKey: false },
    { modifier: "shift" as const, shiftKey: false, altKey: true },
    { shiftKey: false },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { button: 2 },
    { selectMode: true },
    { isRecalled: true },
    { hasSendStatus: true },
    { isInteractiveTarget: true },
    { selectedText: "highlighted text" },
  ];
  for (const override of blockedCases) {
    assert.equal(shouldTriggerBubbleQuickReactClick({ ...baseShift, ...override }), false);
  }
});

test("computeQuickReactFlight spawns from cursor, locks anchor and scatters inside bubble on burst, and lands on reaction pill", () => {
  const bubbleRect = { left: 100, top: 200, width: 260, height: 120 };
  const targetRect = { left: 112, top: 300, width: 44, height: 22 };

  const single = computeQuickReactFlight({
    bubbleRect,
    targetRect,
    pointer: { x: 240, y: 245 },
    burstIndex: 0,
    jitter: 0.5,
  });
  assert.equal(single.startX, 240);
  assert.equal(single.startY, 245);
  assert.equal(single.startX + single.endDx, 134);
  assert.equal(single.startY + single.endDy, 311);
  assert.ok(single.c1Dy < 0, "first pop should lift upward before arcing to pill");
  assert.ok(single.peakScale > 1.2);
  assert.ok(single.landBumpDelayMs < single.durationMs);

  const frames = buildQuickReactKeyframes(single, 24);
  assert.equal(frames.length, 25);
  assert.equal(frames[0].offset, 0);
  assert.equal(frames[0].opacity, 0);
  assert.equal(frames[24].offset, 1);
  assert.equal(frames[24].opacity, 0);
  assert.ok(frames[24].transform.includes(`${single.endDx}.0px`));
  assert.ok(frames[24].transform.includes(`${single.endDy}.0px`));

  // Rapid consecutive clicks share the exact same spawn anchor and scatter to distinct Bezier arcs inside the bubble
  const anchor = { x: single.startX, y: single.startY };
  const burstPoints = [1, 2, 3, 4].map((idx) =>
    computeQuickReactFlight({
      bubbleRect,
      targetRect,
      pointer: { x: 290, y: 280 },
      streakAnchor: anchor,
      burstIndex: idx,
      jitter: (idx * 0.23) % 1,
    }),
  );
  for (const spec of burstPoints) {
    assert.equal(spec.startX, anchor.x);
    assert.equal(spec.startY, anchor.y);
    assert.equal(spec.startX + spec.endDx, 134);
    assert.equal(spec.startY + spec.endDy, 311);
    const c1X = spec.startX + spec.c1Dx;
    const c1Y = spec.startY + spec.c1Dy;
    assert.ok(c1X >= bubbleRect.left && c1X <= bubbleRect.left + bubbleRect.width);
    assert.ok(c1Y >= bubbleRect.top - 24 && c1Y <= bubbleRect.top + bubbleRect.height);
  }
  const uniqueArcs = new Set(burstPoints.map((p) => `${p.c1Dx},${p.c1Dy}|${p.c2Dx},${p.c2Dy}`));
  assert.ok(uniqueArcs.size >= 3, "rapid burst should scatter across multiple distinct Bezier arcs");

  // First reaction (no pill rendered yet) predicts bottom-left footer landing inside bubble
  const firstEver = computeQuickReactFlight({
    bubbleRect,
    targetRect: null,
    pointer: { x: 200, y: 240 },
    burstIndex: 0,
    jitter: 0.4,
  });
  const predictedEndX = firstEver.startX + firstEver.endDx;
  const predictedEndY = firstEver.startY + firstEver.endDy;
  assert.ok(predictedEndX >= bubbleRect.left && predictedEndX <= bubbleRect.left + 40);
  assert.ok(predictedEndY >= bubbleRect.top + bubbleRect.height - 25 && predictedEndY <= bubbleRect.top + bubbleRect.height);
});

test("shouldTriggerBubbleDoubleClickReply ignores modifier-held double clicks and recent quick-react bursts", () => {
  const baseRowBg = {
    selectMode: false,
    isRecalled: false,
    hasSendStatus: false,
    isInteractiveTarget: false,
    isRowBackground: true,
    selectedText: "",
  };
  assert.equal(shouldTriggerBubbleDoubleClickReply(baseRowBg), true);
  assert.equal(shouldTriggerBubbleDoubleClickReply({ ...baseRowBg, shiftKey: true }), false);
  assert.equal(shouldTriggerBubbleDoubleClickReply({ ...baseRowBg, altKey: true }), false);
  assert.equal(shouldTriggerBubbleDoubleClickReply({ ...baseRowBg, ctrlKey: true }), false);
  assert.equal(shouldTriggerBubbleDoubleClickReply({ ...baseRowBg, metaKey: true }), false);
  assert.equal(
    shouldTriggerBubbleDoubleClickReply({ ...baseRowBg, recentQuickReact: true }),
    false,
  );
});
