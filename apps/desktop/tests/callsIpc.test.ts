import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge } from "../src/bridge.ts";
import { callsIpc } from "../src/infrastructure/ipc/calls.ts";

test("preview keeps calls idle, recording off and captions inactive without desktop APIs", async () => {
  assert.equal((await bridge.callGetState()).phase, "idle");
  assert.equal((await bridge.callRecordingGetState()).active, false);
  await assert.rejects(bridge.callCaptionStart(), /desktop/);
  assert.deepEqual(await bridge.callCaptionStop(), await callsIpc.callCaptionGetState());
  assert.equal((await callsIpc.callCaptionStop()).active, false);
});
