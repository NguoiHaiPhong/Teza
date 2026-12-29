import test from "node:test";
import assert from "node:assert/strict";
import { canFetchDrawerPage, mergeDrawerMedia } from "../src/utils/drawerMedia.ts";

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
