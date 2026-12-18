import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { MessageDto } from "../src/types.ts";
import { createSearchQueue } from "../src/utils/searchQueue.ts";
import { createThreadTitleScorer, scoreSearchMatch } from "../src/utils/searchNormalize.ts";
import {
  getThreadPageCache,
  MAX_CACHED_MESSAGES_PER_THREAD,
  MAX_CACHED_THREAD_PAGES,
  patchThreadPageCacheDelete,
  patchThreadPageCacheRecall,
  patchThreadPageCacheUpsert,
  reconcileFreshThreadPage,
  saveThreadPageCache,
  type CachedThreadPage,
} from "../src/utils/threadPageCache.ts";

function makeMsg(threadId: string, msgId: string, ts: number, text = "hi"): MessageDto {
  return {
    msg_id: msgId,
    thread_id: threadId,
    sender_id: "u1",
    sender_name: "An",
    text,
    msg_type: "chat.text",
    ts,
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
  };
}

test("search queue aborts superseded search, coalesces pending edits, and flushes on Enter", async () => {
  const queue = createSearchQueue(0);
  const seen: AbortSignal[] = [];
  const task = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      seen.push(signal);
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", () => resolve(), { once: true });
    });

  const cancelFirst = queue.schedule(task, "a");
  queue.flush();
  const cancelSecond = queue.schedule(task, "anh");
  assert.equal(seen[0].aborted, true);
  queue.flush();
  await setImmediate();
  cancelFirst();
  assert.equal(seen[1].aborted, false);
  cancelSecond();
  assert.equal(seen[1].aborted, true);

  let runs = 0;
  queue.schedule(async () => {
    runs += 1;
  }, "đ");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs, 0);
  queue.flush();
  assert.equal(runs, 1);
});

test("createThreadTitleScorer caches normalization and matches scoreSearchMatch exactly", () => {
  let haystackBuilds = 0;
  const thread = { title: "Đặng Thị Hoa", alias: "H.A 45", original_name: "김민수" };
  const names = [thread.title, thread.alias, thread.original_name];
  const combined = names.join("\n");
  for (const query of ["đặng", "dang THI", "dth", "ha45", "ㄱㅁㅅ", "민수", "xyz"]) {
    const score = createThreadTitleScorer(query, () => {
      haystackBuilds += 1;
      return combined;
    });
    const expected = Math.max(...[...names, combined].map((name) => scoreSearchMatch(name, query)));
    assert.equal(score(thread), expected);
  }
  assert.equal(haystackBuilds, 1);
});

test("threadPageCache keeps bounded LRU pages, patches deltas, and reconciles without redundant rerenders", () => {
  const cache = new Map<string, CachedThreadPage>();
  const batch = Array.from({ length: MAX_CACHED_MESSAGES_PER_THREAD + 15 }, (_, i) =>
    makeMsg("t1", `m${i}`, 1000 + i, `msg ${i}`),
  );
  saveThreadPageCache(cache, "t1", batch, false);
  const hit = getThreadPageCache(cache, "t1");
  assert.ok(hit);
  assert.equal(hit.messages.length, MAX_CACHED_MESSAGES_PER_THREAD);
  assert.equal(hit.hasMore, true);

  patchThreadPageCacheUpsert(cache, "t1", makeMsg("t1", "m_live", 9999, "live"));
  assert.equal(getThreadPageCache(cache, "t1")?.messages.at(-1)?.msg_id, "m_live");

  patchThreadPageCacheRecall(cache, "t1", "m_live");
  assert.equal(getThreadPageCache(cache, "t1")?.messages.at(-1)?.is_recalled, true);

  patchThreadPageCacheDelete(cache, "t1", "m_live");
  assert.notEqual(getThreadPageCache(cache, "t1")?.messages.at(-1)?.msg_id, "m_live");

  const stablePage = [makeMsg("t2", "a", 10, "one"), makeMsg("t2", "b", 20, "two")];
  const sameRef = reconcileFreshThreadPage(stablePage, [
    makeMsg("t2", "a", 10, "one"),
    makeMsg("t2", "b", 20, "two"),
  ]);
  assert.equal(sameRef, stablePage);

  const merged = reconcileFreshThreadPage(
    [makeMsg("t2", "old", 5, "older"), makeMsg("t2", "a", 10, "one"), makeMsg("t2", "live", 30, "new")],
    [makeMsg("t2", "a", 10, "edited"), makeMsg("t2", "b", 20, "two")],
  );
  assert.deepEqual(
    merged.map((m) => [m.msg_id, m.text]),
    [
      ["old", "older"],
      ["a", "edited"],
      ["b", "two"],
      ["live", "new"],
    ],
  );

  for (let i = 0; i < MAX_CACHED_THREAD_PAGES + 5; i += 1) {
    saveThreadPageCache(cache, `bulk-${i}`, [makeMsg(`bulk-${i}`, "x", 1)], false);
  }
  assert.equal(cache.size, MAX_CACHED_THREAD_PAGES);
});
