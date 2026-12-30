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
