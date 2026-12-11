import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto, ThreadDto } from "../src/types.ts";
import { createChatStore } from "../src/stores/chatStore.ts";

function makeThread(overrides: Partial<ThreadDto> & { id: string }): ThreadDto {
  return {
    title: overrides.id,
    avatar: "",
    kind: "direct",
    last_preview: "",
    last_ts: 1_700_000_000_000,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    last_read_in_ts: 0,
    peer_read_ts: 0,
    muted_until_ts: 0,
    is_archived: false,
    ...overrides,
  };
}

function makeMsg(overrides: Partial<MessageDto> & { msg_id: string; thread_id: string }): MessageDto {
  return {
    sender_id: "u1",
    sender_name: "An",
    text: "hello",
    msg_type: "chat.text",
    ts: 1_700_000_000_000,
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    ...overrides,
  };
}

test("chatStore applies O(1) core://delta patches, enforces monotonic (epoch, seq), and notifies only affected channels", () => {
  const store = createChatStore();
  store.setThreads([
    makeThread({ id: "t2", title: "Bình", last_ts: 2000 }),
    makeThread({ id: "t1", title: "An", last_ts: 1000 }),
  ]);
  store.setSelectedId("t1");
  store.setMessages([
    makeMsg({ msg_id: "m1", thread_id: "t1", ts: 1000, text: "First" }),
  ]);

  let t1Notifies = 0;
  let t2Notifies = 0;
  let msgNotifies = 0;
  const unsubT1 = store.subscribeThread("t1", () => {
    t1Notifies += 1;
  });
  const unsubT2 = store.subscribeThread("t2", () => {
    t2Notifies += 1;
  });
  const unsubMsgs = store.subscribeMessages(() => {
    msgNotifies += 1;
  });

  // 1. Apply pin + unread delta on t1 -> repositions t1 to top, does NOT touch t2 listener or messages
  const r1 = store.applyCoreDelta({
    epoch: 1,
    seq: 1,
    ops: [
      { op: "thread_patch", thread_id: "t1", patch: { is_pinned: true, unread_count: 3, is_hidden: true, is_low_priority: true } },
      { op: "unread_changed", thread_id: "t1", peer_read_ts: 1500 },
    ],
  });
  assert.equal(r1.accepted, true);
  assert.equal(store.getThreads()[0].id, "t1");
  assert.equal(store.getThreadById("t1")?.is_pinned, true);
  assert.equal(store.getThreadById("t1")?.unread_count, 3);
  assert.equal(store.getThreadById("t1")?.is_hidden, true);
  assert.equal(store.getThreadById("t1")?.is_low_priority, true);
  assert.equal(store.getThreadById("t1")?.peer_read_ts, 1500);
  assert.equal(t1Notifies, 1);
  assert.equal(t2Notifies, 0);
  assert.equal(msgNotifies, 0);

  // 2. Duplicate / out-of-order seq within same epoch is rejected
  const dup = store.applyCoreDelta({
    epoch: 1,
    seq: 1,
    ops: [{ op: "thread_patch", thread_id: "t1", patch: { unread_count: 99 } }],
  });
  assert.equal(dup.accepted, false);
  assert.equal(store.getThreadById("t1")?.unread_count, 3);

  // 3. Stale older epoch is rejected
  const stale = store.applyCoreDelta({
    epoch: 0,
    seq: 999,
    ops: [{ op: "thread_delete", thread_id: "t1" }],
  });
  assert.equal(stale.accepted, false);
  assert.ok(store.getThreadById("t1"));

  // 4. Message upsert, recall, and delete on active thread update messages cleanly
  const r2 = store.applyCoreDelta({
    epoch: 1,
    seq: 2,
    ops: [
      { op: "message_upsert", thread_id: "t1", message: makeMsg({ msg_id: "m2", thread_id: "t1", ts: 2000, text: "Second" }) },
      { op: "message_recalled", thread_id: "t1", msg_id: "m1" },
    ],
  });
  assert.equal(r2.accepted, true);
  assert.equal(r2.activeMessagesTouched, true);
  assert.equal(store.getMessages().length, 2);
  assert.equal(store.getMessageById("m1")?.is_recalled, true);
  assert.equal(store.getMessageById("m2")?.text, "Second");
  assert.equal(msgNotifies, 1);

  const r3 = store.applyCoreDelta({
    epoch: 1,
    seq: 3,
    ops: [
      { op: "message_deleted", thread_id: "t1", msg_id: "m2" },
      { op: "thread_delete", thread_id: "t2" },
    ],
  });
  assert.equal(r3.accepted, true);
  assert.deepEqual(r3.deletedThreadIds, ["t2"]);
  assert.equal(store.getMessages().length, 1);
  assert.equal(store.getThreadById("t2"), null);
  assert.equal(t2Notifies, 1);

  // 5. Higher epoch resets seq cursor (account switch)
  const r4 = store.applyCoreDelta({
    epoch: 2,
    seq: 1,
    ops: [{ op: "threads_invalidate" }],
  });
  assert.equal(r4.accepted, true);
  assert.equal(r4.invalidatedThreads, true);
  assert.deepEqual(store.getDeltaCursor(), { epoch: 2, seq: 1 });

  unsubT1();
  unsubT2();
  unsubMsgs();
});

test("chatStore thread_patch updates and clears alias while preserving original_name", () => {
  const store = createChatStore();
  store.setThreads([
    makeThread({
      id: "u-minh",
      title: "Trần Minh",
      original_name: "Trần Minh",
      alias: "",
      last_ts: 1000,
    }),
  ]);

  // 1. Setting an alias updates title, alias, and keeps original_name
  const r1 = store.applyCoreDelta({
    epoch: 1,
    seq: 1,
    ops: [
      {
        op: "thread_patch",
        thread_id: "u-minh",
        patch: {
          title: "Anh Minh PM",
          alias: "Anh Minh PM",
          original_name: "Trần Minh",
        },
      },
    ],
  });
  assert.equal(r1.accepted, true);
  assert.equal(store.getThreadById("u-minh")?.title, "Anh Minh PM");
  assert.equal(store.getThreadById("u-minh")?.alias, "Anh Minh PM");
  assert.equal(store.getThreadById("u-minh")?.original_name, "Trần Minh");

  // 2. Unrelated patch preserves existing alias & original_name
  const r2 = store.applyCoreDelta({
    epoch: 1,
    seq: 2,
    ops: [
      {
        op: "thread_patch",
        thread_id: "u-minh",
        patch: { unread_count: 2 },
      },
    ],
  });
  assert.equal(r2.accepted, true);
  assert.equal(store.getThreadById("u-minh")?.alias, "Anh Minh PM");
  assert.equal(store.getThreadById("u-minh")?.original_name, "Trần Minh");
  assert.equal(store.getThreadById("u-minh")?.unread_count, 2);

  // 3. Clearing alias with empty string "" restores title and empties alias while preserving original_name
  const r3 = store.applyCoreDelta({
    epoch: 1,
    seq: 3,
    ops: [
      {
        op: "thread_patch",
        thread_id: "u-minh",
        patch: {
          title: "Trần Minh",
          alias: "",
        },
      },
    ],
  });
  assert.equal(r3.accepted, true);
  assert.equal(store.getThreadById("u-minh")?.title, "Trần Minh");
  assert.equal(store.getThreadById("u-minh")?.alias, "");
  assert.equal(store.getThreadById("u-minh")?.original_name, "Trần Minh");
});

test("chatStore applyCoreDelta handles message_recalled and message_deleted for messages upserted in the same envelope", () => {
  const store = createChatStore();
  store.setThreads([makeThread({ id: "t1", title: "An", last_ts: 1000 })]);
  store.setSelectedId("t1");
  store.setMessages([
    makeMsg({ msg_id: "m1", thread_id: "t1", ts: 1000, text: "Existing" }),
  ]);

  // Same envelope inserts m2 and recalls m2 (without op.message), and inserts m3 then deletes m3
  const r1 = store.applyCoreDelta({
    epoch: 1,
    seq: 1,
    ops: [
      {
        op: "message_upsert",
        thread_id: "t1",
        message: makeMsg({ msg_id: "m2", thread_id: "t1", ts: 2000, text: "New then recalled" }),
      },
      { op: "message_recalled", thread_id: "t1", msg_id: "m2" },
      {
        op: "message_upsert",
        thread_id: "t1",
        message: makeMsg({ msg_id: "m3", thread_id: "t1", ts: 3000, text: "New then deleted" }),
      },
      { op: "message_deleted", thread_id: "t1", msg_id: "m3" },
    ],
  });

  assert.equal(r1.accepted, true);
  assert.equal(r1.activeMessagesTouched, true);
  assert.deepEqual(
    store.getMessages().map((m) => m.msg_id),
    ["m1", "m2"],
  );
  assert.equal(store.getMessageById("m2")?.is_recalled, true);
  assert.equal(store.getMessageById("m3"), null);

  // Same envelope deletes existing m1 then receives a stale recall for m1 (must stay deleted)
  const r2 = store.applyCoreDelta({
    epoch: 1,
    seq: 2,
    ops: [
      { op: "message_deleted", thread_id: "t1", msg_id: "m1" },
      { op: "message_recalled", thread_id: "t1", msg_id: "m1" },
    ],
  });

  assert.equal(r2.accepted, true);
  assert.deepEqual(
    store.getMessages().map((m) => m.msg_id),
    ["m2"],
  );
  assert.equal(store.getMessageById("m1"), null);
});
