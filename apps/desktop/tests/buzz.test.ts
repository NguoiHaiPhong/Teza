import test from "node:test";
import assert from "node:assert/strict";
import {
  BUZZ_STREAK_WINDOW_MS,
  type BuzzStreakMap,
  computeBuzzCooldownSec,
  evaluateIncomingBuzzEffect,
  isBuzzMessage,
  pruneExpiredBuzzCooldowns,
  recordIncomingBuzz,
  resetBuzzStreak,
} from "../src/utils/buzz.ts";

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

  // Duplicate message id must not advance streak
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

  // 3rd consecutive BUZZ triggers full-screen shake
  assert.deepEqual(recordIncomingBuzz(map, "t1", "m3", base + 20_000), {
    count: 3,
    isDuplicate: false,
    shouldShakeScreen: true,
  });

  // 4th consecutive BUZZ also triggers full-screen shake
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

  // Separate thread starts independently at 1
  assert.deepEqual(recordIncomingBuzz(map, "t2", "b1", base + 2000), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });

  // Reset t1 on normal message -> next BUZZ starts at 1
  resetBuzzStreak(map, "t1");
  assert.deepEqual(recordIncomingBuzz(map, "t1", "a3", base + 3000), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });

  // Expiring past BUZZ_STREAK_WINDOW_MS resets to 1
  assert.deepEqual(recordIncomingBuzz(map, "t2", "b2", base + 2000 + BUZZ_STREAK_WINDOW_MS + 1), {
    count: 1,
    isDuplicate: false,
    shouldShakeScreen: false,
  });
});

test("evaluateIncomingBuzzEffect bypasses notification mute/off and escalates full-screen when locked or inactive", () => {
  const buzzMsg = { is_outgoing: false, is_recalled: false, text: "⚡ BUZZ!" };

  // Active, unlocked window on 1st BUZZ -> window shake, normal sound, popup + in-app toast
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

  // Active, unlocked window on 3rd consecutive BUZZ -> full-screen shake + intense sound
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

  // Inactive window (minimized / tray / unfocused) on 1st BUZZ -> immediate full-screen shake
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

  // Locked Teza (even if window is focused on lock screen) on 1st BUZZ -> immediate full-screen shake + anonymized popup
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

  // Non-Tauri browser fallback when inactive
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

  // Guards: outgoing, non-recent, hidden PIN thread, or dedicated buzz toggle off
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
  // Normal countdown while active
  assert.equal(computeBuzzCooldownSec(until, until - 5_000, until - 5_000), 5);
  assert.equal(computeBuzzCooldownSec(until, until - 400, until - 400), 1);

  // Stale React buzzNow frozen at `until - 400` (1s) when wall clock has already passed `until`
  // MUST return 0 immediately instead of sticking at 1s forever.
  assert.equal(computeBuzzCooldownSec(until, until - 400, until), 0);
  assert.equal(computeBuzzCooldownSec(until, until - 400, until + 60_000), 0);

  // Pruning removes expired threads and preserves active ones; returns same ref if none expired.
  const activeOnly = { a: until + 2_000 };
  assert.equal(pruneExpiredBuzzCooldowns(activeOnly, until), activeOnly);

  const mixed = { expired: until, stillActive: until + 2_000, old: until - 5_000 };
  assert.deepEqual(pruneExpiredBuzzCooldowns(mixed, until), { stillActive: until + 2_000 });
});
