import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import type { TimelineEntry } from "../src/utils/albumLayout.ts";
import {
  collectRecallableMessages,
  computeDragSelectionSet,
  computeEdgeAutoScrollDelta,
  computeShiftClickSelection,
  getEntrySelectableMsgIds,
  isEntryFullySelected,
  isPointOnScrollbar,
  setsEqual,
  shouldEscalateTextDrag,
} from "../src/utils/dragMessageSelect.ts";

function makeMsg(overrides: Partial<MessageDto> & { msg_id: string }): MessageDto {
  return {
    thread_id: "t1",
    sender_id: "u1",
    sender_name: "Alice",
    text: "hello",
    ts: 1700000000000,
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    msg_type: "text",
    ...overrides,
  };
}

test("getEntrySelectableMsgIds filters unsent messages, supports albums, and skips hidden blocked stickers", () => {
  const normal: TimelineEntry = { kind: "single", msg: makeMsg({ msg_id: "m1" }), index: 0 };
  assert.deepEqual(getEntrySelectableMsgIds(normal), ["m1"]);

  const sending: TimelineEntry = {
    kind: "single",
    msg: makeMsg({ msg_id: "m2", send_status: "sending" }),
    index: 1,
  };
  assert.deepEqual(getEntrySelectableMsgIds(sending), []);

  const recalled: TimelineEntry = {
    kind: "single",
    msg: makeMsg({ msg_id: "m3", is_recalled: true }),
    index: 2,
  };
  // Recalled messages remain selectable for local bulk deletion (matching single-click selectMode).
  assert.deepEqual(getEntrySelectableMsgIds(recalled), ["m3"]);

  const album: TimelineEntry = {
    kind: "album",
    id: "alb1",
    messages: [
      makeMsg({ msg_id: "p1", msg_type: "photo" }),
      makeMsg({ msg_id: "p2", msg_type: "photo", send_status: "failed" }),
      makeMsg({ msg_id: "p3", msg_type: "photo" }),
    ],
    firstIndex: 3,
    lastIndex: 5,
  };
  assert.deepEqual(getEntrySelectableMsgIds(album), ["p1", "p3"]);

  const hiddenSticker: TimelineEntry = {
    kind: "single",
    msg: makeMsg({
      msg_id: "stk1",
      msg_type: "sticker",
      attachment_name: "sticker_42_999.webp",
    }),
    index: 6,
  };
  const rules = [
    {
      id: "r1",
      kind: "sticker" as const,
      value: "999",
      scopeThreadId: null,
      createdAt: 1,
    },
  ];
  assert.deepEqual(
    getEntrySelectableMsgIds(hiddenSticker, {
      blockedStickerRules: rules,
      blockedStickerMode: "hide",
    }),
    [],
  );
  assert.deepEqual(
    getEntrySelectableMsgIds(hiddenSticker, {
      blockedStickerRules: rules,
      blockedStickerMode: "collapse",
    }),
    ["stk1"],
  );
});

test("computeDragSelectionSet selects forward/backward, shrinks cleanly on reverse, and supports paint-deselect", () => {
  const entries = [["m0"], ["m1"], ["a1", "a2"], [], ["m4"], ["m5"]];

  // Drag downward from 1 -> 4
  const down = computeDragSelectionSet({
    baseSelection: new Set(),
    mode: "add",
    anchorIndex: 1,
    currentIndex: 4,
    entrySelectableIds: entries,
  });
  assert.deepEqual([...down].sort(), ["a1", "a2", "m1", "m4"]);

  // Reverse drag back upward to 2 (m4 must drop off cleanly)
  const shrunk = computeDragSelectionSet({
    baseSelection: new Set(),
    mode: "add",
    anchorIndex: 1,
    currentIndex: 2,
    entrySelectableIds: entries,
  });
  assert.deepEqual([...shrunk].sort(), ["a1", "a2", "m1"]);

  // Drag upward from 4 -> 0 preserving pre-existing selection m5
  const up = computeDragSelectionSet({
    baseSelection: new Set(["m5"]),
    mode: "add",
    anchorIndex: 4,
    currentIndex: 0,
    entrySelectableIds: entries,
  });
  assert.deepEqual([...up].sort(), ["a1", "a2", "m0", "m1", "m4", "m5"]);

  // Paint-deselect in selectMode from 2 -> 4 removes album + m4 while keeping m0, m1, m5
  const deselected = computeDragSelectionSet({
    baseSelection: up,
    mode: "remove",
    anchorIndex: 2,
    currentIndex: 4,
    entrySelectableIds: entries,
  });
  assert.deepEqual([...deselected].sort(), ["m0", "m1", "m5"]);
});

test("isEntryFullySelected checks all album messages", () => {
  assert.equal(isEntryFullySelected([], new Set(["m1"])), false);
  assert.equal(isEntryFullySelected(["a1", "a2"], new Set(["a1"])), false);
  assert.equal(isEntryFullySelected(["a1", "a2"], new Set(["a1", "a2", "m9"])), true);
});

test("computeShiftClickSelection selects and deselects contiguous ranges cleanly", () => {
  const ordered = ["m0", "m1", "m2", "m3", "m4"];
  const added = computeShiftClickSelection({
    currentSelection: new Set(["m1"]),
    anchorMsgId: "m1",
    targetMsgId: "m4",
    orderedSelectableMsgIds: ordered,
  });
  assert.deepEqual([...added].sort(), ["m1", "m2", "m3", "m4"]);

  const removed = computeShiftClickSelection({
    currentSelection: added,
    anchorMsgId: "m3",
    targetMsgId: "m1",
    orderedSelectableMsgIds: ordered,
  });
  assert.deepEqual([...removed].sort(), ["m4"]);
});

test("shouldEscalateTextDrag protects intra-message text highlighting and escalates cleanly across entries", () => {
  // Horizontal text selection inside the same 1-line message never escalates
  assert.equal(
    shouldEscalateTextDrag({
      startX: 100,
      startY: 200,
      clientX: 340,
      clientY: 205,
      startEntryIndex: 4,
      currentEntryIndex: 4,
    }),
    false,
  );

  // Tiny vertical wobble (<12px) even if near boundary never escalates
  assert.equal(
    shouldEscalateTextDrag({
      startX: 100,
      startY: 200,
      clientX: 180,
      clientY: 209,
      startEntryIndex: 4,
      currentEntryIndex: 5,
    }),
    false,
  );

  // Deliberate cross-entry vertical drag (>=12px vertical & different entry) escalates!
  assert.equal(
    shouldEscalateTextDrag({
      startX: 100,
      startY: 200,
      clientX: 110,
      clientY: 222,
      startEntryIndex: 4,
      currentEntryIndex: 5,
    }),
    true,
  );
});

test("computeEdgeAutoScrollDelta accelerates near top/bottom edges and returns 0 in middle", () => {
  assert.equal(computeEdgeAutoScrollDelta(300, 100, 700), 0);
  const nearTop = computeEdgeAutoScrollDelta(120, 100, 700);
  const pastTop = computeEdgeAutoScrollDelta(70, 100, 700);
  assert.ok(nearTop < 0);
  assert.ok(pastTop < nearTop);

  const nearBottom = computeEdgeAutoScrollDelta(680, 100, 700);
  const pastBottom = computeEdgeAutoScrollDelta(730, 100, 700);
  assert.ok(nearBottom > 0);
  assert.ok(pastBottom > nearBottom);
});

test("isPointOnScrollbar ignores scrollbar tracks and setsEqual compares sets accurately", () => {
  assert.equal(isPointOnScrollbar(505, 200, { left: 100, top: 50 }, 400, 600), true);
  assert.equal(isPointOnScrollbar(490, 200, { left: 100, top: 50 }, 400, 600), false);
  assert.equal(isPointOnScrollbar(250, 655, { left: 100, top: 50 }, 400, 600), true);

  assert.equal(setsEqual(new Set(["a", "b"]), new Set(["b", "a"])), true);
  assert.equal(setsEqual(new Set(["a"]), new Set(["a", "b"])), false);
});

test("collectRecallableMessages enforces outgoing, non-cloud, non-recalled, finalized, and undo window rules", () => {
  const now = 1_750_000_000_000;
  const msgs: MessageDto[] = [
    makeMsg({ msg_id: "ok-1", is_outgoing: true, ts: now - 60_000 }),
    makeMsg({ msg_id: "incoming", is_outgoing: false, ts: now - 10_000 }),
    makeMsg({ msg_id: "recalled", is_outgoing: true, is_recalled: true, ts: now - 10_000 }),
    makeMsg({ msg_id: "sending", is_outgoing: true, send_status: "sending", ts: now - 1_000 }),
    makeMsg({ msg_id: "expired", is_outgoing: true, ts: now - 90_000_000 }),
    makeMsg({ msg_id: "ok-sec-ts", is_outgoing: true, ts: Math.floor((now - 30_000) / 1000) }),
  ];

  assert.deepEqual(
    collectRecallableMessages(msgs, "direct", 86_400, now).map((m) => m.msg_id),
    ["ok-1", "ok-sec-ts"],
  );
  assert.deepEqual(
    collectRecallableMessages(msgs, "group", 86_400, now).map((m) => m.msg_id),
    ["ok-1", "ok-sec-ts"],
  );
  assert.deepEqual(collectRecallableMessages(msgs, "cloud", 86_400, now), []);
});
