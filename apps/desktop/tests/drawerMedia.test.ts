import test from "node:test";
import assert from "node:assert/strict";
import {
  canFetchDrawerPage,
  ownsDrawerRequest,
  mergeDrawerMedia,
  receiveDrawerPage,
  requestDrawerPage,
  drawerMediaSource,
} from "../src/utils/drawerMedia.ts";

const local = { msg_id: "m", cli_msg_id: "c", thread_id: "g", sender_id: "a", attachment_url: "https://expired", thumb_url: null };
const remote = { ...local, attachment_url: "https://fresh", thumb_url: "https://thumb" };
test("drawer retries failed page on reopen, skips successful fetch", () => {
  assert.equal(canFetchDrawerPage({ fetched: false }), true);
  assert.equal(canFetchDrawerPage({ fetched: true }), false);
});
test("server refreshes stale or missing local addresses without duplicating messages", () => {
  for (const attachment_url of [null, local.attachment_url]) {
    const a = { ...local, attachment_url };
    assert.deepEqual(mergeDrawerMedia([a], [remote]), [remote]);
    assert.equal(a.attachment_url, attachment_url);
  }
  assert.deepEqual(mergeDrawerMedia([local], [{...remote, msg_id: "global"}]), [remote]);
});
test("drawer preserves local source and keeps different senders apart", () => {
  const a = { ...local, attachment_url: "teza-media://x" };
  assert.equal(mergeDrawerMedia([a], [remote])[0].attachment_url, a.attachment_url);
  assert.equal(mergeDrawerMedia([a], [{ ...remote, msg_id: "g2", sender_id: "b" }]).length, 2);
  assert.deepEqual(mergeDrawerMedia([{...local, is_recalled:true}], [remote]), [{...local,is_recalled:true}]);
});
test("refreshing first media store page updates page-1 URLs while preserving loaded page-2+ tail", () => {
  const existing = [
    { id: "1", global_msg_id: "g1", src_url: "https://old-1", thumb_url: "https://old-t1" },
    { id: "2", global_msg_id: "g2", src_url: "https://old-2", thumb_url: "https://old-t2" },
    { id: "3", global_msg_id: "g3", src_url: "https://page2-3", thumb_url: "https://page2-t3" },
  ];
  const fresh = [
    { id: "0", global_msg_id: "g0", src_url: "https://new-0", thumb_url: "https://new-t0" },
    { id: "1", global_msg_id: "g1", src_url: "https://fresh-1", thumb_url: "https://fresh-t1" },
    { id: "2", global_msg_id: "g2", src_url: "https://fresh-2", thumb_url: "https://fresh-t2" },
  ];
  const prev = {items: existing, lastId: "3", hasMore: false};
  const result = receiveDrawerPage(requestDrawerPage(prev, null), {
    items: fresh, has_more: true, last_id: "2",
  });
  assert.deepEqual(result.items, [
    fresh[0],
    fresh[1],
    fresh[2],
    existing[2],
  ]);
});

const rows = (top: number, bottom: number) =>
  Array.from({ length: top - bottom + 1 }, (_, i) => ({ id: String(top - i) }));
const old = { items: rows(100, 1), lastId: "1", hasMore: false, loading: false, fetched: true };

test("refresh keeps a continuous history, even across a gap larger than one page", () => {
  for (const count of [0, 1, 49, 50, 51, 60, 160]) {
    const top = 100 + count;
    let state = requestDrawerPage(old, null);
    for (let high = top; high > 0; high -= 50) {
      const low = Math.max(high - 49, 1);
      state = receiveDrawerPage(state, {items: rows(high, low), has_more: low > 1, last_id: String(low)});
      if (!state.hasMore) break;
      assert.equal(state.lastId, String(low));
      assert.deepEqual(state.items, rows(top, low));
      state = requestDrawerPage(state, state.lastId);
    }
    assert.deepEqual(state.items, rows(top, 1));
    assert.equal(state.hasMore, false);
    assert.equal(state.pendingTail, undefined);
  }
});

test("successful refresh drops removed records, including an authoritative empty page", () => {
  for (const fresh of [[], rows(99, 1)]) {
    const page = receiveDrawerPage(requestDrawerPage(old, null), {items: fresh, has_more: false, last_id: null});
    assert.deepEqual(page.items, fresh);
  }
  const page = receiveDrawerPage(requestDrawerPage(old, null), {
    items: rows(99, 50).filter((item) => item.id !== "93"), has_more: true, last_id: "50",
  });
  assert.deepEqual(page.items, rows(99, 1).filter((item) => item.id !== "93"));
});

test("failed subsequent page retains its cursor, retries without duplicating the boundary", () => {
  const first = receiveDrawerPage(requestDrawerPage(old, null), {
    items: rows(160, 111), has_more: true, last_id: "111",
  });
  const failed = { ...requestDrawerPage(first, first.lastId), loading: false };
  assert.ok(canFetchDrawerPage(failed));
  assert.equal(failed.requestCursor, "111");
  assert.deepEqual(failed.items, first.items);
  const result = receiveDrawerPage(requestDrawerPage(failed, failed.requestCursor), {
    items: rows(111, 61), has_more: true, last_id: "61",
  });
  assert.deepEqual(result.items, rows(160, 1));
  const stuck = receiveDrawerPage(failed, {items: [], has_more: true, last_id: "111"});
  assert.equal(stuck.hasMore, false);
});

test("only a preview gets the thumbnail variant, including video posters", () => {
  assert.deepEqual(drawerMediaSource(remote), { url: remote.attachment_url, previewOnly: false });
  for (const attachment_url of [null, "", " "]) {
    assert.deepEqual(drawerMediaSource({ ...remote, attachment_url }), { url: remote.thumb_url, previewOnly: true });
  }
});

test("only the current request can settle a reopened drawer page with the same cursor", () => {
  const first = requestDrawerPage(undefined, "cursor", 1);
  const reopened = requestDrawerPage(first, "cursor", 2);
  assert.equal(ownsDrawerRequest(reopened, 1), false);
  assert.equal(ownsDrawerRequest(reopened, 2), true);
  assert.equal(ownsDrawerRequest({ ...reopened, loading: false }, 2), false);
  assert.equal(ownsDrawerRequest(undefined, 2), false);
});
