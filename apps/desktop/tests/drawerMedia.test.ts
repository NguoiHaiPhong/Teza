import test from "node:test";
import assert from "node:assert/strict";
import {
  canFetchDrawerPage,
  mergeDrawerMedia,
  mergeServerMediaStoreFirstPage,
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
  assert.deepEqual(mergeServerMediaStoreFirstPage(existing, fresh), [
    fresh[0],
    fresh[1],
    fresh[2],
    existing[2],
  ]);
});
