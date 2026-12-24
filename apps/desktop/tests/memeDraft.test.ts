import assert from "node:assert/strict";
import test from "node:test";
import type { MessageDto, PendingAttachment } from "../src/types.ts";
import {
  assertMemeAccess,
  canEditDraftImage,
  createMemeAttachment,
  loadMemePhoto,
  matchesDraftReply,
  matchesMemeDestination,
  matchesMemeSource,
  selectMemeSource,
  visibleDraftAttachments,
  type MemeDestination,
} from "../src/utils/memeDraft.ts";
import {
  appendStagedAttachments,
  buildAttachmentSendBatch,
  diffRevocableAttachmentUrls,
  removeStagedAttachmentAt,
} from "../src/utils/outboxState.ts";

const account = { threadId: "room", accountUid: "me", rootMsgId: null } satisfies MemeDestination;
const reply = { ...account, rootMsgId: "root" };
const message: MessageDto = {
  msg_id: "sample", thread_id: account.threadId, msg_type: "chat.text", text: "Cà phê?", ts: 1,
  sender_id: "sender", sender_name: "Name", is_outgoing: false, is_recalled: false,
  is_pinned: false, quote: null, reactions: [], attachment_url: null, attachment_name: null,
};
const photo = { ...message, msg_type: "chat.photo", text: "[Hình ảnh]", attachment_url: "//cdn.invalid/a.png" };

test("only eligible messages seed a meme, using precisely the displayed text", () => {
  for (const msg_type of ["chat.text", "webchat", "text", "1"]) {
    const source = selectMemeSource({ ...message, msg_type }, "text", "커피?");
    assert.deepEqual(source, { kind: "text", threadId: "room", msgId: "sample", text: "커피?", rawText: message.text });
    assert.ok(matchesMemeSource(source, message));
    assert.ok(!matchesMemeSource(source, { ...message, text: "changed" }));
    assert.ok(!matchesMemeSource(source, { ...message, is_recalled: true }));
    assert.ok(!matchesMemeSource(source));
  }
  for (const state of [{ is_recalled: true }, { send_status: "sending" }, { send_status: "failed" }] as const) {
    assert.equal(selectMemeSource({ ...message, ...state }, "text"), null);
    assert.equal(selectMemeSource({ ...photo, ...state }, "photo"), null);
  }
  for (const msg_type of ["chat.file", "chat.voice", "chat.sticker", "chat.photo", "chat.video", "chat.link"]) {
    assert.equal(selectMemeSource({ ...message, msg_type }, "text"), null);
  }
  assert.equal(selectMemeSource(message, "text", " \n"), null);
  assert.equal(selectMemeSource(photo, "text"), null);
});

test("album photo identity binds the selected tile, never the cover, thumbnail or caption", async () => {
  const tile = { ...photo, msg_id: "second", attachment_url: "//cdn.invalid/two.png", thumb_url: "//cdn.invalid/small.png" };
  const selection = selectMemeSource(tile, "photo");
  assert.deepEqual(selection, { kind: "photo", msgId: "second", threadId: "room", url: "https://cdn.invalid/two.png" });
  assert.ok(selection?.kind === "photo" && matchesMemeSource(selection, tile));
  assert.ok(!matchesMemeSource(selection, photo));
  assert.ok(!matchesMemeSource(selection, { ...tile, thread_id: "other" }));
  assert.ok(!matchesMemeSource(selection, { ...tile, attachment_url: tile.thumb_url }));
  assert.ok(!matchesMemeSource(selection, { ...tile, is_recalled: true }));
  await assert.rejects(loadMemePhoto(selection, new AbortController().signal), /photo/);
});

test("local raster loading supports cancellation and rejects untrusted schemes and SVG", async () => {
  for (const attachment_url of [null, "file:///x.png", "javascript:void(0)", "http://teza-media.localhost/resolve?x", "data:image/svg+xml,<svg/>", "data:text/html,x"]) {
    assert.equal(selectMemeSource({ ...photo, attachment_url }, "photo"), null);
  }
  const selection = selectMemeSource({ ...photo, attachment_url: "data:image/gif;base64,R0lGODlh" }, "photo");
  assert.ok(selection?.kind === "photo");
  const controller = new AbortController();
  const blob = await loadMemePhoto(selection, controller.signal);
  assert.equal(blob.type, "image/gif");
  assert.equal(await blob.text(), "GIF89a");
  controller.abort();
  await assert.rejects(loadMemePhoto(selection, controller.signal), { name: "AbortError" });
});

test("access checks reject stale or locked callbacks before and after awaiting the native lock", async () => {
  await assertMemeAccess(() => true, async () => false);
  await assert.rejects(assertMemeAccess(() => false, async () => assert.fail()), { name: "AbortError" });
  await assert.rejects(assertMemeAccess(() => true, async () => true), { name: "AbortError" });
  await assert.rejects(assertMemeAccess(() => true, async () => { throw new Error("offline"); }), /offline/);
  for (const changed of [reply, { ...account, threadId: "other" }, { ...account, accountUid: "other" }, { ...account, accountUid: "" }]) {
    let current: MemeDestination = account;
    const check = assertMemeAccess(() => matchesMemeDestination(account, current), async () => false);
    current = changed;
    await assert.rejects(check, { name: "AbortError" });
  }
  let open = true;
  const check = assertMemeAccess(() => open, async () => false);
  open = false;
  await assert.rejects(check, { name: "AbortError" });
});

test("a nested quote must belong to the same reply root and chat", () => {
  const graph = { root: [message], other: [photo] };
  assert.ok(matchesDraftReply(account, null, graph));
  assert.ok(matchesDraftReply(reply, "root", graph));
  assert.ok(matchesDraftReply(reply, message.msg_id, graph));
  assert.ok(!matchesDraftReply(account, message.msg_id, graph));
  assert.ok(!matchesDraftReply(reply, null, graph));
  assert.ok(!matchesDraftReply(reply, "unrelated", graph));
  assert.ok(!matchesDraftReply({ ...reply, threadId: "moved" }, message.msg_id, graph));
});

test("staging preserves the original GIF file, other pending items and visible root isolation", () => {
  const original: PendingAttachment = { kind: "path", path: "x.png", fileName: "x.png", sizeBytes: 4, isImage: true };
  const gif = new File(["GIF89a"], "meme.gif", { type: "image/gif" });
  const png = new File(["PNG"], "meme.png", { type: "image/png" });
  const first = createMemeAttachment(gif, account);
  const second = createMemeAttachment(png, reply);
  try {
    assert.ok(first.kind === "raw" && second.kind === "raw");
    assert.strictEqual(first.file, gif);
    assert.strictEqual(second.file, png);
    assert.equal(first.fileName, gif.name);
    assert.ok(first.skipNormalize && second.skipNormalize);
    assert.ok(!canEditDraftImage(first) && canEditDraftImage(original));
    assert.match(first.previewUrl!, /^blob:/);
    const existing = [original];
    const staged = appendStagedAttachments(existing, [first, second]);
    assert.deepEqual(existing, [original]);
    assert.deepEqual(visibleDraftAttachments(staged.next, account), [original, first]);
    const replies = visibleDraftAttachments(staged.next, reply);
    assert.deepEqual(replies, [original, second]);
    for (const changed of [{ ...reply, rootMsgId: "other" }, { ...reply, accountUid: "other" }, { ...reply, threadId: "other" }]) {
      assert.deepEqual(visibleDraftAttachments(staged.next, changed), [original]);
    }
    const batch = buildAttachmentSendBatch(replies, "đang soạn");
    assert.equal(batch[0].caption, "đang soạn");
    assert.strictEqual(batch[1].att, second);
    const removed = removeStagedAttachmentAt(staged.next, staged.next.indexOf(replies[1]));
    assert.deepEqual(removed.next, [original, first]);
    assert.deepEqual(removed.revokedUrls, [second.previewUrl]);
    assert.deepEqual(diffRevocableAttachmentUrls(removed.next, [original]), [first.previewUrl]);
    assert.deepEqual(appendStagedAttachments(existing, [first], 1).rejectedUrls, [first.previewUrl]);
  } finally {
    URL.revokeObjectURL(first.previewUrl!);
    URL.revokeObjectURL(second.previewUrl!);
  }
});

test("invalid output never allocates a draft preview", () => {
  for (const file of [
    new File([], "empty.png", { type: "image/png" }),
    new File(["data"], "wrong.png", { type: "image/gif" }),
    new File(["data"], "other.jpeg", { type: "image/jpeg" }),
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.gif", { type: "image/gif" }),
  ]) assert.throws(() => createMemeAttachment(file, account), /attachment/);
});
