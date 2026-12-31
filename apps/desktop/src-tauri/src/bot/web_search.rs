//! Safe, read-only real-time Internet search for Bot queries (PII-scrubbed, bounded timeout).
use std::time::Duration;
use zalo_core::chat::strip_vi_accents;

use super::guard::scrub_web_query;

#[derive(Clone, Debug)]
pub(crate) struct WebSearchHit {
    pub title: String,
    pub snippet: String,
    pub url: String,
}

pub(crate) fn needs_web_search(text: &str) -> bool {
    let lower = strip_vi_accents(text).to_lowercase();
    const WEB_CUES: &[&str] = &[
        "hom nay",
        "moi nhat",
        "hien tai",
        "gia vang",
        "ty gia",
        "thoi tiet",
        "tin tuc",
        "tra cuu",
        "tim tren mang",
        "search",
        "google",
        "chung khoan",
        "bitcoin",
        "btc",
        "usd",
        "phien ban moi",
        "lich thi dau",
        "ket qua bong da",
        "gia xang",
        "luat moi",
        "2026",
        "2027",
        "latest",
        "weather",
        "news",
        "price",
    ];
    WEB_CUES.iter().any(|k| lower.contains(k))
}

pub(crate) async fn search_web_snippets(raw_query: &str, max_hits: usize) -> Vec<WebSearchHit> {
    let query = scrub_web_query(raw_query);
    if query.trim().len() < 3 {
        return Vec::new();
    }
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(7))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) TezaBot/1.0")
        .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let url = format!(
        "https://html.duckduckgo.com/html/?q={}",
        url_encode(&query)
    );
    let Ok(resp) = client.get(&url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(body) = resp.text().await else {
        return Vec::new();
    };
    parse_ddg_html(&body, max_hits.clamp(1, 6))
}

pub(crate) fn format_web_hits_for_prompt(hits: &[WebSearchHit]) -> String {
    if hits.is_empty() {
        return String::new();
    }
    let mut out = String::from("[Kết quả tra cứu Internet thời gian thực]\n");
    for (idx, h) in hits.iter().enumerate() {
        out.push_str(&format!("{}. {} — {}\n   Nguồn: {}\n", idx + 1, h.title, h.snippet, h.url));
    }
    out
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn decode_html_entities(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
}

fn strip_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    decode_html_entities(&out)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn parse_ddg_html(html: &str, max_hits: usize) -> Vec<WebSearchHit> {
    let mut hits = Vec::new();
    let mut cursor = html;
    while hits.len() < max_hits {
        let Some(pos) = cursor.find("class=\"result__a\"") else {
            break;
        };
        let slice = &cursor[pos..];
        let href = extract_attr_before(cursor, pos, "href=\"")
            .or_else(|| extract_attr_after(slice, "href=\""))
            .unwrap_or_default();
        let clean_url = extract_ddg_target_url(&href);

        let title = slice
            .find('>')
            .and_then(|s| slice[s + 1..].find("</a>").map(|e| strip_tags(&slice[s + 1..s + 1 + e])))
            .unwrap_or_default();

        let next_chunk_end = slice[16..]
            .find("class=\"result__a\"")
            .map(|n| n + 16)
            .unwrap_or(slice.len());
        let block = &slice[..next_chunk_end];
        let snippet = block
            .find("class=\"result__snippet\"")
            .and_then(|sp| {
                let s2 = &block[sp..];
                let gt = s2.find('>')?;
                let body = &s2[gt + 1..];
                let end = body
                    .find("</a>")
                    .or_else(|| body.find("</div>"))
                    .unwrap_or_else(|| floor_char_boundary(body, body.len().min(400)));
                Some(strip_tags(&body[..end]))
            })
            .unwrap_or_default();

        if !title.is_empty() && !snippet.is_empty() {
            hits.push(WebSearchHit {
                title: title.chars().take(120).collect(),
                snippet: snippet.chars().take(260).collect(),
                url: clean_url.chars().take(200).collect(),
            });
        }
        cursor = &slice[next_chunk_end.min(slice.len())..];
    }
    hits
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn extract_attr_before(full: &str, pos: usize, attr: &str) -> Option<String> {
    let start = ceil_char_boundary(full, pos.saturating_sub(240));
    let end_pos = floor_char_boundary(full, pos);
    if start >= end_pos {
        return None;
    }
    let prefix = &full[start..end_pos];
    let idx = prefix.rfind(attr)?;
    let rest = &prefix[idx + attr.len()..];
    let end = rest.find('"')?;
    Some(decode_html_entities(&rest[..end]))
}

fn extract_attr_after(slice: &str, attr: &str) -> Option<String> {
    let head = &slice[..floor_char_boundary(slice, 300)];
    let idx = head.find(attr)?;
    let rest = &head[idx + attr.len()..];
    let end = rest.find('"')?;
    Some(decode_html_entities(&rest[..end]))
}

fn extract_ddg_target_url(raw: &str) -> String {
    if let Some(idx) = raw.find("uddg=") {
        let rest = &raw[idx + 5..];
        let encoded = rest.split('&').next().unwrap_or(rest);
        return percent_decode(encoded);
    }
    if raw.starts_with("//") {
        return format!("https:{raw}");
    }
    raw.to_string()
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ddg_html_results_and_detects_web_queries() {
        assert!(needs_web_search("Giá vàng SJC hôm nay bao nhiêu?"));
        assert!(!needs_web_search("ok cảm ơn anh nhiều nha"));
        let sample = r#"
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fgold">Giá vàng &amp; tin mới</a>
            <a class="result__snippet">Giá vàng hôm nay tăng nhẹ tại Hà Nội.</a>
        "#;
        let hits = parse_ddg_html(sample, 3);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Giá vàng & tin mới");
        assert_eq!(hits[0].url, "https://example.com/gold");
        assert!(hits[0].snippet.contains("tăng nhẹ"));

        // Dense multi-byte Vietnamese UTF-8 crossing 240/300/400 byte boundaries must never panic.
        let vi_pad = "Tiếng Việt có dấu rất nhiều ký tự đặc biệt ữ ệ ộ ặ ".repeat(12);
        let vi_html = format!(
            "{vi_pad}<a href=\"https://vnexpress.net/gia\" class=\"result__a\">Giá vàng hôm nay</a><div class=\"result__snippet\">{vi_pad}"
        );
        let vi_hits = parse_ddg_html(&vi_html, 4);
        assert_eq!(vi_hits.len(), 1);
    }
}
