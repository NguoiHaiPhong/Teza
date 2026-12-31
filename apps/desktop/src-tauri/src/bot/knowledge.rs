//! Phase 3 Role-Scoped Local Knowledge Pack reader (strictly read-only, isolated per role).
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use zalo_core::chat::strip_vi_accents;

const MAX_FILES: usize = 64;
const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_TOTAL_SNIPPET_CHARS: usize = 2800;

#[derive(Clone, Debug)]
pub(crate) struct KnowledgeHit {
    pub source_file: String,
    pub snippet: String,
    pub score: usize,
}

fn is_supported_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "md" | "txt" | "csv" | "json" | "log" | "yaml" | "yml"
            )
        })
        .unwrap_or(false)
}

fn collect_files(root: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 3 || out.len() >= MAX_FILES {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= MAX_FILES {
            break;
        }
        let path = entry.path();
        let Ok(canon) = std::fs::canonicalize(&path) else {
            continue;
        };
        if !canon.starts_with(root) {
            continue;
        }
        if canon.is_dir() {
            collect_files(root, &canon, depth + 1, out);
        } else if canon.is_file() && is_supported_ext(&canon) {
            if let Ok(meta) = std::fs::metadata(&canon) {
                if meta.len() > 0 && meta.len() <= MAX_FILE_BYTES {
                    out.push(canon);
                }
            }
        }
    }
}

fn tokenize(raw: &str) -> HashSet<String> {
    strip_vi_accents(raw)
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 2)
        .map(str::to_string)
        .collect()
}

pub(crate) fn search_knowledge_dir(dir_raw: &str, query: &str, max_hits: usize) -> Vec<KnowledgeHit> {
    let trimmed = dir_raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(root) = std::fs::canonicalize(Path::new(trimmed)) else {
        return Vec::new();
    };
    if !root.is_dir() {
        return Vec::new();
    }
    let query_tokens = tokenize(query);
    if query_tokens.is_empty() {
        return Vec::new();
    }

    let mut files = Vec::new();
    collect_files(&root, &root, 0, &mut files);

    let mut scored: Vec<KnowledgeHit> = Vec::new();
    for file in files {
        let Ok(content) = std::fs::read_to_string(&file) else {
            continue;
        };
        let rel = file
            .strip_prefix(&root)
            .unwrap_or(&file)
            .to_string_lossy()
            .into_owned();
        let file_tokens = tokenize(&rel);
        let file_bonus = query_tokens.intersection(&file_tokens).count() * 2;

        // Split by blank lines into semantic paragraphs/sections.
        for block in content.split("\n\n") {
            let clean = block.trim();
            if clean.is_empty() {
                continue;
            }
            let block_tokens = tokenize(clean);
            let overlap = query_tokens.intersection(&block_tokens).count() + file_bonus;
            if overlap > 0 {
                scored.push(KnowledgeHit {
                    source_file: rel.clone(),
                    snippet: clean.chars().take(650).collect(),
                    score: overlap,
                });
            }
        }
    }

    scored.sort_by_key(|a| std::cmp::Reverse(a.score));
    let mut selected = Vec::new();
    let mut total_chars = 0;
    for hit in scored {
        if selected.len() >= max_hits.clamp(1, 6) {
            break;
        }
        if total_chars + hit.snippet.len() > MAX_TOTAL_SNIPPET_CHARS && !selected.is_empty() {
            break;
        }
        total_chars += hit.snippet.len();
        selected.push(hit);
    }
    selected
}

pub(crate) fn format_knowledge_hits_for_prompt(hits: &[KnowledgeHit]) -> String {
    if hits.is_empty() {
        return String::new();
    }
    let mut out = String::from("[Tài liệu nội bộ của vai trò này — chỉ dùng thông tin xác thực dưới đây]\n");
    for h in hits {
        out.push_str(&format!("- ({}) {}\n", h.source_file, h.snippet));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_vietnamese_knowledge_accent_insensitively() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("teza-kb-test-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("bang_gia.md"),
            "## Gói bảo hành\nBảo hành 12 tháng 1 đổi 1 cho sản phẩm lỗi nhà sản xuất.\n\n## Giao hàng\nMiễn phí nội thành Hải Phòng cho đơn từ 500k.",
        )
        .unwrap();

        let hits = search_knowledge_dir(dir.to_str().unwrap(), "chinh sach bao hanh may thang", 3);
        assert!(!hits.is_empty());
        assert!(hits[0].snippet.contains("12 tháng"));
        assert_eq!(hits[0].source_file, "bang_gia.md");

        std::fs::remove_dir_all(dir).unwrap();
    }
}
