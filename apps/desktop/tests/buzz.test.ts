import test from "node:test";
import assert from "node:assert/strict";
import {
  BUZZ_STREAK_WINDOW_MS,
  sendConfirmedBuzz,
  type BuzzTarget,
  type BuzzStreakMap,
  computeBuzzCooldownSec,
  evaluateIncomingBuzzEffect,
  isBuzzMessage,
  pruneExpiredBuzzCooldowns,
  recordIncomingBuzz,
  resetBuzzStreak,
} from "../src/utils/buzz.ts";

test("a confirmed BUZZ is bound to a single mounted chat, account and reply root", async () => {
  const target: BuzzTarget = { accountUid: "me", threadId: "group", rootMsgId: "parent" };
  const fail = async (): Promise<never> => assert.fail("Unexpected BUZZ");
  for (const current of [
    null,
    { ...target, accountUid: "new" },
    { ...target, threadId: "other" },
    { ...target, rootMsgId: null },
    { ...target, rootMsgId: "child" },
    { ...target },
  ]) {
    assert.equal(await sendConfirmedBuzz(target, () => current, fail, fail), null);
    let active: BuzzTarget | null = target;
    const pending = sendConfirmedBuzz(target, () => active, async () => false, fail);
    active = current;
    assert.equal(await pending, null);
  }
  for (const invalid of [{ ...target, accountUid: "" }, { ...target, threadId: "" }]) {
    assert.equal(await sendConfirmedBuzz(invalid, () => invalid, fail, fail), null);
  }
  assert.equal(await sendConfirmedBuzz(target, () => target, async () => true, fail), null);
  await assert.rejects(sendConfirmedBuzz(target, () => target, async () => { throw Error("locked"); }, fail), /locked/);
});

test("confirmed BUZZ sends one exact marker and does not automatically retry a failure", async () => {
  const target: BuzzTarget = { accountUid: "me", threadId: "direct", rootMsgId: null };
  const calls: string[][] = [];
  await assert.rejects(sendConfirmedBuzz(target, () => target, async () => false, async (...args) => {
    calls.push(args);
    throw Error("offline");
  }), /offline/);
  assert.deepEqual(calls, [["direct", "⚡ BUZZ!"]]);
});

test("isBuzzMessage detects active BUZZ markers and ignores recalled or normal texts", () => {
  assert.equal(isBuzzMessage({ is_recalled: false, text: "⚡ BUZZ!" }), true);
  assert.equal(isBuzzMessage({ is_recalled: false, text: "  ⚡   buzz  " }), true);
  assert.equal(isBuzzMessage({ is_recalled: true, text: "⚡ BUZZ!" }), false);
  assert.equal(isBuzzMessage({ is_recalled: false, text: "hello world" }), false);
});

test("recordIncomingBuzz counts consecutive streak, triggers full-screen at 3rd, and deduplicates", () => {
  const map: BuzzStreakMap = new Map();
  const base = 1_700_000_000_000;

  assert.deepEqual(recordIncomingBuzz(map, "t1", "m1", base), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });

  assert.deepEqual(recordIncomingBuzz(map, "t1", "m1", base + 500), {
    count: 1,
    isDuplicate: true,
    shouldShakeScreen: false,
  });

  assert.deepEqual(recordIncomingBuzz(map, "t1", "m2", base + 10_000), {
    count: 2,
    isDuplicate: false,
    shouldShakeScreen: false,
  });

  assert.deepEqual(recordIncomingBuzz(map, "t1", "m3", base + 20_000), {
    count: 3,
    isDuplicate: false,
    shouldShakeScreen: true,
  });

  assert.deepEqual(recordIncomingBuzz(map, "t1", "m4", base + 30_000), {
    count: 4,
    isDuplicate: false,
    shouldShakeScreen: true,
  });
});

test("buzz streaks isolate by thread, reset on normal/outgoing message, and expire after window", () => {
  const map: BuzzStreakMap = new Map();
  const base = 1_700_000_000_000;

  recordIncomingBuzz(map, "t1", "a1", base);
  recordIncomingBuzz(map, "t1", "a2", base + 1000);

  assert.deepEqual(recordIncomingBuzz(map, "t2", "b1", base + 2000), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });

  resetBuzzStreak(map, "t1");
  assert.deepEqual(recordIncomingBuzz(map, "t1", "a3", base + 3000), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });

  assert.deepEqual(recordIncomingBuzz(map, "t2", "b2", base + 2000 + BUZZ_STREAK_WINDOW_MS + 1), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });
});

test("evaluateIncomingBuzzEffect bypasses notification mute/off and escalates full-screen when locked or inactive", () => {
  const buzzMsg = { is_outgoing: false, is_recalled: false, text: "⚡ BUZZ!" };

  assert.deepEqual(
    evaluateIncomingBuzzEffect({
      msg: buzzMsg,
      isRecent: true,
      buzzEnabled: true,
      isHiddenThread: false,
      isLocked: false,
      isWindowActive: true,
      streakShouldShakeScreen: false,
      isDesktopTauri: true,
    }),
    {
      shouldTrigger: true,
      shouldShakeFullScreen: false,
      shouldShakeWindow: true,
      shouldShowPopup: true,
      shouldShowInAppToast: true,
      shouldPlaySound: true,
      intenseSound: false,
      anonymizePopup: false,
    },
  );

  assert.deepEqual(
    evaluateIncomingBuzzEffect({
      msg: buzzMsg,
      isRecent: true,
      buzzEnabled: true,
      isHiddenThread: false,
      isLocked: false,
      isWindowActive: true,
      streakShouldShakeScreen: true,
      isDesktopTauri: true,
    }),
    {
      shouldTrigger: true,
      shouldShakeFullScreen: true,
      shouldShakeWindow: false,
      shouldShowPopup: true,
      shouldShowInAppToast: true,
      shouldPlaySound: true,
      intenseSound: true,
      anonymizePopup: false,
    },
  );

  assert.deepEqual(
    evaluateIncomingBuzzEffect({
      msg: buzzMsg,
      isRecent: true,
      buzzEnabled: true,
      isHiddenThread: false,
      isLocked: false,
      isWindowActive: false,
      streakShouldShakeScreen: false,
      isDesktopTauri: true,
    }),
    {
      shouldTrigger: true,
      shouldShakeFullScreen: true,
      shouldShakeWindow: false,
      shouldShowPopup: true,
      shouldShowInAppToast: true,
      shouldPlaySound: true,
      intenseSound: true,
      anonymizePopup: false,
    },
  );

  assert.deepEqual(
    evaluateIncomingBuzzEffect({
      msg: buzzMsg,
      isRecent: true,
      buzzEnabled: true,
      isHiddenThread: false,
      isLocked: true,
      isWindowActive: true,
      streakShouldShakeScreen: false,
      isDesktopTauri: true,
    }),
    {
      shouldTrigger: true,
      shouldShakeFullScreen: true,
      shouldShakeWindow: false,
      shouldShowPopup: true,
      shouldShowInAppToast: false,
      shouldPlaySound: true,
      intenseSound: true,
      anonymizePopup: true,
    },
  );

  assert.deepEqual(
    evaluateIncomingBuzzEffect({
      msg: buzzMsg,
      isRecent: true,
      buzzEnabled: true,
      isHiddenThread: false,
      isLocked: false,
      isWindowActive: false,
      streakShouldShakeScreen: false,
      isDesktopTauri: false,
    }),
    {
      shouldTrigger: true,
      shouldShakeFullScreen: false,
      shouldShakeWindow: true,
      shouldShowPopup: true,
      shouldShowInAppToast: true,
      shouldPlaySound: true,
      intenseSound: true,
      anonymizePopup: false,
    },
  );

  for (const override of [
    { msg: { ...buzzMsg, is_outgoing: true } },
    { isRecent: false },
    { isHiddenThread: true },
    { buzzEnabled: false },
  ]) {
    assert.equal(
      evaluateIncomingBuzzEffect({
        msg: buzzMsg,
        isRecent: true,
        buzzEnabled: true,
        isHiddenThread: false,
        isLocked: true,
        isWindowActive: false,
        streakShouldShakeScreen: true,
        isDesktopTauri: true,
        ...override,
      }).shouldTrigger,
      false,
    );
  }
});

test("computeBuzzCooldownSec and pruneExpiredBuzzCooldowns never freeze at 1s on stale buzzNow", () => {
  const until = 1_700_000_005_000;
  assert.equal(computeBuzzCooldownSec(until, until - 5_000, until - 5_000), 5);
  assert.equal(computeBuzzCooldownSec(until, until - 400, until - 400), 1);

  assert.equal(computeBuzzCooldownSec(until, until - 400, until), 0);
  assert.equal(computeBuzzCooldownSec(until, until - 400, until + 60_000), 0);

  const activeOnly = { a: until + 2_000 };
  assert.equal(pruneExpiredBuzzCooldowns(activeOnly, until), activeOnly);

  const mixed = { expired: until, stillActive: until + 2_000, old: until - 5_000 };
  assert.deepEqual(pruneExpiredBuzzCooldowns(mixed, until), { stillActive: until + 2_000 });
});
