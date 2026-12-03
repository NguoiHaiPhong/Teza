import assert from "node:assert/strict";
import test from "node:test";
import { getActiveFormatState } from "../src/utils/richText.ts";
import {
  RichTextUndoStack,
  applyTextEditWithTypingFormat,
  computeMinimalTextDiff,
  getEditorActiveFormatState,
  handleSmartListBackspace,
  handleSmartListEnter,
  renderRichTextToHtml,
  type TypingFormat,
} from "../src/utils/wysiwygModel.ts";

test("computeMinimalTextDiff isolates exact inserted and removed spans", () => {
  assert.deepEqual(computeMinimalTextDiff("hello world", "hello bold world"), {
    editStart: 6,
    removedLen: 0,
    insertedText: "bold ",
  });
  assert.deepEqual(computeMinimalTextDiff("xin chao", "xin chào"), {
    editStart: 6,
    removedLen: 1,
    insertedText: "à",
  });
});

test("applyTextEditWithTypingFormat applies bold while typing and stops when toggled off", () => {
  const boldOn: TypingFormat = {
    bold: true,
    italic: false,
    underline: false,
    strike: false,
    color: "db342e",
    fontSize: null,
  };
  const step1 = applyTextEditWithTypingFormat("", [], "Quan trọng", boldOn);
  const fmt1 = getActiveFormatState(step1.text, step1.styles, 0, step1.text.length);
  assert.equal(fmt1.bold, true);
  assert.equal(fmt1.color, "db342e");

  // Turn bold & color OFF at end of bold text -> next typed word must be plain.
  const boldOff: TypingFormat = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: null,
    fontSize: null,
  };
  const step2 = applyTextEditWithTypingFormat(
    step1.text,
    step1.styles,
    "Quan trọng bình thường",
    boldOff,
  );
  const fmtBoldPart = getActiveFormatState(step2.text, step2.styles, 0, 10);
  const fmtPlainPart = getActiveFormatState(step2.text, step2.styles, 11, step2.text.length);
  assert.equal(fmtBoldPart.bold, true);
  assert.equal(fmtBoldPart.color, "db342e");
  assert.equal(fmtPlainPart.bold, false);
  assert.equal(fmtPlainPart.color, null);
});

test("smart auto-list converts '- ' and '1. ', continues on Enter, and exits on empty Enter/Backspace", () => {
  // Typing `- ` at start of line converts to live bullet list (`lst_1`) even on an empty line
  const bullet = applyTextEditWithTypingFormat("-", [], "- ", null, {
    cursorOffset: 2,
    autoList: true,
  });
  assert.equal(bullet.convertedSyntax, true);
  assert.equal(bullet.text, "");
  assert.equal(bullet.cursorOffset, 0);
  assert.equal(getEditorActiveFormatState(bullet.text, bullet.styles, 0, 0).listType, "lst_1");
  assert.ok(renderRichTextToHtml(bullet.text, bullet.styles).includes("teza-rt-bullet"));

  // Type first item text -> promotes empty-line marker to real wire span, then Enter continues bullet on line 2
  const item1 = applyTextEditWithTypingFormat(bullet.text, bullet.styles, "Mục 1", null);
  assert.equal(getActiveFormatState(item1.text, item1.styles, 0, 5).listType, "lst_1");
  const afterEnter = handleSmartListEnter(item1.text, item1.styles, 5, 5);
  assert.equal(afterEnter.handled, true);
  if (!afterEnter.handled) return;
  assert.equal(afterEnter.text, "Mục 1\n");
  assert.equal(afterEnter.cursor, 6);
  assert.equal(getEditorActiveFormatState(afterEnter.text, afterEnter.styles, 6, 6).listType, "lst_1");

  // Press Enter on empty second bullet -> exits list cleanly
  const exitEnter = handleSmartListEnter(afterEnter.text, afterEnter.styles, 6, 6);
  assert.equal(exitEnter.handled, true);
  if (!exitEnter.handled) return;
  assert.equal(exitEnter.text, "Mục 1\n");
  assert.equal(getEditorActiveFormatState(exitEnter.text, exitEnter.styles, 6, 6).listType, null);

  // Backspace at start of an ordered list line removes list marker without merging lines
  const ordered = applyTextEditWithTypingFormat("1.", [], "1. ", null, {
    cursorOffset: 3,
    autoList: true,
  });
  assert.equal(getEditorActiveFormatState(ordered.text, ordered.styles, 0, 0).listType, "lst_2");
  const bsExit = handleSmartListBackspace(ordered.text, ordered.styles, 0, 0);
  assert.equal(bsExit.handled, true);
  if (!bsExit.handled) return;
  assert.equal(getEditorActiveFormatState(bsExit.text, bsExit.styles, 0, 0).listType, null);
});

test("live markdown auto-converts **bold**, *italic*, __underline__, and ~~strike~~ in place", () => {
  const bold = applyTextEditWithTypingFormat("Xin chào **nhanh*", [], "Xin chào **nhanh**", null, {
    cursorOffset: 18,
    liveMarkdown: true,
  });
  assert.equal(bold.convertedSyntax, true);
  assert.equal(bold.text, "Xin chào nhanh");
  assert.equal(bold.cursorOffset, 14);
  assert.equal(getActiveFormatState(bold.text, bold.styles, 9, 14).bold, true);
  assert.equal(getActiveFormatState(bold.text, bold.styles, 0, 8).bold, false);

  const strike = applyTextEditWithTypingFormat("~~cũ~", [], "~~cũ~~", null, {
    cursorOffset: 6,
    liveMarkdown: true,
  });
  assert.equal(strike.convertedSyntax, true);
  assert.equal(strike.text, "cũ");
  assert.equal(getActiveFormatState(strike.text, strike.styles, 0, 2).strike, true);
});

test("renderRichTextToHtml emits 1:1 line divs with CSS pseudo-bullets and escaped HTML", () => {
  const text = "<b>An toàn</b>\nMục 1\nMục 2";
  const styles = [
    { start: 0, len: 14, st: "b,c_0068ff" },
    { start: 15, len: 5, st: "lst_2" },
    { start: 21, len: 5, st: "lst_2" },
  ];
  const html = renderRichTextToHtml(text, styles);
  assert.ok(html.includes("&lt;b&gt;An toàn&lt;/b&gt;"));
  assert.ok(html.includes("font-weight:700"));
  assert.ok(html.includes('class="teza-rt-line teza-rt-ordered" data-line="1" data-list-num="1."'));
  assert.ok(html.includes('class="teza-rt-line teza-rt-ordered" data-line="2" data-list-num="2."'));
});

test("RichTextUndoStack restores text, styles, and selection across undo/redo", () => {
  const stack = new RichTextUndoStack(20);
  stack.record({ text: "hello", styles: [], selStart: 5, selEnd: 5 }, true, 1000);
  const current = {
    text: "hello",
    styles: [{ start: 0, len: 5, st: "b" }],
    selStart: 0,
    selEnd: 5,
  };
  assert.equal(stack.canUndo(), true);
  const undone = stack.undo(current);
  assert.ok(undone);
  assert.equal(undone.styles.length, 0);
  assert.equal(stack.canRedo(), true);
  const redone = stack.redo(undone);
  assert.ok(redone);
  assert.deepEqual(redone.styles, [{ start: 0, len: 5, st: "b" }]);
});
