//! Pure-Rust, zero-external-link OpenXML (`.xlsx`) generator for Teza Mini Apps.
//!
//! Produces exact-fidelity workbooks matching `Manpower control daily.xlsx` (sheet `summary`)
//! with Tahoma 10pt typography, exact fills (`#F2F2F2`, `#DCE6F1`), thin/medium borders,
//! red negative `Bal` number formatting (`0_ ;[Red]\-0\ `), percentage on `E32`, `d-mmm` date,
//! `aaa` weekday formula, merged cells, auto-computed multiline `Remark` row heights, live Excel
//! formulas + accurate cached `<v>` values, and strict XML/formula-injection hardening.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::miniapps::package::build_stored_zip_bytes;

/// Fixed row specification for the 16 editable Manpower Control Daily rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ManpowerRowSpec {
    pub key: &'static str,
    pub excel_row: u32,
    pub section: &'static str,
    pub position: &'static str,
}

/// Exact 16 editable rows in `Manpower control daily.xlsx` (`summary` sheet).
pub const MANPOWER_ROW_SPECS: &[ManpowerRowSpec] = &[
    // Direct (Rows 9..=12; Row 13 = SUB Total)
    ManpowerRowSpec {
        key: "direct_fse",
        excel_row: 9,
        section: "Direct",
        position: "FSE",
    },
    ManpowerRowSpec {
        key: "direct_tl",
        excel_row: 10,
        section: "Direct",
        position: "Team Leader",
    },
    ManpowerRowSpec {
        key: "direct_pl",
        excel_row: 11,
        section: "Direct",
        position: "Part Leader",
    },
    ManpowerRowSpec {
        key: "direct_staff",
        excel_row: 12,
        section: "Direct",
        position: "Staff",
    },
    // Day (Rows 14..=19; Row 20 = SUB Total)
    ManpowerRowSpec {
        key: "day_sl",
        excel_row: 14,
        section: "Day",
        position: "Section Leader",
    },
    ManpowerRowSpec {
        key: "day_shl",
        excel_row: 15,
        section: "Day",
        position: "Shift Leader",
    },
    ManpowerRowSpec {
        key: "day_driver",
        excel_row: 16,
        section: "Day",
        position: "Driver",
    },
    ManpowerRowSpec {
        key: "day_line_op",
        excel_row: 17,
        section: "Day",
        position: "Line OP",
    },
    ManpowerRowSpec {
        key: "day_support_op",
        excel_row: 18,
        section: "Day",
        position: "Support OP",
    },
    ManpowerRowSpec {
        key: "day_os",
        excel_row: 19,
        section: "Day",
        position: "OS",
    },
    // Night (Rows 21..=26; Row 27 = SUB Total)
    ManpowerRowSpec {
        key: "night_sl",
        excel_row: 21,
        section: "Night",
        position: "Section Leader",
    },
    ManpowerRowSpec {
        key: "night_shl",
        excel_row: 22,
        section: "Night",
        position: "Shift Leader",
    },
    ManpowerRowSpec {
        key: "night_driver",
        excel_row: 23,
        section: "Night",
        position: "Driver",
    },
    ManpowerRowSpec {
        key: "night_line_op",
        excel_row: 24,
        section: "Night",
        position: "Line OP",
    },
    ManpowerRowSpec {
        key: "night_support_op",
        excel_row: 25,
        section: "Night",
        position: "Support OP",
    },
    ManpowerRowSpec {
        key: "night_os",
        excel_row: 26,
        section: "Night",
        position: "OS",
    },
];

fn default_dept() -> String {
    "WH".to_string()
}

fn default_day_shift_code() -> String {
    "B".to_string()
}

fn default_night_shift_code() -> String {
    "A".to_string()
}

/// Editable values for one row in the Manpower Control Daily sheet.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManpowerDailyRowInput {
    #[serde(default)]
    pub n_working: i64,
    #[serde(default)]
    pub ot: i64,
    #[serde(default)]
    pub remark: String,
}

/// Structured input for generating `Manpower control daily.xlsx`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManpowerDailySheetInput {
    /// Selected date in `YYYY-MM-DD` format.
    pub date: String,
    /// Editable department code shown in `B4:B5` and `B7:C8` (default `"WH"`).
    #[serde(default = "default_dept")]
    pub dept: String,
    /// Editable Day shift code shown in `B15` (default `"B"`).
    #[serde(default = "default_day_shift_code")]
    pub day_shift_code: String,
    /// Editable Night shift code shown in `B22` (default `"A"`).
    #[serde(default = "default_night_shift_code")]
    pub night_shift_code: String,
    /// Editable VP Night OT cell `E5` (default `0`).
    #[serde(default)]
    pub vp_night_ot: i64,
    /// Map of `rowKey` -> `{ nWorking, ot, remark }` for the 16 rows.
    #[serde(default)]
    pub rows: BTreeMap<String, ManpowerDailyRowInput>,
}

impl Default for ManpowerDailySheetInput {
    fn default() -> Self {
        Self {
            date: "2026-12-03".to_string(),
            dept: default_dept(),
            day_shift_code: default_day_shift_code(),
            night_shift_code: default_night_shift_code(),
            vp_night_ot: 0,
            rows: BTreeMap::new(),
        }
    }
}

/// Sanitizes a requested `.xlsx` filename, stripping path separators and unsafe characters.
pub fn sanitize_xlsx_filename(raw: &str) -> String {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                c
            }
        })
        .collect::<String>();
    let cleaned = base.trim_start_matches('.').trim();
    if cleaned.is_empty() {
        "teza-export.xlsx".to_string()
    } else if cleaned.to_ascii_lowercase().ends_with(".xlsx") {
        cleaned.to_string()
    } else {
        format!("{cleaned}.xlsx")
    }
}

/// Parses `YYYY-MM-DD` into `(excel_1900_date_serial, excel_weekday_1_sun_to_7_sat)`.
///
/// Matches Excel's 1900 date system (`1970-01-01` = serial `25569`, `2026-12-03` = serial `46359`,
/// `WEEKDAY(46359)` = `5` for Thursday).
pub fn iso_date_to_excel_serial_and_weekday(iso_date: &str) -> Result<(i64, u8)> {
    let trimmed = iso_date.trim();
    let parts: Vec<&str> = trimmed.split('-').collect();
    if parts.len() != 3 {
        bail!("Định dạng ngày không hợp lệ (cần YYYY-MM-DD): '{trimmed}'");
    }
    let year: i64 = parts[0]
        .parse()
        .map_err(|_| anyhow!("Năm không hợp lệ trong ngày '{trimmed}'"))?;
    let month: u32 = parts[1]
        .parse()
        .map_err(|_| anyhow!("Tháng không hợp lệ trong ngày '{trimmed}'"))?;
    let day: u32 = parts[2]
        .parse()
        .map_err(|_| anyhow!("Ngày không hợp lệ trong '{trimmed}'"))?;

    if !(1900..=9999).contains(&year) {
        bail!("Năm phải nằm trong khoảng 1900..=9999: '{trimmed}'");
    }
    if !(1..=12).contains(&month) {
        bail!("Tháng phải từ 1 đến 12: '{trimmed}'");
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap {
                29
            } else {
                28
            }
        }
        _ => unreachable!(),
    };
    if day == 0 || day > max_day {
        bail!("Ngày {day} không hợp lệ cho tháng {month}/{year}");
    }

    // Howard Hinnant civil-from-days inverse: days since 1970-01-01.
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400; // [0, 399]
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    let unix_days = era * 146_097 + doe - 719_468;

    // 1970-01-01 is Excel serial 25569 (includes Excel's 1900-02-29 leap-year offset).
    // Dates before 1900-03-01 subtract 1 because Excel's phantom leap day is serial 60.
    let mut excel_serial = unix_days + 25_569;
    if year == 1900 && month < 3 {
        excel_serial -= 1;
    }

    // 1970-01-01 was Thursday (index 4 in Sun=0..Sat=6 -> 5 in Excel Sun=1..Sat=7).
    let weekday = ((unix_days + 4).rem_euclid(7) + 1) as u8;
    Ok((excel_serial, weekday))
}

/// Neutralizes spreadsheet formula injection on string cells (`=`, `+`, `-`, `@`, `\t`, `\r`),
/// normalizes line breaks (`\r\n`/`\r` -> `\n`), and strips illegal XML 1.0 control characters.
///
/// Returns `(safe_text, needs_quote_prefix)`.
pub fn sanitize_excel_string(raw: &str) -> (String, bool) {
    let starts_dangerous_raw = raw
        .chars()
        .next()
        .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'));

    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned: String = normalized
        .chars()
        .filter(|&c| {
            c == '\t'
                || c == '\n'
                || ((c as u32) >= 0x20 && c != '\u{FFFE}' && c != '\u{FFFF}')
        })
        .collect();

    let starts_dangerous_clean = cleaned
        .chars()
        .next()
        .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'));
    let starts_dangerous_trimmed = cleaned
        .trim_start()
        .chars()
        .next()
        .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'));

    if starts_dangerous_raw || starts_dangerous_clean || starts_dangerous_trimmed {
        (format!("'{cleaned}"), true)
    } else {
        (cleaned, false)
    }
}

fn escape_xml_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn compute_remark_row_height(remark: &str) -> f64 {
    const BASE_ROW_HEIGHT: f64 = 16.95;
    const LINE_HEIGHT_PT: f64 = 13.8;
    const APPROX_CHARS_PER_LINE: usize = 44;

    if remark.is_empty() {
        return BASE_ROW_HEIGHT;
    }

    let mut visual_lines: usize = 0;
    for line in remark.split('\n') {
        let len = line.chars().count();
        visual_lines += len.max(1).div_ceil(APPROX_CHARS_PER_LINE);
    }

    if visual_lines <= 1 {
        BASE_ROW_HEIGHT
    } else {
        (visual_lines as f64 * LINE_HEIGHT_PT).max(BASE_ROW_HEIGHT)
    }
}

// ============================================================================
// Style indices in `xl/styles.xml`
// ============================================================================

const STYLE_COL_TAHOMA: u32 = 1;
const STYLE_TOP_DATE_L: u32 = 2;
const STYLE_TOP_DATE_R: u32 = 3;
const STYLE_TOP_LABEL_L: u32 = 4;
const STYLE_TOP_LABEL_C: u32 = 5;
const STYLE_TOP_DEPT_T: u32 = 6;
const STYLE_TOP_DEPT_T_QUOTED: u32 = 7;
const STYLE_TOP_DEPT_B: u32 = 8;
const STYLE_TOP_NUM: u32 = 9;
const STYLE_HDR_DEPT_TL: u32 = 10;
const STYLE_HDR_DEPT_TL_QUOTED: u32 = 11;
const STYLE_HDR_DEPT_T: u32 = 12;
const STYLE_HDR_DEPT_BL: u32 = 13;
const STYLE_HDR_DEPT_B: u32 = 14;
const STYLE_HDR_WEEK_MID: u32 = 15;
const STYLE_HDR_WEEK_R: u32 = 16;
const STYLE_HDR_COL: u32 = 17;
const STYLE_HDR_COL_R: u32 = 18;
const STYLE_SEC_FIRST: u32 = 19;
const STYLE_SEC_MID: u32 = 20;
const STYLE_SEC_MID_QUOTED: u32 = 21;
const STYLE_SEC_SUB: u32 = 22;
const STYLE_POS: u32 = 23;
const STYLE_NUM: u32 = 24;
const STYLE_REMARK: u32 = 25;
const STYLE_REMARK_QUOTED: u32 = 26;
const STYLE_SUB_LABEL: u32 = 27;
const STYLE_SUB_NUM: u32 = 28;
const STYLE_GRAY_LABEL: u32 = 29;
const STYLE_GRAY_NUM: u32 = 30;
const STYLE_SUM_BL: u32 = 31;
const STYLE_SUM_LABEL: u32 = 32;
const STYLE_SUM_NUM: u32 = 33;
const STYLE_SUM_REMARK: u32 = 34;
const STYLE_PERCENT: u32 = 35;
const STYLE_LEGEND: u32 = 36;

fn build_content_types_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#
}

fn build_root_rels_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
}

fn build_workbook_xml(sheet_name: &str) -> String {
    let escaped_name = escape_xml_text(sheet_name);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="23256" windowHeight="12720"/></bookViews><sheets><sheet name="{escaped_name}" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>"#
    )
}

fn build_workbook_rels_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#
}

fn build_styles_xml() -> &'static str {
    // 4 custom numFmts, 3 fonts (Calibri 11, Tahoma 10, Tahoma 10 Bold),
    // 4 fills (none, gray125, #F2F2F2, #DCE6F1), 20 borders, 37 cellXfs (indices 0..=36).
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="4"><numFmt numFmtId="164" formatCode="_-* #,##0_-;\-* #,##0_-;_-* &quot;-&quot;_-;_-@_-"/><numFmt numFmtId="165" formatCode="0_ ;[Red]\-0\ "/><numFmt numFmtId="166" formatCode="aaa"/><numFmt numFmtId="168" formatCode="_(* #,##0_);_(* \(#,##0\);_(* &quot;-&quot;??_);_(@_)"/></numFmts><fonts count="3"><font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font><font><sz val="10"/><color rgb="FF000000"/><name val="Tahoma"/><family val="2"/></font><font><b/><sz val="10"/><color rgb="FF000000"/><name val="Tahoma"/><family val="2"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="20"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right/><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border><border><left/><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top/><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border><border><left style="medium"><color rgb="FFA6A6A6"/></left><right/><top style="medium"><color rgb="FFA6A6A6"/></top><bottom/><diagonal/></border><border><left/><right/><top style="medium"><color rgb="FFA6A6A6"/></top><bottom/><diagonal/></border><border><left style="medium"><color rgb="FFA6A6A6"/></left><right/><top/><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top style="medium"><color rgb="FFA6A6A6"/></top><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="medium"><color rgb="FFA6A6A6"/></right><top style="medium"><color rgb="FFA6A6A6"/></top><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top style="thin"><color rgb="FFA6A6A6"/></top><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="medium"><color rgb="FFA6A6A6"/></right><top style="thin"><color rgb="FFA6A6A6"/></top><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="medium"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top style="thin"><color rgb="FFA6A6A6"/></top><bottom/><diagonal/></border><border><left style="medium"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top/><bottom/><diagonal/></border><border><left style="medium"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top/><bottom style="thin"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="medium"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top/><bottom style="medium"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top style="thin"><color rgb="FFA6A6A6"/></top><bottom style="medium"><color rgb="FFA6A6A6"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="medium"><color rgb="FFA6A6A6"/></right><top style="thin"><color rgb="FFA6A6A6"/></top><bottom style="medium"><color rgb="FFA6A6A6"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="37"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="16" fontId="1" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="16" fontId="1" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="4" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="4" xfId="0" quotePrefix="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="5" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="168" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="164" fontId="1" fillId="2" borderId="6" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="164" fontId="1" fillId="2" borderId="6" xfId="0" quotePrefix="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="164" fontId="1" fillId="2" borderId="7" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="164" fontId="1" fillId="2" borderId="8" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="164" fontId="1" fillId="2" borderId="9" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="166" fontId="1" fillId="2" borderId="10" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="166" fontId="1" fillId="2" borderId="11" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="12" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="13" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="14" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="15" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="15" xfId="0" quotePrefix="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="16" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="12" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="165" fontId="1" fillId="0" borderId="12" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="13" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="13" xfId="0" quotePrefix="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="3" borderId="12" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="165" fontId="1" fillId="3" borderId="12" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="12" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="165" fontId="1" fillId="2" borderId="12" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="17" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="18" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="165" fontId="1" fillId="2" borderId="18" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="19" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf><xf numFmtId="9" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#
}

fn push_empty_cell(xml: &mut String, cell_ref: &str, style: u32) {
    let _ = write!(xml, r#"<c r="{cell_ref}" s="{style}"/>"#);
}

fn push_num_cell(xml: &mut String, cell_ref: &str, style: u32, value: i64) {
    let _ = write!(xml, r#"<c r="{cell_ref}" s="{style}"><v>{value}</v></c>"#);
}

fn push_formula_i64_cell(xml: &mut String, cell_ref: &str, style: u32, formula: &str, cached: i64) {
    let escaped_formula = escape_xml_text(formula);
    let _ = write!(
        xml,
        r#"<c r="{cell_ref}" s="{style}"><f>{escaped_formula}</f><v>{cached}</v></c>"#
    );
}

fn push_formula_f64_cell(xml: &mut String, cell_ref: &str, style: u32, formula: &str, cached: f64) {
    let escaped_formula = escape_xml_text(formula);
    let safe_val = if cached.is_finite() { cached } else { 0.0 };
    let _ = write!(
        xml,
        r#"<c r="{cell_ref}" s="{style}"><f>{escaped_formula}</f><v>{safe_val}</v></c>"#
    );
}

fn push_literal_str_cell(xml: &mut String, cell_ref: &str, style: u32, text: &str) {
    let escaped = escape_xml_text(text);
    let _ = write!(
        xml,
        r#"<c r="{cell_ref}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{escaped}</t></is></c>"#
    );
}

fn push_user_str_cell(
    xml: &mut String,
    cell_ref: &str,
    normal_style: u32,
    quoted_style: u32,
    raw_text: &str,
) {
    if raw_text.is_empty() {
        push_empty_cell(xml, cell_ref, normal_style);
        return;
    }
    let (safe, needs_quote) = sanitize_excel_string(raw_text);
    let style = if needs_quote {
        quoted_style
    } else {
        normal_style
    };
    push_literal_str_cell(xml, cell_ref, style, &safe);
}

fn row_values<'a>(
    input: &'a ManpowerDailySheetInput,
    key: &str,
) -> (i64, i64, &'a str) {
    match input.rows.get(key) {
        Some(r) => (r.n_working, r.ot, r.remark.as_str()),
        None => (0, 0, ""),
    }
}

fn section_totals(input: &ManpowerDailySheetInput, keys: &[&str]) -> (i64, i64, i64) {
    let mut nw = 0i64;
    let mut ot = 0i64;
    let mut bal = 0i64;
    for &key in keys {
        let (r_nw, r_ot, _) = row_values(input, key);
        let r_bal = r_ot.saturating_sub(r_nw);
        nw = nw.saturating_add(r_nw);
        ot = ot.saturating_add(r_ot);
        bal = bal.saturating_add(r_bal);
    }
    (nw, ot, bal)
}

fn build_manpower_sheet_xml(
    input: &ManpowerDailySheetInput,
    excel_date_serial: i64,
    weekday_num: u8,
) -> String {
    let dept_clean = if input.dept.trim().is_empty() {
        "WH"
    } else {
        input.dept.trim()
    };
    let day_shift_clean = input.day_shift_code.trim();
    let night_shift_clean = input.night_shift_code.trim();

    let (direct_nw, direct_ot, direct_bal) = section_totals(
        input,
        &["direct_fse", "direct_tl", "direct_pl", "direct_staff"],
    );
    let (day_nw, day_ot, day_bal) = section_totals(
        input,
        &[
            "day_sl",
            "day_shl",
            "day_driver",
            "day_line_op",
            "day_support_op",
            "day_os",
        ],
    );
    let (night_nw, night_ot, night_bal) = section_totals(
        input,
        &[
            "night_sl",
            "night_shl",
            "night_driver",
            "night_line_op",
            "night_support_op",
            "night_os",
        ],
    );

    let total_nw = direct_nw.saturating_add(day_nw).saturating_add(night_nw);
    let total_ot = direct_ot.saturating_add(day_ot).saturating_add(night_ot);
    let total_bal = direct_bal.saturating_add(day_bal).saturating_add(night_bal);
    let ot_ratio = if total_nw > 0 {
        total_ot as f64 / total_nw as f64
    } else {
        0.0
    };

    let mut xml = String::with_capacity(16 * 1024);
    xml.push_str(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#);
    xml.push('\n');
    xml.push_str(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
    );
    xml.push_str(r#"<dimension ref="B2:G36"/>"#);
    xml.push_str(
        r#"<sheetViews><sheetView showGridLines="0" tabSelected="1" zoomScaleNormal="100" workbookViewId="0"><selection activeCell="D9" sqref="D9"/></sheetView></sheetViews>"#,
    );
    xml.push_str(r#"<sheetFormatPr defaultColWidth="8.6640625" defaultRowHeight="13.2"/>"#);

    // Exact column widths from `Manpower control daily.xlsx`
    let _ = write!(
        xml,
        r#"<cols><col min="1" max="1" width="3" style="{STYLE_COL_TAHOMA}" customWidth="1"/><col min="2" max="2" width="10.6640625" style="{STYLE_COL_TAHOMA}" customWidth="1"/><col min="3" max="3" width="13" style="{STYLE_COL_TAHOMA}" customWidth="1"/><col min="4" max="4" width="9.6640625" style="{STYLE_COL_TAHOMA}" customWidth="1"/><col min="5" max="6" width="9.109375" style="{STYLE_COL_TAHOMA}" customWidth="1"/><col min="7" max="7" width="46.5546875" style="{STYLE_COL_TAHOMA}" customWidth="1"/><col min="8" max="16384" width="8.6640625" style="{STYLE_COL_TAHOMA}"/></cols>"#
    );

    xml.push_str("<sheetData>");

    // Row 2: D2:E2 selected date serial (d-mmm)
    xml.push_str(r#"<row r="2" spans="2:7">"#);
    push_num_cell(&mut xml, "D2", STYLE_TOP_DATE_L, excel_date_serial);
    push_empty_cell(&mut xml, "E2", STYLE_TOP_DATE_R);
    xml.push_str("</row>");

    // Row 3: D3='Day', E3='Night'
    xml.push_str(r#"<row r="3" spans="2:7">"#);
    push_literal_str_cell(&mut xml, "D3", STYLE_TOP_LABEL_L, "Day");
    push_literal_str_cell(&mut xml, "E3", STYLE_TOP_LABEL_L, "Night");
    xml.push_str("</row>");

    // Row 4: B4:B5=dept, C4='Sản xuất', D4='=+E20', E4='=+E27'
    xml.push_str(r#"<row r="4" spans="2:7">"#);
    push_user_str_cell(
        &mut xml,
        "B4",
        STYLE_TOP_DEPT_T,
        STYLE_TOP_DEPT_T_QUOTED,
        dept_clean,
    );
    push_literal_str_cell(&mut xml, "C4", STYLE_TOP_LABEL_C, "Sản xuất");
    push_formula_i64_cell(&mut xml, "D4", STYLE_TOP_NUM, "+E20", day_ot);
    push_formula_i64_cell(&mut xml, "E4", STYLE_TOP_NUM, "+E27", night_ot);
    xml.push_str("</row>");

    // Row 5: B5 (merged), C5='VP', D5='=+E13', E5=vp_night_ot
    xml.push_str(r#"<row r="5" spans="2:7">"#);
    push_empty_cell(&mut xml, "B5", STYLE_TOP_DEPT_B);
    push_literal_str_cell(&mut xml, "C5", STYLE_TOP_LABEL_C, "VP");
    push_formula_i64_cell(&mut xml, "D5", STYLE_TOP_NUM, "+E13", direct_ot);
    push_num_cell(&mut xml, "E5", STYLE_TOP_NUM, input.vp_night_ot);
    xml.push_str("</row>");

    // Row 6: Spacer
    xml.push_str(r#"<row r="6" spans="2:7" ht="13.8" thickBot="1"/>"#);

    // Row 7: Main table top header — B7:C8=dept, D7:G7='=WEEKDAY(D2)' (aaa)
    xml.push_str(r#"<row r="7" spans="2:7" ht="14.25" customHeight="1">"#);
    push_user_str_cell(
        &mut xml,
        "B7",
        STYLE_HDR_DEPT_TL,
        STYLE_HDR_DEPT_TL_QUOTED,
        dept_clean,
    );
    push_empty_cell(&mut xml, "C7", STYLE_HDR_DEPT_T);
    push_formula_i64_cell(
        &mut xml,
        "D7",
        STYLE_HDR_WEEK_MID,
        "WEEKDAY(D2)",
        i64::from(weekday_num),
    );
    push_empty_cell(&mut xml, "E7", STYLE_HDR_WEEK_MID);
    push_empty_cell(&mut xml, "F7", STYLE_HDR_WEEK_MID);
    push_empty_cell(&mut xml, "G7", STYLE_HDR_WEEK_R);
    xml.push_str("</row>");

    // Row 8: Column headers — N Working, OT, Bal, Remark
    xml.push_str(r#"<row r="8" spans="2:7">"#);
    push_empty_cell(&mut xml, "B8", STYLE_HDR_DEPT_BL);
    push_empty_cell(&mut xml, "C8", STYLE_HDR_DEPT_B);
    push_literal_str_cell(&mut xml, "D8", STYLE_HDR_COL, "N Working");
    push_literal_str_cell(&mut xml, "E8", STYLE_HDR_COL, "OT");
    push_literal_str_cell(&mut xml, "F8", STYLE_HDR_COL, "Bal");
    push_literal_str_cell(&mut xml, "G8", STYLE_HDR_COL_R, "Remark");
    xml.push_str("</row>");

    // Helper closure for emitting each input row (Direct 9..12, Day 14..19, Night 21..26)
    let emit_input_row = |xml: &mut String, spec: &ManpowerRowSpec| {
        let r = spec.excel_row;
        let (nw, ot, remark) = row_values(input, spec.key);
        let bal = ot.saturating_sub(nw);
        let ht = compute_remark_row_height(remark);
        let _ = write!(xml, r#"<row r="{r}" spans="2:7" ht="{ht:.2}" customHeight="1">"#);

        // Col B: Section label on first row of section, shift code on B15 / B22, else empty
        let b_ref = format!("B{r}");
        match r {
            9 => push_literal_str_cell(xml, &b_ref, STYLE_SEC_FIRST, "Direct"),
            14 => push_literal_str_cell(xml, &b_ref, STYLE_SEC_FIRST, "Day"),
            15 => push_user_str_cell(
                xml,
                &b_ref,
                STYLE_SEC_MID,
                STYLE_SEC_MID_QUOTED,
                day_shift_clean,
            ),
            21 => push_literal_str_cell(xml, &b_ref, STYLE_SEC_FIRST, "Night"),
            22 => push_user_str_cell(
                xml,
                &b_ref,
                STYLE_SEC_MID,
                STYLE_SEC_MID_QUOTED,
                night_shift_clean,
            ),
            _ => push_empty_cell(xml, &b_ref, STYLE_SEC_MID),
        }

        // Col C: Position label
        push_literal_str_cell(xml, &format!("C{r}"), STYLE_POS, spec.position);
        // Col D: N Working
        push_num_cell(xml, &format!("D{r}"), STYLE_NUM, nw);
        // Col E: OT
        push_num_cell(xml, &format!("E{r}"), STYLE_NUM, ot);
        // Col F: Bal (=E{r}-D{r})
        push_formula_i64_cell(
            xml,
            &format!("F{r}"),
            STYLE_NUM,
            &format!("E{r}-D{r}"),
            bal,
        );
        // Col G: Remark (wrapText, formula-injection neutralized)
        push_user_str_cell(
            xml,
            &format!("G{r}"),
            STYLE_REMARK,
            STYLE_REMARK_QUOTED,
            remark,
        );

        xml.push_str("</row>");
    };

    let emit_subtotal_row =
        |xml: &mut String, row_num: u32, start: u32, end: u32, nw: i64, ot: i64, bal: i64| {
            let _ = write!(
                xml,
                r#"<row r="{row_num}" spans="2:7" ht="16.95" customHeight="1">"#
            );
            push_empty_cell(xml, &format!("B{row_num}"), STYLE_SEC_SUB);
            push_literal_str_cell(xml, &format!("C{row_num}"), STYLE_SUB_LABEL, "SUB Total");
            push_formula_i64_cell(
                xml,
                &format!("D{row_num}"),
                STYLE_SUB_NUM,
                &format!("SUM(D{start}:D{end})"),
                nw,
            );
            push_formula_i64_cell(
                xml,
                &format!("E{row_num}"),
                STYLE_SUB_NUM,
                &format!("SUM(E{start}:E{end})"),
                ot,
            );
            push_formula_i64_cell(
                xml,
                &format!("F{row_num}"),
                STYLE_SUB_NUM,
                &format!("SUM(F{start}:F{end})"),
                bal,
            );
            push_empty_cell(xml, &format!("G{row_num}"), STYLE_REMARK);
            xml.push_str("</row>");
        };

    // Direct rows 9..=12 + Row 13 SUB Total
    for spec in &MANPOWER_ROW_SPECS[0..4] {
        emit_input_row(&mut xml, spec);
    }
    emit_subtotal_row(&mut xml, 13, 9, 12, direct_nw, direct_ot, direct_bal);

    // Day rows 14..=19 + Row 20 SUB Total
    for spec in &MANPOWER_ROW_SPECS[4..10] {
        emit_input_row(&mut xml, spec);
    }
    emit_subtotal_row(&mut xml, 20, 14, 19, day_nw, day_ot, day_bal);

    // Night rows 21..=26 + Row 27 SUB Total
    for spec in &MANPOWER_ROW_SPECS[10..16] {
        emit_input_row(&mut xml, spec);
    }
    emit_subtotal_row(&mut xml, 27, 21, 26, night_nw, night_ot, night_bal);

    // TOTAL block: Rows 28..=31
    // Row 28: Direct
    xml.push_str(r#"<row r="28" spans="2:7" ht="17.40" customHeight="1">"#);
    push_literal_str_cell(&mut xml, "B28", STYLE_SEC_FIRST, "TOTAL");
    push_literal_str_cell(&mut xml, "C28", STYLE_POS, "Direct");
    push_formula_i64_cell(&mut xml, "D28", STYLE_NUM, "D13", direct_nw);
    push_formula_i64_cell(&mut xml, "E28", STYLE_NUM, "SUM(E9:E12)", direct_ot);
    push_formula_i64_cell(&mut xml, "F28", STYLE_NUM, "SUM(F9:F12)", direct_bal);
    push_empty_cell(&mut xml, "G28", STYLE_REMARK);
    xml.push_str("</row>");

    // Row 29: Day (light gray fill #F2F2F2)
    xml.push_str(r#"<row r="29" spans="2:7" ht="17.40" customHeight="1">"#);
    push_empty_cell(&mut xml, "B29", STYLE_SEC_MID);
    push_literal_str_cell(&mut xml, "C29", STYLE_GRAY_LABEL, "Day");
    push_formula_i64_cell(&mut xml, "D29", STYLE_GRAY_NUM, "D20", day_nw);
    push_formula_i64_cell(&mut xml, "E29", STYLE_GRAY_NUM, "SUM(E14:E19)", day_ot);
    push_formula_i64_cell(&mut xml, "F29", STYLE_GRAY_NUM, "SUM(F14:F19)", day_bal);
    push_empty_cell(&mut xml, "G29", STYLE_REMARK);
    xml.push_str("</row>");

    // Row 30: Night
    xml.push_str(r#"<row r="30" spans="2:7" ht="17.40" customHeight="1">"#);
    push_empty_cell(&mut xml, "B30", STYLE_SEC_MID);
    push_literal_str_cell(&mut xml, "C30", STYLE_POS, "Night");
    push_formula_i64_cell(&mut xml, "D30", STYLE_NUM, "D27", night_nw);
    push_formula_i64_cell(&mut xml, "E30", STYLE_NUM, "SUM(E21:E26)", night_ot);
    push_formula_i64_cell(&mut xml, "F30", STYLE_NUM, "SUM(F21:F26)", night_bal);
    push_empty_cell(&mut xml, "G30", STYLE_REMARK);
    xml.push_str("</row>");

    // Row 31: SUM (light gray fill #F2F2F2 + medium bottom border)
    xml.push_str(r#"<row r="31" spans="2:7" ht="17.40" customHeight="1" thickBot="1">"#);
    push_empty_cell(&mut xml, "B31", STYLE_SUM_BL);
    push_literal_str_cell(&mut xml, "C31", STYLE_SUM_LABEL, "SUM");
    push_formula_i64_cell(&mut xml, "D31", STYLE_SUM_NUM, "D28+D29+D30", total_nw);
    push_formula_i64_cell(&mut xml, "E31", STYLE_SUM_NUM, "SUM(E28:E30)", total_ot);
    push_formula_i64_cell(&mut xml, "F31", STYLE_SUM_NUM, "SUM(F28:F30)", total_bal);
    push_empty_cell(&mut xml, "G31", STYLE_SUM_REMARK);
    xml.push_str("</row>");

    // Row 32: OT Ratio E32 = IF(D31>0,E31/D31,0) formatted 0%
    xml.push_str(r#"<row r="32" spans="2:7">"#);
    push_formula_f64_cell(
        &mut xml,
        "E32",
        STYLE_PERCENT,
        "IF(D31>0,E31/D31,0)",
        ot_ratio,
    );
    push_empty_cell(&mut xml, "F32", STYLE_PERCENT);
    push_empty_cell(&mut xml, "G32", STYLE_PERCENT);
    xml.push_str("</row>");

    // Rows 33..=36: Legend footer (Tahoma 10pt Bold)
    const LEGEND_ROWS: &[(u32, &str)] = &[
        (33, "Annual leave : Permission leave"),
        (34, "Bal : Lack of manpower compared to TO"),
        (35, "Results : Actual number of employees absent"),
        (36, "Unexpected : Not Permission leave"),
    ];
    for &(row_num, text) in LEGEND_ROWS {
        let _ = write!(xml, r#"<row r="{row_num}" spans="2:7">"#);
        push_literal_str_cell(&mut xml, &format!("B{row_num}"), STYLE_LEGEND, text);
        xml.push_str("</row>");
    }

    xml.push_str("</sheetData>");
    xml.push_str(
        r#"<mergeCells count="4"><mergeCell ref="D2:E2"/><mergeCell ref="B4:B5"/><mergeCell ref="B7:C8"/><mergeCell ref="D7:G7"/></mergeCells>"#,
    );
    xml.push_str(
        r#"<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>"#,
    );
    xml.push_str(r#"<pageSetup paperSize="9" orientation="portrait"/>"#);
    xml.push_str("</worksheet>");
    xml
}

/// Builds a complete, standalone, zero-external-link `.xlsx` workbook matching
/// `Manpower control daily.xlsx` (sheet `summary`).
pub fn build_manpower_daily_xlsx(input: &ManpowerDailySheetInput) -> Result<Vec<u8>> {
    let (excel_serial, weekday) = iso_date_to_excel_serial_and_weekday(&input.date)?;
    let content_types = build_content_types_xml();
    let root_rels = build_root_rels_xml();
    let workbook = build_workbook_xml("summary");
    let workbook_rels = build_workbook_rels_xml();
    let styles = build_styles_xml();
    let sheet1 = build_manpower_sheet_xml(input, excel_serial, weekday);

    build_stored_zip_bytes([
        ("[Content_Types].xml", content_types.as_bytes()),
        ("_rels/.rels", root_rels.as_bytes()),
        ("xl/workbook.xml", workbook.as_bytes()),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_bytes()),
        ("xl/styles.xml", styles.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet1.as_bytes()),
    ])
}

/// Parses a `ManpowerDailySheetInput` from a JSON object (supports `rows` as either a
/// `{ rowKey: { nWorking, ot, remark } }` map or an array of `{ key, nWorking, ot, remark }`).
pub fn parse_manpower_daily_input(payload: &Value) -> Result<ManpowerDailySheetInput> {
    let obj = payload
        .as_object()
        .ok_or_else(|| anyhow!("Payload xuất Excel manpower_daily phải là JSON object."))?;

    let date = obj
        .get("date")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Thiếu trường 'date' (YYYY-MM-DD) để xuất Excel."))?
        .to_string();
    // Validate date early for clear error message.
    let _ = iso_date_to_excel_serial_and_weekday(&date)?;

    let dept = obj
        .get("dept")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("WH")
        .chars()
        .take(32)
        .collect::<String>();

    let day_shift_code = obj
        .get("dayShiftCode")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("B")
        .chars()
        .take(16)
        .collect::<String>();

    let night_shift_code = obj
        .get("nightShiftCode")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("A")
        .chars()
        .take(16)
        .collect::<String>();

    let vp_night_ot = json_to_i64(obj.get("vpNightOt")).unwrap_or(0);

    let mut rows = BTreeMap::new();
    if let Some(rows_val) = obj.get("rows") {
        if let Some(map) = rows_val.as_object() {
            for (k, v) in map {
                rows.insert(k.clone(), parse_row_input(v));
            }
        } else if let Some(arr) = rows_val.as_array() {
            for item in arr {
                if let Some(key) = item
                    .get("key")
                    .or_else(|| item.get("rowKey"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    rows.insert(key.to_string(), parse_row_input(item));
                }
            }
        }
    }

    Ok(ManpowerDailySheetInput {
        date,
        dept,
        day_shift_code,
        night_shift_code,
        vp_night_ot,
        rows,
    })
}

fn json_to_i64(v: Option<&Value>) -> Option<i64> {
    let val = v?;
    if let Some(n) = val.as_i64() {
        return Some(n);
    }
    if let Some(n) = val.as_u64() {
        return i64::try_from(n).ok();
    }
    if let Some(f) = val.as_f64() {
        if f.is_finite() {
            return Some(f.round() as i64);
        }
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if let Ok(n) = trimmed.parse::<i64>() {
            return Some(n);
        }
        if let Ok(f) = trimmed.parse::<f64>() {
            if f.is_finite() {
                return Some(f.round() as i64);
            }
        }
    }
    None
}

fn parse_row_input(v: &Value) -> ManpowerDailyRowInput {
    let n_working = json_to_i64(v.get("nWorking").or_else(|| v.get("n_working"))).unwrap_or(0);
    let ot = json_to_i64(v.get("ot")).unwrap_or(0);
    let remark = v
        .get("remark")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(2000)
        .collect::<String>();
    ManpowerDailyRowInput {
        n_working,
        ot,
        remark,
    }
}

fn col_index_to_letters(mut col_zero_based: usize) -> String {
    let mut chars = Vec::new();
    loop {
        let rem = col_zero_based % 26;
        chars.push((b'A' + rem as u8) as char);
        if col_zero_based < 26 {
            break;
        }
        col_zero_based = col_zero_based / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

/// Maximum uncompressed worksheet XML size permitted during generic `.xlsx` table generation (10 MiB).
pub const MAX_XLSX_WORKSHEET_XML_BYTES: usize = 10 * 1024 * 1024;

fn sanitize_sheet_name(raw: &str) -> String {
    let filtered: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\\' | '/' | '?' | '*' | '[' | ']' | ':'))
        .collect();
    let trimmed = filtered.trim_matches(|c: char| c.is_whitespace() || c == '\'');
    let capped: String = trimmed.chars().take(31).collect();
    let final_name = capped.trim_matches(|c: char| c.is_whitespace() || c == '\'');
    if final_name.is_empty() {
        "Sheet1".to_string()
    } else {
        final_name.to_string()
    }
}

/// Builds a clean generic single-sheet `.xlsx` table for `{ template: "table", sheetName?, headers, rows }`.
pub fn build_simple_table_xlsx(
    sheet_name: &str,
    headers: &[String],
    rows: &[Vec<Value>],
) -> Result<Vec<u8>> {
    build_simple_table_xlsx_with_limit(sheet_name, headers, rows, MAX_XLSX_WORKSHEET_XML_BYTES)
}

fn build_simple_table_xlsx_with_limit(
    sheet_name: &str,
    headers: &[String],
    rows: &[Vec<Value>],
    max_xml_bytes: usize,
) -> Result<Vec<u8>> {
    let safe_sheet = sanitize_sheet_name(sheet_name);
    let mut xml = String::with_capacity(4096);
    xml.push_str(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#);
    xml.push('\n');
    xml.push_str(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
    );
    xml.push_str("<sheetData>");

    let mut row_num: u32 = 1;
    if !headers.is_empty() {
        let _ = write!(xml, r#"<row r="{row_num}">"#);
        for (c_idx, h) in headers.iter().enumerate() {
            let cell_ref = format!("{}{row_num}", col_index_to_letters(c_idx));
            push_user_str_cell(&mut xml, &cell_ref, STYLE_HDR_COL, STYLE_REMARK_QUOTED, h);
            if xml.len() > max_xml_bytes {
                bail!("Dữ liệu xuất Excel (.xlsx) vượt quá giới hạn dung lượng tối đa.");
            }
        }
        xml.push_str("</row>");
        row_num += 1;
    }

    for row in rows {
        if xml.len() > max_xml_bytes {
            bail!("Dữ liệu xuất Excel (.xlsx) vượt quá giới hạn dung lượng tối đa.");
        }
        let _ = write!(xml, r#"<row r="{row_num}">"#);
        for (c_idx, val) in row.iter().enumerate() {
            let cell_ref = format!("{}{row_num}", col_index_to_letters(c_idx));
            match val {
                Value::Null => push_empty_cell(&mut xml, &cell_ref, STYLE_POS),
                Value::Number(n) => {
                    if let Some(i) = n.as_i64() {
                        push_num_cell(&mut xml, &cell_ref, STYLE_NUM, i);
                    } else if let Some(f) = n.as_f64().filter(|f| f.is_finite()) {
                        let _ = write!(xml, r#"<c r="{cell_ref}" s="{STYLE_POS}"><v>{f}</v></c>"#);
                    } else {
                        push_empty_cell(&mut xml, &cell_ref, STYLE_POS);
                    }
                }
                Value::Bool(b) => {
                    push_literal_str_cell(
                        &mut xml,
                        &cell_ref,
                        STYLE_POS,
                        if *b { "TRUE" } else { "FALSE" },
                    );
                }
                Value::String(s) => {
                    push_user_str_cell(&mut xml, &cell_ref, STYLE_REMARK, STYLE_REMARK_QUOTED, s);
                }
                other => {
                    let s = serde_json::to_string(other).unwrap_or_default();
                    push_user_str_cell(&mut xml, &cell_ref, STYLE_REMARK, STYLE_REMARK_QUOTED, &s);
                }
            }
            if xml.len() > max_xml_bytes {
                bail!("Dữ liệu xuất Excel (.xlsx) vượt quá giới hạn dung lượng tối đa.");
            }
        }
        xml.push_str("</row>");
        row_num += 1;
    }

    xml.push_str("</sheetData></worksheet>");
    if xml.len() > max_xml_bytes {
        bail!("Dữ liệu xuất Excel (.xlsx) vượt quá giới hạn dung lượng tối đa.");
    }

    let content_types = build_content_types_xml();
    let root_rels = build_root_rels_xml();
    let workbook = build_workbook_xml(&safe_sheet);
    let workbook_rels = build_workbook_rels_xml();
    let styles = build_styles_xml();

    build_stored_zip_bytes([
        ("[Content_Types].xml", content_types.as_bytes()),
        ("_rels/.rels", root_rels.as_bytes()),
        ("xl/workbook.xml", workbook.as_bytes()),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_bytes()),
        ("xl/styles.xml", styles.as_bytes()),
        ("xl/worksheets/sheet1.xml", xml.as_bytes()),
    ])
}

/// Dispatches `ui.exportXlsx` RPC parameters into validated `.xlsx` bytes.
pub fn build_xlsx_from_rpc_params(params: &Value) -> Result<Vec<u8>> {
    let payload = params.get("payload").unwrap_or(params);
    let template = payload
        .get("template")
        .or_else(|| params.get("template"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    if template.eq_ignore_ascii_case("manpower_daily")
        || (template.is_empty() && payload.get("date").is_some())
    {
        let input = parse_manpower_daily_input(payload)?;
        return build_manpower_daily_xlsx(&input);
    }

    if template.eq_ignore_ascii_case("table")
        || (template.is_empty()
            && (payload.get("headers").is_some() || payload.get("rows").is_some()))
    {
        let sheet_name = payload
            .get("sheetName")
            .and_then(Value::as_str)
            .unwrap_or("Sheet1");
        let headers: Vec<String> = payload
            .get("headers")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        Value::Null => String::new(),
                        other => other.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let rows: Vec<Vec<Value>> = payload
            .get("rows")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|row| match row.as_array() {
                        Some(cells) => cells.clone(),
                        None => vec![row.clone()],
                    })
                    .collect()
            })
            .unwrap_or_default();
        if headers.is_empty() && rows.is_empty() {
            bail!("Thiếu dữ liệu headers/rows để xuất tệp Excel (.xlsx).");
        }
        return build_simple_table_xlsx(sheet_name, &headers, &rows);
    }

    bail!("Mẫu xuất Excel không được hỗ trợ: '{template}'")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::package::crc32_ieee;
    use serde_json::json;

    /// Minimal ZIP reader verifying LFH, Central Directory, EOCD, and IEEE CRC-32 of every part.
    fn extract_stored_zip(zip: &[u8]) -> BTreeMap<String, String> {
        assert!(zip.len() >= 22, "zip too short");
        let eocd = zip
            .windows(4)
            .rposition(|w| w == [0x50, 0x4B, 0x05, 0x06])
            .expect("missing EOCD");
        let total_entries = u16::from_le_bytes([zip[eocd + 10], zip[eocd + 11]]) as usize;
        let cd_size = u32::from_le_bytes([
            zip[eocd + 12],
            zip[eocd + 13],
            zip[eocd + 14],
            zip[eocd + 15],
        ]) as usize;
        let cd_offset = u32::from_le_bytes([
            zip[eocd + 16],
            zip[eocd + 17],
            zip[eocd + 18],
            zip[eocd + 19],
        ]) as usize;
        assert_eq!(cd_offset + cd_size, eocd);

        let mut out = BTreeMap::new();
        let mut cursor = cd_offset;
        for _ in 0..total_entries {
            assert_eq!(&zip[cursor..cursor + 4], &[0x50, 0x4B, 0x01, 0x02]);
            let method = u16::from_le_bytes([zip[cursor + 10], zip[cursor + 11]]);
            assert_eq!(method, 0, "expected STORED method");
            let expected_crc = u32::from_le_bytes([
                zip[cursor + 16],
                zip[cursor + 17],
                zip[cursor + 18],
                zip[cursor + 19],
            ]);
            let comp_len = u32::from_le_bytes([
                zip[cursor + 20],
                zip[cursor + 21],
                zip[cursor + 22],
                zip[cursor + 23],
            ]) as usize;
            let uncomp_len = u32::from_le_bytes([
                zip[cursor + 24],
                zip[cursor + 25],
                zip[cursor + 26],
                zip[cursor + 27],
            ]) as usize;
            assert_eq!(comp_len, uncomp_len);
            let name_len = u16::from_le_bytes([zip[cursor + 28], zip[cursor + 29]]) as usize;
            let extra_len = u16::from_le_bytes([zip[cursor + 30], zip[cursor + 31]]) as usize;
            let comment_len = u16::from_le_bytes([zip[cursor + 32], zip[cursor + 33]]) as usize;
            let lfh_offset = u32::from_le_bytes([
                zip[cursor + 42],
                zip[cursor + 43],
                zip[cursor + 44],
                zip[cursor + 45],
            ]) as usize;

            let name = std::str::from_utf8(&zip[cursor + 46..cursor + 46 + name_len])
                .expect("utf8 zip name")
                .to_string();
            cursor += 46 + name_len + extra_len + comment_len;

            assert_eq!(&zip[lfh_offset..lfh_offset + 4], &[0x50, 0x4B, 0x03, 0x04]);
            let lfh_name_len =
                u16::from_le_bytes([zip[lfh_offset + 26], zip[lfh_offset + 27]]) as usize;
            let lfh_extra_len =
                u16::from_le_bytes([zip[lfh_offset + 28], zip[lfh_offset + 29]]) as usize;
            let data_start = lfh_offset + 30 + lfh_name_len + lfh_extra_len;
            let data = &zip[data_start..data_start + comp_len];
            assert_eq!(crc32_ieee(data), expected_crc, "CRC mismatch for {name}");
            let text = std::str::from_utf8(data).expect("utf8 xml").to_string();
            out.insert(name, text);
        }
        assert_eq!(cursor, eocd);
        out
    }

    /// Strict balanced-tag XML well-formedness checker for generated OpenXML parts.
    fn assert_well_formed_xml(part_name: &str, xml: &str) {
        assert!(
            xml.starts_with(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#),
            "{part_name}: missing XML declaration"
        );
        assert!(
            !xml.chars()
                .any(|c| c != '\t' && c != '\n' && c != '\r' && (c as u32) < 0x20),
            "{part_name}: contains illegal XML control char"
        );
        let mut stack: Vec<String> = Vec::new();
        let bytes = xml.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'<' {
                let end = xml[i..]
                    .find('>')
                    .map(|rel| i + rel)
                    .unwrap_or_else(|| panic!("{part_name}: unclosed '<' at {i}"));
                let tag_body = &xml[i + 1..end];
                if !tag_body.starts_with('?') && !tag_body.starts_with('!') {
                    if let Some(close_name) = tag_body.strip_prefix('/') {
                        let popped = stack.pop().unwrap_or_else(|| {
                            panic!("{part_name}: unexpected closing </{close_name}>")
                        });
                        assert_eq!(
                            popped, close_name,
                            "{part_name}: mismatched closing tag </{close_name}> for <{popped}>"
                        );
                    } else {
                        let self_closing = tag_body.ends_with('/');
                        let name = tag_body
                            .trim_end_matches('/')
                            .split_whitespace()
                            .next()
                            .unwrap_or("");
                        assert!(!name.is_empty(), "{part_name}: empty tag name");
                        if !self_closing {
                            stack.push(name.to_string());
                        }
                    }
                }
                i = end + 1;
            } else {
                i += 1;
            }
        }
        assert!(
            stack.is_empty(),
            "{part_name}: unclosed XML tags: {stack:?}"
        );
    }

    #[test]
    fn excel_date_serial_and_weekday_match_template_and_validate_leap_years() {
        // Exact match with `J:\litechat\Manpower control daily.xlsx` (`2026-12-03` = Thu)
        assert_eq!(
            iso_date_to_excel_serial_and_weekday("2026-12-03").unwrap(),
            (46359, 5)
        );
        // 1970-01-01 = Thu = 25569
        assert_eq!(
            iso_date_to_excel_serial_and_weekday("1970-01-01").unwrap(),
            (25569, 5)
        );
        // Leap day 2024-02-29 = Thu
        assert_eq!(
            iso_date_to_excel_serial_and_weekday("2024-02-29").unwrap().1,
            5
        );
        // Sunday 2026-12-06 -> weekday 1
        assert_eq!(
            iso_date_to_excel_serial_and_weekday("2026-12-06").unwrap().1,
            1
        );
        // Invalid leap day rejected
        assert!(iso_date_to_excel_serial_and_weekday("2025-02-29").is_err());
        assert!(iso_date_to_excel_serial_and_weekday("not-a-date").is_err());
    }

    #[test]
    fn manpower_daily_xlsx_matches_template_layout_formulas_styles_and_cached_totals() {
        let mut rows = BTreeMap::new();
        // Exact figures from `J:\litechat\Manpower control daily.xlsx`
        rows.insert(
            "direct_fse".into(),
            ManpowerDailyRowInput {
                n_working: 1,
                ot: 0,
                remark: String::new(),
            },
        );
        rows.insert(
            "direct_tl".into(),
            ManpowerDailyRowInput {
                n_working: 1,
                ot: 0,
                remark: String::new(),
            },
        );
        rows.insert(
            "direct_pl".into(),
            ManpowerDailyRowInput {
                n_working: 2,
                ot: 0,
                remark: String::new(),
            },
        );
        rows.insert(
            "direct_staff".into(),
            ManpowerDailyRowInput {
                n_working: 9,
                ot: 5,
                remark: "1. Check closing invt ERP\n1. Check shortage\n1. Request out scrap\n1. Check FOC"
                    .into(),
            },
        );
        rows.insert(
            "day_sl".into(),
            ManpowerDailyRowInput {
                n_working: 2,
                ot: 2,
                remark: String::new(),
            },
        );
        rows.insert(
            "day_shl".into(),
            ManpowerDailyRowInput {
                n_working: 5,
                ot: 4,
                remark: "1. Receive MAT LG\n1. DS nad\n1. Prepare return MAT\n1. Rom copy".into(),
            },
        );
        rows.insert(
            "day_driver".into(),
            ManpowerDailyRowInput {
                n_working: 1,
                ot: 1,
                remark: "Transport MAT".into(),
            },
        );
        rows.insert(
            "day_line_op".into(),
            ManpowerDailyRowInput {
                n_working: 26,
                ot: 6,
                remark: "1. Rom\n1. Receive MAT LG\n6. Prepare kitting MAT".into(),
            },
        );
        rows.insert(
            "night_sl".into(),
            ManpowerDailyRowInput {
                n_working: 1,
                ot: 1,
                remark: "Control WH".into(),
            },
        );
        rows.insert(
            "night_shl".into(),
            ManpowerDailyRowInput {
                n_working: 4,
                ot: 2,
                remark: "1. Prepare MAT\n1. Rom copy".into(),
            },
        );
        rows.insert(
            "night_driver".into(),
            ManpowerDailyRowInput {
                n_working: 1,
                ot: 0,
                remark: String::new(),
            },
        );
        rows.insert(
            "night_line_op".into(),
            ManpowerDailyRowInput {
                n_working: 23,
                ot: 6,
                remark: "1. rom\n4. Prepare MAT , IC , Bare PCB".into(),
            },
        );

        let input = ManpowerDailySheetInput {
            date: "2026-12-03".into(),
            dept: "WH".into(),
            day_shift_code: "B".into(),
            night_shift_code: "A".into(),
            vp_night_ot: 0,
            rows,
        };

        let bytes = build_manpower_daily_xlsx(&input).expect("build xlsx");
        let parts = extract_stored_zip(&bytes);

        // Exact 6 standalone OpenXML parts, ZERO externalLinks
        assert_eq!(parts.len(), 6);
        for required in [
            "[Content_Types].xml",
            "_rels/.rels",
            "xl/workbook.xml",
            "xl/_rels/workbook.xml.rels",
            "xl/styles.xml",
            "xl/worksheets/sheet1.xml",
        ] {
            let content = parts.get(required).expect("missing required OpenXML part");
            assert_well_formed_xml(required, content);
            assert!(
                !content.contains("externalLink") && !content.contains("externalReference"),
                "{required} must have zero external links"
            );
        }

        let wb = &parts["xl/workbook.xml"];
        assert!(wb.contains(r#"name="summary""#));

        let styles = &parts["xl/styles.xml"];
        assert!(styles.contains(r#"name val="Tahoma""#));
        assert!(styles.contains(r#"rgb="FFF2F2F2""#));
        assert!(styles.contains(r#"rgb="FFDCE6F1""#));
        assert!(styles.contains(r#"0_ ;[Red]\-0\ "#));
        assert!(styles.contains(r#"formatCode="aaa""#));
        assert!(styles.contains(r#"quotePrefix="1""#));

        let sheet = &parts["xl/worksheets/sheet1.xml"];
        // Merged cells
        assert!(sheet.contains(r#"<mergeCell ref="D2:E2"/>"#));
        assert!(sheet.contains(r#"<mergeCell ref="B4:B5"/>"#));
        assert!(sheet.contains(r#"<mergeCell ref="B7:C8"/>"#));
        assert!(sheet.contains(r#"<mergeCell ref="D7:G7"/>"#));

        // Top summary formulas & cached values
        assert!(sheet.contains(r#"<c r="D2" s="2"><v>46359</v></c>"#));
        assert!(sheet.contains(r#"<c r="D4" s="9"><f>+E20</f><v>13</v></c>"#));
        assert!(sheet.contains(r#"<c r="E4" s="9"><f>+E27</f><v>9</v></c>"#));
        assert!(sheet.contains(r#"<c r="D5" s="9"><f>+E13</f><v>5</v></c>"#));
        assert!(sheet.contains(r#"<c r="E5" s="9"><v>0</v></c>"#));
        assert!(sheet.contains(r#"<c r="D7" s="15"><f>WEEKDAY(D2)</f><v>5</v></c>"#));

        // Bal formula & cached red negative value
        assert!(sheet.contains(r#"<c r="F9" s="24"><f>E9-D9</f><v>-1</v></c>"#));
        assert!(sheet.contains(r#"<c r="F17" s="24"><f>E17-D17</f><v>-20</v></c>"#));
        assert!(sheet.contains(r#"<c r="F24" s="24"><f>E24-D24</f><v>-17</v></c>"#));

        // Subtotals (soft blue style 28)
        assert!(sheet.contains(r#"<c r="D13" s="28"><f>SUM(D9:D12)</f><v>13</v></c>"#));
        assert!(sheet.contains(r#"<c r="E13" s="28"><f>SUM(E9:E12)</f><v>5</v></c>"#));
        assert!(sheet.contains(r#"<c r="F13" s="28"><f>SUM(F9:F12)</f><v>-8</v></c>"#));
        assert!(sheet.contains(r#"<c r="D20" s="28"><f>SUM(D14:D19)</f><v>34</v></c>"#));
        assert!(sheet.contains(r#"<c r="E20" s="28"><f>SUM(E14:E19)</f><v>13</v></c>"#));
        assert!(sheet.contains(r#"<c r="F20" s="28"><f>SUM(F14:F19)</f><v>-21</v></c>"#));
        assert!(sheet.contains(r#"<c r="D27" s="28"><f>SUM(D21:D26)</f><v>29</v></c>"#));
        assert!(sheet.contains(r#"<c r="E27" s="28"><f>SUM(E21:E26)</f><v>9</v></c>"#));
        assert!(sheet.contains(r#"<c r="F27" s="28"><f>SUM(F21:F26)</f><v>-20</v></c>"#));

        // TOTAL & SUM & OT%
        assert!(sheet.contains(r#"<c r="D28" s="24"><f>D13</f><v>13</v></c>"#));
        assert!(sheet.contains(r#"<c r="D29" s="30"><f>D20</f><v>34</v></c>"#));
        assert!(sheet.contains(r#"<c r="D30" s="24"><f>D27</f><v>29</v></c>"#));
        assert!(sheet.contains(r#"<c r="D31" s="33"><f>D28+D29+D30</f><v>76</v></c>"#));
        assert!(sheet.contains(r#"<c r="E31" s="33"><f>SUM(E28:E30)</f><v>27</v></c>"#));
        assert!(sheet.contains(r#"<c r="F31" s="33"><f>SUM(F28:F30)</f><v>-49</v></c>"#));
        assert!(sheet.contains(r#"<c r="E32" s="35"><f>IF(D31&gt;0,E31/D31,0)</f><v>0.35526315789473684</v></c>"#));

        // Legend rows 33..=36
        assert!(sheet.contains("Annual leave : Permission leave"));
        assert!(sheet.contains("Bal : Lack of manpower compared to TO"));
        assert!(sheet.contains("Results : Actual number of employees absent"));
        assert!(sheet.contains("Unexpected : Not Permission leave"));

        // Multiline remark row 12 has expanded row height (> 16.95)
        assert!(sheet.contains(r#"<row r="12" spans="2:7" ht="55.20" customHeight="1">"#));
    }

    #[test]
    fn formula_injection_and_xml_special_chars_are_neutralized_with_quote_prefix() {
        let mut rows = BTreeMap::new();
        rows.insert(
            "direct_fse".into(),
            ManpowerDailyRowInput {
                n_working: 0,
                ot: 0,
                remark: "=CMD|' /C calc'!A0 & <script>".into(),
            },
        );
        rows.insert(
            "day_sl".into(),
            ManpowerDailyRowInput {
                n_working: 0,
                ot: 0,
                remark: "+SUM(A1:A5)".into(),
            },
        );
        rows.insert(
            "day_shl".into(),
            ManpowerDailyRowInput {
                n_working: 0,
                ot: 0,
                remark: "-1+1".into(),
            },
        );
        rows.insert(
            "night_sl".into(),
            ManpowerDailyRowInput {
                n_working: 0,
                ot: 0,
                remark: "@HYPERLINK(\"http://evil\")".into(),
            },
        );
        rows.insert(
            "night_shl".into(),
            ManpowerDailyRowInput {
                n_working: 0,
                ot: 0,
                remark: "\t=1+2\u{0000}\u{0007}".into(),
            },
        );
        rows.insert(
            "night_driver".into(),
            ManpowerDailyRowInput {
                n_working: 0,
                ot: 0,
                remark: "\r=2+3".into(),
            },
        );

        let input = ManpowerDailySheetInput {
            date: "2026-12-03".into(),
            dept: "=WH".into(),
            day_shift_code: "+B".into(),
            night_shift_code: "@A".into(),
            vp_night_ot: 0,
            rows,
        };

        let bytes = build_manpower_daily_xlsx(&input).expect("build hardened xlsx");
        let parts = extract_stored_zip(&bytes);
        let sheet = &parts["xl/worksheets/sheet1.xml"];
        assert_well_formed_xml("xl/worksheets/sheet1.xml", sheet);

        // Quoted styles (`quotePrefix="1"`) applied + leading `'` prefix + XML-escaped `<` `&` `"`
        assert!(sheet.contains(
            r#"<c r="B4" s="7" t="inlineStr"><is><t xml:space="preserve">'=WH</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="B7" s="11" t="inlineStr"><is><t xml:space="preserve">'=WH</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="B15" s="21" t="inlineStr"><is><t xml:space="preserve">'+B</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="B22" s="21" t="inlineStr"><is><t xml:space="preserve">'@A</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="G9" s="26" t="inlineStr"><is><t xml:space="preserve">'=CMD|' /C calc'!A0 &amp; &lt;script&gt;</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="G14" s="26" t="inlineStr"><is><t xml:space="preserve">'+SUM(A1:A5)</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="G15" s="26" t="inlineStr"><is><t xml:space="preserve">'-1+1</t></is></c>"#
        ));
        assert!(sheet.contains(
            r#"<c r="G21" s="26" t="inlineStr"><is><t xml:space="preserve">'@HYPERLINK(&quot;http://evil&quot;)</t></is></c>"#
        ));
        assert!(sheet.contains(
            "<c r=\"G22\" s=\"26\" t=\"inlineStr\"><is><t xml:space=\"preserve\">'\t=1+2</t></is></c>"
        ));
        assert!(sheet.contains(
            "<c r=\"G23\" s=\"26\" t=\"inlineStr\"><is><t xml:space=\"preserve\">'\n=2+3</t></is></c>"
        ));
        // Zero total N Working -> safe 0 cached value in E32 (no NaN / #DIV/0!)
        assert!(sheet.contains(r#"<c r="E32" s="35"><f>IF(D31&gt;0,E31/D31,0)</f><v>0</v></c>"#));
    }

    #[test]
    fn rpc_dispatcher_and_filename_sanitizer_work_for_manpower_and_table() {
        let rpc_params = json!({
            "filename": "Manpower_control_daily_2026-12-03.xlsx",
            "payload": {
                "template": "manpower_daily",
                "date": "2026-12-03",
                "dept": "WH",
                "dayShiftCode": "B",
                "nightShiftCode": "A",
                "vpNightOt": 2,
                "rows": [
                    { "key": "direct_fse", "nWorking": 3, "ot": 1, "remark": "OK" }
                ]
            }
        });
        let bytes = build_xlsx_from_rpc_params(&rpc_params).expect("dispatch manpower_daily");
        let parts = extract_stored_zip(&bytes);
        let sheet = &parts["xl/worksheets/sheet1.xml"];
        assert!(sheet.contains(r#"<c r="E5" s="9"><v>2</v></c>"#));
        assert!(sheet.contains(r#"<c r="F9" s="24"><f>E9-D9</f><v>-2</v></c>"#));

        let table_params = json!({
            "payload": {
                "template": "table",
                "sheetName": "Báo cáo/OT",
                "headers": ["Tên", "Giờ"],
                "rows": [["An", 2], ["=Evil", 3]]
            }
        });
        let table_bytes = build_xlsx_from_rpc_params(&table_params).expect("dispatch table");
        let table_parts = extract_stored_zip(&table_bytes);
        assert_well_formed_xml("xl/worksheets/sheet1.xml", &table_parts["xl/worksheets/sheet1.xml"]);
        assert!(table_parts["xl/worksheets/sheet1.xml"].contains("'=Evil"));

        assert_eq!(
            sanitize_xlsx_filename("Manpower_2026-12-03"),
            "Manpower_2026-12-03.xlsx"
        );
        assert_eq!(
            sanitize_xlsx_filename("../../evil<report>?.xlsx"),
            "evil_report__.xlsx"
        );
        assert_eq!(sanitize_xlsx_filename("   "), "teza-export.xlsx");

        // P2-1: Excel rejects leading/trailing apostrophes in sheet names (including at 31-char cap)
        assert_eq!(sanitize_sheet_name("'Báo cáo/OT'"), "Báo cáoOT");
        assert_eq!(sanitize_sheet_name("'''   '''"), "Sheet1");
        assert_eq!(
            sanitize_sheet_name(&format!("{}'extra", "a".repeat(30))),
            "a".repeat(30)
        );

        // P2-1: generic table builder bails early when XML exceeds byte budget
        let oversized_rows: Vec<Vec<Value>> = (0..50)
            .map(|i| vec![json!(format!("Row {i}: {}", "x".repeat(64)))])
            .collect();
        assert!(
            build_simple_table_xlsx_with_limit("Test", &["Col".into()], &oversized_rows, 1024)
                .is_err()
        );
    }
}
