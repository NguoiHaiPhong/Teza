import { test } from "node:test";
import assert from "node:assert/strict";
import { InboxImageCache, InboxTransfers } from "../src/domain/inboxTransfers.ts";

test("switching tabs keeps all files on the original owner, ignoring duplicate sends", async () => {
  const transfers = new InboxTransfers();
  const route = { key: "A", thread: "shared", epoch: 2 };
  const sent: string[] = [];
  const job = transfers.send("id", route, ["1", "2", "3"], async (to, path) => {
    sent.push(to.key + path);
  });
  route.key = "B";
  await transfers.send("id", route, ["dupe"], async () => sent.push("dupe"));
  await job;
  assert.deepEqual(sent, ["A1", "A2", "A3"]);
  assert.equal(transfers.get("id"), undefined);
});

test("failed batch reports confirmed files, session end stops the queue", async () => {
  const transfers = new InboxTransfers();
  const route = { key: "A", thread: "x", epoch: 1 };
  const sent: string[] = [];
  await transfers.send("id", route, ["1", "2", "3"], async (_, file) => {
    if (file === "2") throw new Error("timeout");
    sent.push(file);
  });
  assert.deepEqual(transfers.get("id"), { done: 1, total: 3, failed: true });
  await transfers.send("id", route, ["4", "5"], async (_, file) => {
    sent.push(file);
    transfers.cancelAll();
  });
  assert.deepEqual(sent, ["1", "4"]);
  assert.equal(transfers.get("id"), undefined);
});

test("media budget counts replacements, evicts old entries and refuses oversized images", () => {
  const cache = new InboxImageCache(10);
  cache.set("a", "abc");
  cache.set("a", "ab");
  cache.set("b", "123");
  assert.equal(cache.get("a"), "ab");
  cache.set("c", "45");
  assert.ok(!cache.has("a") && cache.has("b"));
  cache.set("big", "123456");
  assert.ok(!cache.has("big"));
  cache.clear();
  assert.ok(!cache.has("c"));
});

import { insideChat } from "../src/domain/inboxTransfers.ts";

test("only accept a physical drop within the current conversation at different DPI levels", () => {
  const box = { left: 200, top: 100, right: 900, bottom: 700 };
  for (const ratio of [1, 1.25, 1.5, 2]) {
    assert.equal(insideChat({ x: 6, y: 6 }, box, ratio), false);
    assert.equal(insideChat({ x: 210 * ratio, y: 110 * ratio }, box, ratio), true);
    assert.equal(insideChat({ x: 900 * ratio, y: 110 * ratio }, box, ratio), false);
  }
  assert.equal(insideChat(undefined, box, 1), false);
});

test("stage files separately until confirmed, retain only unsent files and clear on lock", async () => {
  const q = new InboxTransfers();
  q.stage("a", ["one", "two", "two"]);
  q.stage("b", ["private"]);
  q.remove("b", "private");
  assert.equal(q.files("b"), undefined);
  assert.equal(q.get("a"), undefined);
  assert.deepEqual(q.files("a"), ["one", "two"]);
  const sent: string[] = [];
  await q.send("a", { key: "a", epoch: 1, thread: "dm" }, [...q.files("a")!], async (_, path) => {
    if (path === "two") throw Error("offline");
    sent.push(path);
  });
  assert.deepEqual(sent, ["one"]);
  assert.deepEqual(q.files("a"), ["two"]);
  q.cancelAll();
  assert.equal(q.files("a"), undefined);
});

test("clipboard previews belong to a single draft and release on cancel or lock", () => {
  const q = new InboxTransfers();
  const file = new File(["image"], "paste.png", { type: "image/png" });
  q.paste("a", file);
  const [preview] = q.files("a")!;
  assert.equal(q.image(preview), file);
  assert.equal(q.files("b"), undefined);
  q.remove("b", preview);
  assert.equal(q.image(preview), file);
  q.remove("a", preview);
  assert.equal(q.image(preview), undefined);
  q.paste("a", file);
  const [next] = q.files("a")!;
  q.cancelAll();
  assert.equal(q.image(next), undefined);
});
