import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge } from "../src/bridge.ts";
import { createPhoneIpc } from "../src/infrastructure/ipc/phone.ts";
import { driveIpc } from "../src/infrastructure/ipc/drive.ts";

test("phone preview gets the current conversation count when sync begins", async () => {
  let size = 0;
  const phone = createPhoneIpc(() => size);
  assert.equal((await phone.phoneSyncGetStatus()).phase, "idle");
  size = 4;
  assert.equal((await phone.phoneSyncStart()).conversations_done, size);
  assert.equal((await bridge.phoneSyncAdbEnvStatus()).adb_available, false);
});

test("Drive status listeners can detach and preview config is shared with bridge", async () => {
  assert.deepEqual(await bridge.gdriveGetConfig(), await driveIpc.gdriveGetConfig());
  const stop = await bridge.onGDriveSyncStatus(() => {});
  stop();
});
