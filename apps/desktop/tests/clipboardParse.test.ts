import test from "node:test";
import assert from "node:assert/strict";
import {
  extFromMime,
  extractAttachmentFromClipboard,
  extractCleanSelectionText,
  type ClipboardDataLike,
  type ClipboardFileEntryLike,
  type DomNodeLike,
} from "../src/utils/clipboardParse.ts";

function mockClipboard(opts: {
  items?: Array<{ kind: string; file: ClipboardFileEntryLike | null }>;
  files?: ClipboardFileEntryLike[];
  data?: Record<string, string>;
}): ClipboardDataLike<ClipboardFileEntryLike> {
  return {
    items: (opts.items ?? []).map((it) => ({
      kind: it.kind,
      getAsFile: () => it.file,
    })),
    files: opts.files ?? [],
    getData: (fmt: string) => opts.data?.[fmt] ?? "",
  };
}

test("extFromMime maps common clipboard image MIME types accurately", () => {
  assert.equal(extFromMime("image/png"), "png");
  assert.equal(extFromMime("image/jpeg"), "jpg");
  assert.equal(extFromMime("IMAGE/JPG"), "jpg");
  assert.equal(extFromMime("image/webp"), "webp");
  assert.equal(extFromMime("image/gif"), "gif");
  assert.equal(extFromMime("image/bmp"), "bmp");
  assert.equal(extFromMime("application/octet-stream"), "png");
});

test("extractAttachmentFromClipboard prefers text when Excel/Word also puts snapshot image", () => {
  const excelPaste = mockClipboard({
    items: [
      { kind: "string", file: null },
      { kind: "file", file: { name: "image.png", type: "image/png" } },
    ],
    data: { "text/plain": "Cell A1\tCell B1" },
  });
  assert.equal(extractAttachmentFromClipboard(excelPaste), null);

  const emptyNameSnapshot = mockClipboard({
    items: [{ kind: "file", file: { name: "", type: "image/png" } }],
    data: { "text/plain": "Copied paragraph" },
  });
  assert.equal(extractAttachmentFromClipboard(emptyNameSnapshot), null);
});

test("extractAttachmentFromClipboard attaches pure screenshots, named photos, files fallback, and explorer docs", () => {
  const screenshot = mockClipboard({
    items: [{ kind: "file", file: { name: "image.png", type: "image/png" } }],
    data: { "text/plain": "   " },
  });
  assert.deepEqual(extractAttachmentFromClipboard(screenshot), {
    name: "image.png",
    type: "image/png",
  });

  const filesFallback = mockClipboard({
    items: [],
    files: [{ name: "scan.webp", type: "image/webp" }],
  });
  assert.deepEqual(extractAttachmentFromClipboard(filesFallback), {
    name: "scan.webp",
    type: "image/webp",
  });

  const nonImageDoc = mockClipboard({
    items: [{ kind: "file", file: { name: "report.pdf", type: "application/pdf" } }],
    data: { "text/plain": "report.pdf" },
  });
  assert.deepEqual(extractAttachmentFromClipboard(nonImageDoc), {
    name: "report.pdf",
    type: "application/pdf",
  });

  const uriImage = mockClipboard({
    items: [{ kind: "file", file: { name: "image.png", type: "image/png" } }],
    data: {
      "text/plain": "https://cdn.example/photo.png",
      "text/uri-list": "https://cdn.example/photo.png",
    },
  });
  assert.deepEqual(extractAttachmentFromClipboard(uriImage), {
    name: "image.png",
    type: "image/png",
  });

  assert.equal(extractAttachmentFromClipboard(null), null);
});

function makeTextNode(value: string): DomNodeLike {
  return { nodeType: 3, nodeValue: value, childNodes: [] };
}

function makeEl(
  tagName: string,
  children: DomNodeLike[],
  opts?: { noCopy?: boolean; selectNone?: boolean },
): DomNodeLike {
  const el: DomNodeLike = {
    nodeType: 1,
    tagName,
    childNodes: children,
    matches: (sel: string) => {
      if (opts?.noCopy && sel.includes('[data-no-copy="true"]')) return true;
      if (opts?.selectNone && sel.includes(".select-none")) return true;
      return tagName === "SVG" && sel.includes("svg");
    },
  };
  for (let i = 0; i < children.length; i += 1) {
    children[i].parentElement = el;
    children[i].previousSibling = i > 0 ? children[i - 1] : null;
    children[i].nextSibling = i + 1 < children.length ? children[i + 1] : null;
  }
  return el;
}

test("extractCleanSelectionText strips timestamps, sender headers, reactions, and date dividers across multi-line messages", () => {
  const bubble1 = makeEl("DIV", [
    makeEl("BUTTON", [makeTextNode("Nguyễn Văn A")], { noCopy: true }),
    makeEl("DIV", [makeTextNode("Sáng nay họp lúc mấy giờ?")]),
    makeEl("DIV", [makeEl("SPAN", [makeTextNode("08:30")], { selectNone: true })], { noCopy: true }),
  ]);
  const divider = makeEl("DIV", [makeEl("BUTTON", [makeTextNode("Hôm nay")])], { noCopy: true });
  const bubble2 = makeEl("DIV", [
    makeEl("DIV", [makeTextNode("9h nha anh\nNhớ mang tài liệu")]),
    makeEl(
      "DIV",
      [
        makeEl("BUTTON", [makeTextNode("❤️ 3")]),
        makeEl("SPAN", [makeTextNode("08:31")], { selectNone: true }),
      ],
      { noCopy: true },
    ),
  ]);
  const frag: DomNodeLike = {
    nodeType: 11,
    childNodes: [bubble1, divider, bubble2],
  };

  const text = extractCleanSelectionText({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({
      commonAncestorContainer: frag,
      startContainer: bubble1,
      endContainer: bubble2,
      cloneContents: () => frag,
    }),
  });

  assert.equal(text, "Sáng nay họp lúc mấy giờ?\n9h nha anh\nNhớ mang tài liệu");
});

test("extractCleanSelectionText strips all 7 hover reaction emojis and reply thread buttons when dragged across bubble edges", () => {
  const sevenHoverReactions = makeEl(
    "DIV",
    ["👍", "❤️", "😆", "😮", "😢", "😠", "👏"].map((emoji) =>
      makeEl("BUTTON", [makeEl("SPAN", [makeTextNode(emoji)])]),
    ),
    { noCopy: true, selectNone: true },
  );
  const avatarSlot = makeEl("DIV", [makeEl("BUTTON", [makeTextNode("NV")])], {
    noCopy: true,
    selectNone: true,
  });
  const bubble = makeEl("DIV", [
    makeEl("DIV", [makeTextNode("Gửi báo cáo trước 16h nhé")]),
    makeEl("BUTTON", [makeTextNode("3 trả lời · Xem luồng")], { noCopy: true, selectNone: true }),
  ]);
  const row = makeEl("DIV", [avatarSlot, sevenHoverReactions, bubble]);
  const frag: DomNodeLike = {
    nodeType: 11,
    childNodes: [row],
  };

  const text = extractCleanSelectionText({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({
      commonAncestorContainer: frag,
      startContainer: row,
      endContainer: bubble,
      cloneContents: () => frag,
    }),
  });

  assert.equal(text, "Gửi báo cáo trước 16h nhé");
});
