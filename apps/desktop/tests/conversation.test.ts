import { test } from "node:test";
import assert from "node:assert/strict";
import { createPageRequests } from "../src/features/conversation/domain/pageRequests.ts";
import { createConversationLifetime } from "../src/features/conversation/lifetime.ts";

test("A → B → A does not let a stale completion release the current page request", () => {
  const pages = createPageRequests();
  const first = pages.begin()!;
  assert.equal(pages.begin(), null);
  pages.reset();
  const next = pages.begin()!;
  assert.equal(first.active(), false);
  assert.equal(first.finish(), false);
  assert.equal(pages.begin(), null);
  assert.equal(next.active(), true);
  assert.equal(next.finish(), true);
  assert.ok(pages.begin());
});

test("switching conversations cancels pending scroll frames, jumps and refreshes", () => {
  const pending: Array<() => void> = [];
  const cancelled: number[] = [];
  const schedule = (fn: () => void) => pending.push(fn);
  const cancel = (id: number) => cancelled.push(id);
  const scope = createConversationLifetime({
    setTimeout: schedule, requestAnimationFrame: schedule, clearTimeout: cancel, cancelAnimationFrame: cancel,
  });
  let calls = 0;
  scope.after(() => calls++, 350);
  scope.frame(() => calls++);
  scope.close();
  scope.close();
  scope.frame(() => calls++);
  assert.deepEqual(cancelled, [1, 2]);
  pending.forEach((fn) => fn());
  assert.equal(calls, 0);
});
