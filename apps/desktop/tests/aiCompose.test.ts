import assert from "node:assert/strict";
import test from "node:test";
import {
  composeActionLabel, composeTextMessage, editComposedText, resolveComposeRequest, restoreCardDraft,
  type ComposeDraft,
} from "../src/utils/aiCompose.ts";
import { demoCardDesign, demoComposedMessage } from "../src/utils/aiComposeDemo.ts";
import { cardMessageText, coupletDedication, createCardSpec, getCardIssue } from "../src/utils/cardLayout.ts";
import { renderRichTextToHtml } from "../src/utils/wysiwygModel.ts";

const body = "Sáng họp ba giờ chưa chốt việc\nTrưa ăn một phút đã xong cơm";
const original: ComposeDraft = {
  preset: "couplet", recipientName: "Phong", instruction: "Viết từ trên xuống",
  message: { text: body, text_styles: [{ start: body.indexOf("Trưa"), len: 4, st: "b" }] },
};

test("vertical requests choose the couplet preset and open a preview, never an action", () => {
  for (const instruction of ["Viết câu đối từ trên xuống", "CAU DOI DOC", "A vertical couplet", "대련을 세로로 써 주세요"]) {
    assert.deepEqual(resolveComposeRequest("custom", instruction), { preset: "couplet", preview: "card" });
  }
  assert.deepEqual(resolveComposeRequest("couplet", "Viết từ trên xuống".normalize("NFD")), { preset: "couplet", preview: "card" });
  for (const prompt of ["Couplet without a title", "Câu đối dễ đọc", "Câu đối, không viết dọc", "Vertical couplet, text only"]) {
    assert.deepEqual(resolveComposeRequest("custom", prompt), { preset: "couplet", preview: "text" });
  }
  assert.deepEqual(resolveComposeRequest("announcement", "Vertical layout"), { preset: "announcement", preview: "text" });
});

test("dedication is a separate styled line only in the applied message; UTF-16 offsets follow edits", () => {
  const edited = editComposedText(original.message, body.replace("Sáng", "🌸 Sáng"));
  const draft = { ...original, recipientName: "Hà 🌱", message: edited };
  const text = composeTextMessage(draft, coupletDedication(draft.recipientName))!;
  assert.equal(text.text, `Tặng Hà 🌱\n${edited.text}`);
  assert.equal(text.text_styles[0].len, "Tặng Hà 🌱".length);
  assert.equal(text.text_styles[1].start, text.text.indexOf("Trưa"));
  assert.equal(edited.text_styles[0].start, edited.text.indexOf("Trưa"));
  assert.equal(edited.text.split("\n").length, 2);
  assert.equal(composeTextMessage({ ...draft, recipientName: "  " }, "For you"), edited);
  assert.equal(composeTextMessage({ ...draft, preset: "thanks" }, "For you"), edited);
});

test("studio round trip preserves exact text, styles, instruction and edited recipient incl. intentionally empty name", () => {
  for (const preset of ["couplet", "birthday", "announcement", "thanks", "celebration", "custom"]) {
    const spec = createCardSpec(preset, "Phong", body);
    const restored = restoreCardDraft({ ...original, preset }, {
      preset, recipientName: "", instruction: "Keep the new wording", composedText: cardMessageText(spec),
    });
    assert.equal(restored.message, original.message);
    assert.equal(restored.recipientName, "");
    assert.equal(restored.instruction, "Keep the new wording");
  }
  const amended = restoreCardDraft(original, { ...original, recipientName: "Hà", composedText: body.replace("Trưa", "Chiều") });
  assert.equal(amended.message?.text, body.replace("Trưa", "Chiều"));
  assert.equal(amended.recipientName, "Hà");
  assert.equal(original.message?.text, body);
});

test("card validation never silently trims or rearranges unequal, malformed or long versions", () => {
  for (const [text, issue] of [
    ["Sáng nắng\nChiều", "unbalanced"],
    ["Một hai ba bốn năm sáu bảy tám chín mười nữa\nHai", "tooMany"],
    ["A │ B\nC │ D", "plain"],
    ["Chỉ có một dòng", "pair"],
    ["Nội dung\n\nChữ ký", "pair"],
  ]) {
    const spec = createCardSpec("couplet", "Hà", text);
    assert.equal(getCardIssue(spec), issue);
    assert.equal(cardMessageText(spec), text);
  }
});

test("rendered preview never interpolates unsafe names, message content or style tokens", () => {
  const danger = `<img src=x onerror="alert(1)">`;
  const result = composeTextMessage({ ...original, recipientName: danger, message: {
    text: `<script>evil()</script>\nB`, text_styles: [{ start: 0, len: 8, st: 'c_abcdef" onclick="bad' }],
  } }, `Tặng ${danger}`)!;
  const html = renderRichTextToHtml(result.text, result.text_styles);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<img|<script|onclick=/i);
});

test("labels distinguish scheduled edits and draft replacement from explicit send to actual destination", () => {
  assert.equal(composeActionLabel("draft", "B", "vi"), "Thay bản nháp");
  assert.equal(composeActionLabel("schedule", "B", "vi"), "Đưa vào lịch");
  assert.equal(composeActionLabel("send", "Phong", "vi"), "Gửi cho Phong");
  assert.equal(composeActionLabel("send", "Phong", "en"), "Send to Phong");
  assert.match(composeActionLabel("send", "Phong", "ko"), /Phong/);
});

test("demo output is two editable verses without decorations or a third line in each locale", () => {
  for (const lang of ["vi", "en", "ko"]) {
    const request = { preset: "couplet", instruction: "Vertical", recipientName: "Phong", lang };
    const message = demoComposedMessage(request);
    const design = demoCardDesign(request);
    assert.equal(message.text, design.body_lines.join("\n"));
    assert.equal(design.body_lines.length, 2);
    assert.equal(design.animate, false);
    assert.equal(design.footer, "");
    assert.equal(getCardIssue(createCardSpec("couplet", "Phong", message.text, lang)), null);
  }
});
