import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createSearchQueue } from "../src/utils/searchQueue.ts";

test("Enter starts a search immediately and only the newest waiting query runs", async () => {
  const queue = createSearchQueue(60_000);
  const seen: string[] = [];
  let unblock!: () => void;
  const blocked = new Promise<void>((resolve) => { unblock = resolve; });
  queue.schedule(async () => { seen.push("a"); await blocked; });
  assert.deepEqual(seen, []);
  queue.flush();
  const cancelOld = queue.schedule(async () => { seen.push("an"); });
  queue.flush();
  queue.schedule(async () => { seen.push("anh"); });
  cancelOld();
  queue.flush();
  assert.deepEqual(seen, ["a"]);
  unblock();
  await setImmediate();
  assert.deepEqual(seen, ["a", "anh"]);
});

test("a cleared query or a closed modal drops the waiting request", async () => {
  const queue = createSearchQueue();
  let ran = false;
  const clear = queue.schedule(async () => { ran = true; });
  clear();
  queue.flush();
  await setImmediate();
  assert.equal(ran, false);
});

test("a previous search completing does not bypass the latest debounce", async () => {
  const queue = createSearchQueue(60_000);
  let ran = false;
  queue.schedule(async () => {});
  queue.flush();
  queue.schedule(async () => { ran = true; });
  await setImmediate();
  assert.equal(ran, false);
  queue.flush();
  assert.equal(ran, true);
});

test("superseding and closing abort only the matching in-flight request", async () => {
  const queue = createSearchQueue();
  const seen: AbortSignal[] = [];
  const task = (signal: AbortSignal) => new Promise<void>((resolve) => {
    seen.push(signal);
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const first = queue.schedule(task, "a");
  queue.flush();
  const second = queue.schedule(task, "anh");
  assert.equal(seen[0].aborted, true);
  queue.flush();
  await setImmediate();
  first();
  assert.equal(seen[1].aborted, false);
  second();
  assert.equal(seen[1].aborted, true);
});

test("short Latin input waits for edits, Enter still bypasses the delay", async () => {
  const queue = createSearchQueue(0);
  let calls = 0;
  const task = async () => { calls++; };
  queue.schedule(task, "đ");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(calls, 0);
  queue.flush();
  assert.equal(calls, 1);
  queue.schedule(task, "한");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(calls, 2);
});
