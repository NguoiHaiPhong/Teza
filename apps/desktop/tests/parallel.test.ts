import { test } from "node:test";
import assert from "node:assert/strict";
import { cycle, InboxMemory, mergeLatestPage, noticeRoute, routeId, validMessages, type Message } from "../src/domain/parallel.ts";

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

test("a delayed reply cannot change owner or erase a new draft after a tab switch", async () => {
  const memory = new InboxMemory();
  const route = { key: "A", epoch: 1, thread: "shared" };
  const original = { ...route };
  const b = { ...route, key: "B" };
  memory.drafts.set(routeId(route), "message A");
  memory.drafts.set(routeId(b), "message B");
  const sent: string[] = [];
  const task = memory.send(route, async (to, text) => { sent.push(routeId(to) + text); });
  assert.equal(memory.send(route, async () => { throw Error("duplicate"); }), undefined);
  route.key = "B";
  memory.drafts.set(routeId(original), "new draft");
  assert.equal(await task, true);
  assert.deepEqual(sent, [routeId(original) + "message A"]);
  assert.equal(memory.drafts.get(routeId(b)), "message B");
  assert.equal(memory.drafts.get(routeId(original)), "new draft");
  assert.equal(memory.pending.size, 0);
});

test("failure retains the draft and requires a manual retry", async () => {
  const memory = new InboxMemory();
  const route = { key: "B", epoch: 3, thread: "shared" };
  const id = routeId(route);
  memory.drafts.set(id, "retry");
  assert.equal(await memory.send(route, async () => { throw Error("timeout"); }), false);
  assert.ok(memory.errors.has(id));
  assert.equal(memory.drafts.get(id), "retry");
  assert.equal(await memory.send(route, async () => {}), true);
  assert.ok(!memory.errors.has(id));
  assert.equal(memory.drafts.size, 0);
});

test("a frozen notice never selects a different account, session or stale thread", () => {
  const target = { key: "b", epoch: 4, thread: "shared" };
  const rows = [{ id: "shared", title: "", preview: "", ts: 1, unread: 1, pinned: false, muted: false }];
  assert.deepEqual(noticeRoute(target, { epoch: 4, rows }), target);
  assert.equal(noticeRoute(target, { epoch: 5, rows }), undefined);
  assert.equal(noticeRoute(target, { epoch: 4, rows: [] }), undefined);
  assert.equal(noticeRoute(target, null), undefined);
});

test("mergeLatestPage preserves older loaded pagination while updating and appending newest messages", () => {
  const mk = (id: string, ts: number, text: string, recalled = false): Message => ({
    id, ts, outgoing: false, sender: "An", text, recalled, type: "chat.text", file: null, ttl: 0,
  });
  const existing = [
    mk("m1", 100, "older-1"),
    mk("m2", 200, "older-2"),
    mk("m3", 300, "recent-old"),
    mk("m4", 400, "recent-2"),
  ];
  const latest = [
    mk("m3", 300, "recent-old", true),
    mk("m4", 400, "recent-2"),
    mk("m5", 500, "newly-sent"),
  ];
  const merged = mergeLatestPage(existing, latest);
  assert.deepEqual(
    merged.map((m) => [m.id, m.recalled]),
    [["m1", false], ["m2", false], ["m3", true], ["m4", false], ["m5", false]],
  );
});
