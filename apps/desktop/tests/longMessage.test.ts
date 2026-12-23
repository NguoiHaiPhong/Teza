import test from "node:test";
import assert from "node:assert/strict";
import { translateKey } from "../src/i18n/core.ts";
import {
  LONG_MESSAGE_MAX_UTF16,
  LONG_MESSAGE_TXT_SUGGEST_UTF16,
  LONG_MESSAGE_WARN_UTF16,
  buildLongMessageTextFileName,
  estimateOutgoingMessageParts,
  splitOutgoingMessageChunks,
} from "../src/utils/longMessage.ts";

test("splitOutgoingMessageChunks keeps short messages intact", () => {
  const chunks = splitOutgoingMessageChunks({
    text: "Xin chào nhóm hôm nay",
    mentions: [{ uid: "1001", pos: 9, len: 4, type: 0 }],
    styles: [{ start: 0, len: 8, st: "b" }],
  });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].text, "Xin chào nhóm hôm nay");
  assert.deepEqual(chunks[0].mentions, [{ uid: "1001", pos: 9, len: 4, type: 0 }]);
  assert.deepEqual(chunks[0].styles, [{ start: 0, len: 8, st: "b" }]);
  assert.equal(splitOutgoingMessageChunks({ text: "   \n  " }).length, 0);
});

test("splitOutgoingMessageChunks prefers paragraph and line breaks and respects maxUtf16", () => {
  const para1 = "A".repeat(70);
  const para2 = "B".repeat(70);
  const para3 = "C".repeat(70);
  const text = `${para1}\n\n${para2}\n\n${para3}`;
  const chunks = splitOutgoingMessageChunks({ text, maxUtf16: 100 });
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].text, para1);
  assert.equal(chunks[1].text, para2);
  assert.equal(chunks[2].text, para3);

  const lines = Array.from({ length: 10 }, (_, i) => `Dòng thứ ${i + 1}: nội dung báo cáo ca ngày`).join("\n");
  const lineChunks = splitOutgoingMessageChunks({ text: lines, maxUtf16: 120 });
  assert.ok(lineChunks.length >= 3);
  for (const ch of lineChunks) {
    assert.ok(ch.text.length <= 120);
    assert.ok(!ch.text.startsWith("\n") && !ch.text.endsWith("\n"));
  }
  assert.equal(lineChunks.map((c) => c.text).join("\n"), lines);
});

test("splitOutgoingMessageChunks preserves @mentions intact and shifts rich text styles across chunks", () => {
  const prefix = "a".repeat(88) + " ";
  const mentionText = "@Nguyễn Văn A";
  const suffix = " vui lòng kiểm tra lại báo cáo nhé";
  const text = `${prefix}${mentionText}${suffix}`;
  const mentionPos = prefix.length;

  const chunks = splitOutgoingMessageChunks({
    text,
    mentions: [{ uid: "8888", pos: mentionPos, len: mentionText.length, type: 0 }],
    styles: [{ start: 80, len: 30, st: "b" }],
    maxUtf16: 96,
  });

  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].mentions.length, 0);
  assert.equal(chunks[1].mentions.length, 1);
  const m = chunks[1].mentions[0];
  assert.equal(chunks[1].text.slice(m.pos, m.pos + m.len), mentionText);

  assert.equal(chunks[0].styles.length, 1);
  assert.equal(chunks[0].styles[0].start, 80);
  assert.equal(chunks[0].styles[0].len, 8);
  assert.equal(chunks[1].styles.length, 1);
  assert.equal(chunks[1].styles[0].start, 0);
  assert.ok(chunks[1].styles[0].len > 0);
});

test("splitOutgoingMessageChunks never splits UTF-16 surrogate pairs in emoji strings", () => {
  const emoji = "🚀";
  assert.equal(emoji.length, 2);
  const text = "x".repeat(63) + emoji.repeat(40);
  const chunks = splitOutgoingMessageChunks({ text, maxUtf16: 64 });
  assert.ok(chunks.length >= 2);
  for (const ch of chunks) {
    assert.ok(ch.text.length <= 64);
    const firstCode = ch.text.charCodeAt(0);
    const lastCode = ch.text.charCodeAt(ch.text.length - 1);
    assert.equal(firstCode >= 0xdc00 && firstCode <= 0xdfff, false);
    assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);
  }
  assert.equal(chunks.map((c) => c.text).join(""), text);
});

test("estimateOutgoingMessageParts, filename builder, and i18n keys work across vi, en, and ko", () => {
  assert.equal(estimateOutgoingMessageParts(""), 0);
  assert.equal(estimateOutgoingMessageParts("ngắn"), 1);
  const longText = "Xin chào mọi người ".repeat(220);
  const parts = estimateOutgoingMessageParts(longText, LONG_MESSAGE_MAX_UTF16);
  assert.ok(parts >= 2);
  assert.ok(LONG_MESSAGE_WARN_UTF16 < LONG_MESSAGE_MAX_UTF16);
  assert.ok(LONG_MESSAGE_TXT_SUGGEST_UTF16 > LONG_MESSAGE_MAX_UTF16);

  const fileName = buildLongMessageTextFileName(new Date(2026, 11, 23, 12, 5, 9));
  assert.equal(fileName, "teza-message-20261223-120509.txt");

  for (const lang of ["vi", "en", "ko"] as const) {
    assert.ok(translateKey(lang, "composerLongDraftCount", { count: 1600 }).includes("1600"));
    assert.ok(
      translateKey(lang, "composerLongDraftAutoSplit", { count: 2400, parts: 2 }).includes("2"),
    );
    assert.ok(translateKey(lang, "composerLongDraftSendTxtBtn").trim().length > 0);
  }
});
