import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxPresentation, inboxTimeline } from "../src/domain/inboxRecall.ts";
import type { Message } from "../src/domain/parallel.ts";

const original: Message = {
  id: "1", ts: 5, sender: "A", recalled: true, outgoing: false,
  type: "chat.text", text: "saved", file: null, ttl: 0,
};

test("unified inbox follows show, mask + per-message reveal, and hide", () => {
  assert.ok(inboxPresentation(original, "show", false).showArchivedBadge);
  assert.ok(inboxPresentation(original, "mask", false).canRevealOriginal);
  assert.ok(inboxPresentation(original, "mask", true).canRemaskOriginal);
  assert.equal(inboxTimeline([original], "hide").length, 0);
  assert.equal(original.text, "saved");
  const empty = { ...original, text: "" };
  assert.ok(inboxPresentation(empty, "show", false).renderAsTombstone);
  assert.ok(!inboxPresentation(empty, "mask", false).canRevealOriginal);
  assert.ok(inboxPresentation({ ...empty, file: "photo.jpg" }, "show", false).showArchivedBadge);
});

test("quoted text is not a second path around masking or hiding", () => {
  const reply = { ...original, id: "2", recalled: false, quote: { msgId: "1", sender: "A", text: "saved" } };
  for (const mode of ["hide", "mask"] as const) {
    const rows = inboxTimeline([original, reply], mode);
    assert.equal(rows.at(-1)?.quote, null);
    assert.equal(rows.at(-1)?.id, "2");
  }
});
