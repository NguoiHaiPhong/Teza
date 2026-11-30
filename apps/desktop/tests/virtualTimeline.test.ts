import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import { groupTimelineEntries } from "../src/utils/albumLayout.ts";
import {
  absorbHeightDeltaIntoTopSpacer,
  buildVirtualOffsets,
  computeAnchorScrollDelta,
  computeScrollTopForIndex,
  computeVirtualWindow,
  estimateTimelineEntryHeight,
  findFirstVisibleIndex,
  getTimelineEntryKey,
  shouldRecomputeVirtualWindow,
} from "../src/utils/virtualTimeline.ts";

function makeMsg(i: number, overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    msg_id: `m-${i}`,
    thread_id: "t1",
    sender_id: i % 2 === 0 ? "me" : "peer",
    sender_name: i % 2 === 0 ? "Bạn" : "An",
    text: `Tin nhắn số ${i}`,
    msg_type: "chat.text",
    ts: 1_700_000_000_000 + i * 60_000,
    is_outgoing: i % 2 === 0,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    ...overrides,
  };
}

test("virtualTimeline keeps mounted DOM bounded on 1000+ messages and resolves offsets accurately", () => {
  const msgs = Array.from({ length: 1000 }, (_, i) => makeMsg(i));
  const entries = groupTimelineEntries(msgs);
  const keys = entries.map(getTimelineEntryKey);
  const estimates = entries.map((e, idx) =>
    estimateTimelineEntryHeight(e, {
      showDate: idx % 50 === 0,
      showUnread: idx === 950,
      isGroupIncoming: idx % 2 === 1,
    }),
  );
  const measured = new Map<string, number>();
  measured.set("msg:m-500", 180);

  const layout = buildVirtualOffsets(keys, estimates, measured);
  assert.equal(layout.offsets.length, 1000);
  assert.equal(layout.heights[500], 180);
  assert.equal(layout.totalHeight, layout.offsets[999] + layout.heights[999]);

  // Mid-list viewport window mounts only ~40-60 entries instead of all 1000
  const scrollAt500 = computeScrollTopForIndex(layout, 500, 720, "center");
  const win = computeVirtualWindow(layout, scrollAt500, 720, 600);
  assert.equal(win.virtualized, true);
  assert.ok(win.startIndex <= 500 && win.endIndex >= 500);
  const mountedCount = win.endIndex - win.startIndex + 1;
  assert.ok(mountedCount >= 20 && mountedCount <= 80, `Expected 20..80 mounted, got ${mountedCount}`);
  assert.equal(win.topSpacerPx, layout.offsets[win.startIndex]);
  assert.equal(
    win.topSpacerPx +
      layout.heights.slice(win.startIndex, win.endIndex + 1).reduce((a, b) => a + b, 0) +
      win.bottomSpacerPx,
    layout.totalHeight,
  );

  // Binary search finds exact first visible entry for sticky date pill in O(log N)
  const firstVis = findFirstVisibleIndex(layout.offsets, layout.heights, layout.offsets[500] + 10);
  assert.equal(firstVis, 500);

  // Short threads (< 40 entries) skip virtualization overhead
  const shortLayout = buildVirtualOffsets(keys.slice(0, 20), estimates.slice(0, 20), measured);
  const shortWin = computeVirtualWindow(shortLayout, 0, 720);
  assert.equal(shortWin.virtualized, false);
  assert.equal(shortWin.startIndex, 0);
  assert.equal(shortWin.endIndex, 19);
  assert.equal(shortWin.topSpacerPx, 0);
  assert.equal(shortWin.bottomSpacerPx, 0);
});

test("virtualTimeline anchor delta preserves scroll position when prepending older messages or resizing above viewport", () => {
  const initialKeys = ["msg:m-10", "msg:m-11", "msg:m-12"];
  const initialEst = [80, 120, 90];
  const measured = new Map<string, number>();

  const before = buildVirtualOffsets(initialKeys, initialEst, measured);
  const prevAnchorOffset = before.offsets[0]; // m-10 at y=0

  // Prepend 2 older messages above m-10
  const afterKeys = ["msg:m-8", "msg:m-9", ...initialKeys];
  const afterEst = [200, 150, ...initialEst];
  const after = buildVirtualOffsets(afterKeys, afterEst, measured);
  const nextAnchorOffset = after.offsets[2]; // m-10 moved to y=350

  assert.equal(computeAnchorScrollDelta(prevAnchorOffset, nextAnchorOffset), 350);

  // Dynamic image decode expands m-8 from 200px to 320px (+120px)
  measured.set("msg:m-8", 320);
  const afterResize = buildVirtualOffsets(afterKeys, afterEst, measured);
  assert.equal(computeAnchorScrollDelta(nextAnchorOffset, afterResize.offsets[2]), 120);
});

test("estimateTimelineEntryHeight handles photo albums, contact cards, quotes, and reactions", () => {
  const albumMsgs = [1, 2, 3, 4].map((i) =>
    makeMsg(i, {
      msg_type: "chat.photo",
      text: "",
      attachment_url: `https://photo.zdn.vn/${i}.jpg`,
      sender_id: "peer",
      is_outgoing: false,
      ts: 1_700_000_000_000 + i * 1_000,
    }),
  );
  const entries = groupTimelineEntries(albumMsgs);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, "album");
  const albumHeight = estimateTimelineEntryHeight(entries[0], {
    showDate: true,
    showUnread: false,
    isGroupIncoming: true,
  });
  assert.ok(albumHeight >= 250, `Expected album height >= 250, got ${albumHeight}`);

  const cardEntry = groupTimelineEntries([
    makeMsg(99, {
      msg_type: "chat.card",
      text: "Danh thiếp: An",
      attachment_name: 'teza-card:{"userId":"123456","displayName":"An","avatar":"","phone":"","qrCodeUrl":""}',
      reactions: [{ emoji: "❤️", count: 2, me: true }],
    }),
  ])[0];
  const cardHeight = estimateTimelineEntryHeight(cardEntry, {
    showDate: false,
    showUnread: false,
    isGroupIncoming: false,
  });
  assert.equal(cardHeight, 148 + 26);
});

test("shouldRecomputeVirtualWindow provides ~900px hysteresis and absorbHeightDeltaIntoTopSpacer avoids scrollTop jumps", () => {
  const msgs = Array.from({ length: 400 }, (_, i) => makeMsg(i));
  const entries = groupTimelineEntries(msgs);
  const keys = entries.map(getTimelineEntryKey);
  const estimates = entries.map(() => 80);
  const layout = buildVirtualOffsets(keys, estimates, new Map());

  const initialTop = 12_000;
  const win = computeVirtualWindow(layout, initialTop, 720, 1400);
  assert.equal(win.virtualized, true);

  // Scrolling 400px up or down inside the overscan buffer requires ZERO React re-renders
  assert.equal(shouldRecomputeVirtualWindow(win, layout, initialTop - 400, 720, 480), false);
  assert.equal(shouldRecomputeVirtualWindow(win, layout, initialTop + 400, 720, 480), false);

  // Crossing near the overscan edge triggers one clean window shift
  assert.equal(shouldRecomputeVirtualWindow(win, layout, initialTop - 1050, 720, 480), true);
  assert.equal(shouldRecomputeVirtualWindow(win, layout, initialTop + 1050, 720, 480), true);

  // Positive height drift absorbed cleanly into topSpacerPx with 0 scrollTop interruption
  assert.deepEqual(absorbHeightDeltaIntoTopSpacer(2000, 120), {
    nextTopSpacerPx: 1880,
    scrollTopFallbackDelta: 0,
  });

  // Negative height drift absorbed into topSpacerPx when topSpacerPx > 0
  assert.deepEqual(absorbHeightDeltaIntoTopSpacer(2000, -90), {
    nextTopSpacerPx: 2090,
    scrollTopFallbackDelta: 0,
  });

  // Only falls back to scrollTop delta when topSpacerPx hits 0
  assert.deepEqual(absorbHeightDeltaIntoTopSpacer(40, 100), {
    nextTopSpacerPx: 0,
    scrollTopFallbackDelta: 60,
  });
});

test("prepend anchor delta keeps currently visible rows mounted inside the same virtual render", () => {
  // Initial 80 messages loaded; user scrolled up near scrollTop = 360 (entry #5 visible at top)
  const initialKeys = Array.from({ length: 80 }, (_, i) => `msg:m_${i}`);
  const initialEst = Array.from({ length: 80 }, () => 72);
  const beforeLayout = buildVirtualOffsets(initialKeys, initialEst, new Map());
  const scrollTopBefore = 360;
  const anchorIdxBefore = 5;
  const anchorOffsetBefore = beforeLayout.offsets[anchorIdxBefore];

  // 50 older messages prepended at the front
  const prependedKeys = [
    ...Array.from({ length: 50 }, (_, i) => `msg:old_${i}`),
    ...initialKeys,
  ];
  const prependedEst = Array.from({ length: prependedKeys.length }, () => 72);
  const afterLayout = buildVirtualOffsets(prependedKeys, prependedEst, new Map());
  const anchorIdxAfter = 50 + anchorIdxBefore;
  const anchorOffsetAfter = afterLayout.offsets[anchorIdxAfter];

  const prependDelta = computeAnchorScrollDelta(anchorOffsetBefore, anchorOffsetAfter);
  assert.equal(prependDelta, 50 * 72);

  // Shifting scrollTop by prependDelta synchronously keeps anchorIdxAfter (and its neighbors)
  // mounted in the very first render after prepend — zero unmount/remount flicker!
  const effectiveWin = computeVirtualWindow(afterLayout, scrollTopBefore + prependDelta, 720, 1400);
  assert.equal(effectiveWin.virtualized, true);
  assert.ok(effectiveWin.startIndex <= anchorIdxAfter && anchorIdxAfter <= effectiveWin.endIndex);
});
