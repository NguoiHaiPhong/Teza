//! Zalo PC 26.11.12 Sticker Store, Pack Detail, Animated Sticker Metadata & Personalized Sync
//! (`12020`, `11155`, `11156`, `11284`, `11279`, `11745`, `11746` — ALL HTTP `GET` on `sticker` host).

use std::collections::HashSet;
use std::io::Read;

use anyhow::{anyhow, bail, Result};
use flate2::read::GzDecoder;
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::chat::messaging::{parse_single_sticker_value, StickerItem};
use crate::chat::parser::{normalize_media_url, pick_str};
use crate::chat::threads::{
    ensure_not_expired, is_expired_err, protocol_service_hosts, unwrap_data_str, unwrap_json_field,
    value_as_i64,
};
use crate::session::Session;

/// Zalo PC 26.11.12 salt appended to the raw `dataUrl` JSON body before computing MD5
/// for `GET /api/message/sticker/category/list/v2` (`12020`).
pub const STICKER_CATS_V2_SALT: &str = "qebjuzwihygr";

const MAX_STICKER_CATS_V2_BODY_BYTES: usize = 16 * 1024 * 1024;

const STICKER_CAT_LIST_V2_ENDPOINT: &str = "api/message/sticker/category/list/v2";
const STICKER_CAT_LIST_V1_ENDPOINT: &str = "api/message/sticker/category/list";
const STICKER_CAT_DETAIL_ENDPOINT: &str = "api/message/sticker/category/detail";
const STICKER_CAT_STICKER_DETAIL_ENDPOINT: &str = "api/message/sticker/category/sticker_detail";
const STICKER_DETAIL_ENDPOINT: &str = "api/message/sticker/sticker_detail";
const STICKER_PERSONALIZED_LIST_ENDPOINT: &str = "api/message/sticker/personalized/list";
const STICKER_PERSONALIZED_UPDATE_ENDPOINT: &str = "api/message/sticker/personalized/update";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StickerCategoryDto {
    pub id: i64,
    pub name: String,
    pub desc: String,
    pub icon_url: String,
    pub icon_preview: String,
    pub total_stickers: u32,
    pub status: i32,
    pub is_installed: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StickerPackDetailDto {
    pub category: StickerCategoryDto,
    pub stickers: Vec<StickerItem>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StickerPersonalizedStateDto {
    pub version: i64,
    pub sticker_cates: Vec<i64>,
    pub installed_packs: Vec<StickerPackDetailDto>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StickerCategoryListV2Envelope {
    pub data_url: String,
    pub checksum: String,
    pub inline_data: Vec<Value>,
    pub ex_cate_ids: Vec<i64>,
}

/// Compute lowercase hex `md5(body_bytes + "qebjuzwihygr")` matching Zalo PC 26.11.12 `_handleGetCatesData`.
pub fn compute_sticker_cats_v2_checksum(body: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(body);
    hasher.update(STICKER_CATS_V2_SALT.as_bytes());
    let digest = hasher.finalize();
    digest.iter().fold(String::with_capacity(32), |mut acc, b| {
        use std::fmt::Write;
        let _ = write!(acc, "{b:02x}");
        acc
    })
}

/// Verify `md5(body_bytes + "qebjuzwihygr") == expected_cs.to_lowercase()`.
pub fn verify_sticker_cats_v2_checksum(body: &[u8], expected_cs: &str) -> bool {
    let expected = expected_cs.trim().to_ascii_lowercase();
    !expected.is_empty() && compute_sticker_cats_v2_checksum(body) == expected
}

fn sticker_hosts(session: &Session) -> Result<Vec<String>> {
    let mut hosts = protocol_service_hosts(session, "sticker");
    let primary = session.domains.sticker.trim().trim_end_matches('/');
    if !primary.is_empty() && !hosts.iter().any(|h| h == primary) {
        hosts.insert(0, primary.to_string());
    }
    if hosts.is_empty() {
        bail!("Chưa có địa chỉ máy chủ sticker. Vui lòng thử làm mới phiên đăng nhập.");
    }
    Ok(hosts)
}

async fn get_sticker_api_raw(
    session: &Session,
    path: &str,
    raw_plaintext: &str,
    timeout_secs: u64,
) -> Result<Value> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let hosts = sticker_hosts(session)?;
    let params = session.encoded_raw_params(raw_plaintext)?;
    let common = session.common_params();
    let clean_path = path.trim_start_matches('/');
    let mut last_err = anyhow!("Không có máy chủ khả dụng cho {clean_path}");

    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={}",
            host.trim_end_matches('/'),
            clean_path,
            common,
            params
        );
        match session
            .get_json_with_timeout(&url, std::time::Duration::from_secs(timeout_secs))
            .await
        {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() || dec.is_array() {
                    return Ok(dec);
                }
                last_err = anyhow!("Phản hồi không hợp lệ từ máy chủ cho {clean_path}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

async fn get_sticker_api(
    session: &Session,
    path: &str,
    body: &Value,
    timeout_secs: u64,
) -> Result<Value> {
    get_sticker_api_raw(session, path, &body.to_string(), timeout_secs).await
}

fn check_sticker_error_code(resp: &Value, default_msg: &str) -> Result<()> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("{default_msg} (mã {code})"));
        bail!("{msg}");
    }
    Ok(())
}

pub fn parse_sticker_category_item(v: &Value) -> Option<StickerCategoryDto> {
    let obj = v.as_object()?;
    let id = obj
        .get("id")
        .or_else(|| obj.get("cateId"))
        .or_else(|| obj.get("cate_id"))
        .or_else(|| obj.get("cid"))
        .and_then(value_as_i64)
        .filter(|&n| n > 0)?;
    let name = pick_str(v, &["name", "title"]).unwrap_or_else(|| format!("Bộ sticker #{id}"));
    let desc = pick_str(v, &["desc", "description"]).unwrap_or_default();
    let icon_url = pick_str(v, &["iconUrl", "icon_url", "icon"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_default();
    let icon_preview = pick_str(
        v,
        &[
            "iconPreview",
            "icon_preview",
            "previewUrl",
            "preview_url",
            "iconUrl",
            "icon_url",
        ],
    )
    .map(|u| normalize_media_url(&u))
    .filter(|u| !u.is_empty())
    .unwrap_or_else(|| icon_url.clone());
    let total_stickers = obj
        .get("totalImage")
        .or_else(|| obj.get("total_image"))
        .or_else(|| obj.get("totalStickers"))
        .or_else(|| obj.get("total_stickers"))
        .or_else(|| obj.get("total"))
        .and_then(value_as_i64)
        .map(|n| n.clamp(0, u32::MAX as i64) as u32)
        .unwrap_or(0);
    let status = obj
        .get("status")
        .and_then(value_as_i64)
        .map(|n| n.clamp(i32::MIN as i64, i32::MAX as i64) as i32)
        .unwrap_or(0);

    Some(StickerCategoryDto {
        id,
        name,
        desc,
        icon_url,
        icon_preview,
        total_stickers,
        status,
        is_installed: false,
    })
}

/// Parse an array of raw category JSON items, excluding `ex_cate_ids` and deduplicating by `id`,
/// preserving Zalo PC sort order (`type` desc, then `status == 4 ? 0 : status` desc).
pub fn parse_sticker_category_list_values(
    arr: &[Value],
    ex_cate_ids: &[i64],
) -> Vec<StickerCategoryDto> {
    let excluded: HashSet<i64> = ex_cate_ids.iter().copied().collect();
    let mut seen: HashSet<i64> = HashSet::new();
    let mut keyed: Vec<(i64, i32, StickerCategoryDto)> = Vec::with_capacity(arr.len());

    for raw in arr {
        let Some(cat) = parse_sticker_category_item(raw) else {
            continue;
        };
        if excluded.contains(&cat.id) || !seen.insert(cat.id) {
            continue;
        }
        let cate_type = raw.get("type").and_then(value_as_i64).unwrap_or(0);
        let sort_status = if cat.status == 4 { 0 } else { cat.status };
        keyed.push((cate_type, sort_status, cat));
    }

    keyed.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    keyed.into_iter().map(|(_, _, cat)| cat).collect()
}

fn maybe_gunzip_category_list_body(body: &[u8]) -> Result<std::borrow::Cow<'_, [u8]>> {
    if body.len() >= 2 && body[0] == 0x1f && body[1] == 0x8b {
        let mut out = Vec::new();
        let cap_plus_one = (MAX_STICKER_CATS_V2_BODY_BYTES as u64) + 1;
        GzDecoder::new(body)
            .take(cap_plus_one)
            .read_to_end(&mut out)
            .map_err(|e| anyhow!("Giải nén gzip danh sách bộ sticker thất bại: {e}"))?;
        if out.len() > MAX_STICKER_CATS_V2_BODY_BYTES {
            bail!("Dữ liệu danh sách bộ sticker sau giải nén vượt quá giới hạn 16 MiB");
        }
        Ok(std::borrow::Cow::Owned(out))
    } else {
        Ok(std::borrow::Cow::Borrowed(body))
    }
}

/// Verify MD5 checksum (`body + "qebjuzwihygr"`) and parse JSON array (or wrapped object) from `dataUrl`.
/// Transparently handles gzipped CDN payloads and optional UTF-8 BOM.
pub fn parse_sticker_category_list_v2_body(
    body: &[u8],
    expected_cs: &str,
    ex_cate_ids: &[i64],
) -> Result<Vec<StickerCategoryDto>> {
    let decoded = maybe_gunzip_category_list_body(body)?;
    let raw_bytes: &[u8] = decoded.as_ref();
    let stripped_bom: &[u8] = raw_bytes
        .strip_prefix(&[0xEF, 0xBB, 0xBF])
        .unwrap_or(raw_bytes);

    let checksum_ok = verify_sticker_cats_v2_checksum(raw_bytes, expected_cs)
        || (stripped_bom.len() != raw_bytes.len()
            && verify_sticker_cats_v2_checksum(stripped_bom, expected_cs));
    if !checksum_ok {
        bail!(
            "Checksum danh sách bộ sticker không khớp (body_len={}, has_cs={})",
            raw_bytes.len(),
            !expected_cs.trim().is_empty()
        );
    }

    let parsed: Value = serde_json::from_slice(stripped_bom)
        .map_err(|e| anyhow!("Dữ liệu danh sách bộ sticker không phải JSON hợp lệ: {e}"))?;
    let arr_owned: Vec<Value> = if let Some(arr) = parsed.as_array() {
        arr.clone()
    } else {
        ["data", "list", "cates", "categories", "items"]
            .iter()
            .find_map(|k| {
                parsed
                    .get(*k)
                    .and_then(unwrap_json_field)
                    .and_then(|v| v.as_array().cloned())
            })
            .ok_or_else(|| anyhow!("Dữ liệu danh sách bộ sticker không phải mảng JSON"))?
    };
    Ok(parse_sticker_category_list_values(&arr_owned, ex_cate_ids))
}

fn has_v2_envelope_keys(v: &Value) -> bool {
    v.as_object().is_some_and(|o| {
        o.contains_key("dataUrl")
            || o.contains_key("data_url")
            || o.contains_key("cs")
            || o.contains_key("checksum")
            || o.contains_key("exCateIds")
            || o.contains_key("ex_cate_ids")
    })
}

pub fn parse_sticker_category_list_v2_envelope(
    resp: &Value,
) -> Result<StickerCategoryListV2Envelope> {
    check_sticker_error_code(resp, "Không thể tải danh sách bộ sticker")?;

    // Check top-level object FIRST: when `maybe_decrypt` unwraps `{ error_code: 0, data: "<AES>" }`
    // directly into `{ dataUrl, cs, data: [], exCateIds }`, unwrapping `resp.get("data")` would
    // mistakenly pick the empty `"data": []` array and discard `dataUrl` & `cs`!
    let envelope_node = if has_v2_envelope_keys(resp) {
        resp.clone()
    } else if let Some(d) = resp.get("data").and_then(unwrap_json_field) {
        if has_v2_envelope_keys(&d) {
            d
        } else if let Some(inner) = d
            .get("data")
            .and_then(unwrap_json_field)
            .filter(has_v2_envelope_keys)
        {
            inner
        } else {
            d
        }
    } else {
        resp.clone()
    };

    if let Some(arr) = envelope_node.as_array() {
        return Ok(StickerCategoryListV2Envelope {
            data_url: String::new(),
            checksum: String::new(),
            inline_data: arr.clone(),
            ex_cate_ids: Vec::new(),
        });
    }

    let data_url = pick_str(&envelope_node, &["dataUrl", "data_url", "url"]).unwrap_or_default();
    let checksum = pick_str(&envelope_node, &["cs", "checksum"]).unwrap_or_default();
    let inline_data = ["data", "list", "cates", "categories"]
        .iter()
        .find_map(|k| {
            envelope_node
                .get(*k)
                .and_then(unwrap_json_field)
                .and_then(|v| v.as_array().cloned())
        })
        .unwrap_or_default();
    let mut ex_cate_ids = Vec::new();
    if let Some(arr) = envelope_node
        .get("exCateIds")
        .or_else(|| envelope_node.get("ex_cate_ids"))
        .and_then(unwrap_json_field)
        .and_then(|v| v.as_array().cloned())
    {
        for el in arr {
            if let Some(id) = value_as_i64(&el).filter(|&n| n > 0) {
                if !ex_cate_ids.contains(&id) {
                    ex_cate_ids.push(id);
                }
            }
        }
    }

    Ok(StickerCategoryListV2Envelope {
        data_url,
        checksum,
        inline_data,
        ex_cate_ids,
    })
}

pub fn parse_category_stickers_response(resp: &Value, cate_id: i64) -> Result<Vec<StickerItem>> {
    check_sticker_error_code(resp, "Không thể tải danh sách sticker trong bộ")?;
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());

    let raw_items: Vec<Value> = if let Some(arr) = data.as_array() {
        arr.clone()
    } else {
        ["stickers", "stickerList", "items", "list"]
            .iter()
            .find_map(|k| {
                data.get(*k)
                    .and_then(unwrap_json_field)
                    .and_then(|v| v.as_array().cloned())
            })
            .unwrap_or_default()
    };

    let fallback_cate = u64::try_from(cate_id).unwrap_or(0);
    let mut out = Vec::with_capacity(raw_items.len());
    let mut seen = HashSet::new();
    for raw in raw_items {
        let Some(mut item) = parse_single_sticker_value(&raw, None, "") else {
            continue;
        };
        if item.cate_id == 0 && fallback_cate > 0 {
            item.cate_id = fallback_cate;
        }
        if seen.insert(item.id) {
            out.push(item);
        }
    }
    Ok(out)
}

pub fn parse_personalized_sticker_list_response(resp: &Value) -> Result<(i64, Vec<i64>)> {
    check_sticker_error_code(resp, "Không thể tải danh sách bộ sticker đã cài")?;
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let version = data.get("version").and_then(value_as_i64).unwrap_or(0);
    let mut sticker_cates = Vec::new();
    for key in ["sticker_cates", "stickerCates", "cates"] {
        if let Some(arr) = data
            .get(key)
            .and_then(unwrap_json_field)
            .and_then(|v| v.as_array().cloned())
        {
            for el in arr {
                if let Some(id) = value_as_i64(&el).filter(|&n| n > 0) {
                    if !sticker_cates.contains(&id) {
                        sticker_cates.push(id);
                    }
                }
            }
            break;
        }
    }
    Ok((version, sticker_cates))
}

/// `GET /api/message/sticker/category/list/v2` (`12020`, `params=AES("")`) with
/// `dataUrl` HTTPS Zalo CDN validation + MD5 (`body + "qebjuzwihygr"`) verification +
/// `exCateIds` filtering + inline `data` / legacy `v1` (`11155`) fallback.
///
/// Records exact sanitized `v2` failure reasons (zero PII/tokens) so a failed `v1` fallback
/// (e.g. HTTP 404) never masks the underlying `v2` failure stage.
pub async fn fetch_sticker_category_list_v2(session: &Session) -> Result<Vec<StickerCategoryDto>> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }

    let mut v2_err: Option<String> = None;

    let v2_resp_res = match get_sticker_api_raw(session, STICKER_CAT_LIST_V2_ENDPOINT, "", 10).await
    {
        Ok(resp) => Ok(resp),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(first_err) => {
            // Defensive retry with `AES("{}")` if empty plaintext was rejected by an upstream edge.
            match get_sticker_api_raw(session, STICKER_CAT_LIST_V2_ENDPOINT, "{}", 10).await {
                Ok(resp) => Ok(resp),
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => Err(first_err),
            }
        }
    };

    match v2_resp_res {
        Ok(resp) => match parse_sticker_category_list_v2_envelope(&resp) {
            Ok(env) => {
                if !env.data_url.trim().is_empty() {
                    match crate::session::normalize_allowed_media_url(&env.data_url) {
                        Ok(safe_url) => {
                            match session
                                .download_media_bytes(
                                    safe_url.as_str(),
                                    MAX_STICKER_CATS_V2_BODY_BYTES,
                                )
                                .await
                            {
                                Ok((bytes, _ct)) => {
                                    match parse_sticker_category_list_v2_body(
                                        &bytes,
                                        &env.checksum,
                                        &env.ex_cate_ids,
                                    ) {
                                        Ok(cates) if !cates.is_empty() => return Ok(cates),
                                        Ok(_) => {
                                            v2_err = Some(
                                                "v2 dataUrl trả về 0 bộ sticker hợp lệ".to_string(),
                                            );
                                        }
                                        Err(e) => {
                                            v2_err = Some(format!(
                                                "v2 dataUrl kiểm tra/giải mã thất bại: {e}"
                                            ));
                                        }
                                    }
                                }
                                Err(e) => {
                                    v2_err = Some(format!("v2 tải dataUrl thất bại: {e}"));
                                }
                            }
                        }
                        Err(origin) => {
                            v2_err = Some(format!("v2 dataUrl bị chặn host không tin cậy ({origin})"));
                        }
                    }
                }
                if !env.inline_data.is_empty() {
                    let cates =
                        parse_sticker_category_list_values(&env.inline_data, &env.ex_cate_ids);
                    if !cates.is_empty() {
                        return Ok(cates);
                    }
                }
                if v2_err.is_none() {
                    v2_err = Some(
                        "v2 phản hồi thiếu cả dataUrl lẫn danh sách inline".to_string(),
                    );
                }
            }
            Err(e) => {
                v2_err = Some(format!("v2 phản hồi envelope không hợp lệ: {e}"));
            }
        },
        Err(e) => {
            v2_err = Some(format!("v2 gọi API thất bại: {e}"));
        }
    }

    // Fallback to `GET /api/message/sticker/category/list` (`11155`, `params=AES("")`)
    match get_sticker_api_raw(session, STICKER_CAT_LIST_V1_ENDPOINT, "", 10).await {
        Ok(v1_resp) => {
            if let Ok(v1_env) = parse_sticker_category_list_v2_envelope(&v1_resp) {
                let cates =
                    parse_sticker_category_list_values(&v1_env.inline_data, &v1_env.ex_cate_ids);
                if !cates.is_empty() {
                    return Ok(cates);
                }
            }
            if let Some(reason) = v2_err {
                bail!("Không thể tải kho sticker ({reason})");
            }
            Ok(Vec::new())
        }
        Err(e) if is_expired_err(&e) => Err(e),
        Err(v1_err) => {
            if let Some(reason) = v2_err {
                bail!("Không thể tải kho sticker ({reason}; fallback v1: {v1_err})");
            }
            Err(v1_err)
        }
    }
}

/// `GET /api/message/sticker/category/detail` (`11156`, `{ cid }`).
pub async fn fetch_sticker_category_detail(
    session: &Session,
    cate_id: i64,
) -> Result<StickerCategoryDto> {
    if cate_id <= 0 {
        bail!("Mã bộ sticker không hợp lệ");
    }
    let body = json!({ "cid": cate_id });
    let resp = get_sticker_api(session, STICKER_CAT_DETAIL_ENDPOINT, &body, 8).await?;
    check_sticker_error_code(&resp, "Không thể tải thông tin bộ sticker")?;
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let node = data
        .as_array()
        .and_then(|arr| arr.first())
        .unwrap_or(&data);
    parse_sticker_category_item(node)
        .ok_or_else(|| anyhow!("Không tìm thấy thông tin bộ sticker #{cate_id}"))
}

/// `GET /api/message/sticker/category/sticker_detail` (`11284`, `{ cid: String(cid) }`).
pub async fn fetch_category_stickers(session: &Session, cate_id: i64) -> Result<Vec<StickerItem>> {
    if cate_id <= 0 {
        bail!("Mã bộ sticker không hợp lệ");
    }
    let body = json!({ "cid": cate_id.to_string() });
    let resp = get_sticker_api(session, STICKER_CAT_STICKER_DETAIL_ENDPOINT, &body, 10).await?;
    parse_category_stickers_response(&resp, cate_id)
}

/// `GET /api/message/sticker/sticker_detail` (`11279`, `{ sid }`).
pub async fn fetch_sticker_detail_full(session: &Session, sticker_id: i64) -> Result<StickerItem> {
    if sticker_id <= 0 {
        bail!("Mã sticker không hợp lệ");
    }
    let sid_u64 = u64::try_from(sticker_id).map_err(|_| anyhow!("Mã sticker không hợp lệ"))?;
    let body = json!({ "sid": sid_u64 });
    let resp = get_sticker_api(session, STICKER_DETAIL_ENDPOINT, &body, 6).await?;
    check_sticker_error_code(&resp, "Không thể tải chi tiết sticker")?;
    crate::chat::messaging::parse_sticker_detail_item(&resp, sid_u64, "")
        .ok_or_else(|| anyhow!("Không tìm thấy chi tiết sticker #{sticker_id}"))
}

/// `GET /api/message/sticker/personalized/list` (`11745`, `{ imei }`).
pub async fn fetch_personalized_sticker_list(session: &Session) -> Result<(i64, Vec<i64>)> {
    let body = json!({ "imei": session.imei });
    let resp = get_sticker_api(session, STICKER_PERSONALIZED_LIST_ENDPOINT, &body, 8).await?;
    parse_personalized_sticker_list_response(&resp)
}

/// `GET /api/message/sticker/personalized/update` (`11746`, `{ version, sticker_cates, imei }`).
pub async fn update_personalized_sticker_list(
    session: &Session,
    version: i64,
    sticker_cates: &[i64],
) -> Result<(i64, Vec<i64>)> {
    let mut clean_cates: Vec<i64> = Vec::with_capacity(sticker_cates.len());
    for &cid in sticker_cates {
        if cid > 0 && !clean_cates.contains(&cid) {
            clean_cates.push(cid);
        }
    }
    let body = json!({
        "version": version.max(0),
        "sticker_cates": clean_cates,
        "imei": session.imei,
    });
    let resp = get_sticker_api(session, STICKER_PERSONALIZED_UPDATE_ENDPOINT, &body, 8).await?;
    let (new_ver, returned_cates) = parse_personalized_sticker_list_response(&resp)?;
    let final_cates = if returned_cates.is_empty() && !clean_cates.is_empty() {
        clean_cates
    } else {
        returned_cates
    };
    let final_ver = if new_ver > 0 { new_ver } else { version.max(0) };
    Ok((final_ver, final_cates))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sticker_category_list_v2_verifies_salted_md5_and_excludes_ex_cate_ids() {
        let raw_json = serde_json::to_vec(&json!([
            {
                "id": 1001,
                "name": "Củ hành động",
                "desc": "Bộ sticker vui nhộn",
                "iconUrl": "https://zalo-api.zadn.vn/icon/1001.png",
                "iconPreview": "https://zalo-api.zadn.vn/preview/1001.png",
                "totalImage": 24,
                "status": 2,
                "type": 1
            },
            {
                "id": 1002,
                "name": "Bị loại trừ",
                "desc": "Excluded by exCateIds",
                "iconUrl": "https://zalo-api.zadn.vn/icon/1002.png",
                "totalImage": 10,
                "status": 1,
                "type": 1
            },
            {
                "id": 1003,
                "name": "Mèo Mập",
                "desc": "Cute cat pack",
                "iconUrl": "http://zalo-api.zadn.vn/icon/1003.png",
                "totalImage": 16,
                "status": 4,
                "type": 2
            }
        ]))
        .unwrap();

        let valid_cs = compute_sticker_cats_v2_checksum(&raw_json);
        assert!(verify_sticker_cats_v2_checksum(
            &raw_json,
            &valid_cs.to_uppercase()
        ));
        assert!(!verify_sticker_cats_v2_checksum(&raw_json, "deadbeef"));

        // Tampered body must fail checksum
        let mut tampered = raw_json.clone();
        tampered.push(b' ');
        assert!(parse_sticker_category_list_v2_body(&tampered, &valid_cs, &[1002]).is_err());

        // Valid body filters exCateIds (1002) and sorts type desc (1003 before 1001)
        let parsed = parse_sticker_category_list_v2_body(&raw_json, &valid_cs, &[1002]).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, 1003);
        assert_eq!(parsed[0].name, "Mèo Mập");
        assert_eq!(parsed[0].icon_url, "https://zalo-api.zadn.vn/icon/1003.png");
        assert_eq!(parsed[0].icon_preview, "https://zalo-api.zadn.vn/icon/1003.png");
        assert_eq!(parsed[0].total_stickers, 16);
        assert_eq!(parsed[1].id, 1001);
        assert_eq!(
            parsed[1].icon_preview,
            "https://zalo-api.zadn.vn/preview/1001.png"
        );
        assert_eq!(parsed[1].total_stickers, 24);
    }

    #[test]
    fn category_sticker_detail_and_personalized_list_parse_animation_fields() {
        let cat_resp = json!({
            "error_code": 0,
            "data": [
                {
                    "id": 55001,
                    "cateId": 1001,
                    "type": 7,
                    "stickerUrl": "https://zalo-api.zadn.vn/s/55001.png",
                    "stickerWebpUrl": "https://zalo-api.zadn.vn/s/55001.webp",
                    "stickerSpriteUrl": "https://zalo-api.zadn.vn/s/55001_sprite.webp",
                    "totalFrames": 16,
                    "duration": 100,
                    "fkey": 4,
                    "ext": 2
                }
            ]
        });
        let stickers = parse_category_stickers_response(&cat_resp, 1001).unwrap();
        assert_eq!(stickers.len(), 1);
        assert_eq!(stickers[0].id, 55001);
        assert_eq!(stickers[0].cate_id, 1001);
        assert_eq!(
            stickers[0].sticker_sprite_url,
            "https://zalo-api.zadn.vn/s/55001_sprite.webp"
        );
        assert_eq!(
            stickers[0].sticker_webp_url,
            "https://zalo-api.zadn.vn/s/55001.webp"
        );
        assert_eq!(stickers[0].total_frames, 16);
        assert_eq!(stickers[0].duration, 100);
        assert_eq!(stickers[0].fkey, 4);
        assert_eq!(stickers[0].ext, 2);

        let pers_resp = json!({
            "error_code": 0,
            "data": {
                "version": 12,
                "sticker_cates": [1001, "1003", 1001, 0, -5]
            }
        });
        let (ver, cates) = parse_personalized_sticker_list_response(&pers_resp).unwrap();
        assert_eq!(ver, 12);
        assert_eq!(cates, vec![1001, 1003]);
    }

    #[test]
    fn sticker_category_list_v2_envelope_preserves_top_level_data_url_when_inline_data_is_empty_array() {
        // Direct decrypted response shape: `{ dataUrl, cs, data: [], exCateIds }`
        let top_level_resp = json!({
            "dataUrl": "https://res-zalo.zadn.vn/sticker/cates.json",
            "cs": "abcdef1234567890abcdef1234567890",
            "data": [],
            "exCateIds": [999, "1002"]
        });
        let env = parse_sticker_category_list_v2_envelope(&top_level_resp).unwrap();
        assert_eq!(env.data_url, "https://res-zalo.zadn.vn/sticker/cates.json");
        assert_eq!(env.checksum, "abcdef1234567890abcdef1234567890");
        assert!(env.inline_data.is_empty());
        assert_eq!(env.ex_cate_ids, vec![999, 1002]);

        // Wrapped `{ error_code: 0, data: { dataUrl, cs, data: null, exCateIds } }`
        let nested_resp = json!({
            "error_code": 0,
            "data": {
                "dataUrl": "http://res-zalo.zadn.vn/sticker/cates_v2.json",
                "cs": "11112222333344445555666677778888",
                "data": null,
                "exCateIds": [777]
            }
        });
        let env2 = parse_sticker_category_list_v2_envelope(&nested_resp).unwrap();
        assert_eq!(
            env2.data_url,
            "http://res-zalo.zadn.vn/sticker/cates_v2.json"
        );
        assert_eq!(env2.checksum, "11112222333344445555666677778888");
        assert_eq!(env2.ex_cate_ids, vec![777]);

        // Direct v1 JSON array still maps to `inline_data`
        let v1_arr_resp = json!({
            "error_code": 0,
            "data": [{ "id": 1001, "name": "Pack 1" }]
        });
        let env3 = parse_sticker_category_list_v2_envelope(&v1_arr_resp).unwrap();
        assert!(env3.data_url.is_empty());
        assert_eq!(env3.inline_data.len(), 1);
    }

    #[test]
    fn sticker_category_list_v2_body_handles_gzip_utf8_bom_and_wrapped_object() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let plain_json = serde_json::to_vec(&json!({
            "data": [
                {
                    "id": 2001,
                    "name": "Gzip Pack",
                    "iconUrl": "https://zalo-api.zadn.vn/icon/2001.png",
                    "totalImage": 20,
                    "status": 1
                },
                {
                    "id": 2002,
                    "name": "Excluded Pack",
                    "iconUrl": "https://zalo-api.zadn.vn/icon/2002.png",
                    "totalImage": 10,
                    "status": 1
                }
            ]
        }))
        .unwrap();

        let expected_cs = compute_sticker_cats_v2_checksum(&plain_json);

        // Prepend UTF-8 BOM and gzip-compress to simulate CDN Content-Encoding: gzip + BOM
        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice(&plain_json);
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&with_bom).unwrap();
        let gzipped = gz.finish().unwrap();

        let parsed = parse_sticker_category_list_v2_body(&gzipped, &expected_cs, &[2002]).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, 2001);
        assert_eq!(parsed[0].name, "Gzip Pack");
        assert_eq!(parsed[0].total_stickers, 20);
    }
}
