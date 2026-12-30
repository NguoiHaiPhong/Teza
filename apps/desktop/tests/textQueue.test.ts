import { test } from "node:test";
import assert from "node:assert/strict";
import { createTextQueue } from "../src/features/outbox/domain/textQueue.ts";
import { makeTextEntry, deliverText, reconcileText } from "../src/features/outbox/domain/textEntry.ts";

function fixture() {
  const queue = createTextQueue();
  const log: string[] = [];
  const pending = Promise.withResolvers<string>();
  function send(thread: string, id: string, result = Promise.resolve(id)) {
    return queue.enqueue(thread, {
      authorized: () => true,
      send() { log.push("start " + id); return result; },
      sent(msg) { log.push("done " + msg); },
      failed(error) { log.push(String(error)); },
    });
  }
  return { queue, log, pending, send };
}

test("text is FIFO per thread, a failure releases the next item without resending", async () => {
  const { log, pending, send } = fixture();
  const first = send("a", "1", pending.promise);
  const second = send("a", "2");
  await send("b", "3");
  assert.deepEqual(log, ["start 1", "start 3", "done 3"]);
  pending.reject("offline");
  await Promise.all([first, second]);
  assert.deepEqual(log.slice(3), ["offline", "start 2", "done 2"]);
});

test("a session reset discards queued tasks and stale success or failure", async () => {
  for (const success of [true, false]) {
    const { queue, log, pending, send } = fixture();
    const first = send("a", "1", pending.promise);
    const second = send("a", "2");
    await Promise.resolve();
    queue.reset();
    await send("a", "3");
    if (success) pending.resolve("1");
    else pending.reject("expired");
    await Promise.all([first, second]);
    assert.deepEqual(log, ["start 1", "start 3", "done 3"]);
  }
});

test("quoted text preserves urgency and reconciles a server echo once", async () => {
  const draft = { targetThreadId: "t", text: "hello", tempId: "opt-1", timestamp: 123,
    lang: "vi", senderId: "me", quoteTarget: null };
  const target = makeTextEntry(draft).msg;
  const entry = makeTextEntry({ ...draft, tempId: "opt-2", quoteTarget: target, urgency: 2 });
  const sent = await deliverText({
    sendText: () => { throw Error("expected quote"); },
    async sendQuote(id, text, quote, mentions, urgency) {
      assert.deepEqual([id, text, quote, mentions, urgency], ["t", "hello", target, undefined, 2]);
      return { ...entry.msg, msg_id: "server", send_status: undefined };
    },
  }, entry);
  const visible = reconcileText([entry.msg, sent], "opt-2", sent, {}, 0);
  assert.deepEqual(visible.map((msg) => msg.msg_id), ["server"]);
});
