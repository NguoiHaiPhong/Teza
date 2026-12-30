import test from "node:test";
import assert from "node:assert/strict";
import type { NotifyToastPayload } from "../src/types.ts";
import {
  clampNotifyDurationMs,
  clampNotifyStackLimit,
  computeEffectiveInAppMaxVisible,
  decideNotifyDeliveryTarget,
  extendNotifyStackAfterHover,
  markNotifyItemLeaving,
  mergeNotifyStack,
  nextNotifyTickDelayMs,
  NOTIFY_LEAVE_MS,
  NOTIFY_RESUME_MS,
  NOTIFY_STACK_DEFAULT,
  NOTIFY_STACK_MAX,
  removeNotifyThreadImmediate,
  tickNotifyStack,
  trimNotifyStack,
} from "../src/utils/notifyStack.ts";

function makePayload(overrides: Partial<NotifyToastPayload> = {}): NotifyToastPayload {
  return {
    thread_id: "t1",
    title: "Minh",
    body: "Xin chào",
    avatar: "",
    theme: "zalo-light",
    position: "bottom-right",
    duration_ms: 5000,
    ...overrides,
  };
}

test("mergeNotifyStack stacks up to 3 chats, coalesces same thread, dedupes msg_id, and evicts oldest", () => {
  let stack = mergeNotifyStack([], [makePayload({ thread_id: "t1", msg_id: "m1" })], 1_000);
  assert.equal(stack.length, 1);
  assert.equal(stack[0].count, 1);
  const stableId = stack[0].id;

  // Same msg_id does not bump count
  stack = mergeNotifyStack(stack, [makePayload({ thread_id: "t1", msg_id: "m1" })], 1_200);
  assert.equal(stack.length, 1);
  assert.equal(stack[0].count, 1);
  assert.equal(stack[0].id, stableId);

  // New msg_id in same thread coalesces cleanly
  stack = mergeNotifyStack(
    stack,
    [makePayload({ thread_id: "t1", body: "Tin thứ 2", msg_id: "m2" })],
    1_500,
  );
  assert.equal(stack.length, 1);
  assert.equal(stack[0].count, 2);
  assert.equal(stack[0].body, "Tin thứ 2");
  assert.equal(stack[0].id, stableId);

  // Add t2 and t3 -> reaches NOTIFY_STACK_DEFAULT (3)
  stack = mergeNotifyStack(
    stack,
    [
      makePayload({ thread_id: "t2", title: "Lan", msg_id: "m3" }),
      makePayload({ thread_id: "t3", title: "Hùng", msg_id: "m4" }),
    ],
    2_000,
  );
  assert.equal(stack.length, NOTIFY_STACK_DEFAULT);
  assert.deepEqual(
    stack.map((x) => x.thread_id),
    ["t1", "t2", "t3"],
  );

  // Refresh t1 so t2 becomes oldest activity, then add t4 -> evicts t2
  stack = mergeNotifyStack(stack, [makePayload({ thread_id: "t1", msg_id: "m5" })], 2_500);
  stack = mergeNotifyStack(stack, [makePayload({ thread_id: "t4", msg_id: "m6" })], 3_000);
  assert.equal(stack.length, 3);
  assert.deepEqual(
    stack.map((x) => x.thread_id),
    ["t1", "t3", "t4"],
  );
});

test("mergeNotifyStack prefers evicting leaving cards and revives leaving card on new message", () => {
  let stack = mergeNotifyStack(
    [],
    [
      makePayload({ thread_id: "t1" }),
      makePayload({ thread_id: "t2" }),
      makePayload({ thread_id: "t3" }),
    ],
    1_000,
  );
  // Mark t3 as leaving; adding t4 should evict t3 (not older t1)
  stack = markNotifyItemLeaving(stack, "t3", 1_100);
  stack = mergeNotifyStack(stack, [makePayload({ thread_id: "t4" })], 1_200);
  assert.deepEqual(
    stack.map((x) => x.thread_id),
    ["t1", "t2", "t4"],
  );

  // Mark t2 as leaving, then new message arrives for t2 -> revives it
  stack = markNotifyItemLeaving(stack, "t2", 1_300);
  assert.equal(stack[1].leaving_at_ms, 1_300);
  stack = mergeNotifyStack(stack, [makePayload({ thread_id: "t2", body: "Quay lại!" })], 1_350);
  assert.equal(stack[1].leaving_at_ms, undefined);
  assert.equal(stack[1].count, 2);
});

test("mergeNotifyStack coalesces locked anonymous notifications under __locked__", () => {
  let stack = mergeNotifyStack(
    [],
    [
      makePayload({ thread_id: "", title: "Teza", body: "Bạn có tin nhắn mới" }),
      makePayload({ thread_id: "", title: "Teza", body: "Bạn có tin nhắn mới" }),
    ],
    1_000,
  );
  assert.equal(stack.length, 1);
  assert.equal(stack[0].key, "__locked__");
  assert.equal(stack[0].count, 2);
});

test("tickNotifyStack, hover pause/extend, and removeNotifyThreadImmediate manage lifecycle cleanly", () => {
  let stack = mergeNotifyStack([], [makePayload({ thread_id: "t1", duration_ms: 3000 })], 1_000);
  stack = mergeNotifyStack(stack, [makePayload({ thread_id: "t2", duration_ms: 5000 })], 2_000);

  // Hovering pauses expiry
  assert.equal(nextNotifyTickDelayMs(stack, 3_500, true), null);
  const paused = tickNotifyStack(stack, 4_500, true);
  assert.equal(paused.changed, false);

  // Hover leave extends t1 (expired at 4000) to 4500 + 1200 = 5700
  stack = extendNotifyStackAfterHover(stack, 4_500);
  assert.equal(stack[0].expires_at_ms, 4_500 + NOTIFY_RESUME_MS);
  assert.equal(stack[1].expires_at_ms, 7_000);
  assert.equal(nextNotifyTickDelayMs(stack, 4_500, false), NOTIFY_RESUME_MS);

  // At 5700, t1 enters leaving state
  const step1 = tickNotifyStack(stack, 5_700, false);
  assert.equal(step1.changed, true);
  assert.equal(step1.next[0].leaving_at_ms, 5_700);
  assert.equal(nextNotifyTickDelayMs(step1.next, 5_700, false), NOTIFY_LEAVE_MS);

  // After NOTIFY_LEAVE_MS, t1 is removed while t2 remains
  const step2 = tickNotifyStack(step1.next, 5_700 + NOTIFY_LEAVE_MS, false);
  assert.equal(step2.changed, true);
  assert.deepEqual(
    step2.next.map((x) => x.thread_id),
    ["t2"],
  );

  // Opening t2 removes it immediately
  const cleared = removeNotifyThreadImmediate(step2.next, "t2");
  assert.equal(cleared.length, 0);
});

test("clampNotifyDurationMs bounds duration within [2500, 15000]", () => {
  assert.equal(clampNotifyDurationMs(500), 2500);
  assert.equal(clampNotifyDurationMs(5000), 5000);
  assert.equal(clampNotifyDurationMs(60000), 15000);
  assert.equal(clampNotifyDurationMs(Number.NaN), 5000);
});

test("configurable stack limit supports 1..5, trims oldest on decrease, and fits viewport height", () => {
  assert.equal(clampNotifyStackLimit(undefined), NOTIFY_STACK_DEFAULT);
  assert.equal(clampNotifyStackLimit(0), 1);
  assert.equal(clampNotifyStackLimit(5), NOTIFY_STACK_MAX);
  assert.equal(clampNotifyStackLimit(99), NOTIFY_STACK_MAX);

  let stack = mergeNotifyStack(
    [],
    [1, 2, 3, 4, 5, 6].map((n) => makePayload({ thread_id: `t${n}`, msg_id: `m${n}` })),
    1_000,
    5,
  );
  assert.equal(stack.length, 5);
  assert.deepEqual(
    stack.map((x) => x.thread_id),
    ["t2", "t3", "t4", "t5", "t6"],
  );

  // Lowering limit from 5 to 2 trims oldest
  const trimmed = trimNotifyStack(stack, 2);
  assert.equal(trimmed.length, 2);

  // Viewport clamping keeps composer clear on compact heights
  assert.equal(computeEffectiveInAppMaxVisible(5, 760), 5);
  assert.equal(computeEffectiveInAppMaxVisible(5, 520), 4);
  assert.equal(computeEffectiveInAppMaxVisible(5, 360), 2);
  assert.equal(computeEffectiveInAppMaxVisible(2, 760), 2);
});

test("decideNotifyDeliveryTarget routes mutually exclusively between in-app, desktop popup, and OS native", () => {
  // Focused desktop without WebApp overlay -> in-app
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: true,
      windowFocused: true,
      isLocked: false,
      webAppInlineTopActive: false,
      useCustomPopup: true,
    }),
    "in-app",
  );

  // Focused desktop WITH embedded WebApp covering chat area -> floating desktop popup
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: true,
      windowFocused: true,
      isLocked: false,
      webAppInlineTopActive: true,
      useCustomPopup: true,
    }),
    "desktop-popup",
  );

  // Locked app -> floating desktop popup
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: true,
      windowFocused: true,
      isLocked: true,
      webAppInlineTopActive: false,
      useCustomPopup: true,
    }),
    "desktop-popup",
  );

  // Explicit desktop preview in Settings -> desktop popup even when focused
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: true,
      windowFocused: true,
      isLocked: false,
      webAppInlineTopActive: false,
      useCustomPopup: true,
      forceDesktopPopup: true,
    }),
    "desktop-popup",
  );

  // Unfocused with custom popup off -> OS native (unless BUZZ)
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: true,
      windowFocused: false,
      isLocked: false,
      webAppInlineTopActive: false,
      useCustomPopup: false,
      isBuzz: false,
    }),
    "os-native",
  );
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: true,
      windowFocused: false,
      isLocked: false,
      webAppInlineTopActive: false,
      useCustomPopup: false,
      isBuzz: true,
    }),
    "desktop-popup",
  );

  // Web mode -> always in-app
  assert.equal(
    decideNotifyDeliveryTarget({
      isDesktopTauri: false,
      windowFocused: false,
      isLocked: false,
      webAppInlineTopActive: false,
      useCustomPopup: true,
    }),
    "in-app",
  );
});
