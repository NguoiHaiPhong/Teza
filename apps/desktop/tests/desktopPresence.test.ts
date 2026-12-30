import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_READ_IDLE_MS,
  createDesktopPresence,
  PRESENCE_DEACTIVE_IDLE_MS,
  PRESENCE_PING_INTERVAL_MS,
} from "../src/utils/desktopPresence.ts";

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

function session() {
  const reports: boolean[] = [];
  const readChanges: boolean[] = [];
  const presence = createDesktopPresence(
    async (active) => {
      reports.push(active);
    },
    (readable) => {
      readChanges.push(readable);
    },
  );
  return { presence, reports, readChanges };
}

test("background startup and reconnect while away never send an active ping", async () => {
  const { presence, reports, readChanges } = session();
  presence.update("input", false, 0);
  await settled();
  presence.update("tick", false, 75_000);
  presence.update("reconnect", false, 90_000);
  await settled();
  assert.equal(presence.canRead(90_001), false);
  assert.deepEqual(readChanges, [false]);
  assert.deepEqual(reports, []);
});

test("brief blur (file picker / Alt-Tab) stops auto-read immediately without forcing deactive", async () => {
  const { presence, reports, readChanges } = session();
  presence.update("input", true, 0);
  await settled();
  assert.equal(presence.canRead(1_000), true);
  assert.deepEqual(reports, [true]);

  // Brief blur at 10s: auto-read stops at once, NO premature deactive sent.
  presence.update("blur", false, 10_000);
  await settled();
  assert.equal(presence.canRead(10_001), false);
  assert.deepEqual(reports, [true]);

  // Still away at 30s (within 3-min window): still no deactive, no ping.
  presence.update("tick", false, 30_000);
  await settled();
  assert.deepEqual(reports, [true]);

  // User returns at 45s: auto-read resumes immediately, no redundant ping inside 60s.
  presence.update("input", true, 45_000);
  await settled();
  assert.equal(presence.canRead(45_001), true);
  assert.deepEqual(readChanges, [true, false, true]);
  assert.deepEqual(reports, [true]);

  // Sustained blur past 3 minutes from lastInput (45_000 + 180_000 = 225_000) sends deactive once.
  presence.update("blur", false, 50_000);
  presence.update("tick", false, 224_999);
  await settled();
  assert.deepEqual(reports, [true]);
  presence.update("tick", false, 45_000 + PRESENCE_DEACTIVE_IDLE_MS);
  await settled();
  assert.deepEqual(reports, [true, false]);
});

test("foreground idle stops auto-read at 60s and only deactivates after 3 minutes like Zalo PC", async () => {
  const { presence, reports, readChanges } = session();
  presence.update("input", true, 0);
  await settled();
  presence.update("input", true, 5_000);
  // Active heartbeat fires once at >= 60s while still interacting
  presence.update("input", true, 65_000);
  await settled();
  assert.deepEqual(reports, [true, true]);

  // Stop interacting at 65_000: canRead stays open until 65_000 + 60_000
  assert.ok(presence.canRead(65_000 + AUTO_READ_IDLE_MS - 1));
  assert.equal(presence.remainingActiveMs(65_000 + AUTO_READ_IDLE_MS - 1), 1);
  assert.ok(!presence.canRead(65_000 + AUTO_READ_IDLE_MS));

  // At 60s idle: auto-read turns off, NO ping and NO premature deactive yet.
  presence.update("tick", true, 65_000 + AUTO_READ_IDLE_MS);
  await settled();
  assert.deepEqual(readChanges, [true, false]);
  assert.deepEqual(reports, [true, true]);

  // At 120s idle: still no ping heartbeat while idle, still no deactive.
  presence.update("tick", true, 65_000 + PRESENCE_PING_INTERVAL_MS * 2);
  await settled();
  assert.deepEqual(reports, [true, true]);

  // At 180s idle (3 min): deactive fires once, reconnect while still idle does NOT ping active.
  presence.update("tick", true, 65_000 + PRESENCE_DEACTIVE_IDLE_MS);
  await settled();
  presence.update("reconnect", true, 65_000 + PRESENCE_DEACTIVE_IDLE_MS + 10_000);
  await settled();
  assert.ok(!presence.canRead(65_000 + PRESENCE_DEACTIVE_IDLE_MS + 10_000));
  assert.deepEqual(reports, [true, true, false]);

  // Real input reactivates both reading and active ping immediately.
  presence.update("input", true, 65_000 + PRESENCE_DEACTIVE_IDLE_MS + 15_000);
  await settled();
  assert.ok(presence.canRead(65_000 + PRESENCE_DEACTIVE_IDLE_MS + 15_000));
  assert.deepEqual(readChanges, [true, false, true]);
  assert.deepEqual(reports, [true, true, false, true]);
});

test("explicit lock or hide to tray deactivates immediately and ignores timer reactivation", async () => {
  const { presence, reports } = session();
  presence.update("input", true, 0);
  await settled();
  presence.update("lock", false, 100);
  await settled();
  presence.update("tick", true, 110);
  await settled();
  assert.ok(!presence.canRead(110));
  assert.deepEqual(reports, [true, false]);

  // Unlock + input reactivates; hiding to tray deactivates immediately again.
  presence.update("input", true, 200);
  await settled();
  presence.update("hide", false, 300);
  await settled();
  assert.ok(!presence.canRead(301));
  assert.deepEqual(reports, [true, false, true, false]);

  presence.dispose();
  presence.update("input", true, 400);
  assert.ok(!presence.canRead(400));
});

test("a slow active request cannot overtake a later deactivation", async () => {
  const reports: boolean[] = [];
  let finish!: () => void;
  const slow = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const presence = createDesktopPresence(
    async (active) => {
      reports.push(active);
      if (active) await slow;
    },
    () => {},
  );
  presence.update("input", true, 1);
  presence.update("lock", false, 2);
  assert.deepEqual(reports, [true]);
  assert.equal(presence.canRead(2), false);
  finish();
  await settled();
  assert.deepEqual(reports, [true, false]);
});

test("changing accounts cancels queued changes for the old account", async () => {
  const { presence, reports } = session();
  presence.update("input", true, 0);
  presence.update("hide", false, 1);
  presence.dispose();
  await settled();
  assert.deepEqual(reports, [true]);
});

test("a failed inactive report is retried on timer without reactivating the idle user", async () => {
  const reports: boolean[] = [];
  let failOnce = true;
  const presence = createDesktopPresence(
    async (active) => {
      reports.push(active);
      if (!active && failOnce) {
        failOnce = false;
        throw new Error("offline");
      }
    },
    () => {},
  );
  presence.update("input", true, 0);
  await settled();
  presence.update("hide", false, 1_000);
  await settled();
  // Too soon (< 15s) -> no retry yet
  presence.update("tick", false, 6_000);
  await settled();
  assert.deepEqual(reports, [true, false]);
  // After 15s -> retries deactive cleanly
  presence.update("tick", false, 16_000);
  await settled();
  assert.deepEqual(reports, [true, false, false]);
  // Later ticks stay quiet
  presence.update("tick", false, 76_000);
  await settled();
  assert.deepEqual(reports, [true, false, false]);
});
