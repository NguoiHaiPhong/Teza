import assert from "node:assert/strict";
import { test } from "node:test";
import { ownSubscriptions } from "../src/infrastructure/ipc/subscriptions.ts";

test("failed registrations and late listeners do not leak after a session change", async () => {
  const late = Promise.withResolvers<() => void>();
  const stops: string[] = [];
  const errors: unknown[] = [];
  const dispose = ownSubscriptions([
    Promise.resolve(() => { stops.push("early"); }),
    Promise.reject("registration failed"),
    late.promise,
  ], (error) => errors.push(error));
  await Promise.resolve();
  dispose();
  dispose();
  late.resolve(() => { stops.push("late"); });
  await late.promise;
  assert.deepEqual(stops, ["early", "late"]);
  assert.deepEqual(errors, ["registration failed"]);
});
