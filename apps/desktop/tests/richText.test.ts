import test from "node:test";
import assert from "node:assert/strict";
import type { OutgoingMention, TextStyleSpanDto } from "../src/types.ts";
import {
  MAX_TEXT_STYLE_SPANS,
  RICH_TEXT_COLORS,
  RICH_TEXT_FONT_SIZES,
  adjustLineIndent,
  adjustStyleSpansForEdit,
  buildRichTextBlocks,
  clearStylesInRange,
  convertMarkdownToZaloRichText,
  convertRetroShortcutsPreservingStyles,
  getActiveFormatState,
  hasConvertibleMarkdown,
  parseStyleTokens,
  prepareComposerRichTextSubmit,
  remapStyleSpansForNfc,
  resolveRichTextColorCss,
  sanitizeTextStyleSpans,
  setColorOnRange,
  setFontSizeOnRange,
  shiftStyleSpansForTrim,
  sliceInlineRunsForSubrange,
  splitMessageCodeSegments,
  toggleInlineStyleOnRange,
  toggleLineListStyle,
} from "../src/utils/richText.ts";
import { markOutboxFailed, upsertOutboxEntry, type OutboxByThread } from "../src/utils/outboxState.ts";
import { upsertMsg } from "../src/utils/threadState.ts";

test("parseStyleTokens enforces strict Zalo PC 26.11.12 allowlist and rejects XSS/invalid tokens", () => {
  const valid = parseStyleTokens(" B , i, u, s, f_18, c_DB342E, lst_1, ind_20, br ");
  assert.equal(valid.bold, true);
  assert.equal(valid.italic, true);
  assert.equal(valid.underline, true);
  assert.equal(valid.strike, true);
  assert.equal(valid.fontSizePx, 18);
  assert.equal(valid.colorHex, "db342e");
  assert.equal(valid.listType, "lst_1");
  assert.equal(valid.indentValue, 20);
  assert.equal(valid.indentLevel, 2);
  assert.equal(valid.br, true);
  assert.deepEqual(valid.tokens, ["b", "i", "u", "s", "f_18", "c_db342e", "lst_1", "ind_20", "br"]);

  const malicious = parseStyleTokens(
    "c_db342e;background:url(javascript:alert(1)),c_red,c_fff,c_#db342e,f_9,f_49,f_18px,ind_5,ind_60,lst_3,script,b",
  );
  assert.equal(malicious.bold, true);
  assert.equal(malicious.colorHex, null);
  assert.equal(malicious.fontSizePx, null);
  assert.equal(malicious.listType, null);
  assert.equal(malicious.indentValue, null);
  assert.deepEqual(malicious.tokens, ["b"]);
});

test("sanitizeTextStyleSpans clamps UTF-16 bounds, merges adjacent identical spans, preserves whole-line list spans, and caps at 512", () => {
  const text = "Hello world";
  const cleaned = sanitizeTextStyleSpans(text, [
    { start: -5, len: 8, st: "b" }, // clamps to 0..3
    { start: 3, len: 2, st: "b" }, // merges adjacent 0..5
    { start: 0, len: 99, st: "lst_1" }, // clamps to 0..11, kept whole-line!
    { start: 5, len: 0, st: "i" }, // dropped (zero len)
    { start: 2, len: 3, st: "c_javascript:alert(1)" }, // dropped (invalid token)
    { start: Number.NaN, len: 2, st: "u" }, // dropped (non-finite)
  ]);
  assert.deepEqual(cleaned, [
    { start: 0, len: 11, st: "lst_1" },
    { start: 0, len: 5, st: "b" },
  ]);

  // Cap at MAX_TEXT_STYLE_SPANS (512)
  const longText = "a ".repeat(600);
  const manySpans: TextStyleSpanDto[] = [];
  for (let i = 0; i < 600; i++) {
    manySpans.push({ start: i * 2, len: 1, st: i % 2 === 0 ? "b" : "i" });
  }
  const capped = sanitizeTextStyleSpans(longText, manySpans);
  assert.equal(capped.length, MAX_TEXT_STYLE_SPANS);
});

test("shiftStyleSpansForTrim shifts spans accurately when both leading and trailing spaces are trimmed", () => {
  const res = shiftStyleSpansForTrim("   Xin chào   ", [
    { start: 3, len: 3, st: "b" },
    { start: 7, len: 4, st: "c_db342e" },
  ]);
  assert.equal(res.text, "Xin chào");
  assert.deepEqual(res.styles, [
    { start: 0, len: 3, st: "b" },
    { start: 4, len: 4, st: "c_db342e" },
  ]);
});

test("adjustStyleSpansForEdit shifts, expands, shrinks, and handles Vietnamese diacritics & emoji surrogate pairs", () => {
  // 1. Insert before
  const s1 = adjustStyleSpansForEdit("world", "hello world", [{ start: 0, len: 5, st: "b" }]);
  assert.deepEqual(s1, [{ start: 6, len: 5, st: "b" }]);

  // 2. Insert inside
  const s2 = adjustStyleSpansForEdit("hello", "heXYZllo", [{ start: 0, len: 5, st: "b" }]);
  assert.deepEqual(s2, [{ start: 0, len: 8, st: "b" }]);

  // 3. Typing right after an inline span does not bleed style onto subsequent plain text
  const s3 = adjustStyleSpansForEdit("hello", "hello world", [{ start: 0, len: 5, st: "b" }]);
  assert.deepEqual(s3, [{ start: 0, len: 5, st: "b" }]);

  // 4. Delete across left & right boundaries
  const s4 = adjustStyleSpansForEdit("abcdef", "af", [{ start: 1, len: 4, st: "u" }]);
  assert.deepEqual(s4, []);
  const s5 = adjustStyleSpansForEdit("abcdef", "abef", [
    { start: 0, len: 3, st: "b" }, // "abc" -> "ab"
    { start: 3, len: 3, st: "i" }, // "def" -> "ef"
  ]);
  assert.deepEqual(s5, [
    { start: 0, len: 2, st: "b" },
    { start: 2, len: 2, st: "i" },
  ]);

  // 5. Vietnamese diacritics + emoji surrogate pairs (👋 has UTF-16 length 2)
  const prevVi = "Xin chào 👋 bạn";
  const emojiStart = prevVi.indexOf("👋"); // 9
  const emojiSpan: TextStyleSpanDto[] = [{ start: emojiStart, len: 6, st: "b,c_0068ff" }]; // "👋 bạn"
  const afterInsertBefore = adjustStyleSpansForEdit(prevVi, "🎉 " + prevVi, emojiSpan);
  assert.deepEqual(afterInsertBefore, [{ start: emojiStart + 3, len: 6, st: "b,c_0068ff" }]);

  const afterInsertInside = adjustStyleSpansForEdit(prevVi, "Xin chào 👋 rất bạn", emojiSpan);
  assert.deepEqual(afterInsertInside, [{ start: emojiStart, len: 10, st: "b,c_0068ff" }]);

  // 6. Block span expands while typing on same line and splits cleanly on Enter
  const listExpanded = adjustStyleSpansForEdit("Mục 1", "Mục 1 mới", [{ start: 0, len: 5, st: "lst_1" }]);
  assert.deepEqual(listExpanded, [{ start: 0, len: 9, st: "lst_1" }]);
  const listSplit = adjustStyleSpansForEdit("Mục 1", "Mục\n1", [{ start: 0, len: 5, st: "lst_1" }]);
  assert.deepEqual(listSplit, [
    { start: 0, len: 3, st: "lst_1" },
    { start: 4, len: 1, st: "lst_1" },
  ]);
});

test("inline, color, fontSize, list, indent, clear, and getActiveFormatState operations behave consistently", () => {
  const text = "Dòng một\nDòng hai";
  let spans: TextStyleSpanDto[] = [];

  // Toggle bold on "Dòng" (0..4)
  spans = toggleInlineStyleOnRange(text, spans, 0, 4, "b");
  assert.deepEqual(spans, [{ start: 0, len: 4, st: "b" }]);
  assert.equal(getActiveFormatState(text, spans, 0, 4).bold, true);
  assert.equal(getActiveFormatState(text, spans, 2, 2).bold, true); // collapsed cursor inside bold
  assert.equal(getActiveFormatState(text, spans, 0, 8).bold, false); // only half covered

  // Toggle bold across 0..8 fills remaining chars; toggling again clears 0..8
  spans = toggleInlineStyleOnRange(text, spans, 0, 8, "b");
  assert.deepEqual(spans, [{ start: 0, len: 8, st: "b" }]);
  spans = toggleInlineStyleOnRange(text, spans, 0, 8, "b");
  assert.deepEqual(spans, []);

  // Color & fontSize
  spans = setColorOnRange(text, spans, 0, 8, "#DB342E");
  spans = setFontSizeOnRange(text, spans, 0, 8, 22);
  let state = getActiveFormatState(text, spans, 0, 8);
  assert.equal(state.color, "db342e");
  assert.equal(state.fontSize, 22);

  // Invalid color rejected
  spans = setColorOnRange(text, spans, 0, 8, "javascript:alert(1)");
  assert.equal(getActiveFormatState(text, spans, 0, 8).color, "db342e");

  // Clear color & font size with null
  spans = setColorOnRange(text, spans, 0, 8, null);
  spans = setFontSizeOnRange(text, spans, 0, 8, null);
  assert.deepEqual(spans, []);

  // Multi-line list toggle: apply lst_1 -> switch to lst_2 -> toggle off
  spans = toggleLineListStyle(text, spans, 2, 12, "lst_1");
  assert.deepEqual(spans, [
    { start: 0, len: 8, st: "lst_1" },
    { start: 9, len: 8, st: "lst_1" },
  ]);
  assert.equal(getActiveFormatState(text, spans, 2, 12).listType, "lst_1");

  spans = toggleLineListStyle(text, spans, 2, 12, "lst_2");
  assert.equal(getActiveFormatState(text, spans, 2, 12).listType, "lst_2");

  spans = toggleLineListStyle(text, spans, 2, 12, "lst_2");
  assert.deepEqual(spans, []);

  // Indent stepping 0 -> 1 -> 2 -> ... -> 5 (clamped) -> down to 0
  for (let step = 1; step <= 6; step++) {
    spans = adjustLineIndent(text, spans, 0, 0, 1);
    assert.equal(getActiveFormatState(text, spans, 0, 0).indentLevel, Math.min(5, step));
  }
  assert.deepEqual(spans, [{ start: 0, len: 8, st: "ind_50" }]);
  for (let step = 4; step >= 0; step--) {
    spans = adjustLineIndent(text, spans, 0, 0, -1);
    assert.equal(getActiveFormatState(text, spans, 0, 0).indentLevel, step);
  }
  assert.deepEqual(spans, []);

  // Clear styles in range preserves styles outside range
  spans = toggleInlineStyleOnRange(text, [], 0, 17, "i");
  spans = toggleLineListStyle(text, spans, 0, 17, "lst_1");
  spans = clearStylesInRange(text, spans, 0, 8);
  assert.equal(getActiveFormatState(text, spans, 0, 8).italic, false);
  assert.equal(getActiveFormatState(text, spans, 0, 8).listType, null);
  assert.equal(getActiveFormatState(text, spans, 9, 17).italic, true);
  assert.equal(getActiveFormatState(text, spans, 9, 17).listType, "lst_1");
});

test("convertMarkdownToZaloRichText converts inline & list Markdown, remaps mentions & existing styles, and protects code/URLs/snake_case", () => {
  // 1. Inline styles + mention offset remapping + existing explicit color span
  const input1 = "Chào **@An** và *nhóm* __Teza__ ~~cũ~~!";
  const anPos = input1.indexOf("@An");
  const mentions1: OutgoingMention[] = [{ pos: anPos, len: 3, uid: "u2", type: 0 }];
  const nhomPos = input1.indexOf("nhóm");
  const existing1: TextStyleSpanDto[] = [{ start: nhomPos, len: 4, st: "c_db342e" }];

  const res1 = convertMarkdownToZaloRichText(input1, existing1, mentions1);
  assert.equal(res1.text, "Chào @An và nhóm Teza cũ!");
  assert.deepEqual(res1.mentions, [{ pos: 5, len: 3, uid: "u2", type: 0 }]);
  assert.equal(res1.text.slice(res1.mentions[0].pos, res1.mentions[0].pos + res1.mentions[0].len), "@An");
  assert.deepEqual(res1.styles, [
    { start: 5, len: 3, st: "b" },
    { start: 12, len: 4, st: "i,c_db342e" },
    { start: 17, len: 4, st: "u" },
    { start: 22, len: 2, st: "s" },
  ]);

  // 2. Bullet & ordered lists + nested indent
  const input2 = "- Mục **A**\n  - Con B\n1. Bước 1\n2. Bước 2";
  const res2 = convertMarkdownToZaloRichText(input2);
  assert.equal(res2.text, "Mục A\nCon B\nBước 1\nBước 2");
  assert.deepEqual(res2.styles, [
    { start: 0, len: 5, st: "lst_1" },
    { start: 4, len: 1, st: "b" },
    { start: 6, len: 5, st: "lst_1,ind_10" },
    { start: 12, len: 6, st: "lst_2" },
    { start: 19, len: 6, st: "lst_2" },
  ]);

  // 3. URLs, snake_case, mid-word asterisks, arithmetic, and unmatched markers are untouched
  const safeText =
    "Xem https://example.com/**path**/foo_bar/a*b*c và foo_bar_baz cùng foo__bar__baz và foo*bar*baz và 2 * 3 * 4 và *unmatched";
  const resSafe = convertMarkdownToZaloRichText(safeText);
  assert.equal(resSafe.text, safeText);
  assert.deepEqual(resSafe.styles, []);
  assert.equal(hasConvertibleMarkdown(safeText), false);

  // 4. Fenced code blocks & inline code are preserved untouched while surrounding Markdown converts
  const codeMsg = "**Chú ý:** chạy `npm **run** dev`\n```ts\nconst a = **1**;\n- not_a_list\n```\n*Xong*";
  const resCode = convertMarkdownToZaloRichText(codeMsg);
  assert.equal(
    resCode.text,
    "Chú ý: chạy `npm **run** dev`\n```ts\nconst a = **1**;\n- not_a_list\n```\nXong",
  );
  assert.deepEqual(resCode.styles, [
    { start: 0, len: 6, st: "b" },
    { start: resCode.text.length - 4, len: 4, st: "i" },
  ]);
  assert.equal(hasConvertibleMarkdown(codeMsg), true);
});

test("buildRichTextBlocks groups consecutive bullet/ordered lists with indents and clamps fontSize to 12..=24px", () => {
  const text = "Tiêu đề\nMục 1\nMục con\nBước 1\nBước 2";
  const spans: TextStyleSpanDto[] = [
    { start: 0, len: 7, st: "b,f_40,c_0068ff" }, // f_40 clamped to 24px
    { start: 8, len: 5, st: "lst_1" },
    { start: 8, len: 3, st: "f_10" }, // f_10 clamped to 12px
    { start: 14, len: 7, st: "lst_1,ind_20" },
    { start: 22, len: 6, st: "lst_2" },
    { start: 29, len: 6, st: "lst_2,ind_10" },
  ];

  const blocks = buildRichTextBlocks(text, spans);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, "paragraph");
  if (blocks[0].kind === "paragraph") {
    assert.equal(blocks[0].runs.length, 1);
    assert.equal(blocks[0].runs[0].bold, true);
    assert.equal(blocks[0].runs[0].fontSizePx, 24);
    assert.equal(blocks[0].runs[0].color, "#0068ff");
  }

  assert.equal(blocks[1].kind, "bullet_list");
  if (blocks[1].kind === "bullet_list") {
    assert.equal(blocks[1].items.length, 2);
    assert.equal(blocks[1].items[0].indentLevel, 0);
    assert.equal(blocks[1].items[0].runs[0].fontSizePx, 12);
    assert.equal(blocks[1].items[0].runs[0].text, "Mục");
    assert.equal(blocks[1].items[0].runs[1].fontSizePx, null);
    assert.equal(blocks[1].items[0].runs[1].text, " 1");
    assert.equal(blocks[1].items[1].indentLevel, 2);
  }

  assert.equal(blocks[2].kind, "ordered_list");
  if (blocks[2].kind === "ordered_list") {
    assert.equal(blocks[2].items.length, 2);
    assert.equal(blocks[2].items[0].indentLevel, 0);
    assert.equal(blocks[2].items[1].indentLevel, 1);
  }
});

test("splitMessageCodeSegments parses fenced code blocks and inline code with exact UTF-16 offsets", () => {
  const msg = "Dùng `pnpm test` trước:\n```rust\nfn main() {}\n```\nHoặc ```echo ok``` nhé";
  const segs = splitMessageCodeSegments(msg);
  assert.equal(segs.length, 7);
  assert.deepEqual(segs[0], { kind: "text", text: "Dùng ", start: 0, end: 5 });
  assert.deepEqual(segs[1], { kind: "inline_code", code: "pnpm test", start: 5, end: 16 });
  assert.equal(segs[2].kind, "text");
  assert.equal(segs[3].kind, "code_block");
  if (segs[3].kind === "code_block") {
    assert.equal(segs[3].language, "rust");
    assert.equal(segs[3].code, "fn main() {}");
  }
  assert.equal(segs[5].kind, "code_block");
  if (segs[5].kind === "code_block") {
    assert.equal(segs[5].language, "");
    assert.equal(segs[5].code, "echo ok");
  }

  // Unclosed fence stays plain text
  const unclosed = "```ts\nconst x = 1;";
  const unclosedSegs = splitMessageCodeSegments(unclosed);
  assert.deepEqual(unclosedSegs, [{ kind: "text", text: unclosed, start: 0, end: unclosed.length }]);
});

test("palette constants, contrast helper, and outbox textStyles persistence work cleanly", () => {
  assert.equal(RICH_TEXT_COLORS.length, 6);
  assert.deepEqual(
    RICH_TEXT_FONT_SIZES.map((s) => s.wirePx),
    [13, 15, 18, 22],
  );
  assert.ok(resolveRichTextColorCss("#db342e", true).includes("color-mix"));
  assert.ok(resolveRichTextColorCss("#000000", false).includes("56%"));
  assert.equal(resolveRichTextColorCss("invalid"), "inherit");

  const styles: TextStyleSpanDto[] = [{ start: 0, len: 5, st: "b,c_db342e" }];
  let outbox: OutboxByThread = {};
  outbox = upsertOutboxEntry(outbox, {
    msg: {
      msg_id: "opt-rtf-1",
      thread_id: "t1",
      sender_id: "me",
      sender_name: "Bạn",
      text: "Hello",
      msg_type: "chat.text",
      ts: 1_700_000_000_000,
      is_outgoing: true,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [],
      attachment_url: null,
      attachment_name: null,
      text_styles: styles,
      send_status: "sending",
    },
    textStyles: styles,
  });
  const failed = markOutboxFailed(outbox, "t1", "opt-rtf-1", "Offline");
  assert.deepEqual(failed.updated?.textStyles, styles);
  assert.deepEqual(failed.updated?.msg.text_styles, styles);
});

test("prepareComposerRichTextSubmit preserves both styles and outgoing mentions for Markdown-wrapped mentions", () => {
  const members = [
    { id: "1001", name: "An" },
    { id: "1002", name: "An" },
    { id: "2001", name: "Nguyễn Văn Bình" },
  ];

  const cases: Array<{
    input: string;
    expectedText: string;
    expectedStyles: TextStyleSpanDto[];
    expectedMentionText: string;
    expectedUid: string;
  }> = [
    {
      input: "**@An**",
      expectedText: "@An",
      expectedStyles: [{ start: 0, len: 3, st: "b" }],
      expectedMentionText: "@An",
      expectedUid: "1001",
    },
    {
      input: "*@An*",
      expectedText: "@An",
      expectedStyles: [{ start: 0, len: 3, st: "i" }],
      expectedMentionText: "@An",
      expectedUid: "1001",
    },
    {
      input: "__@An__",
      expectedText: "@An",
      expectedStyles: [{ start: 0, len: 3, st: "u" }],
      expectedMentionText: "@An",
      expectedUid: "1001",
    },
    {
      input: "~~@An~~",
      expectedText: "@An",
      expectedStyles: [{ start: 0, len: 3, st: "s" }],
      expectedMentionText: "@An",
      expectedUid: "1001",
    },
    {
      input: "__Hello @An__",
      expectedText: "Hello @An",
      expectedStyles: [{ start: 0, len: 9, st: "u" }],
      expectedMentionText: "@An",
      expectedUid: "1001",
    },
    {
      input: "**@Nguyễn Văn Bình**",
      expectedText: "@Nguyễn Văn Bình",
      expectedStyles: [{ start: 0, len: 16, st: "b" }],
      expectedMentionText: "@Nguyễn Văn Bình",
      expectedUid: "2001",
    },
  ];

  for (const c of cases) {
    const res = prepareComposerRichTextSubmit({
      rawText: c.input,
      mentionMembers: members,
      convertMarkdown: true,
    });
    assert.equal(res.text, c.expectedText, `text mismatch for ${c.input}`);
    assert.deepEqual(res.styles, c.expectedStyles, `styles mismatch for ${c.input}`);
    assert.equal(res.mentions.length, 1, `expected 1 mention for ${c.input}`);
    assert.equal(res.mentions[0].uid, c.expectedUid, `uid mismatch for ${c.input}`);
    assert.equal(
      res.text.slice(res.mentions[0].pos, res.mentions[0].pos + res.mentions[0].len),
      c.expectedMentionText,
      `mention slice mismatch for ${c.input}`,
    );
  }

  // Dropdown-selected duplicate display name retains exact UID even after trim + retro + Markdown
  const dupRes = prepareComposerRichTextSubmit({
    rawText: "  :-) **@An** xin chào :D  ",
    completedMentions: [{ start: 8, text: "@An ", userId: "1002", isAll: false }],
    mentionMembers: members,
    convertRetro: true,
    convertMarkdown: true,
  });
  assert.equal(dupRes.text, "😀 @An xin chào 😃");
  assert.deepEqual(dupRes.styles, [{ start: 3, len: 3, st: "b" }]);
  assert.deepEqual(dupRes.mentions, [{ pos: 3, len: 3, uid: "1002", type: 0 }]);
});

test("convertRetroShortcutsPreservingStyles preserves intervening styles across multiple non-contiguous shortcuts", () => {
  // Exact scenario from audit: ":) Hello World :D" with Bold on "Hello World"
  const raw1 = ":) Hello World :D";
  const boldStart1 = raw1.indexOf("Hello World");
  const res1 = convertRetroShortcutsPreservingStyles(raw1, [
    { start: boldStart1, len: "Hello World".length, st: "b" },
  ]);
  assert.equal(res1.text, "😀 Hello World 😃");
  assert.deepEqual(res1.styles, [{ start: 3, len: 11, st: "b" }]);
  assert.equal(
    res1.text.slice(res1.styles[0].start, res1.styles[0].start + res1.styles[0].len),
    "Hello World",
  );

  // Length-changing shortcuts (3 chars -> 2 UTF-16, 5 chars -> 2 UTF-16) shift styles accurately
  const raw2 = ":-) Hello World :-)))";
  const boldStart2 = raw2.indexOf("Hello World");
  const res2 = convertRetroShortcutsPreservingStyles(raw2, [
    { start: 0, len: 3, st: "c_db342e" },
    { start: boldStart2, len: "Hello World".length, st: "b" },
  ]);
  assert.equal(res2.text, "😀 Hello World 😆");
  assert.deepEqual(res2.styles, [
    { start: 0, len: 2, st: "c_db342e" },
    { start: 3, len: 11, st: "b" },
  ]);
  assert.equal(res2.text.slice(res2.styles[0].start, res2.styles[0].start + res2.styles[0].len), "😀");
  assert.equal(res2.text.slice(res2.styles[1].start, res2.styles[1].start + res2.styles[1].len), "Hello World");

  // Custom converter callback also preserves non-contiguous styles
  const customRes = convertRetroShortcutsPreservingStyles(
    ":) Hello World :D",
    [{ start: 3, len: 11, st: "i" }],
    (chunk) => (chunk === ":)" ? "😊" : chunk === ":D" ? "😄" : chunk),
  );
  assert.equal(customRes.text, "😊 Hello World 😄");
  assert.deepEqual(customRes.styles, [{ start: 3, len: 11, st: "i" }]);
});

test("remapStyleSpansForNfc remaps NFD Vietnamese offsets cleanly to NFC", () => {
  const nfd = "Tie\u0302\u0301ng Vie\u0323\u0302t bold";
  const boldStart = nfd.indexOf("bold");
  const tiengLen = "Tie\u0302\u0301ng".length;
  const res = remapStyleSpansForNfc(nfd, [
    { start: 0, len: tiengLen, st: "i" },
    { start: boldStart, len: 4, st: "b" },
  ]);
  assert.equal(res.text, "Tiếng Việt bold");
  assert.deepEqual(res.styles, [
    { start: 0, len: 5, st: "i" },
    { start: 11, len: 4, st: "b" },
  ]);
  assert.equal(res.text.slice(res.styles[0].start, res.styles[0].start + res.styles[0].len), "Tiếng");
  assert.equal(res.text.slice(res.styles[1].start, res.styles[1].start + res.styles[1].len), "bold");

  // End-to-end submit pipeline with NFD Vietnamese + bold + mention
  const submitted = prepareComposerRichTextSubmit({
    rawText: `  ${nfd} @An  `,
    rawStyles: [{ start: 2 + boldStart, len: 4, st: "b" }],
    mentionMembers: [{ id: "1001", name: "An" }],
    convertMarkdown: true,
  });
  assert.equal(submitted.text, "Tiếng Việt bold @An");
  assert.deepEqual(submitted.styles, [{ start: 11, len: 4, st: "b" }]);
  assert.deepEqual(submitted.mentions, [{ pos: 16, len: 3, uid: "1001", type: 0 }]);
});

test("sliceInlineRunsForSubrange intersects inline runs cleanly inside URLs, mentions, and highlights crossing style boundaries", () => {
  // 1. Style boundary inside a URL: bold on "https://exam", normal on "ple.com/path"
  const urlLine = "Xem https://example.com/path nhé";
  const urlStart = urlLine.indexOf("https://");
  const urlEnd = urlStart + "https://example.com/path".length;
  const urlBlocks = buildRichTextBlocks(urlLine, [
    { start: urlStart, len: "https://exam".length, st: "b" },
  ]);
  assert.equal(urlBlocks.length, 1);
  assert.equal(urlBlocks[0].kind, "paragraph");
  if (urlBlocks[0].kind === "paragraph") {
    const urlSlices = sliceInlineRunsForSubrange(urlBlocks[0].runs, urlStart, urlEnd);
    assert.equal(urlSlices.length, 2);
    assert.equal(urlSlices[0].text, "https://exam");
    assert.equal(urlSlices[0].bold, true);
    assert.equal(urlSlices[1].text, "ple.com/path");
    assert.equal(urlSlices[1].bold, false);
    assert.equal(urlSlices.map((r) => r.text).join(""), "https://example.com/path");
  }

  // 2. Search highlight "hello world" spanning bold "hello" + plain " world"
  const hiLine = "hello world!";
  const hiBlocks = buildRichTextBlocks(hiLine, [{ start: 0, len: 5, st: "b,c_0068ff" }]);
  if (hiBlocks[0].kind === "paragraph") {
    const hiSlices = sliceInlineRunsForSubrange(hiBlocks[0].runs, 0, "hello world".length);
    assert.equal(hiSlices.length, 2);
    assert.equal(hiSlices[0].text, "hello");
    assert.equal(hiSlices[0].bold, true);
    assert.equal(hiSlices[0].color, "#0068ff");
    assert.equal(hiSlices[1].text, " world");
    assert.equal(hiSlices[1].bold, false);
  }

  // 3. Mention "@Nguyễn Văn Bình" crossing bold & italic runs
  const mLine = "Gọi @Nguyễn Văn Bình nhé";
  const mStart = mLine.indexOf("@Nguyễn");
  const mEnd = mStart + "@Nguyễn Văn Bình".length;
  const mBlocks = buildRichTextBlocks(mLine, [
    { start: mStart, len: "@Nguyễn".length, st: "b" },
    { start: mStart + "@Nguyễn".length, len: " Văn Bình".length, st: "i" },
  ]);
  if (mBlocks[0].kind === "paragraph") {
    const mSlices = sliceInlineRunsForSubrange(mBlocks[0].runs, mStart, mEnd);
    assert.equal(mSlices.length, 2);
    assert.equal(mSlices[0].text, "@Nguyễn");
    assert.equal(mSlices[0].bold, true);
    assert.equal(mSlices[0].italic, false);
    assert.equal(mSlices[1].text, " Văn Bình");
    assert.equal(mSlices[1].bold, false);
    assert.equal(mSlices[1].italic, true);
  }
});

test("buildRichTextBlocks snaps mid-surrogate offsets cleanly and merges Zalo PC br continuation list lines", () => {
  // 1. Mid-surrogate snapping on "A😀B" (emoji occupies indices 1..3)
  const emojiText = "A😀B";
  const sanitized = sanitizeTextStyleSpans(emojiText, [
    { start: 0, len: 2, st: "b" }, // ends mid-surrogate -> snaps to 0..3 ("A😀")
    { start: 2, len: 2, st: "i" }, // starts mid-surrogate -> snaps to 1..4 ("😀B")
  ]);
  assert.deepEqual(sanitized, [
    { start: 0, len: 1, st: "b" },
    { start: 1, len: 2, st: "b,i" },
    { start: 3, len: 1, st: "i" },
  ]);
  const emojiBlocks = buildRichTextBlocks(emojiText, [
    { start: 1, len: 1, st: "b" }, // targets only high surrogate -> expands to full emoji 1..3
  ]);
  assert.equal(emojiBlocks.length, 1);
  if (emojiBlocks[0].kind === "paragraph") {
    assert.deepEqual(
      emojiBlocks[0].runs.map((r) => ({ text: r.text, bold: r.bold })),
      [
        { text: "A", bold: false },
        { text: "😀", bold: true },
        { text: "B", bold: false },
      ],
    );
    for (const run of emojiBlocks[0].runs) {
      // Zero lone surrogates in any emitted run
      assert.equal(run.text.isWellFormed(), true);
    }
  }

  // 2. Zalo PC `br` continuation line inside an ordered list merges into preceding <li>
  const listText = "Bước 1\nChi tiết bước 1\nBước 2";
  const brNewlinePos = listText.indexOf("\n"); // 6
  const step2Start = listText.indexOf("Bước 2");
  const brBlocks = buildRichTextBlocks(listText, [
    { start: 0, len: 6, st: "lst_2" },
    { start: brNewlinePos, len: 1, st: "br" },
    { start: 7, len: 8, st: "i" }, // "Chi tiết" italic on continuation line
    { start: step2Start, len: 6, st: "lst_2" },
  ]);
  assert.equal(brBlocks.length, 1);
  assert.equal(brBlocks[0].kind, "ordered_list");
  if (brBlocks[0].kind === "ordered_list") {
    assert.equal(brBlocks[0].items.length, 2);
    assert.equal(brBlocks[0].items[0].runs.map((r) => r.text).join(""), "Bước 1");
    assert.equal(brBlocks[0].items[0].continuationLines?.length, 1);
    assert.equal(
      brBlocks[0].items[0].continuationLines?.[0].runs.map((r) => r.text).join(""),
      "Chi tiết bước 1",
    );
    assert.equal(brBlocks[0].items[0].continuationLines?.[0].runs[0].italic, true);
    assert.equal(brBlocks[0].items[1].runs.map((r) => r.text).join(""), "Bước 2");
  }

  // 3. `br` token placed directly on the continuation line itself also merges into preceding <li>
  const brLineBlocks = buildRichTextBlocks(listText, [
    { start: 0, len: 6, st: "lst_1" },
    { start: 7, len: 15, st: "br" },
    { start: step2Start, len: 6, st: "lst_1" },
  ]);
  assert.equal(brLineBlocks.length, 1);
  assert.equal(brLineBlocks[0].kind, "bullet_list");
  if (brLineBlocks[0].kind === "bullet_list") {
    assert.equal(brLineBlocks[0].items.length, 2);
    assert.equal(brLineBlocks[0].items[0].continuationLines?.length, 1);
    assert.equal(
      brLineBlocks[0].items[0].continuationLines?.[0].runs.map((r) => r.text).join(""),
      "Chi tiết bước 1",
    );
  }
});

test("upsertMsg preserves existing text_styles on sparse non-recalled WS echo and clears on recall", () => {
  const styles: TextStyleSpanDto[] = [{ start: 0, len: 5, st: "b,c_db342e" }];
  const initial = {
    msg_id: "m-rtf-1",
    thread_id: "t1",
    sender_id: "me",
    sender_name: "Bạn",
    text: "Hello world",
    msg_type: "chat.text",
    ts: 1_700_000_000_000,
    is_outgoing: true,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    text_styles: styles,
  };

  const afterSparseEcho = upsertMsg([initial], {
    ...initial,
    text_styles: null,
  });
  assert.deepEqual(afterSparseEcho[0].text_styles, styles);

  const afterRecall = upsertMsg(afterSparseEcho, {
    ...initial,
    is_recalled: true,
    text: "Tin nhắn đã được thu hồi",
    text_styles: null,
  });
  assert.equal(afterRecall[0].is_recalled, true);
  assert.equal(afterRecall[0].text_styles, null);
});
