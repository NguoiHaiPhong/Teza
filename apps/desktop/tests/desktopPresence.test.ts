import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopPresence, DESKTOP_IDLE_MS } from "../src/utils/desktopPresence.ts";

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

function session() {
  const reports: boolean[] = [];
  const changes: boolean[] = [];
  const presence = createDesktopPresence(
    async (active) => { reports.push(active); },
    (active) => { changes.push(active); },
  );
  return { presence, reports, changes };
}

test("background startup, focus loss and reconnect never send an active ping while away", async () => {
  const { presence, reports, changes } = session();
  presence.update("input", false, 0);
  await settled();
  presence.update("tick", false, 75_000);
  presence.update("input", true, 76_000);
  await settled();
  presence.update("blur", true, 76_001);
  await settled();
  presence.update("tick", true, 76_002);
  presence.update("reconnect", false, 76_003);
  await settled();
  assert.equal(presence.canRead(76_004), false);
  assert.deepEqual(changes, [false, true, false]);
  assert.deepEqual(reports, [false, true, false, false]);
});

test("a focused window left open goes idle and stops reading until real input", async () => {
  const { presence, reports, changes } = session();
  presence.update("input", true, 0);
  await settled();
  presence.update("input", true, 5_000);
  presence.update("tick", true, 45_000);
  await settled();
  assert.ok(presence.canRead(5_000 + DESKTOP_IDLE_MS - 1));
  assert.equal(presence.remainingActiveMs(5_000 + DESKTOP_IDLE_MS - 1), 1);
  // Even a delayed timer must not leave the auto-read gate open.
  assert.ok(!presence.canRead(5_000 + DESKTOP_IDLE_MS));
  presence.update("tick", true, 5_000 + DESKTOP_IDLE_MS);
  await settled();
  presence.update("tick", true, 200_000);
  presence.update("reconnect", true, 300_000);
  await settled();
  assert.ok(!presence.canRead(300_000));
  assert.equal(presence.remainingActiveMs(300_000), null);
  presence.update("input", true, 300_001);
  await settled();
  assert.ok(presence.canRead(300_001));
  assert.deepEqual(changes, [true, false, true]);
  assert.deepEqual(reports, [true, true, false, false, true]);
});

test("lock or minimize clears recent activity, a timer cannot reactivate the user", async () => {
  const { presence, reports } = session();
  presence.update("input", true, 0);
  presence.update("tick", false, 100);
  await settled();
  presence.update("tick", true, 110);
  assert.ok(!presence.canRead(110));
  assert.deepEqual(reports, [true, false]);
  presence.dispose();
  presence.update("input", true, 200);
  assert.ok(!presence.canRead(200));
  assert.deepEqual(reports, [true, false]);
});

test("a slow active request cannot overtake a later deactivation", async () => {
  const reports: boolean[] = [];
  let finish!: () => void;
  const slow = new Promise<void>((resolve) => { finish = resolve; });
  const presence = createDesktopPresence(async (active) => {
    reports.push(active);
    if (active) await slow;
  }, () => {});
  presence.update("input", true, 1);
  presence.update("blur", false, 2);
  assert.deepEqual(reports, [true]);
  assert.equal(presence.canRead(2), false);
  finish();
  await settled();
  assert.deepEqual(reports, [true, false]);
});

test("changing accounts cancels queued changes for the old account", async () => {
  const { presence, reports } = session();
  presence.update("input", true, 0);
  presence.update("blur", false, 1);
  presence.dispose();
  await settled();
  assert.deepEqual(reports, [true]);
});

test("a failed inactive report is retried without reactivating the idle user", async () => {
  const reports: boolean[] = [];
  const presence = createDesktopPresence(async (active) => {
    reports.push(active);
    if (reports.length === 1) throw new Error("offline");
  }, () => {});
  presence.update("input", false, 0);
  await settled();
  presence.update("tick", false, 5_000);
  presence.update("tick", false, 15_000);
  await settled();
  presence.update("tick", false, 75_000);
  assert.deepEqual(reports, [false, false]);
});
