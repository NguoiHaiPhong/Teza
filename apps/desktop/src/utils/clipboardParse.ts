export interface ClipboardFileEntryLike {
  name: string;
  type: string;
}

export interface ClipboardItemLike<T extends ClipboardFileEntryLike = ClipboardFileEntryLike> {
  kind: string;
  getAsFile: () => T | null;
}

export interface ClipboardDataLike<T extends ClipboardFileEntryLike = ClipboardFileEntryLike> {
  items?: ArrayLike<ClipboardItemLike<T>> | null;
  files?: ArrayLike<T> | null;
  getData: (format: string) => string;
}

export function extFromMime(mime: string): string {
  switch (mime.toLowerCase()) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/bmp":
      return "bmp";
    default:
      return "png";
  }
}

export function extractAttachmentsFromClipboard<T extends ClipboardFileEntryLike>(
  cd: ClipboardDataLike<T> | null | undefined,
): T[] {
  if (!cd) return [];
  const fromItems: T[] = [];
  if (cd.items) {
    for (const item of Array.from(cd.items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) fromItems.push(f);
      }
    }
  }
  const candidates = fromItems.length > 0 ? fromItems : Array.from(cd.files ?? []);
  if (candidates.length === 0) return [];

  const plainText = cd.getData("text/plain");
  const uriList = cd.getData("text/uri-list");
  // Word/Excel/browsers often place both text AND an auto-rendered snapshot image on the clipboard;
  // prefer pasting text unless the clipboard actually holds non-image files or no text.
  if (
    plainText.trim().length > 0 &&
    !uriList &&
    candidates.every(
      (f) =>
        f.type.startsWith("image/") &&
        (!f.name || /^image\.(png|jpe?g|bmp|webp|gif)$/i.test(f.name)),
    )
  ) {
    return [];
  }
  return candidates;
}

export function extractAttachmentFromClipboard<T extends ClipboardFileEntryLike>(
  cd: ClipboardDataLike<T> | null | undefined,
): T | null {
  return extractAttachmentsFromClipboard(cd)[0] ?? null;
}

const NO_COPY_SELECTOR = '[data-no-copy="true"], .select-none, svg, style, script';
const BLOCK_ELEMENT_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TR",
  "UL",
]);

export interface DomNodeLike {
  nodeType: number;
  nodeValue?: string | null;
  tagName?: string;
  parentElement?: DomNodeLike | null;
  previousSibling?: DomNodeLike | null;
  nextSibling?: DomNodeLike | null;
  childNodes: ArrayLike<DomNodeLike>;
  matches?: (selector: string) => boolean;
}

export interface SelectionRangeLike {
  commonAncestorContainer: DomNodeLike;
  startContainer: DomNodeLike;
  endContainer: DomNodeLike;
  cloneContents: () => DomNodeLike;
}

export interface SelectionLike {
  isCollapsed: boolean;
  rangeCount: number;
  getRangeAt: (index: number) => SelectionRangeLike;
}

function isExcludedCopyNode(node: DomNodeLike | null | undefined): boolean {
  if (!node) return false;
  let cur: DomNodeLike | null | undefined =
    node.nodeType === 1 ? node : (node.parentElement ?? null);
  while (cur) {
    if (cur.matches?.(NO_COPY_SELECTOR)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function collectCleanTextFromNode(
  node: DomNodeLike,
  insidePre = false,
): { text: string; hasBlock: boolean } {
  if (node.nodeType === 3) {
    const raw = (node.nodeValue ?? "").replace(/\r\n?/g, "\n");
    return { text: raw, hasBlock: false };
  }
  if (node.nodeType !== 1 && node.nodeType !== 11) {
    return { text: "", hasBlock: false };
  }
  if (node.nodeType === 1) {
    if (node.matches?.(NO_COPY_SELECTOR)) {
      return { text: "", hasBlock: false };
    }
    if ((node.tagName ?? "").toUpperCase() === "BR") {
      return { text: "\n", hasBlock: false };
    }
  }
  const tag = node.nodeType === 1 ? (node.tagName ?? "").toUpperCase() : "";
  const isBlock = BLOCK_ELEMENT_TAGS.has(tag);
  const nextPre = insidePre || tag === "PRE";

  let out = "";
  let prevWasBlock = false;
  const children = node.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const childTag = child.nodeType === 1 ? (child.tagName ?? "").toUpperCase() : "";
    const childIsBlock = BLOCK_ELEMENT_TAGS.has(childTag);
    const res = collectCleanTextFromNode(child, nextPre);
    if (!res.text) continue;
    if (!nextPre && child.nodeType === 3 && !res.text.trim() && (prevWasBlock || isBlock)) {
      const prevEl = child.previousSibling;
      const nextEl = child.nextSibling;
      const adjacentBlock =
        (prevEl?.nodeType === 1 && BLOCK_ELEMENT_TAGS.has((prevEl.tagName ?? "").toUpperCase())) ||
        (nextEl?.nodeType === 1 && BLOCK_ELEMENT_TAGS.has((nextEl.tagName ?? "").toUpperCase()));
      if (adjacentBlock) continue;
    }
    if (out && (childIsBlock || res.hasBlock || prevWasBlock)) {
      if (!out.endsWith("\n") && !res.text.startsWith("\n")) {
        out += "\n";
      }
    }
    out += res.text;
    prevWasBlock = childIsBlock || res.hasBlock;
  }

  return { text: out, hasBlock: isBlock || prevWasBlock };
}

/**
 * Extracts selected text from a DOM Selection while stripping timestamps, sender headers,
 * reaction pills, date dividers, and other `[data-no-copy="true"]` / `.select-none` chrome.
 */
export function extractCleanSelectionText(selection: SelectionLike | null): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (
    isExcludedCopyNode(range.commonAncestorContainer) ||
    (isExcludedCopyNode(range.startContainer) && isExcludedCopyNode(range.endContainer))
  ) {
    return null;
  }
  const frag = range.cloneContents();
  const { text } = collectCleanTextFromNode(frag, false);
  const cleaned = text.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
  return cleaned.length > 0 ? cleaned : null;
}
