import test from "node:test";
import assert from "node:assert/strict";
import { loadedThreadHits, nextThreadHit, type ThreadSearchRequest } from "../src/utils/inChatSearch.ts";
import { createSearchQueue } from "../src/utils/searchQueue.ts";
import type { MessageDto } from "../src/types.ts";

const request: ThreadSearchRequest = {
  threadId: "t", query: "lich", senderId: null, fromTs: null, toTs: null, minUrgency: null, limit: 120,
};

function message(id: string, ts: number, text: string, extra: Partial<MessageDto> = {}): MessageDto {
  return {
    msg_id: id, thread_id: "t", ts, text, sender_id: "u", sender_name: "Linh",
    is_recalled: false, is_outgoing: false, ...extra,
  } as MessageDto;
}

const messages = [
  message("exact", 10, "Lịch MAABC123 한국", { urgency: 1, is_outgoing: true }),
  message("plain", 20, "lich ABC123"),
  message("other", 30, "Lịch ABC123", { thread_id: "other" }),
  message("expired", 40, "Lịch ABC123", { ttl_ms: 60 }),
  message("recalled", 50, "Lịch ABC123", { is_recalled: true }),
];

function hits(filters: Partial<ThreadSearchRequest> = {}) {
  return loadedThreadHits(messages, { ...request, ...filters }, 100);
}

test("loaded hits respect current thread, filters, expiry and recall", () => {
  assert.deepEqual(hits(), [{ msg_id: "plain", ts: 20 }, { msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "", senderId: "u", minUrgency: 1, fromTs: 10, toTs: 10 }),
    [{ msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "", senderId: "me" }), [{ msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "", senderId: "u", fromTs: 11, minUrgency: 1 }), []);
  assert.deepEqual(hits({ senderId: "linh" }), hits());
  assert.deepEqual(hits({ senderId: "unknown" }), []);
  assert.deepEqual(hits({ query: "" }), []);
});

test("loaded hit ranking, code substrings, Korean initials and phrases", () => {
  assert.deepEqual(hits({ query: "lịch", limit: 1 }), [{ msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "abc123" }), hits());
  assert.deepEqual(hits({ query: "ㅎㄱ abc123" }), [{ msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "국" }), [{ msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "lich 한국" }), [{ msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "abc123 Linh" }), [{ msg_id: "plain", ts: 20 }, { msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "lich abc" }), [{ msg_id: "plain", ts: 20 }, { msg_id: "exact", ts: 10 }]);
  assert.deepEqual(hits({ query: "lich xyz" }), []);
  const gapRows = [message("gap", 30, "Họp đầu tuần lúc 9h", { sender_name: "Nam" })];
  assert.deepEqual(loadedThreadHits(gapRows, { ...request, query: "họp tuần" }, 100), [{ msg_id: "gap", ts: 30 }]);
  assert.deepEqual(loadedThreadHits(gapRows, { ...request, query: "nam tuan" }, 100), [{ msg_id: "gap", ts: 30 }]);
});

test("local fallback preserves filenames and polls without indexing reserved metadata", () => {
  const rows = [
    message("file", 70, "", { attachment_name: "Lịch.xlsx" }),
    message("poll", 80, "", { msg_type: "chat.poll", attachment_name: 'teza-poll:{"options":[{"content":"Lịch"}]}' }),
    message("call", 90, "", { attachment_name: 'teza-call:{"data":"Lịch"}' }),
  ];
  assert.deepEqual(loadedThreadHits(rows, request, 100).map((m) => m.msg_id), ["poll", "file"]);
});

test("Enter starts on first ranked hit and moves relative to selected id after refresh", () => {
  const local = hits();
  const current = nextThreadHit(local, -1, 1);
  assert.equal(current?.msg_id, "plain");
  assert.equal(nextThreadHit(local, -1, -1)?.msg_id, "exact");
  const deep = [{ msg_id: "new", ts: 25 }, ...local];
  const index = deep.findIndex((hit) => hit.msg_id === current?.msg_id);
  assert.equal(nextThreadHit(deep, index, 1)?.msg_id, "exact");
  assert.equal(nextThreadHit(deep, index, -1)?.msg_id, "new");
  assert.equal(nextThreadHit(deep, 2, 1)?.msg_id, "new");
  assert.equal(nextThreadHit([], -1, 1), undefined);
});

test("search queues isolate consumers, drop obsolete work and ignore cancelled completion", async () => {
  const first = createSearchQueue();
  const second = createSearchQueue();
  const started: string[] = [];
  const applied: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const task = (name: string) => async (signal: AbortSignal) => {
    started.push(name);
    if (name === "old") await held;
    if (!signal.aborted) applied.push(name);
  };
  first.schedule(task("old"));
  first.flush();
  first.schedule(task("intermediate"));
  first.schedule(task("latest"));
  first.flush();
  second.schedule(task("other"));
  second.flush();
  assert.deepEqual(started, ["old", "other"]);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["old", "other", "latest"]);
  assert.deepEqual(applied, ["other", "latest"]);
  const cancel = first.schedule(task("closed"));
  cancel();
  first.flush();
  assert.deepEqual(started, ["old", "other", "latest"]);
});
