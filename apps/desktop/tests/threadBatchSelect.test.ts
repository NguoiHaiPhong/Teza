import test from "node:test";
import assert from "node:assert/strict";
import type { ThreadDto } from "../src/types.ts";
import {
  applyBatchArchiveToThreads,
  applyLowPriorityToThreads,
  isThreadBatchSelectable,
  toggleThreadSelectionWithRange,
} from "../src/utils/threadBatchSelect.ts";

function makeThread(overrides: Partial<ThreadDto> & { id: string }): ThreadDto {
  return {
    title: overrides.id,
    avatar: "",
    kind: "direct",
    last_preview: "",
    last_ts: 1_700_000_000_000,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    is_archived: false,
    is_hidden: false,
    is_low_priority: false,
    ...overrides,
  };
}

test("isThreadBatchSelectable blocks cloud and hidden chats when archiving, but allows unarchiving any archived row", () => {
  const direct = makeThread({ id: "u1", kind: "direct" });
  const group = makeThread({ id: "g2", kind: "group" });
  const cloud = makeThread({ id: "cloud-me", kind: "cloud" });
  const archivedCloud = makeThread({ id: "cloud-me", kind: "cloud", is_archived: true });
  const hidden = makeThread({ id: "u3", kind: "direct", is_hidden: true });
  const archivedDirect = makeThread({ id: "u4", kind: "direct", is_archived: true });

  assert.equal(isThreadBatchSelectable(direct, false, false), true);
  assert.equal(isThreadBatchSelectable(group, false, false), true);
  assert.equal(isThreadBatchSelectable(cloud, false, false), false);
  assert.equal(isThreadBatchSelectable(hidden, false, false), false);
  assert.equal(isThreadBatchSelectable(direct, true, false), false);

  assert.equal(isThreadBatchSelectable(archivedDirect, false, true), true);
  assert.equal(isThreadBatchSelectable(archivedCloud, false, true), true);
  assert.equal(isThreadBatchSelectable(direct, false, true), false);
  assert.equal(isThreadBatchSelectable(archivedDirect, true, true), false);
});

test("toggleThreadSelectionWithRange handles single toggle and Shift+Click contiguous range", () => {
  const visible = ["u1", "u2", "u3", "u4", "u5"];
  const step1 = toggleThreadSelectionWithRange(new Set(), visible, "u2", null, false);
  assert.deepEqual([...step1.nextIds], ["u2"]);
  assert.equal(step1.nextAnchor, "u2");

  const step2 = toggleThreadSelectionWithRange(step1.nextIds, visible, "u4", step1.nextAnchor, true);
  assert.deepEqual([...step2.nextIds].sort(), ["u2", "u3", "u4"]);
  assert.equal(step2.nextAnchor, "u4");

  // Shift+Click on an already-selected item unselects the contiguous range
  const step3 = toggleThreadSelectionWithRange(step2.nextIds, visible, "u2", step2.nextAnchor, true);
  assert.deepEqual([...step3.nextIds], []);
});

test("2A mutual exclusivity: batch archive clears is_low_priority and low priority clears is_archived", () => {
  const list = [
    makeThread({ id: "u1", is_low_priority: true }),
    makeThread({ id: "u2", is_archived: false, is_low_priority: false }),
    makeThread({ id: "u3", is_archived: true, is_low_priority: false }),
  ];

  const archived = applyBatchArchiveToThreads(list, new Set(["u1", "u2"]), true);
  assert.equal(archived[0].is_archived, true);
  assert.equal(archived[0].is_low_priority, false);
  assert.equal(archived[1].is_archived, true);
  assert.equal(archived[1].is_low_priority, false);
  assert.equal(archived[2].is_archived, true);

  const unarchived = applyBatchArchiveToThreads(archived, new Set(["u1"]), false);
  assert.equal(unarchived[0].is_archived, false);
  assert.equal(unarchived[0].is_low_priority, false);

  const movedToLow = applyLowPriorityToThreads(archived, "u3", true);
  assert.equal(movedToLow[2].is_low_priority, true);
  assert.equal(movedToLow[2].is_archived, false);
});
