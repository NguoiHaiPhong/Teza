export type ExcelPasteMode = "image" | "text" | "xml";
export type ExcelPasteDefaultPref = "ask" | ExcelPasteMode;

export const EXCEL_PASTE_DEFAULT_STORAGE_KEY = "teza.excelPasteDefault";

export interface TableCell {
  text: string;
  colSpan?: number;
  rowSpan?: number;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  bgColor?: string;
  textColor?: string;
  isNumber?: boolean;
  isHeader?: boolean;
}

export interface ParsedTableData {
  sheetName: string;
  rows: TableCell[][];
  rowCount: number;
  colCount: number;
  sourceKind: "spreadsheetml" | "generic-xml" | "html-table" | "tsv";
}

export interface ClipboardTablePayload {
  table: ParsedTableData;
  plainText: string;
  htmlText: string;
  imageFile: File | null;
}

const MAX_XML_INPUT_CHARS = 2 * 1024 * 1024;
const MAX_TABLE_ROWS = 5000;
const MAX_TABLE_COLS = 100;
const MAX_TABLE_CELLS = 50_000;
const MAX_SPAN = 64;

const NAMED_COLORS: Record<string, string> = {
  red: "#FF0000",
  green: "#008000",
  blue: "#0000FF",
  yellow: "#FFFF00",
  orange: "#FFA500",
  purple: "#800080",
  pink: "#FFC0CB",
  cyan: "#00FFFF",
  aqua: "#00FFFF",
  lime: "#00FF00",
  navy: "#000080",
  teal: "#008080",
  maroon: "#800000",
  olive: "#808000",
  silver: "#C0C0C0",
  gray: "#808080",
  grey: "#808080",
  lightgray: "#D3D3D3",
  lightgrey: "#D3D3D3",
  darkgray: "#A9A9A9",
  darkgrey: "#A9A9A9",
  lightblue: "#ADD8E6",
  lightgreen: "#90EE90",
  lightyellow: "#FFFFE0",
  gold: "#FFD700",
  white: "#FFFFFF",
  black: "#000000",
};

export function loadExcelPasteDefault(): ExcelPasteDefaultPref {
  try {
    const raw = localStorage.getItem(EXCEL_PASTE_DEFAULT_STORAGE_KEY);
    if (raw === "image" || raw === "text" || raw === "xml" || raw === "ask") {
      return raw;
    }
  } catch {
    // ignore storage errors in non-browser contexts
  }
  return "ask";
}

export function saveExcelPasteDefault(pref: ExcelPasteDefaultPref): void {
  try {
    if (pref === "ask") {
      localStorage.removeItem(EXCEL_PASTE_DEFAULT_STORAGE_KEY);
    } else {
      localStorage.setItem(EXCEL_PASTE_DEFAULT_STORAGE_KEY, pref);
    }
  } catch {
    // ignore storage errors
  }
}

export function isXmlAttachment(name?: string | null, url?: string | null): boolean {
  const cleanName = (name ?? "").trim();
  if (cleanName && /\.xml$/i.test(cleanName)) {
    return true;
  }
  const cleanUrl = (url ?? "").trim();
  if (!cleanUrl) return false;
  try {
    const u = new URL(cleanUrl);
    if (/\.xml$/i.test(u.pathname)) return true;
    const qpName = u.searchParams.get("filename") || u.searchParams.get("name") || "";
    if (/\.xml$/i.test(qpName)) return true;
  } catch {
    if (/\.xml(\?|#|$)/i.test(cleanUrl)) return true;
  }
  return false;
}

export function sanitizeHexColor(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim().replace(/\s*!important\s*$/i, "").trim();
  if (!cleaned) return undefined;
  // Extract color token if shorthand like `background: #D9E1F2 none repeat`
  const hexMatch = cleaned.match(/#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/);
  if (hexMatch) {
    const h = hexMatch[1].toUpperCase();
    if (h.length === 3) {
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    }
    return `#${h}`;
  }
  const rgbMatch = cleaned.match(
    /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)/i,
  );
  if (rgbMatch) {
    if (rgbMatch[4] !== undefined && Number.parseFloat(rgbMatch[4]) === 0) {
      return undefined;
    }
    const r = Math.min(255, Math.max(0, Number.parseInt(rgbMatch[1], 10)));
    const g = Math.min(255, Math.max(0, Number.parseInt(rgbMatch[2], 10)));
    const b = Math.min(255, Math.max(0, Number.parseInt(rgbMatch[3], 10)));
    const toHex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }
  const firstWord = cleaned.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (firstWord === "transparent" || firstWord === "none" || firstWord === "windowtext") {
    return undefined;
  }
  return NAMED_COLORS[firstWord];
}

function normalizeDisplayBgColor(hex?: string): string | undefined {
  if (!hex || hex === "#FFFFFF" || hex === "#000000") return undefined;
  return hex;
}

function normalizeDisplayTextColor(hex?: string): string | undefined {
  if (!hex || hex === "#000000" || hex === "#FFFFFF") return undefined;
  return hex;
}

/**
 * Compute readable text contrast color (`#111827` or `#F9FAFB`) on top of an explicit `#RRGGBB`
 * background fill so Excel highlights remain legible in both light and dark themes.
 */
export function contrastTextForHexBg(hexBg: string): string {
  const m = /^#([0-9A-F]{2})([0-9A-F]{2})([0-9A-F]{2})$/i.exec(hexBg.trim());
  if (!m) return "#111827";
  const r = Number.parseInt(m[1], 16);
  const g = Number.parseInt(m[2], 16);
  const b = Number.parseInt(m[3], 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.56 ? "#111827" : "#F9FAFB";
}

function decodeXmlEntities(raw: string): string {
  if (!raw || !raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (full, ent: string) => {
    switch (ent) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return " ";
      default:
        if (ent.startsWith("#x") || ent.startsWith("#X")) {
          const cp = Number.parseInt(ent.slice(2), 16);
          if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
            return String.fromCodePoint(cp);
          }
        } else if (ent.startsWith("#")) {
          const cp = Number.parseInt(ent.slice(1), 10);
          if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
            return String.fromCodePoint(cp);
          }
        }
        return full;
    }
  });
}

function escapeXmlText(raw: string): string {
  // Strip illegal XML 1.0 control characters while keeping \t, \n, \r
  const safe = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  return safe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeXmlCellData(raw: string): string {
  return escapeXmlText(raw).replace(/\r\n?/g, "\n").replace(/\n/g, "&#10;");
}

function isPureExcelNumber(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 15) return false;
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) return false;
  const n = Number(s);
  return Number.isFinite(n);
}

function clampSpan(raw?: string | number | null): number | undefined {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n <= 1) return undefined;
  return Math.min(MAX_SPAN, Math.floor(n));
}

function computeTableDimensions(rows: TableCell[][]): { rowCount: number; colCount: number } {
  const rowCount = rows.length;
  let colCount = 0;
  const occupied = new Set<string>();
  for (let r = 0; r < rows.length; r++) {
    let c = 0;
    for (const cell of rows[r]) {
      while (occupied.has(`${r}:${c}`)) {
        c += 1;
      }
      const cs = cell.colSpan && cell.colSpan > 1 ? cell.colSpan : 1;
      const rs = cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : 1;
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (dr === 0 && dc === 0) continue;
          occupied.add(`${r + dr}:${c + dc}`);
        }
      }
      c += cs;
    }
    while (occupied.has(`${r}:${c}`)) {
      c += 1;
    }
    if (c > colCount) colCount = c;
  }
  return { rowCount, colCount };
}

function parseStyleDeclarations(cssText: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of cssText.split(";")) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key && val) {
      out[key] = val;
    }
  }
  return out;
}

function extractCssClassStyles(html: string): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>();
  const styleBlockRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = styleBlockRe.exec(html)) !== null) {
    const css = blockMatch[1].replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
    let ruleMatch: RegExpExecArray | null;
    while ((ruleMatch = ruleRe.exec(css)) !== null) {
      const selectors = ruleMatch[1].split(",");
      const decls = parseStyleDeclarations(ruleMatch[2]);
      if (Object.keys(decls).length === 0) continue;
      for (const rawSel of selectors) {
        const sel = rawSel.trim();
        const clsMatch = /(?:^|\s|\w)\.([A-Za-z0-9_-]+)$/.exec(sel);
        if (clsMatch) {
          const cls = clsMatch[1].toLowerCase();
          map.set(cls, { ...(map.get(cls) ?? {}), ...decls });
        }
      }
    }
  }
  return map;
}

function parseHtmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) {
    const name = m[1].toLowerCase();
    const val = decodeXmlEntities(m[2] ?? m[3] ?? m[4] ?? "");
    attrs[name] = val;
  }
  return attrs;
}

function htmlFragmentToPlainText(fragment: string): string {
  const normalized = fragment
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeXmlEntities(normalized)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Pure parser for clipboard HTML tables (Microsoft Excel, Google Sheets, LibreOffice, web pages).
 * Works identically in WebView2 and Node test runtime without touching `innerHTML`.
 */
export function parseHtmlTableToData(html: string): ParsedTableData | null {
  if (!html || html.length > MAX_XML_INPUT_CHARS) return null;
  const tableMatch = /<table\b[^>]*>([\s\S]*?)<\/table>/i.exec(html);
  if (!tableMatch) return null;
  const tableInner = tableMatch[1];
  const classStyles = extractCssClassStyles(html);

  const rows: TableCell[][] = [];
  let totalCells = 0;

  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tableInner)) !== null) {
    if (rows.length >= MAX_TABLE_ROWS || totalCells >= MAX_TABLE_CELLS) break;
    const trInner = trMatch[1];
    const rowCells: TableCell[] = [];
    const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(trInner)) !== null) {
      if (rowCells.length >= MAX_TABLE_COLS || totalCells >= MAX_TABLE_CELLS) break;
      const tag = cellMatch[1].toLowerCase();
      const attrs = parseHtmlAttributes(cellMatch[2]);
      const inner = cellMatch[3];
      const text = htmlFragmentToPlainText(inner);

      const mergedStyle: Record<string, string> = {};
      if (attrs.class) {
        for (const cls of attrs.class.split(/\s+/)) {
          const st = classStyles.get(cls.toLowerCase());
          if (st) Object.assign(mergedStyle, st);
        }
      }
      if (attrs.style) {
        Object.assign(mergedStyle, parseStyleDeclarations(attrs.style));
      }

      const fw = (mergedStyle["font-weight"] ?? "").toLowerCase();
      const bold =
        tag === "th" ||
        fw === "bold" ||
        (Number.parseInt(fw, 10) >= 600 && Number.isFinite(Number.parseInt(fw, 10))) ||
        /<(?:b|strong)\b/i.test(inner);
      const italic =
        (mergedStyle["font-style"] ?? "").toLowerCase() === "italic" || /<(?:i|em)\b/i.test(inner);

      const rawAlign = (mergedStyle["text-align"] || attrs.align || "").toLowerCase();
      const align: TableCell["align"] =
        rawAlign === "center"
          ? "center"
          : rawAlign === "right"
            ? "right"
            : rawAlign === "left"
              ? "left"
              : undefined;

      const bgColor = normalizeDisplayBgColor(
        sanitizeHexColor(mergedStyle["background-color"] || mergedStyle.background || attrs.bgcolor),
      );
      const textColor = normalizeDisplayTextColor(sanitizeHexColor(mergedStyle.color));

      const cell: TableCell = {
        text,
        colSpan: clampSpan(attrs.colspan),
        rowSpan: clampSpan(attrs.rowspan),
        bold: bold || undefined,
        italic: italic || undefined,
        align,
        bgColor,
        textColor,
        isNumber: isPureExcelNumber(text) || undefined,
        isHeader: tag === "th" || undefined,
      };
      rowCells.push(cell);
      totalCells += 1;
    }
    rows.push(rowCells);
  }

  if (rows.length === 0 || totalCells < 2) return null;
  const { rowCount, colCount } = computeTableDimensions(rows);
  if (rowCount === 0 || colCount === 0) return null;
  if (rowCount === 1 && colCount === 1) return null;

  return {
    sheetName: "Sheet1",
    rows,
    rowCount,
    colCount,
    sourceKind: "html-table",
  };
}

/**
 * Parse TSV (`\t`-delimited rows, supporting Excel double-quoted cells with embedded newlines)
 * into `ParsedTableData`. Requires at least 2 cells with genuine tab separation.
 */
export function parseTsvToTableData(plain: string): ParsedTableData | null {
  if (!plain || !plain.includes("\t") || plain.length > MAX_XML_INPUT_CHARS) return null;
  const normalized = plain.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!normalized.includes("\t")) return null;

  const rows: TableCell[][] = [];
  let currentRow: TableCell[] = [];
  let field = "";
  let inQuotes = false;
  let totalCells = 0;

  const pushCell = () => {
    if (currentRow.length < MAX_TABLE_COLS && totalCells < MAX_TABLE_CELLS) {
      const trimmed = field.trim();
      currentRow.push({
        text: trimmed,
        isNumber: isPureExcelNumber(trimmed) || undefined,
      });
      totalCells += 1;
    }
    field = "";
  };

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === "\t") {
      pushCell();
    } else if (ch === "\n") {
      pushCell();
      if (currentRow.length > 0 && rows.length < MAX_TABLE_ROWS) {
        rows.push(currentRow);
      }
      currentRow = [];
    } else {
      field += ch;
    }
  }
  pushCell();
  if (currentRow.length > 0 && rows.length < MAX_TABLE_ROWS) {
    rows.push(currentRow);
  }

  const { rowCount, colCount } = computeTableDimensions(rows);
  if (rowCount === 0 || colCount < 2 || totalCells < 2) return null;

  return {
    sheetName: "Sheet1",
    rows,
    rowCount,
    colCount,
    sourceKind: "tsv",
  };
}

/**
 * Inspect a Clipboard `DataTransfer` to determine whether the user is pasting an Excel /
 * spreadsheet / HTML table selection. Returns `null` for plain text or standalone screenshots.
 */
export function inspectClipboardForExcelTable(
  dt: Pick<DataTransfer, "getData" | "items" | "files"> | null | undefined,
): ClipboardTablePayload | null {
  if (!dt) return null;
  const htmlText = dt.getData("text/html") || "";
  const plainText = (dt.getData("text/plain") || "").replace(/\r\n?/g, "\n");

  let imageFile: File | null = null;
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f && f.size > 0) {
          imageFile = f;
          break;
        }
      }
    }
  }
  if (!imageFile && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      if (f && f.type.startsWith("image/") && f.size > 0) {
        imageFile = f;
        break;
      }
    }
  }

  const fromHtml = htmlText ? parseHtmlTableToData(htmlText) : null;
  const fromTsv = !fromHtml && plainText ? parseTsvToTableData(plainText) : null;
  const table = fromHtml ?? fromTsv;

  if (!table) {
    return null;
  }

  const effectivePlain = plainText.trim() ? plainText : tableDataToTsv(table);
  return {
    table,
    plainText: effectivePlain,
    htmlText,
    imageFile,
  };
}

/**
 * Serialize `ParsedTableData` into a standards-compliant Microsoft Excel 2003 SpreadsheetML
 * `.xml` document (`urn:schemas-microsoft-com:office:spreadsheet`).
 * Opens cleanly in Microsoft Excel on Windows while remaining compact, safe UTF-8 XML for Teza.
 */
export function serializeTableToExcelXml(table: ParsedTableData): string {
  const safeSheetName =
    (table.sheetName || "Sheet1")
      .replace(/[\\/?*[\]:]/g, " ")
      .trim()
      .slice(0, 31) || "Sheet1";

  interface StyleSig {
    bold: boolean;
    italic: boolean;
    align: "Left" | "Center" | "Right";
    bgColor?: string;
    textColor?: string;
  }

  const styleIdByKey = new Map<string, string>();
  const styles: Array<{ id: string; sig: StyleSig }> = [];

  const getStyleId = (cell: TableCell): string => {
    const sig: StyleSig = {
      bold: Boolean(cell.bold || cell.isHeader),
      italic: Boolean(cell.italic),
      align:
        cell.align === "center"
          ? "Center"
          : cell.align === "right" || (!cell.align && cell.isNumber)
            ? "Right"
            : "Left",
      bgColor: cell.bgColor,
      textColor: cell.textColor,
    };
    const key = `${sig.bold ? 1 : 0}|${sig.italic ? 1 : 0}|${sig.align}|${sig.bgColor ?? ""}|${sig.textColor ?? ""}`;
    let id = styleIdByKey.get(key);
    if (!id) {
      id = `s${styles.length + 1}`;
      styleIdByKey.set(key, id);
      styles.push({ id, sig });
    }
    return id;
  };

  const occupied = new Set<string>();
  const rowXmlParts: string[] = [];

  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r];
    let c = 0;
    let prevWrittenCol = -1;
    const cellXmlParts: string[] = [];

    for (const cell of row) {
      while (occupied.has(`${r}:${c}`)) {
        c += 1;
      }
      const cs = cell.colSpan && cell.colSpan > 1 ? Math.min(MAX_SPAN, cell.colSpan) : 1;
      const rs = cell.rowSpan && cell.rowSpan > 1 ? Math.min(MAX_SPAN, cell.rowSpan) : 1;
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (dr === 0 && dc === 0) continue;
          occupied.add(`${r + dr}:${c + dc}`);
        }
      }

      const styleId = getStyleId(cell);
      const attrs: string[] = [`ss:StyleID="${styleId}"`];
      // Excel SpreadsheetML requires 1-based ss:Index whenever a cell skips over an occupied merged cell
      if (c > prevWrittenCol + 1) {
        attrs.push(`ss:Index="${c + 1}"`);
      }
      if (cs > 1) {
        attrs.push(`ss:MergeAcross="${cs - 1}"`);
      }
      if (rs > 1) {
        attrs.push(`ss:MergeDown="${rs - 1}"`);
      }

      const isNum = Boolean(cell.isNumber && isPureExcelNumber(cell.text));
      const dataType = isNum ? "Number" : "String";
      const dataText = isNum ? cell.text.trim() : escapeXmlCellData(cell.text);
      cellXmlParts.push(`    <Cell ${attrs.join(" ")}><Data ss:Type="${dataType}">${dataText}</Data></Cell>`);

      prevWrittenCol = c + cs - 1;
      c += cs;
    }

    rowXmlParts.push(
      cellXmlParts.length > 0
        ? `   <Row>\n${cellXmlParts.join("\n")}\n   </Row>`
        : `   <Row/>`,
    );
  }

  const stylesXml = styles
    .map(({ id, sig }) => {
      const lines: string[] = [`  <Style ss:ID="${id}">`];
      lines.push(`   <Alignment ss:Horizontal="${sig.align}" ss:Vertical="Center" ss:WrapText="1"/>`);
      lines.push(
        `   <Borders>` +
          `<Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>` +
          `<Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>` +
          `<Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>` +
          `<Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>` +
          `</Borders>`,
      );
      const fontAttrs: string[] = [`ss:FontName="Calibri"`, `ss:Size="11"`];
      if (sig.bold) fontAttrs.push(`ss:Bold="1"`);
      if (sig.italic) fontAttrs.push(`ss:Italic="1"`);
      if (sig.textColor) fontAttrs.push(`ss:Color="${escapeXmlText(sig.textColor)}"`);
      lines.push(`   <Font ${fontAttrs.join(" ")}/>`);
      if (sig.bgColor) {
        lines.push(`   <Interior ss:Color="${escapeXmlText(sig.bgColor)}" ss:Pattern="Solid"/>`);
      }
      lines.push(`  </Style>`);
      return lines.join("\n");
    })
    .join("\n");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<?mso-application progid="Excel.Sheet"?>`,
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"`,
    ` xmlns:o="urn:schemas-microsoft-com:office:office"`,
    ` xmlns:x="urn:schemas-microsoft-com:office:excel"`,
    ` xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">`,
    ` <Styles>`,
    stylesXml,
    ` </Styles>`,
    ` <Worksheet ss:Name="${escapeXmlText(safeSheetName)}">`,
    `  <Table ss:ExpandedColumnCount="${table.colCount}" ss:ExpandedRowCount="${table.rowCount}">`,
    rowXmlParts.join("\n"),
    `  </Table>`,
    ` </Worksheet>`,
    `</Workbook>`,
    ``,
  ].join("\n");
}

export function buildExcelXmlFile(table: ParsedTableData, suggestedBaseName?: string): File {
  const xml = serializeTableToExcelXml(table);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const cleanBase = (suggestedBaseName || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .replace(/\.xml$/i, "")
    .trim();
  const fileName = `${cleanBase || `Bang_Excel_${stamp}`}.xml`;
  return new File([xml], fileName, { type: "application/xml;charset=utf-8" });
}

// ============================================================================
// Safe, zero-dependency XML tree parser (works identically in Browser & Node)
// ============================================================================

interface SimpleXmlNode {
  tag: string; // local name, lowercased
  attrs: Record<string, string>; // both full and local attribute names lowercased
  children: SimpleXmlNode[];
  text: string;
}

function stripNamespace(name: string): string {
  const idx = name.indexOf(":");
  return (idx >= 0 ? name.slice(idx + 1) : name).toLowerCase();
}

function parseXmlAttributesSafe(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const full = m[1].toLowerCase();
    const local = stripNamespace(full);
    const val = decodeXmlEntities(m[2] ?? m[3] ?? "");
    out[full] = val;
    if (!(local in out)) {
      out[local] = val;
    }
  }
  return out;
}

function parseSimpleXmlTree(xmlRaw: string): SimpleXmlNode | null {
  if (!xmlRaw || xmlRaw.length > MAX_XML_INPUT_CHARS) return null;
  // Strip UTF-8 BOM, comments, PIs, and DOCTYPE declarations (no entity expansion -> zero XXE)
  const cleaned = xmlRaw
    .replace(/^\uFEFF/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\]\s*)?>/gi, "");

  const root: SimpleXmlNode = { tag: "__root__", attrs: {}, children: [], text: "" };
  const stack: SimpleXmlNode[] = [root];
  let nodeCount = 0;
  const MAX_NODES = 120_000;

  let pos = 0;
  const len = cleaned.length;
  while (pos < len) {
    const lt = cleaned.indexOf("<", pos);
    if (lt < 0) {
      const tail = cleaned.slice(pos);
      if (tail && stack.length > 1) {
        stack[stack.length - 1].text += decodeXmlEntities(tail);
      }
      break;
    }
    if (lt > pos && stack.length > 1) {
      stack[stack.length - 1].text += decodeXmlEntities(cleaned.slice(pos, lt));
    }
    // CDATA section
    if (cleaned.startsWith("<![CDATA[", lt)) {
      const endCdata = cleaned.indexOf("]]>", lt + 9);
      if (endCdata < 0) break;
      if (stack.length > 1) {
        stack[stack.length - 1].text += cleaned.slice(lt + 9, endCdata);
      }
      pos = endCdata + 3;
      continue;
    }
    const gt = cleaned.indexOf(">", lt + 1);
    if (gt < 0) break;
    const tagBody = cleaned.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (!tagBody || tagBody.startsWith("!")) {
      continue;
    }
    if (tagBody.startsWith("/")) {
      const closeTag = stripNamespace(tagBody.slice(1).trim());
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = tagBody.endsWith("/");
    const innerBody = selfClosing ? tagBody.slice(0, -1).trim() : tagBody;
    const spaceIdx = innerBody.search(/\s/);
    const rawName = spaceIdx >= 0 ? innerBody.slice(0, spaceIdx) : innerBody;
    const rawAttrs = spaceIdx >= 0 ? innerBody.slice(spaceIdx + 1) : "";
    const tag = stripNamespace(rawName);
    if (!tag) continue;

    nodeCount += 1;
    if (nodeCount > MAX_NODES) break;

    const node: SimpleXmlNode = {
      tag,
      attrs: rawAttrs ? parseXmlAttributesSafe(rawAttrs) : {},
      children: [],
      text: "",
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children[0] ?? null;
}

function collectNodeText(node: SimpleXmlNode): string {
  if (node.children.length === 0) return node.text;
  let out = node.text;
  for (const child of node.children) {
    if (child.tag === "br") {
      out += "\n";
    } else {
      out += collectNodeText(child);
    }
  }
  return out;
}

function findFirstDescendant(node: SimpleXmlNode, tag: string): SimpleXmlNode | null {
  if (node.tag === tag) return node;
  for (const child of node.children) {
    const found = findFirstDescendant(child, tag);
    if (found) return found;
  }
  return null;
}

function parseSpreadsheetMlNode(root: SimpleXmlNode): ParsedTableData | null {
  const styleMap = new Map<
    string,
    {
      bold?: boolean;
      italic?: boolean;
      align?: TableCell["align"];
      bgColor?: string;
      textColor?: string;
    }
  >();

  const stylesNode = findFirstDescendant(root, "styles");
  if (stylesNode) {
    for (const st of stylesNode.children) {
      if (st.tag !== "style") continue;
      const id = (st.attrs.id ?? "").trim();
      if (!id) continue;
      const entry: {
        bold?: boolean;
        italic?: boolean;
        align?: TableCell["align"];
        bgColor?: string;
        textColor?: string;
      } = {};
      for (const child of st.children) {
        if (child.tag === "font") {
          if (child.attrs.bold === "1" || child.attrs.bold?.toLowerCase() === "true") {
            entry.bold = true;
          }
          if (child.attrs.italic === "1" || child.attrs.italic?.toLowerCase() === "true") {
            entry.italic = true;
          }
          entry.textColor = normalizeDisplayTextColor(sanitizeHexColor(child.attrs.color));
        } else if (child.tag === "interior") {
          entry.bgColor = normalizeDisplayBgColor(sanitizeHexColor(child.attrs.color));
        } else if (child.tag === "alignment") {
          const h = (child.attrs.horizontal ?? "").toLowerCase();
          if (h === "center") entry.align = "center";
          else if (h === "right") entry.align = "right";
          else if (h === "left") entry.align = "left";
        }
      }
      styleMap.set(id, entry);
    }
  }

  const worksheet = findFirstDescendant(root, "worksheet");
  const tableNode = worksheet ? findFirstDescendant(worksheet, "table") : findFirstDescendant(root, "table");
  if (!tableNode) return null;

  const sheetName = (worksheet?.attrs.name || "Sheet1").trim() || "Sheet1";
  const rows: TableCell[][] = [];
  const occupied = new Set<string>();
  let totalCells = 0;

  for (const rowNode of tableNode.children) {
    if (rowNode.tag !== "row") continue;
    if (rows.length >= MAX_TABLE_ROWS || totalCells >= MAX_TABLE_CELLS) break;

    const explicitRowIdx = Number.parseInt(rowNode.attrs.index ?? "", 10);
    if (Number.isFinite(explicitRowIdx) && explicitRowIdx >= 1) {
      const targetRow = explicitRowIdx - 1;
      if (targetRow >= MAX_TABLE_ROWS) break;
      while (rows.length < targetRow) {
        rows.push([]);
      }
    }
    if (rows.length >= MAX_TABLE_ROWS || totalCells >= MAX_TABLE_CELLS) break;

    const rIdx = rows.length;
    const rowCells: TableCell[] = [];
    let currentCol = 0;

    for (const cellNode of rowNode.children) {
      if (cellNode.tag !== "cell") continue;
      if (rowCells.length >= MAX_TABLE_COLS || totalCells >= MAX_TABLE_CELLS) break;

      const explicitIdx = Number.parseInt(cellNode.attrs.index ?? "", 10);
      if (Number.isFinite(explicitIdx) && explicitIdx >= 1) {
        const targetCol = Math.min(MAX_TABLE_COLS - 1, explicitIdx - 1);
        while (currentCol < targetCol) {
          if (!occupied.has(`${rIdx}:${currentCol}`)) {
            rowCells.push({ text: "" });
            totalCells += 1;
          }
          currentCol += 1;
        }
      }
      while (occupied.has(`${rIdx}:${currentCol}`)) {
        currentCol += 1;
      }

      const mergeAcross = Number.parseInt(cellNode.attrs.mergeacross ?? "", 10);
      const mergeDown = Number.parseInt(cellNode.attrs.mergedown ?? "", 10);
      const colSpan =
        Number.isFinite(mergeAcross) && mergeAcross > 0
          ? Math.min(MAX_SPAN, mergeAcross + 1)
          : undefined;
      const rowSpan =
        Number.isFinite(mergeDown) && mergeDown > 0
          ? Math.min(MAX_SPAN, mergeDown + 1)
          : undefined;

      const cs = colSpan ?? 1;
      const rs = rowSpan ?? 1;
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (dr === 0 && dc === 0) continue;
          occupied.add(`${rIdx + dr}:${currentCol + dc}`);
        }
      }

      const dataNode = cellNode.children.find((ch) => ch.tag === "data");
      const rawText = dataNode ? collectNodeText(dataNode) : collectNodeText(cellNode);
      const dataType = (dataNode?.attrs.type ?? "").toLowerCase();
      const style = cellNode.attrs.styleid ? styleMap.get(cellNode.attrs.styleid) : undefined;

      rowCells.push({
        text: rawText.replace(/\r\n?/g, "\n"),
        colSpan,
        rowSpan,
        bold: style?.bold,
        italic: style?.italic,
        align: style?.align,
        bgColor: style?.bgColor,
        textColor: style?.textColor,
        isNumber: dataType === "number" || undefined,
      });
      totalCells += 1;
      currentCol += cs;
    }

    rows.push(rowCells);
  }

  if (rows.length === 0 || totalCells === 0) return null;
  const { rowCount, colCount } = computeTableDimensions(rows);
  if (rowCount === 0 || colCount === 0) return null;

  return {
    sheetName,
    rows,
    rowCount,
    colCount,
    sourceKind: "spreadsheetml",
  };
}

/**
 * Safely parse an `.xml` document into `ParsedTableData`:
 * 1. Microsoft Excel SpreadsheetML 2003 (`<Workbook><Worksheet><Table><Row><Cell><Data>`)
 * 2. XHTML/HTML `<table><tr><td>` XML
 * 3. Generic `<rows><row><cell>` or repeated uniform record XML (`<items><item><a/><b/></item></items>`)
 */
export function parseXmlToTableData(xmlText: string): ParsedTableData | null {
  if (!xmlText || xmlText.length > MAX_XML_INPUT_CHARS) return null;
  const root = parseSimpleXmlTree(xmlText);
  if (!root) return null;

  // 1. Excel SpreadsheetML 2003
  if (root.tag === "workbook" || findFirstDescendant(root, "worksheet")) {
    const ml = parseSpreadsheetMlNode(root);
    if (ml) return ml;
  }

  // 2. HTML/XHTML <table> XML
  const tableNode = root.tag === "table" ? root : findFirstDescendant(root, "table");
  if (tableNode) {
    const trNodes: SimpleXmlNode[] = [];
    const collectTrs = (n: SimpleXmlNode) => {
      for (const ch of n.children) {
        if (ch.tag === "tr") trNodes.push(ch);
        else if (ch.tag === "thead" || ch.tag === "tbody" || ch.tag === "tfoot") collectTrs(ch);
      }
    };
    collectTrs(tableNode);
    if (trNodes.length > 0) {
      const rows: TableCell[][] = [];
      let totalCells = 0;
      for (const tr of trNodes) {
        if (rows.length >= MAX_TABLE_ROWS || totalCells >= MAX_TABLE_CELLS) break;
        const cells: TableCell[] = [];
        for (const ch of tr.children) {
          if (ch.tag !== "td" && ch.tag !== "th") continue;
          if (cells.length >= MAX_TABLE_COLS || totalCells >= MAX_TABLE_CELLS) break;
          const txt = collectNodeText(ch).trim();
          cells.push({
            text: txt,
            colSpan: clampSpan(ch.attrs.colspan),
            rowSpan: clampSpan(ch.attrs.rowspan),
            bold: ch.tag === "th" || undefined,
            isHeader: ch.tag === "th" || undefined,
            isNumber: isPureExcelNumber(txt) || undefined,
          });
          totalCells += 1;
        }
        rows.push(cells);
      }
      if (rows.length > 0 && totalCells > 0) {
        const { rowCount, colCount } = computeTableDimensions(rows);
        if (rowCount > 0 && colCount > 0) {
          return { sheetName: "XML", rows, rowCount, colCount, sourceKind: "generic-xml" };
        }
      }
    }
  }

  // 3. Generic <row><cell> XML or repeated record elements (<root><record><col1>..</col1></record>...</root>)
  const childGroups = new Map<string, SimpleXmlNode[]>();
  for (const ch of root.children) {
    const arr = childGroups.get(ch.tag) ?? [];
    arr.push(ch);
    childGroups.set(ch.tag, arr);
  }
  let bestGroup: SimpleXmlNode[] = [];
  for (const arr of childGroups.values()) {
    if (arr.length > bestGroup.length && arr[0].children.length > 0) {
      bestGroup = arr;
    }
  }
  if (bestGroup.length >= 1) {
    const first = bestGroup[0];
    const allGenericCells = first.children.every((c) => c.tag === "cell" || c.tag === "col" || c.tag === "td");
    if (allGenericCells) {
      const rows: TableCell[][] = [];
      let totalCells = 0;
      for (const rNode of bestGroup) {
        if (rows.length >= MAX_TABLE_ROWS || totalCells >= MAX_TABLE_CELLS) break;
        const rowCells: TableCell[] = [];
        for (const cNode of rNode.children) {
          if (rowCells.length >= MAX_TABLE_COLS || totalCells >= MAX_TABLE_CELLS) break;
          const txt = collectNodeText(cNode).trim();
          rowCells.push({ text: txt, isNumber: isPureExcelNumber(txt) || undefined });
          totalCells += 1;
        }
        if (rowCells.length > 0) rows.push(rowCells);
      }
      if (rows.length > 0) {
        const { rowCount, colCount } = computeTableDimensions(rows);
        return { sheetName: root.tag, rows, rowCount, colCount, sourceKind: "generic-xml" };
      }
    } else if (bestGroup.length >= 2) {
      // Uniform record list: infer columns from child tag names across records
      const colOrder: string[] = [];
      const colSet = new Set<string>();
      for (const rec of bestGroup.slice(0, 50)) {
        for (const field of rec.children) {
          if (field.children.length === 0 && !colSet.has(field.tag) && colOrder.length < MAX_TABLE_COLS) {
            colSet.add(field.tag);
            colOrder.push(field.tag);
          }
        }
      }
      if (colOrder.length >= 2) {
        const headerRow: TableCell[] = colOrder.map((col) => ({
          text: col,
          bold: true,
          isHeader: true,
        }));
        const rows: TableCell[][] = [headerRow];
        for (const rec of bestGroup) {
          if (rows.length >= MAX_TABLE_ROWS) break;
          const byTag = new Map<string, string>();
          for (const field of rec.children) {
            if (!byTag.has(field.tag)) {
              byTag.set(field.tag, collectNodeText(field).trim());
            }
          }
          rows.push(
            colOrder.map((col) => {
              const txt = byTag.get(col) ?? "";
              return { text: txt, isNumber: isPureExcelNumber(txt) || undefined };
            }),
          );
        }
        const { rowCount, colCount } = computeTableDimensions(rows);
        return { sheetName: root.tag, rows, rowCount, colCount, sourceKind: "generic-xml" };
      }
    }
  }

  return null;
}

export function tableDataToTsv(table: ParsedTableData): string {
  const occupied = new Set<string>();
  const lines: string[] = [];
  for (let r = 0; r < table.rows.length; r++) {
    const outCols: string[] = [];
    let c = 0;
    for (const cell of table.rows[r]) {
      while (occupied.has(`${r}:${c}`)) {
        outCols.push("");
        c += 1;
      }
      const cs = cell.colSpan && cell.colSpan > 1 ? cell.colSpan : 1;
      const rs = cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : 1;
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (dr === 0 && dc === 0) continue;
          occupied.add(`${r + dr}:${c + dc}`);
        }
      }
      const raw = cell.text;
      const escaped =
        raw.includes("\t") || raw.includes("\n") || raw.includes('"')
          ? `"${raw.replace(/"/g, '""')}"`
          : raw;
      outCols.push(escaped);
      for (let dc = 1; dc < cs; dc++) {
        outCols.push("");
      }
      c += cs;
    }
    while (occupied.has(`${r}:${c}`)) {
      outCols.push("");
      c += 1;
    }
    lines.push(outCols.join("\t"));
  }
  return lines.join("\n");
}

export function tableDataToClipboardHtml(table: ParsedTableData): string {
  const rowsHtml = table.rows
    .map((row) => {
      const cellsHtml = row
        .map((cell) => {
          const tag = cell.isHeader ? "th" : "td";
          const attrs: string[] = [];
          if (cell.colSpan && cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`);
          if (cell.rowSpan && cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`);
          const css: string[] = ["border:1px solid #d1d5db", "padding:4px 8px"];
          if (cell.bold || cell.isHeader) css.push("font-weight:700");
          if (cell.italic) css.push("font-style:italic");
          if (cell.align) css.push(`text-align:${cell.align}`);
          if (cell.bgColor) css.push(`background-color:${cell.bgColor}`);
          if (cell.textColor) css.push(`color:${cell.textColor}`);
          attrs.push(`style="${css.join(";")}"`);
          const htmlText = escapeXmlText(cell.text).replace(/\n/g, "<br/>");
          return `<${tag} ${attrs.join(" ")}>${htmlText}</${tag}>`;
        })
        .join("");
      return `<tr>${cellsHtml}</tr>`;
    })
    .join("");
  return `<table style="border-collapse:collapse;font-family:Calibri,Segoe UI,sans-serif;font-size:11pt;">${rowsHtml}</table>`;
}

export async function copyTableForExcel(table: ParsedTableData): Promise<void> {
  const tsv = tableDataToTsv(table);
  const html = tableDataToClipboardHtml(table);
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard.write === "function") {
      try {
        const item = new ClipboardItem({
          "text/plain": new Blob([tsv], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        });
        await navigator.clipboard.write([item]);
        return;
      } catch {
        // Fallback to plain TSV if rich clipboard write is restricted
      }
    }
    if (typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(tsv);
        return;
      } catch {
        // Fallback to reliable Tauri/DOM clipboard helper below
      }
    }
  }
  const { copyTextReliable } = await import("./clipboard");
  await copyTextReliable(tsv);
}

/**
 * Fallback PNG renderer for spreadsheet tables pasted without a native `image/png`
 * (e.g. Google Sheets, LibreOffice Calc, or HTML tables copied from a browser).
 */
export async function renderTableToPngFile(table: ParsedTableData): Promise<File | null> {
  if (typeof document === "undefined") return null;
  const maxRenderRows = Math.min(table.rows.length, 120);
  const colCount = Math.min(table.colCount, 40);
  if (maxRenderRows === 0 || colCount === 0) return null;

  const probeCanvas = document.createElement("canvas");
  const probeCtx = probeCanvas.getContext("2d");
  if (!probeCtx) return null;

  const fontSize = 13;
  const padX = 10;
  const padY = 7;
  const lineH = 18;
  const minColW = 54;
  const maxColW = 280;

  // Build logical grid placement for measuring & drawing merged cells
  interface PlacedCell {
    cell: TableCell;
    r: number;
    c: number;
    rs: number;
    cs: number;
    lines: string[];
  }
  const placed: PlacedCell[] = [];
  const occupied = new Set<string>();
  const colWidths = new Array<number>(colCount).fill(minColW);
  const rowHeights = new Array<number>(maxRenderRows).fill(lineH + padY * 2);

  for (let r = 0; r < maxRenderRows; r++) {
    let c = 0;
    for (const cell of table.rows[r]) {
      while (occupied.has(`${r}:${c}`)) c += 1;
      if (c >= colCount) break;
      const cs = Math.min(colCount - c, cell.colSpan && cell.colSpan > 1 ? cell.colSpan : 1);
      const rs = Math.min(maxRenderRows - r, cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : 1);
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (dr === 0 && dc === 0) continue;
          occupied.add(`${r + dr}:${c + dc}`);
        }
      }
      probeCtx.font = `${cell.italic ? "italic " : ""}${cell.bold || cell.isHeader ? "700 " : "400 "}${fontSize}px "Segoe UI", Calibri, sans-serif`;
      const lines = (cell.text || "").split("\n");
      let widest = 0;
      for (const line of lines) {
        const w = probeCtx.measureText(line).width;
        if (w > widest) widest = w;
      }
      if (cs === 1) {
        colWidths[c] = Math.min(maxColW, Math.max(colWidths[c], Math.ceil(widest + padX * 2 + 4)));
      }
      if (rs === 1) {
        rowHeights[r] = Math.max(rowHeights[r], lines.length * lineH + padY * 2);
      }
      placed.push({ cell, r, c, rs, cs, lines });
      c += cs;
    }
  }

  const colOffsets = [0];
  for (let c = 0; c < colCount; c++) {
    colOffsets.push(colOffsets[c] + colWidths[c]);
  }
  const rowOffsets = [0];
  for (let r = 0; r < maxRenderRows; r++) {
    rowOffsets.push(rowOffsets[r] + rowHeights[r]);
  }

  const totalW = Math.min(2400, colOffsets[colCount] + 2);
  const totalH = Math.min(3200, rowOffsets[maxRenderRows] + 2);
  const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 2 : 2);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(totalW * dpr);
  canvas.height = Math.round(totalH * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  // Crisp white spreadsheet background
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, totalW, totalH);

  for (const item of placed) {
    const x = colOffsets[item.c] + 1;
    const y = rowOffsets[item.r] + 1;
    const w = colOffsets[item.c + item.cs] - colOffsets[item.c];
    const h = rowOffsets[item.r + item.rs] - rowOffsets[item.r];
    if (x >= totalW || y >= totalH) continue;

    ctx.fillStyle = item.cell.bgColor || (item.cell.isHeader ? "#F3F4F6" : "#FFFFFF");
    ctx.fillRect(x, y, w, h);

    ctx.strokeStyle = "#D1D5DB";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 2, y + 2, Math.max(0, w - 4), Math.max(0, h - 4));
    ctx.clip();

    ctx.font = `${item.cell.italic ? "italic " : ""}${item.cell.bold || item.cell.isHeader ? "700 " : "400 "}${fontSize}px "Segoe UI", Calibri, sans-serif`;
    ctx.fillStyle =
      item.cell.textColor ||
      (item.cell.bgColor ? contrastTextForHexBg(item.cell.bgColor) : "#111827");
    ctx.textBaseline = "middle";

    const align =
      item.cell.align || (item.cell.isNumber ? "right" : item.cell.isHeader ? "center" : "left");
    ctx.textAlign = align;
    const textX = align === "center" ? x + w / 2 : align === "right" ? x + w - padX : x + padX;
    const blockH = item.lines.length * lineH;
    const startY = y + (h - blockH) / 2 + lineH / 2;

    for (let li = 0; li < item.lines.length; li++) {
      ctx.fillText(item.lines[li], textX, startY + li * lineH);
    }
    ctx.restore();
  }

  return new Promise<File | null>((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      resolve(new File([blob], "excel-table.png", { type: "image/png" }));
    }, "image/png");
  });
}

/**
 * Read tabular data directly from the system clipboard via the Async Clipboard API
 * (used when the user clicks Image / Text / XML inside the Composer utility dropdown menu).
 */
export async function readClipboardForExcelTable(): Promise<ClipboardTablePayload | null> {
  if (typeof navigator === "undefined" || !navigator.clipboard) return null;
  let htmlText = "";
  let plainText = "";
  let imageFile: File | null = null;

  if (typeof navigator.clipboard.read === "function") {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (!htmlText && item.types.includes("text/html")) {
          const blob = await item.getType("text/html");
          htmlText = await blob.text();
        }
        if (!plainText && item.types.includes("text/plain")) {
          const blob = await item.getType("text/plain");
          plainText = (await blob.text()).replace(/\r\n?/g, "\n");
        }
        if (!imageFile) {
          const imgType = item.types.find((tp) => tp.startsWith("image/"));
          if (imgType) {
            const blob = await item.getType(imgType);
            if (blob.size > 0) {
              const ext = imgType.split("/")[1]?.split(";")[0] || "png";
              imageFile = new File([blob], `excel-table.${ext}`, { type: imgType });
            }
          }
        }
      }
    } catch {
      // Fall back to readText below
    }
  }

  if (!plainText && !htmlText && typeof navigator.clipboard.readText === "function") {
    try {
      plainText = (await navigator.clipboard.readText()).replace(/\r\n?/g, "\n");
    } catch {
      // ignore
    }
  }

  const table = (htmlText ? parseHtmlTableToData(htmlText) : null) ??
    (plainText ? parseTsvToTableData(plainText) : null);
  if (!table) return null;

  return {
    table,
    plainText: plainText.trim() ? plainText : tableDataToTsv(table),
    htmlText,
    imageFile,
  };
}
