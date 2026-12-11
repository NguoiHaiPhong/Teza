import assert from "node:assert/strict";
import test from "node:test";
import {
  contrastTextForHexBg,
  inspectClipboardForExcelTable,
  isXmlAttachment,
  parseHtmlTableToData,
  parseTsvToTableData,
  parseXmlToTableData,
  sanitizeHexColor,
  serializeTableToExcelXml,
  tableDataToClipboardHtml,
  tableDataToTsv,
} from "../src/utils/excelTableXml.ts";

test("parseHtmlTableToData extracts Excel CSS classes, merges, colors, alignment, and preserves leading-zero codes", () => {
  const excelHtml = `
    <html>
    <head>
      <style>
        .xl65 { background:#D9E1F2; font-weight:700; text-align:center; color:#1F4E78; }
        .xl66 { text-align:right; font-style:italic; }
      </style>
    </head>
    <body>
      <table>
        <tr>
          <td class=xl65 colspan=2>Báo cáo MTL</td>
          <td class=xl65>Ghi chú</td>
        </tr>
        <tr>
          <td rowspan=2>00123</td>
          <td class=xl66>42.5</td>
          <td>Dòng 1<br>Dòng 2</td>
        </tr>
        <tr>
          <td>0912345678</td>
          <td style="background-color: rgb(255, 242, 204); color: #7F6000;">OK &amp; &lt;Test&gt;</td>
        </tr>
      </table>
    </body>
    </html>
  `;

  const parsed = parseHtmlTableToData(excelHtml);
  assert.ok(parsed);
  assert.equal(parsed.rowCount, 3);
  assert.equal(parsed.colCount, 3);
  assert.equal(parsed.sourceKind, "html-table");

  // Header row with colspan & Excel class style
  assert.equal(parsed.rows[0][0].text, "Báo cáo MTL");
  assert.equal(parsed.rows[0][0].colSpan, 2);
  assert.equal(parsed.rows[0][0].bold, true);
  assert.equal(parsed.rows[0][0].align, "center");
  assert.equal(parsed.rows[0][0].bgColor, "#D9E1F2");
  assert.equal(parsed.rows[0][0].textColor, "#1F4E78");

  // Row 1: leading-zero string NOT marked as number; pure decimal IS number; <br> preserved as \n
  assert.equal(parsed.rows[1][0].text, "00123");
  assert.equal(parsed.rows[1][0].rowSpan, 2);
  assert.equal(parsed.rows[1][0].isNumber, undefined);
  assert.equal(parsed.rows[1][1].text, "42.5");
  assert.equal(parsed.rows[1][1].isNumber, true);
  assert.equal(parsed.rows[1][1].italic, true);
  assert.equal(parsed.rows[1][1].align, "right");
  assert.equal(parsed.rows[1][2].text, "Dòng 1\nDòng 2");

  // Row 2: phone number stays string; RGB color normalized to hex; HTML entities decoded
  assert.equal(parsed.rows[2][0].text, "0912345678");
  assert.equal(parsed.rows[2][0].isNumber, undefined);
  assert.equal(parsed.rows[2][1].text, "OK & <Test>");
  assert.equal(parsed.rows[2][1].bgColor, "#FFF2CC");
  assert.equal(parsed.rows[2][1].textColor, "#7F6000");
});

test("serializeTableToExcelXml and parseXmlToTableData roundtrip SpreadsheetML 2003 accurately including merged ss:Index offsets", () => {
  const html = `
    <table>
      <tr><th colspan="2" style="background:#D9E1F2;text-align:center;">Tổng hợp</th><th>Trạng thái</th></tr>
      <tr><td rowspan="2">Mã 001</td><td style="text-align:right;">1500</td><td>Đạt</td></tr>
      <tr><td style="text-align:right;">2500.75</td><td>Chờ &amp; "duyệt"</td></tr>
    </table>
  `;
  const original = parseHtmlTableToData(html)!;
  const xml = serializeTableToExcelXml(original);

  // Must carry Microsoft Excel SpreadsheetML headers so Windows Excel opens it directly
  assert.match(xml, /<\?mso-application progid="Excel\.Sheet"\?>/);
  assert.match(xml, /xmlns="urn:schemas-microsoft-com:office:spreadsheet"/);
  assert.match(xml, /ss:MergeAcross="1"/);
  assert.match(xml, /ss:MergeDown="1"/);
  // Row 3 skips col 1 (occupied by row 2's MergeDown), so col 2 MUST have ss:Index="2"
  assert.match(xml, /ss:Index="2"/);
  // Numeric cells use Number, string codes stay String
  assert.match(xml, /<Data ss:Type="Number">1500<\/Data>/);
  assert.match(xml, /<Data ss:Type="String">Mã 001<\/Data>/);

  const reparsed = parseXmlToTableData(xml);
  assert.ok(reparsed);
  assert.equal(reparsed.sourceKind, "spreadsheetml");
  assert.equal(reparsed.rowCount, 3);
  assert.equal(reparsed.colCount, 3);
  assert.equal(reparsed.rows[0][0].text, "Tổng hợp");
  assert.equal(reparsed.rows[0][0].colSpan, 2);
  assert.equal(reparsed.rows[0][0].bgColor, "#D9E1F2");
  assert.equal(reparsed.rows[1][0].rowSpan, 2);
  assert.equal(reparsed.rows[1][1].text, "1500");
  assert.equal(reparsed.rows[1][1].isNumber, true);
  assert.equal(reparsed.rows[2][0].text, "2500.75");
  assert.equal(reparsed.rows[2][1].text, 'Chờ & "duyệt"');
});

test("parseTsvToTableData handles quoted multiline Excel cells and rejects plain prose", () => {
  assert.equal(parseTsvToTableData("Xin chào mọi người\nHôm nay thế nào?"), null);
  const tsv = 'Mã\tTên\tSL\nEBR86572423\t"Hàng A\nGhi chú"\t6\nRAC31879501\tHàng B\t12';
  const parsed = parseTsvToTableData(tsv);
  assert.ok(parsed);
  assert.equal(parsed.rowCount, 3);
  assert.equal(parsed.colCount, 3);
  assert.equal(parsed.rows[1][1].text, "Hàng A\nGhi chú");
  assert.equal(parsed.rows[1][2].isNumber, true);

  const backToTsv = tableDataToTsv(parsed);
  assert.ok(backToTsv.includes('"Hàng A\nGhi chú"'));
  const htmlOut = tableDataToClipboardHtml(parsed);
  assert.match(htmlOut, /^<table /);
  assert.ok(htmlOut.includes("Hàng A<br/>Ghi chú"));
});

test("inspectClipboardForExcelTable detects Excel multi-format paste and ignores standalone screenshots or prose", () => {
  const fakeImage = new File([new Uint8Array([137, 80, 78, 71])], "clip.png", {
    type: "image/png",
  });

  // 1. Standalone screenshot (image only, no table HTML/TSV) -> null
  const screenshotDt = {
    getData: () => "",
    items: [{ kind: "file", type: "image/png", getAsFile: () => fakeImage }] as unknown as DataTransferItemList,
    files: [fakeImage] as unknown as FileList,
  };
  assert.equal(inspectClipboardForExcelTable(screenshotDt), null);

  // 2. Plain text message (no tabs, no table) -> null
  const proseDt = {
    getData: (t: string) => (t === "text/plain" ? "Họp lúc 14h nhé" : ""),
    items: [] as unknown as DataTransferItemList,
    files: [] as unknown as FileList,
  };
  assert.equal(inspectClipboardForExcelTable(proseDt), null);

  // 3. Real Excel copy (image/png + text/html table + text/plain TSV) -> detected with all 3 payloads!
  const excelDt = {
    getData: (t: string) => {
      if (t === "text/html") return "<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>";
      if (t === "text/plain") return "A\tB\n1\t2";
      return "";
    },
    items: [{ kind: "file", type: "image/png", getAsFile: () => fakeImage }] as unknown as DataTransferItemList,
    files: [fakeImage] as unknown as FileList,
  };
  const payload = inspectClipboardForExcelTable(excelDt);
  assert.ok(payload);
  assert.equal(payload.table.rowCount, 2);
  assert.equal(payload.table.colCount, 2);
  assert.equal(payload.imageFile, fakeImage);
  assert.equal(payload.plainText, "A\tB\n1\t2");
});

test("parseXmlToTableData supports generic record XML and neutralizes XXE / script payloads safely", () => {
  const genericXml = `<?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE report [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
    <report>
      <item><code>A1</code><note>&xxe;&lt;script&gt;alert(1)&lt;/script&gt;</note></item>
      <item><code>B2</code><note>OK</note></item>
    </report>`;
  const parsed = parseXmlToTableData(genericXml);
  assert.ok(parsed);
  assert.equal(parsed.sourceKind, "generic-xml");
  assert.equal(parsed.rowCount, 3); // header + 2 items
  assert.equal(parsed.colCount, 2);
  assert.equal(parsed.rows[0][0].text, "code");
  assert.equal(parsed.rows[0][1].text, "note");
  // Unknown entity is NOT expanded, and script tag stays inert text
  assert.equal(parsed.rows[1][1].text, "&xxe;<script>alert(1)</script>");
});

test("isXmlAttachment, sanitizeHexColor, and contrastTextForHexBg handle edge cases cleanly", () => {
  assert.equal(isXmlAttachment("Bang_Excel_20261209.xml", "https://cdn.zdn.vn/file/abc"), true);
  assert.equal(isXmlAttachment("report.XML", null), true);
  assert.equal(isXmlAttachment("doc.xlsx", "https://cdn.zdn.vn/file/doc.xlsx"), false);
  assert.equal(isXmlAttachment(null, "https://cdn.zdn.vn/file/export.xml?token=1"), true);

  assert.equal(sanitizeHexColor("#abc"), "#AABBCC");
  assert.equal(sanitizeHexColor("rgb(217, 225, 242)"), "#D9E1F2");
  assert.equal(sanitizeHexColor("transparent"), undefined);
  assert.equal(contrastTextForHexBg("#D9E1F2"), "#111827");
  assert.equal(contrastTextForHexBg("#1F4E78"), "#F9FAFB");
});

test("parseHtmlTableToData preserves row index alignment across empty/all-merged <tr> rows", () => {
  // Case A: row 1 is completely covered by rowspans from row 0
  const htmlA = `
    <table>
      <tr>
        <td rowspan="3">A</td>
        <td rowspan="2">B</td>
      </tr>
      <tr></tr>
      <tr>
        <td>C</td>
      </tr>
    </table>
  `;
  const parsedA = parseHtmlTableToData(htmlA);
  assert.ok(parsedA);
  assert.equal(parsedA.rowCount, 3);
  assert.equal(parsedA.colCount, 2);
  assert.equal(parsedA.rows[0].length, 2);
  assert.equal(parsedA.rows[0][0].rowSpan, 3);
  assert.equal(parsedA.rows[0][1].rowSpan, 2);
  assert.equal(parsedA.rows[1].length, 0);
  assert.equal(parsedA.rows[2].length, 1);
  assert.equal(parsedA.rows[2][0].text, "C");
  assert.equal(tableDataToTsv(parsedA), "A\tB\n\t\n\tC");

  // Round-trip through SpreadsheetML XML preserves the empty merged row and C's column index
  const xmlA = serializeTableToExcelXml(parsedA);
  assert.match(xmlA, /<Row\/>/);
  assert.match(xmlA, /ss:Index="2"/);
  const reparsedA = parseXmlToTableData(xmlA);
  assert.ok(reparsedA);
  assert.equal(reparsedA.rowCount, 3);
  assert.equal(reparsedA.colCount, 2);
  assert.equal(reparsedA.rows[1].length, 0);
  assert.equal(reparsedA.rows[2].length, 1);
  assert.equal(reparsedA.rows[2][0].text, "C");

  // Case B: staggered vertical merges leave row 2 completely occupied before row 3 resets to 2 cols
  const htmlB = `
    <table>
      <tr><td rowspan="3">A</td><td>B1</td></tr>
      <tr><td rowspan="2">B2</td></tr>
      <tr></tr>
      <tr><td>A4</td><td>B4</td></tr>
    </table>
  `;
  const parsedB = parseHtmlTableToData(htmlB);
  assert.ok(parsedB);
  assert.equal(parsedB.rowCount, 4);
  assert.equal(parsedB.colCount, 2);
  assert.equal(parsedB.rows[2].length, 0);
  assert.equal(parsedB.rows[3][0].text, "A4");
  assert.equal(parsedB.rows[3][1].text, "B4");
  assert.equal(tableDataToTsv(parsedB), "A\tB1\n\tB2\n\t\nA4\tB4");
});

test("parseXmlToTableData honors SpreadsheetML <Row ss:Index> and empty/all-merged <Row/> with ss:MergeDown", () => {
  // Case A: Excel omits all-merged row 2 completely and jumps to <Row ss:Index="3">
  const xmlSkipWithIndex = `<?xml version="1.0" encoding="UTF-8"?>
    <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
              xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <Worksheet ss:Name="Sheet1">
        <Table>
          <Row>
            <Cell ss:MergeDown="2"><Data ss:Type="String">A</Data></Cell>
            <Cell ss:MergeDown="1"><Data ss:Type="String">B</Data></Cell>
          </Row>
          <Row ss:Index="3">
            <Cell ss:Index="2"><Data ss:Type="String">C</Data></Cell>
          </Row>
        </Table>
      </Worksheet>
    </Workbook>`;
  const parsedA = parseXmlToTableData(xmlSkipWithIndex);
  assert.ok(parsedA);
  assert.equal(parsedA.sourceKind, "spreadsheetml");
  assert.equal(parsedA.rowCount, 3);
  assert.equal(parsedA.colCount, 2);
  assert.equal(parsedA.rows[0][0].rowSpan, 3);
  assert.equal(parsedA.rows[0][1].rowSpan, 2);
  assert.equal(parsedA.rows[1].length, 0);
  assert.equal(parsedA.rows[2].length, 1);
  assert.equal(parsedA.rows[2][0].text, "C");
  assert.equal(tableDataToTsv(parsedA), "A\tB\n\t\n\tC");

  // Case B: explicit self-closing empty <Row/> advances rIdx so row 3 does not collide with row 2 merge
  const xmlEmptyRow = `<?xml version="1.0" encoding="UTF-8"?>
    <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
              xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <Worksheet ss:Name="Sheet1">
        <Table>
          <Row>
            <Cell ss:MergeDown="2"><Data ss:Type="String">A</Data></Cell>
            <Cell ss:MergeDown="1"><Data ss:Type="String">B</Data></Cell>
          </Row>
          <Row/>
          <Row>
            <Cell ss:Index="2"><Data ss:Type="String">C</Data></Cell>
          </Row>
        </Table>
      </Worksheet>
    </Workbook>`;
  const parsedB = parseXmlToTableData(xmlEmptyRow);
  assert.ok(parsedB);
  assert.equal(parsedB.rowCount, 3);
  assert.equal(parsedB.colCount, 2);
  assert.equal(parsedB.rows[1].length, 0);
  assert.equal(parsedB.rows[2].length, 1);
  assert.equal(parsedB.rows[2][0].text, "C");

  // Case C: <Row ss:Index="4"> skips both an occupied merged row and a blank spacer row
  const xmlGapRow = `<?xml version="1.0" encoding="UTF-8"?>
    <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
              xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <Worksheet ss:Name="Sheet1">
        <Table>
          <Row>
            <Cell ss:MergeDown="1"><Data ss:Type="String">Top</Data></Cell>
            <Cell><Data ss:Type="String">R1C2</Data></Cell>
          </Row>
          <Row ss:Index="4">
            <Cell><Data ss:Type="String">D1</Data></Cell>
            <Cell><Data ss:Type="String">D2</Data></Cell>
          </Row>
        </Table>
      </Worksheet>
    </Workbook>`;
  const parsedC = parseXmlToTableData(xmlGapRow);
  assert.ok(parsedC);
  assert.equal(parsedC.rowCount, 4);
  assert.equal(parsedC.colCount, 2);
  assert.equal(parsedC.rows[1].length, 0);
  assert.equal(parsedC.rows[2].length, 0);
  assert.equal(parsedC.rows[3][0].text, "D1");
  assert.equal(parsedC.rows[3][1].text, "D2");

  // Case D: XHTML <table> XML also preserves empty/all-merged <tr/> alignment
  const xhtmlTable = `<?xml version="1.0" encoding="UTF-8"?>
    <table>
      <tr><td rowspan="3">A</td><td rowspan="2">B</td></tr>
      <tr/>
      <tr><td>C</td></tr>
    </table>`;
  const parsedD = parseXmlToTableData(xhtmlTable);
  assert.ok(parsedD);
  assert.equal(parsedD.rowCount, 3);
  assert.equal(parsedD.colCount, 2);
  assert.equal(parsedD.rows[1].length, 0);
  assert.equal(parsedD.rows[2][0].text, "C");
});
