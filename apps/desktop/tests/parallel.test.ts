import { test } from "node:test";
import assert from "node:assert/strict";
import { cycle, InboxMemory, routeId, validMessages, type Message } from "../src/domain/parallel.ts";

test("same group in two profiles restores separate selections and drafts", () => {
  const memory = new InboxMemory();
  const a = { key: "a", epoch: 1, thread: "shared" };
  const b = { ...a, key: "b" };
  const rows = [{ id: "shared", title: "", preview: "", ts: 1, unread: 1, pinned: false, muted: false }];
  for (const route of [a, b]) {
    memory.remember(route);
    memory.drafts.set(routeId(route), route.key);
  }
  for (const route of [b, a]) {
    const restored = memory.restore(route.key, { epoch: 1, rows });
    assert.equal(memory.drafts.get(routeId(restored!)), route.key);
  }
  assert.equal(memory.restore("a", { epoch: 2, rows }), undefined);
  assert.equal(memory.restore("a", { epoch: 1, rows: [] }), undefined);
  assert.equal(memory.drafts.get(routeId({ ...a, epoch: 2 })), undefined);
});

test("cycle wraps in both directions and expired messages disappear", () => {
  assert.equal(cycle(["a","b","c"], "c", 1), "a");
  assert.equal(cycle(["a","b","c"], "a", -1), "c");
  assert.equal(cycle([], "a", 1), "");
  const rows = [{ ttl: 0, ts: 1 }, { ttl: 10, ts: 1 }, { ttl: 12, ts: 1 }] as Message[];
  assert.deepEqual(validMessages(rows, 11), [rows[0], rows[2]]);
});
