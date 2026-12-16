//! Thread list synchronization (`getfriends`, `getlg/v4`, `getmg-v2`, `get-last-msgs`) and history loading.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::Result;
use serde_json::{json, Map, Value};

use crate::chat::parser::{
    clean_group_id, collect_reactions_from_node, extract_content_text, extract_poll_activity_dto,
    extract_poll_activity_update, extract_thread_id, format_thread_preview, is_group_flag,
    is_poll_activity_text, is_raw_numeric_id, normalize_avatar_url, normalize_media_url,
    normalize_ts_ms, parse_chat_message, parse_friend_thread, parse_poll_value,
    parse_reaction_item, pick_str, WsParsedAction,
};
use crate::chat::{
    AddGroupMembersResultDto, BlockedUserDto, ChatFolderDto, ContactFriendDto,
    FriendActionResultDto, FriendOnlineStatusDto, FriendRequestItemDto, FriendRequestsListDto,
    GroupDetailsResult, KickGroupMembersResultDto, LeaveGroupResultDto, MediaStoreItemDto,
    MediaStorePageDto, MessageDto, MutualGroupDto, PollDto, PollOptionDto, ReactionSummary,
    ThreadDto, ThreadKind, ThreadMemberDto, UserProfileDto,
};
use crate::session::{is_session_expired_code, Session, SessionError};

pub(super) fn ensure_not_expired(resp: &Value) -> Result<()> {
    if let Some(code) = resp.get("error_code").and_then(Value::as_i64) {
        if is_session_expired_code(code) {
            return Err(SessionError::Expired { code }.into());
        }
    }
    Ok(())
}

pub(super) fn ensure_error_code_zero(resp: &Value, context_label: &str) -> Result<()> {
    ensure_not_expired(resp)?;
    if let Some(code) = resp.get("error_code").and_then(value_as_i64) {
        if code != 0 {
            let msg = pick_str(resp, &["error_message", "message"])
                .unwrap_or_else(|| format!("Mã lỗi {code}"));
            anyhow::bail!("{context_label} (mã {code}): {msg}");
        }
        return Ok(());
    }
    if !resp.is_object() {
        anyhow::bail!("{context_label}: phản hồi máy chủ không hợp lệ");
    }
    Ok(())
}

pub(super) fn is_expired_err(err: &anyhow::Error) -> bool {
    err.chain().any(|cause| {
        matches!(
            cause.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { .. })
        )
    })
}

pub(super) fn obj(pairs: &[(&str, Value)]) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert((*k).to_string(), v.clone());
    }
    Value::Object(m)
}

pub(super) fn unwrap_data_str(mut resp: Value) -> Value {
    if let Some(d_str) = resp.get("data").and_then(Value::as_str) {
        let trimmed = d_str.trim();
        if (trimmed.starts_with('{') && trimmed.ends_with('}'))
            || (trimmed.starts_with('[') && trimmed.ends_with(']'))
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                resp["data"] = parsed;
            }
        }
    }
    resp
}

/// TTL for the coalesced `GET {profile}/api/social/friend/getfriends` response cache.
pub const FRIENDS_RAW_CACHE_TTL: Duration = Duration::from_secs(45);
/// Cooldown duration after `/api/social/friend/onlines` returns HTTP 404 before probing it again.
pub const FRIEND_ONLINES_404_COOLDOWN: Duration = Duration::from_secs(600);
const FRIENDS_RAW_CACHE_MAX_ENTRIES: usize = 16;
const FRIEND_ONLINES_COOLDOWN_MAX_ENTRIES: usize = 16;
const FRIENDS_FETCH_LOCK_MAX_ENTRIES: usize = 32;
const FRIENDS_GEN_MAX_ENTRIES: usize = 64;

struct FriendsRawCacheState {
    entries: HashMap<String, (Instant, Value)>,
    generations: HashMap<String, u64>,
    global_gen: u64,
}

fn friends_raw_cache() -> &'static Mutex<FriendsRawCacheState> {
    static CACHE: OnceLock<Mutex<FriendsRawCacheState>> = OnceLock::new();
    CACHE.get_or_init(|| {
        Mutex::new(FriendsRawCacheState {
            entries: HashMap::new(),
            generations: HashMap::new(),
            global_gen: 0,
        })
    })
}

fn friends_fetch_locks(
) -> &'static Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn friends_fetch_lock_for(key: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    let mut map = friends_fetch_locks()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(lock) = map.get(key) {
        return std::sync::Arc::clone(lock);
    }
    if map.len() >= FRIENDS_FETCH_LOCK_MAX_ENTRIES {
        map.retain(|_, v| std::sync::Arc::strong_count(v) > 1);
    }
    let lock = std::sync::Arc::new(tokio::sync::Mutex::new(()));
    map.insert(key.to_string(), std::sync::Arc::clone(&lock));
    lock
}

fn friend_onlines_404_cache() -> &'static Mutex<HashMap<String, Instant>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn close_friends_404_cache() -> &'static Mutex<HashMap<String, Instant>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn friends_cache_key_for_uid(raw_uid: &str) -> String {
    clean_uid(raw_uid)
}

fn friends_cache_key(session: &Session) -> String {
    let uid = friends_cache_key_for_uid(&session.profile.uid);
    if !uid.is_empty() {
        uid
    } else if !session.imei.trim().is_empty() {
        format!("imei:{}", session.imei.trim())
    } else {
        "__default__".to_string()
    }
}

fn get_cached_friends_raw_at(key: &str, now: Instant) -> Option<Value> {
    let mut state = friends_raw_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some((stored_at, val)) = state.entries.get(key) {
        if now.saturating_duration_since(*stored_at) < FRIENDS_RAW_CACHE_TTL {
            return Some(val.clone());
        }
        state.entries.remove(key);
    }
    None
}

fn current_friends_cache_gen(key: &str) -> (u64, u64) {
    let state = friends_raw_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    (
        state.global_gen,
        state.generations.get(key).copied().unwrap_or(0),
    )
}

fn store_cached_friends_raw_at(
    key: &str,
    expected_gen: (u64, u64),
    val: Value,
    now: Instant,
) -> bool {
    let mut state = friends_raw_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let cur_gen = (
        state.global_gen,
        state.generations.get(key).copied().unwrap_or(0),
    );
    if cur_gen != expected_gen {
        return false;
    }
    state
        .entries
        .retain(|_, (ts, _)| now.saturating_duration_since(*ts) < FRIENDS_RAW_CACHE_TTL);
    if state.entries.len() >= FRIENDS_RAW_CACHE_MAX_ENTRIES && !state.entries.contains_key(key) {
        if let Some(oldest_key) = state
            .entries
            .iter()
            .min_by_key(|(_, (ts, _))| *ts)
            .map(|(k, _)| k.clone())
        {
            state.entries.remove(&oldest_key);
        }
    }
    state.entries.insert(key.to_string(), (now, val));
    true
}

/// Invalidate the cached `GET {profile}/api/social/friend/getfriends` response for `uid`
/// (or all cached accounts if `uid` is empty) so subsequent fetches hit the server immediately.
pub fn invalidate_friends_cache(uid: &str) {
    let key = friends_cache_key_for_uid(uid);
    let mut state = friends_raw_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if key.is_empty() {
        state.entries.clear();
        state.global_gen = state.global_gen.wrapping_add(1);
    } else {
        state.entries.remove(&key);
        if state.generations.len() >= FRIENDS_GEN_MAX_ENTRIES
            && !state.generations.contains_key(&key)
        {
            state.generations.clear();
            state.global_gen = state.global_gen.wrapping_add(1);
        }
        let entry = state.generations.entry(key).or_insert(0);
        *entry = entry.wrapping_add(1);
    }
}

fn is_http_404_err(err: &anyhow::Error) -> bool {
    matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Http {
            status: 404 | 405 | 410,
            ..
        })
    ) || err.to_string().contains("HTTP 404")
}

fn is_friend_onlines_404_cooled_down_at(key: &str, now: Instant) -> bool {
    let mut map = friend_onlines_404_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(&marked_at) = map.get(key) {
        if now.saturating_duration_since(marked_at) < FRIEND_ONLINES_404_COOLDOWN {
            return true;
        }
        map.remove(key);
    }
    false
}

fn mark_friend_onlines_404_at(key: &str, now: Instant) {
    let mut map = friend_onlines_404_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    map.retain(|_, ts| now.saturating_duration_since(*ts) < FRIEND_ONLINES_404_COOLDOWN);
    if map.len() >= FRIEND_ONLINES_COOLDOWN_MAX_ENTRIES && !map.contains_key(key) {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, ts)| **ts)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        }
    }
    map.insert(key.to_string(), now);
}

fn is_close_friends_404_cooled_down_at(key: &str, now: Instant) -> bool {
    let mut map = close_friends_404_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(&marked_at) = map.get(key) {
        if now.saturating_duration_since(marked_at) < FRIEND_ONLINES_404_COOLDOWN {
            return true;
        }
        map.remove(key);
    }
    false
}

fn mark_close_friends_404_at(key: &str, now: Instant) {
    let mut map = close_friends_404_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    map.retain(|_, ts| now.saturating_duration_since(*ts) < FRIEND_ONLINES_404_COOLDOWN);
    if map.len() >= FRIEND_ONLINES_COOLDOWN_MAX_ENTRIES && !map.contains_key(key) {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, ts)| **ts)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        }
    }
    map.insert(key.to_string(), now);
}

async fn fetch_raw_friends_cached(session: &Session) -> Result<Value> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let cache_key = friends_cache_key(session);
    if let Some(cached) = get_cached_friends_raw_at(&cache_key, Instant::now()) {
        return Ok(cached);
    }

    let fetch_lock = friends_fetch_lock_for(&cache_key);
    let _guard = fetch_lock.lock().await;
    if let Some(cached) = get_cached_friends_raw_at(&cache_key, Instant::now()) {
        return Ok(cached);
    }

    let gen_before = current_friends_cache_gen(&cache_key);
    let body = build_all_friends_body(&session.imei);
    let resp = get_protocol_hosts_custom(
        session,
        "profile",
        "api/social/friend/getfriends",
        Some(&body),
        Some("init=1"),
    )
    .await?;
    ensure_error_code_zero(&resp, "Không thể tải danh sách bạn bè")?;
    store_cached_friends_raw_at(&cache_key, gen_before, resp.clone(), Instant::now());
    Ok(resp)
}

pub async fn get_friends(session: &Session) -> Result<Vec<ThreadDto>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let resp = fetch_raw_friends_cached(session).await?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data_root = data_owned.as_ref().unwrap_or(&resp);

    let items: &[Value] = match data_root {
        Value::Array(arr) => arr.as_slice(),
        Value::Object(o) if o.get("friends").and_then(Value::as_array).is_some() => {
            o["friends"].as_array().map(Vec::as_slice).unwrap_or(&[])
        }
        Value::Object(o) if o.get("data").and_then(Value::as_array).is_some() => {
            o["data"].as_array().map(Vec::as_slice).unwrap_or(&[])
        }
        Value::Object(o) if o.get("items").and_then(Value::as_array).is_some() => {
            o["items"].as_array().map(Vec::as_slice).unwrap_or(&[])
        }
        _ => &[],
    };

    let mut threads: Vec<ThreadDto> = items.iter().filter_map(parse_friend_thread).collect();

    if !session.profile.send2me_id.is_empty()
        && !threads.iter().any(|t| t.id == session.profile.send2me_id)
    {
        threads.push(ThreadDto {
            id: session.profile.send2me_id.clone(),
            title: "Cloud của tôi (Saved Messages)".into(),
            original_name: "Cloud của tôi (Saved Messages)".into(),
            alias: String::new(),
            avatar: String::new(),
            kind: ThreadKind::Cloud,
            last_preview: String::new(),
            last_ts: 0,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
        });
    }

    Ok(threads)
}

/// Extract all deduplicated member UIDs from a `getmg-v2` group info object (`memVerList`,
/// stripping `_<ver>` suffixes from `"uid_ver"` entries, plus `creatorId`/`adminIds` and
/// `currentMems` fallback).
pub fn extract_group_member_uids_from_info(info: &Value) -> Vec<String> {
    fn push_uid(member_uids: &mut Vec<String>, raw: &str) {
        let uid = clean_uid(raw);
        if !uid.is_empty() && uid != "0" && !member_uids.iter().any(|x| x == &uid) {
            member_uids.push(uid);
        }
    }
    let mut member_uids: Vec<String> = Vec::new();
    if let Some(arr) = info.get("memVerList").and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item
                .as_str()
                .map(str::to_string)
                .or_else(|| item.as_u64().map(|n| n.to_string()))
            {
                push_uid(&mut member_uids, &s);
            }
        }
    }
    if let Some(creator) = pick_str(info, &["creatorId", "creator_id"]) {
        push_uid(&mut member_uids, &creator);
    }
    if let Some(admins) = info.get("adminIds").and_then(Value::as_array) {
        for a in admins {
            if let Some(s) = a
                .as_str()
                .map(str::to_string)
                .or_else(|| a.as_u64().map(|n| n.to_string()))
            {
                push_uid(&mut member_uids, &s);
            }
        }
    }
    if member_uids.is_empty() {
        if let Some(mems) = info.get("currentMems").and_then(Value::as_array) {
            for m in mems {
                if let Some(uid) = pick_str(m, &["id", "userId", "uid"]) {
                    push_uid(&mut member_uids, &uid);
                }
            }
        }
    }
    member_uids
}

/// Extract `clean_group_id -> Vec<member_uid>` from a `POST /api/group/getmg-v2` response,
/// skipping any groups listed in `removedsGroup`.
pub fn extract_group_member_uids_from_getmg_v2(resp: &Value) -> HashMap<String, Vec<String>> {
    let data_node = resp
        .pointer("/data/data")
        .or_else(|| resp.get("data"))
        .unwrap_or(resp);
    let mut removed: HashSet<String> = HashSet::new();
    if let Some(arr) = data_node.get("removedsGroup").and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item
                .as_str()
                .map(str::to_string)
                .or_else(|| item.as_u64().map(|n| n.to_string()))
            {
                let clean = clean_group_id(&s).trim().to_string();
                if !clean.is_empty() {
                    removed.insert(clean);
                }
            }
        }
    }
    let mut out = HashMap::new();
    if let Some(info_map) = data_node.get("gridInfoMap").and_then(Value::as_object) {
        for (raw_gid, info) in info_map {
            let gid = clean_group_id(raw_gid).trim().to_string();
            if gid.is_empty() || gid == "0" || removed.contains(&gid) {
                continue;
            }
            let members = extract_group_member_uids_from_info(info);
            if !members.is_empty() {
                out.insert(gid, members);
            }
        }
    }
    out
}

/// Fetch all joined groups AND their `memVerList`-extracted member UID map (`group_id -> Vec<uid>`)
/// in a single `getlg/v4` + `getmg-v2` round-trip so callers can persist `group_member_index`.
pub async fn get_groups_with_member_uids(
    session: &Session,
) -> Result<(Vec<ThreadDto>, HashMap<String, Vec<String>>)> {
    if !session.is_authenticated() {
        return Ok((Vec::new(), HashMap::new()));
    }
    let url = format!(
        "{}/api/group/getlg/v4?{}",
        session.domains.group.trim_end_matches('/'),
        session.common_params()
    );
    let raw = session.get_json(&url).await?;
    let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_not_expired(&resp)?;
    let data_node = resp
        .pointer("/data/data")
        .or_else(|| resp.get("data"))
        .unwrap_or(&resp);

    let Some(map) = data_node.get("gridVerMap").and_then(Value::as_object) else {
        return Ok((Vec::new(), HashMap::new()));
    };
    let gids: Vec<String> = map.keys().cloned().collect();
    if gids.is_empty() {
        return Ok((Vec::new(), HashMap::new()));
    }

    let (info_map, removed) = match fetch_group_profiles(session, &gids).await {
        Ok(res) => res,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(_) => Default::default(),
    };
    let mut need_mem_uids: Vec<String> = Vec::new();
    let mut groups = Vec::new();
    let mut group_member_uids: HashMap<String, Vec<String>> = HashMap::new();
    for gid in gids {
        let clean_gid = clean_group_id(&gid).to_string();
        if removed.contains(&gid) || removed.contains(&clean_gid) {
            continue;
        }
        let info = info_map.get(&gid).or_else(|| info_map.get(&clean_gid));
        let title = info
            .and_then(|v| pick_str(v, &["name", "groupName", "displayName"]))
            .unwrap_or_else(|| format!("Nhóm {gid}"));
        let avatar = info
            .and_then(|v| pick_str(v, &["fullAvt", "avt", "avatar", "groupAvatar", "thumb"]))
            .map(|u| normalize_avatar_url(&u))
            .unwrap_or_default();
        let canonical_id = if clean_gid.is_empty() {
            gid.clone()
        } else {
            clean_gid.clone()
        };
        if let Some(info_val) = info {
            let full_members = extract_group_member_uids_from_info(info_val);
            if !full_members.is_empty() {
                group_member_uids.insert(canonical_id.clone(), full_members);
            }
            if avatar.is_empty() {
                let (mids, _) = extract_group_member_ids(info_val);
                for uid in mids {
                    if !need_mem_uids.iter().any(|x| x == &uid) {
                        need_mem_uids.push(uid);
                    }
                }
            }
        }
        groups.push(ThreadDto {
            id: canonical_id,
            title: title.clone(),
            original_name: title,
            alias: String::new(),
            avatar,
            kind: ThreadKind::Group,
            last_preview: String::new(),
            last_ts: 0,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
        });
    }

    if !need_mem_uids.is_empty() {
        let mut all_profiles = Map::new();
        for chunk in need_mem_uids.chunks(50) {
            match get_mini_profiles(session, chunk).await {
                Ok(mp) => {
                    for (k, v) in mp {
                        all_profiles.insert(k, v);
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => {}
            }
        }
        for g in &mut groups {
            if g.avatar.is_empty() {
                let clean_gid = clean_group_id(&g.id);
                if let Some(info) = info_map.get(&g.id).or_else(|| info_map.get(clean_gid)) {
                    let (mids, tot) = extract_group_member_ids(info);
                    if let Some(multi) = format_multi_group_avatar(&g.title, &mids, tot, &all_profiles) {
                        g.avatar = multi;
                    }
                }
            }
        }
    }
    Ok((groups, group_member_uids))
}

pub async fn get_groups(session: &Session) -> Result<Vec<ThreadDto>> {
    Ok(get_groups_with_member_uids(session).await?.0)
}

async fn fetch_group_profiles_batch(
    session: &Session,
    chunk: &[String],
    all_info: &mut Map<String, Value>,
    all_removed: &mut HashSet<String>,
) -> Result<bool> {
    let mut gv_zero = Map::new();
    for gid in chunk {
        let clean = clean_group_id(gid);
        if !clean.is_empty() {
            gv_zero.insert(clean.to_string(), json!(0));
        }
    }
    if gv_zero.is_empty() {
        return Ok(true);
    }
    let body = obj(&[
        ("gridVerMap", json!(serde_json::to_string(&gv_zero)?)),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let hosts = session.domains.candidates("group");

    for host in hosts {
        let url = format!(
            "{}/api/group/getmg-v2?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        let raw = match session.post_form(&url, format!("params={params}")).await {
            Ok(v) => v,
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][groups] getmg-v2 ({host}) error: {e}");
                continue;
            }
        };
        let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
        ensure_not_expired(&resp)?;
        if let Some(code) = resp.get("error_code").and_then(Value::as_i64) {
            if code != 0 {
                eprintln!("[litechat][groups] getmg-v2 ({host}) error_code={code}");
                return Ok(false);
            }
        }
        let data_node = resp
            .pointer("/data/data")
            .or_else(|| resp.get("data"))
            .unwrap_or(&resp);

        if let Some(info_map) = data_node.get("gridInfoMap").and_then(Value::as_object) {
            for (k, v) in info_map {
                all_info.insert(k.clone(), v.clone());
            }
        }
        if let Some(arr) = data_node.get("removedsGroup").and_then(Value::as_array) {
            for r in arr {
                if let Some(s) = r.as_str() {
                    all_removed.insert(s.to_string());
                }
            }
        }
        return Ok(true);
    }
    Ok(false)
}

pub(super) async fn fetch_group_profiles(
    session: &Session,
    group_ids: &[String],
) -> Result<(Map<String, Value>, HashSet<String>)> {
    let mut all_info = Map::new();
    let mut all_removed = HashSet::new();

    for chunk in group_ids.chunks(20) {
        if !fetch_group_profiles_batch(session, chunk, &mut all_info, &mut all_removed).await?
            && chunk.len() > 5
        {
            for sub in chunk.chunks(5) {
                let _ = fetch_group_profiles_batch(session, sub, &mut all_info, &mut all_removed)
                    .await?;
            }
        }
    }
    Ok((all_info, all_removed))
}

fn extract_group_member_ids(info: &Value) -> (Vec<String>, usize) {
    let mut raw_ids: Vec<String> = Vec::new();
    if let Some(arr) = info.get("memVerList").and_then(Value::as_array) {
        for item in arr {
            let raw = item
                .as_str()
                .map(str::to_string)
                .or_else(|| item.as_u64().map(|n| n.to_string()));
            if let Some(s) = raw {
                let uid = s.split('_').next().unwrap_or("").trim();
                if !uid.is_empty() && !raw_ids.iter().any(|x| x == uid) {
                    raw_ids.push(uid.to_string());
                }
            }
        }
    }
    let mut sorted: Vec<String> = Vec::new();
    if let Some(creator) = pick_str(info, &["creatorId"]) {
        if raw_ids.iter().any(|x| x == &creator) {
            sorted.push(creator);
        }
    }
    if let Some(admins) = info.get("adminIds").and_then(Value::as_array) {
        for a in admins {
            let aid = a
                .as_str()
                .map(str::to_string)
                .or_else(|| a.as_u64().map(|n| n.to_string()))
                .unwrap_or_default();
            if !aid.is_empty()
                && raw_ids.iter().any(|x| x == &aid)
                && !sorted.iter().any(|x| x == &aid)
            {
                sorted.push(aid);
            }
        }
    }
    for uid in &raw_ids {
        if !sorted.iter().any(|x| x == uid) {
            sorted.push(uid.clone());
        }
    }
    let total = info
        .get("totalMember")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or_else(|| sorted.len())
        .max(sorted.len());
    sorted.truncate(4);
    (sorted, total)
}

fn format_multi_group_avatar(
    group_name: &str,
    mem_ids: &[String],
    total_members: usize,
    profiles: &Map<String, Value>,
) -> Option<String> {
    let fallback_names: Vec<&str> = group_name
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let mut slots: Vec<String> = Vec::new();
    for (idx, uid) in mem_ids.iter().take(4).enumerate() {
        let mut m_name = fallback_names
            .get(idx)
            .copied()
            .unwrap_or("Thành viên")
            .to_string();
        let mut m_ava = String::new();
        if let Some(p) = profiles.get(uid) {
            if let Some(n) = pick_str(p, &["displayName", "zaloName", "name", "display_name"]) {
                m_name = n;
            }
            if let Some(a) = pick_str(p, &["avatar", "avt", "profile_avatar"]) {
                m_ava = normalize_avatar_url(&a);
            }
        }
        let clean_name = m_name.replace([';', '|'], " ");
        let clean_ava = m_ava.replace([';', '|'], "");
        slots.push(format!("{clean_name}|{clean_ava}"));
    }
    if slots.is_empty() {
        return None;
    }
    let has_meaningful_slot = slots.iter().any(|s| {
        let mut parts = s.splitn(2, '|');
        let name = parts.next().unwrap_or("");
        let url = parts.next().unwrap_or("");
        !url.is_empty() || (!name.is_empty() && name != "Thành viên")
    });
    if !has_meaningful_slot {
        return None;
    }
    let tot = total_members.max(slots.len());
    Some(format!("multi:{tot};{}", slots.join(";")))
}

fn collect_profiles_into(node: &Value, out: &mut Map<String, Value>) {
    match node {
        Value::Object(obj) => {
            for (k, v) in obj {
                let clean_key = k.split('_').next().unwrap_or(k).trim();
                if !clean_key.is_empty() && v.is_object() {
                    out.insert(clean_key.to_string(), v.clone());
                }
            }
        }
        Value::Array(arr) => {
            for item in arr {
                if let Some(uid) = pick_str(item, &["userId", "uid", "id", "friendId"]) {
                    out.insert(uid, item.clone());
                }
            }
        }
        _ => {}
    }
}

fn parse_profiles_response(resp: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    for candidate in [
        resp.pointer("/data/profiles"),
        resp.get("profiles"),
        resp.pointer("/data/changed_profiles"),
        resp.get("changed_profiles"),
        resp.pointer("/data/data"),
        resp.get("data"),
    ]
    .into_iter()
    .flatten()
    {
        collect_profiles_into(candidate, &mut out);
        if !out.is_empty() {
            break;
        }
    }
    out
}

fn profile_entry_has_identity(v: &Value) -> bool {
    pick_str(v, &["displayName", "zaloName", "name", "display_name"]).is_some()
        || pick_str(v, &["avatar", "avt", "profile_avatar"])
            .is_some_and(|a| !normalize_avatar_url(&a).is_empty())
}

fn compute_missing_profile_uids(requested: &[String], found: &Map<String, Value>) -> Vec<String> {
    let mut missing = Vec::new();
    for raw in requested {
        let clean = clean_uid(raw);
        if clean.is_empty() || clean == "0" || missing.iter().any(|x| x == &clean) {
            continue;
        }
        let resolved = found
            .get(&clean)
            .is_some_and(profile_entry_has_identity);
        if !resolved {
            missing.push(clean);
        }
    }
    missing
}

fn merge_mini_profile_maps(primary: &mut Map<String, Value>, fallback: Map<String, Value>) {
    for (uid, val) in fallback {
        let clean = clean_uid(&uid);
        if clean.is_empty() || clean == "0" {
            continue;
        }
        let should_replace = match primary.get(&clean) {
            None => true,
            Some(existing) => {
                !profile_entry_has_identity(existing) && profile_entry_has_identity(&val)
            }
        };
        if should_replace {
            primary.insert(clean, val);
        }
    }
}

fn to_versioned_profile_ids(uids: &[String]) -> Vec<String> {
    uids.iter()
        .map(|uid| {
            let clean = uid.trim();
            if clean.contains('_') {
                clean.to_string()
            } else {
                format!("{clean}_0")
            }
        })
        .collect()
}

pub async fn get_mini_profiles(session: &Session, user_ids: &[String]) -> Result<Map<String, Value>> {
    if !session.is_authenticated() || user_ids.is_empty() {
        return Ok(Map::new());
    }
    let mut requested_clean: Vec<String> = Vec::new();
    for uid in user_ids {
        let clean = clean_uid(uid);
        if !clean.is_empty() && clean != "0" && !requested_clean.iter().any(|x| x == &clean) {
            requested_clean.push(clean);
        }
    }
    if requested_clean.is_empty() {
        return Ok(Map::new());
    }
    let versioned_ids = to_versioned_profile_ids(&requested_clean);

    let mut profile_hosts = session.domains.candidates("profile");
    for extra in [
        "https://profile-wpa.zaloapp.com",
        "https://tt-profile-wpa.chat.zalo.me",
    ] {
        if !profile_hosts.iter().any(|h| h == extra) {
            profile_hosts.push(extra.to_string());
        }
    }

    let mut merged = Map::new();
    let members_body = obj(&[("friend_pversion_map", json!(versioned_ids))]);
    let members_params = session.encoded_params(&members_body)?;
    for host in &profile_hosts {
        let url = format!(
            "{}/api/social/group/members?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session
            .post_form(&url, format!("params={members_params}"))
            .await
        {
            Ok(raw) => {
                let resp =
                    unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                if code == 0 {
                    let parsed = parse_profiles_response(&resp);
                    if !parsed.is_empty() {
                        merge_mini_profile_maps(&mut merged, parsed);
                        break;
                    }
                } else {
                    eprintln!("[litechat][profiles] group/members ({host}) error_code={code}");
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][profiles] group/members ({host}) error: {e}");
            }
        }
    }

    // Always query `/api/social/friend/getprofiles/v2` for any UIDs still missing after
    // `/api/social/group/members` (common for non-friend / stranger direct threads).
    let still_missing = compute_missing_profile_uids(&requested_clean, &merged);
    if !still_missing.is_empty() {
        let missing_versioned = to_versioned_profile_ids(&still_missing);
        let v2_body = obj(&[
            ("friend_pversion_map", json!(missing_versioned)),
            ("avatar_size", json!(120)),
            ("language", json!("vi")),
        ]);
        let v2_params = session.encoded_params(&v2_body)?;
        for host in &profile_hosts {
            let url = format!(
                "{}/api/social/friend/getprofiles/v2?{}",
                host.trim_end_matches('/'),
                session.common_params()
            );
            match session.post_form(&url, format!("params={v2_params}")).await {
                Ok(raw) => {
                    let resp =
                        unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                    ensure_not_expired(&resp)?;
                    let code = resp.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                    if code == 0 {
                        let parsed = parse_profiles_response(&resp);
                        if !parsed.is_empty() {
                            merge_mini_profile_maps(&mut merged, parsed);
                            break;
                        }
                    } else {
                        eprintln!(
                            "[litechat][profiles] friend/getprofiles/v2 ({host}) error_code={code}"
                        );
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(e) => {
                    eprintln!("[litechat][profiles] friend/getprofiles/v2 ({host}) error: {e}");
                }
            }
        }
    }

    Ok(merged)
}

/// Resolve display name & avatar for raw-UID / unresolved direct threads in 50-UID batches.
/// Returns `uid -> (display_name, avatar_url)`.
pub async fn hydrate_unresolved_direct_threads(
    session: &Session,
    uids: &[String],
) -> HashMap<String, (String, String)> {
    let mut out = HashMap::new();
    if !session.is_authenticated() || uids.is_empty() {
        return out;
    }
    let mut clean_uids: Vec<String> = Vec::new();
    for raw in uids {
        let clean = clean_uid(raw);
        if clean.is_empty()
            || clean == "0"
            || (!session.profile.uid.is_empty() && clean == session.profile.uid)
            || (!session.profile.send2me_id.is_empty() && clean == session.profile.send2me_id)
            || clean_uids.iter().any(|x| x == &clean)
        {
            continue;
        }
        clean_uids.push(clean);
    }
    if clean_uids.is_empty() {
        return out;
    }
    for chunk in clean_uids.chunks(50) {
        match get_mini_profiles(session, chunk).await {
            Ok(mp) => {
                for (k, v) in mp {
                    let uid = clean_uid(&k);
                    if uid.is_empty() || uid == "0" {
                        continue;
                    }
                    let name = pick_str(&v, &["displayName", "zaloName", "name", "display_name"])
                        .unwrap_or_default();
                    let avatar = pick_str(&v, &["avatar", "avt", "profile_avatar"])
                        .map(|u| normalize_avatar_url(&u))
                        .unwrap_or_default();
                    if !name.is_empty() || !avatar.is_empty() {
                        out.insert(uid, (name, avatar));
                    }
                }
            }
            Err(e) if is_expired_err(&e) => {
                eprintln!("[litechat][profiles] hydrate_unresolved_direct_threads expired: {e}");
                break;
            }
            Err(e) => {
                eprintln!("[litechat][profiles] hydrate_unresolved_direct_threads error: {e}");
            }
        }
    }
    out
}

const LAST_MSG_BUCKETS: &[(&str, bool)] = &[
    ("msgs", false),
    ("groupMsgs", true),
    ("pageMsgs", false),
    ("lastMsgs", false),
    ("strangerMsgs", false),
    ("strangers", false),
    ("otherMsgs", false),
    ("conversations", false),
    ("convs", false),
];

const LAST_MSG_OUTER_WRAPPER_KEYS: &[&str] = &[
    "id",
    "uid",
    "groupId",
    "grid",
    "groupName",
    "threadId",
    "conversId",
    "unread",
    "unreadCount",
    "totalUnread",
    "unread_count",
    "isUnread",
    "is_unread",
    "seen",
    "isSeen",
    "is_seen",
    "isRead",
    "is_read",
    "read",
    "seenUids",
    "seen_uids",
    "isGroup",
];

const LAST_MSG_INNER_PRECEDENCE_KEYS: &[&str] = &[
    "msgId",
    "globalMsgId",
    "realMsgId",
    "cliMsgId",
    "clientMsgId",
    "ts",
    "sendTime",
    "content",
    "msg",
    "message",
    "msgType",
    "type",
    "uidFrom",
    "fromUid",
    "fromId",
    "senderId",
    "idTo",
    "toid",
    "toId",
    "dName",
    "displayName",
    "fromName",
    "senderName",
    "action",
    "params",
    "isSelf",
    "is_self",
    "quote",
    "mentions",
    "propertyExt",
];

fn is_positive_id_or_ts_key(key: &str) -> bool {
    matches!(
        key,
        "msgId" | "globalMsgId" | "realMsgId" | "cliMsgId" | "clientMsgId" | "ts" | "sendTime"
    )
}

fn is_meaningful_inner_msg_value(key: &str, v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return false;
            }
            if is_positive_id_or_ts_key(key) {
                trimmed != "0" && trimmed != "-1"
            } else {
                true
            }
        }
        Value::Number(_) => {
            if is_positive_id_or_ts_key(key) {
                value_as_i64(v).is_some_and(|n| n > 0)
            } else {
                true
            }
        }
        Value::Object(m) => {
            if matches!(key, "content" | "msg" | "message") {
                !m.is_empty()
            } else {
                true
            }
        }
        Value::Array(a) => {
            if matches!(key, "content" | "msg" | "message") {
                !a.is_empty()
            } else {
                true
            }
        }
        Value::Bool(_) => true,
    }
}

fn is_zero_placeholder_value(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => {
            let trimmed = s.trim();
            trimmed.is_empty() || trimmed == "0" || trimmed == "-1"
        }
        Value::Number(_) => value_as_i64(v).is_some_and(|n| n <= 0),
        _ => false,
    }
}

fn normalize_last_msg_item(item: Value) -> Value {
    let Some(obj_map) = item.as_object() else {
        return item;
    };
    let nested = obj_map
        .get("lastMsg")
        .or_else(|| obj_map.get("last_msg"))
        .and_then(unwrap_json_field);
    let Some(Value::Object(inner_map)) = nested else {
        return item;
    };
    let mut merged = obj_map.clone();
    // Drop outer zero/empty placeholder message IDs & timestamps so inner values (including
    // alternate keys like `globalMsgId` / `sendTime`) are never shadowed.
    for key in [
        "msgId",
        "globalMsgId",
        "realMsgId",
        "cliMsgId",
        "clientMsgId",
        "ts",
        "sendTime",
    ] {
        if merged.get(key).is_some_and(is_zero_placeholder_value) {
            merged.remove(key);
        }
    }
    let inner_has_explicit_msg_id = ["msgId", "globalMsgId", "realMsgId"]
        .iter()
        .any(|k| {
            inner_map
                .get(*k)
                .is_some_and(|v| is_meaningful_inner_msg_value(k, v))
        });
    if !inner_has_explicit_msg_id {
        if let Some(inner_id) = inner_map.get("id") {
            if is_meaningful_inner_msg_value("msgId", inner_id)
                && !merged
                    .get("msgId")
                    .is_some_and(|v| is_meaningful_inner_msg_value("msgId", v))
            {
                merged.insert("msgId".to_string(), inner_id.clone());
            }
        }
    }
    for (k, v) in inner_map {
        if LAST_MSG_OUTER_WRAPPER_KEYS.contains(&k.as_str()) {
            let outer_missing_or_empty = match merged.get(&k) {
                None | Some(Value::Null) => true,
                Some(Value::String(s)) => s.trim().is_empty(),
                _ => false,
            };
            if outer_missing_or_empty {
                merged.insert(k, v);
            }
        } else if LAST_MSG_INNER_PRECEDENCE_KEYS.contains(&k.as_str()) {
            if is_meaningful_inner_msg_value(&k, &v) {
                merged.insert(k, v);
            } else {
                merged.entry(k).or_insert(v);
            }
        } else {
            merged.entry(k).or_insert(v);
        }
    }
    Value::Object(merged)
}

fn collect_last_msg_entries_inner(node: &Value, depth: u8, out: &mut Vec<(bool, Value)>) {
    let owned = unwrap_json_field(node);
    let current = owned.as_ref().unwrap_or(node);
    let Some(map) = current.as_object() else {
        if let Value::Array(arr) = current {
            for item in arr {
                let item_owned = unwrap_json_field(item);
                let effective = item_owned.as_ref().unwrap_or(item);
                if effective.is_object() {
                    out.push((false, normalize_last_msg_item(effective.clone())));
                }
            }
        }
        return;
    };

    for &(bucket, in_group) in LAST_MSG_BUCKETS {
        if let Some(raw) = map.get(bucket) {
            let bucket_owned = unwrap_json_field(raw);
            let bucket_val = bucket_owned.as_ref().unwrap_or(raw);
            if let Some(arr) = bucket_val.as_array() {
                for item in arr {
                    let item_owned = unwrap_json_field(item);
                    let effective = item_owned.as_ref().unwrap_or(item);
                    if effective.is_object() {
                        out.push((in_group, normalize_last_msg_item(effective.clone())));
                    }
                }
            }
        }
    }

    if depth > 0 {
        if let Some(inner) = map.get("data") {
            collect_last_msg_entries_inner(inner, depth - 1, out);
        }
    }
}

fn collect_last_msg_entries(root: &Value) -> Vec<(bool, Value)> {
    let mut out = Vec::new();
    collect_last_msg_entries_inner(root, 3, &mut out);
    out
}

pub async fn get_last_msgs(session: &Session) -> Result<Value> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let body = obj(&[
        ("threadIdLocalMsgId", json!("{}")),
        ("imei", json!(session.imei)),
    ]);
    let params = session
        .encoded_params(&body)
        .map(|p| format!("params={p}"))
        .unwrap_or_else(|_| Session::plain_params(&body));

    let mut conv_hosts = session.domains.candidates("conversation");
    if conv_hosts.is_empty() && !session.domains.conversation.is_empty() {
        push_unique_host(&mut conv_hosts, &session.domains.conversation);
    }
    if conv_hosts.is_empty() {
        anyhow::bail!("Thiếu cấu hình máy chủ conversation cho preloadconvers/get-last-msgs");
    }

    let mut empty_ok_resp: Option<Value> = None;
    let mut last_err: Option<anyhow::Error> = None;

    for host in &conv_hosts {
        let url = format!(
            "{}/api/preloadconvers/get-last-msgs?{}&{params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let decrypted = match session
                    .maybe_decrypt_strict(raw, Some(session.session_key_bytes()))
                {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!(
                            "[litechat][threads] api/preloadconvers/get-last-msgs ({host}) decrypt error: {e}"
                        );
                        last_err = Some(e);
                        continue;
                    }
                };
                let resp = unwrap_data_str(decrypted);
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code != 0 {
                    eprintln!(
                        "[litechat][threads] api/preloadconvers/get-last-msgs ({host}) error_code={code}"
                    );
                    last_err = Some(anyhow::anyhow!("api/preloadconvers/get-last-msgs error_code={code}"));
                    continue;
                }
                if !collect_last_msg_entries(&resp).is_empty() {
                    return Ok(resp);
                }
                if empty_ok_resp.is_none() {
                    empty_ok_resp = Some(resp);
                }
                break;
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][threads] api/preloadconvers/get-last-msgs ({host}) error: {e}");
                last_err = Some(e);
            }
        }
    }

    if let Some(resp) = empty_ok_resp {
        return Ok(resp);
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không thể tải danh sách tin nhắn gần nhất")))
}

/// Safe batch size per `GET {conversation}/api/preloadconvers/get-last-msgs` (`10053`) call,
/// matching Zalo PC 26.11.12 `max_preload_msg: 40`.
pub const PRELOAD_LAST_MSGS_BATCH_SIZE: usize = 40;
/// Exact batch size per `GET {chat}/api/preloadconvers/get-last-seen` (`12009`) call
/// verified from Zalo PC 26.11.12 `_fetchLastSeenThenProcess` (`v(group, 50)`, `v(oneone, 50)`).
pub const PRELOAD_LAST_SEEN_BATCH_SIZE: usize = 50;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PreloadSeenEntry {
    /// Canonical bare thread ID (`clean_group_id` for groups, `clean_uid` for direct chats).
    pub thread_id: String,
    pub is_group: bool,
    /// Server `lastMsgId` for own-read (`clearUnreadInfo` / `clearUnreads`).
    pub last_msg_id: Option<String>,
    /// Server `msgId` for peer-seen (`seens` / `seen` / `groupSeens`).
    pub peer_seen_msg_id: Option<String>,
    pub last_cli_msg_id: Option<String>,
    /// Own last-read watermark (`last_read_in_ts`, from `clearUnreadInfo` / `clearUnreads`).
    pub last_read_in_ts: i64,
    /// Peer-seen watermark (`peer_read_ts`, from `seens` / `seen` / explicit peer-seen fields).
    pub peer_read_ts: i64,
}

#[derive(Debug, Clone, Default)]
pub struct PreloadLastMsgsResponse {
    pub messages: Vec<MessageDto>,
    pub seen_entries: Vec<PreloadSeenEntry>,
    pub preview_threads: Vec<ThreadDto>,
}

fn is_valid_preload_server_msg_id(raw: &str) -> bool {
    let t = raw.trim();
    !t.is_empty()
        && t != "0"
        && t != "-1"
        && !t.starts_with("local-")
        && !t.starts_with("out_")
        && !t.starts_with("opt-")
}

/// Build the `threadIdLocalMsgId` map matching Zalo PC 26.11.12 `getLocalMsgIdForPreload`:
/// - Direct chats: `"{bare_uid}_0" => local_msg_id_or_"0"`
/// - Group chats:  `"{bare_gid}_1" => local_msg_id_or_"0"`
///
/// Cloud / invalid thread IDs are skipped.
pub fn build_preload_last_msgs_map(
    threads: &[(String, ThreadKind, Option<String>)],
) -> Map<String, Value> {
    let mut map = Map::new();
    for (raw_id, kind, local_msg_id) in threads {
        if *kind == ThreadKind::Cloud {
            continue;
        }
        let trimmed = raw_id.trim();
        if trimmed.is_empty()
            || trimmed == "0"
            || trimmed == "-1"
            || trimmed.eq_ignore_ascii_case("cloud-me")
            || trimmed.to_ascii_lowercase().starts_with("cloud_")
        {
            continue;
        }
        let is_group = *kind == ThreadKind::Group
            || trimmed.starts_with("group_")
            || trimmed.starts_with('g')
            || trimmed.starts_with('G');
        let key = if is_group {
            let bare = clean_group_id(trimmed).trim();
            if bare.is_empty() || bare == "0" {
                continue;
            }
            format!("{bare}_1")
        } else {
            let bare = clean_uid(trimmed);
            if bare.is_empty() || bare == "0" {
                continue;
            }
            format!("{bare}_0")
        };
        let msg_val = local_msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_valid_preload_server_msg_id(s))
            .unwrap_or("0");
        map.insert(key, json!(msg_val));
    }
    map
}

/// Build the Zalo PC 26.11.12–exact `threadIdLocalMsgId` map (`getLocalMsgIdForPreload`,
/// `max_preload_msg = 40`): includes ONLY the most recent threads that already have a valid
/// server `msg_id`, capped at `max_entries`, returning `{}` when no thread has a local server
/// message yet. Never floods the server with hundreds of `"0"` placeholder entries.
pub fn build_preload_last_msgs_local_map(
    threads: &[(String, ThreadKind, Option<String>)],
    max_entries: usize,
) -> Map<String, Value> {
    let cap = max_entries.max(1);
    let mut map = Map::new();
    for (raw_id, kind, local_msg_id) in threads {
        if map.len() >= cap {
            break;
        }
        if *kind == ThreadKind::Cloud {
            continue;
        }
        let Some(valid_msg_id) = local_msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_valid_preload_server_msg_id(s))
        else {
            continue;
        };
        let trimmed = raw_id.trim();
        if trimmed.is_empty()
            || trimmed == "0"
            || trimmed == "-1"
            || trimmed.eq_ignore_ascii_case("cloud-me")
            || trimmed.to_ascii_lowercase().starts_with("cloud_")
        {
            continue;
        }
        let is_group = *kind == ThreadKind::Group
            || trimmed.starts_with("group_")
            || trimmed.starts_with('g')
            || trimmed.starts_with('G');
        let key = if is_group {
            let bare = clean_group_id(trimmed).trim();
            if bare.is_empty() || bare == "0" {
                continue;
            }
            format!("{bare}_1")
        } else {
            let bare = clean_uid(trimmed);
            if bare.is_empty() || bare == "0" {
                continue;
            }
            format!("{bare}_0")
        };
        map.entry(key).or_insert_with(|| json!(valid_msg_id));
    }
    map
}

/// Build the exact encrypted-params JSON body for `GET {conversation}/api/preloadconvers/get-last-msgs` (`10053`):
/// `{ "threadIdLocalMsgId": JSON.stringify(map), "imei": imei }`.
pub fn build_preload_last_msgs_body(
    thread_local_msg_map: &Map<String, Value>,
    imei: &str,
) -> Value {
    let serialized = serde_json::to_string(thread_local_msg_map).unwrap_or_else(|_| "{}".into());
    obj(&[
        ("threadIdLocalMsgId", json!(serialized)),
        ("imei", json!(imei)),
    ])
}

/// Partition threads into `(group_ids, oneone_ids)` chunks (each capped at `batch_size`, default 50)
/// with bare IDs matching Zalo PC 26.11.12 `_getConvToGet` / `_fetchLastSeenThenProcess`.
pub fn build_preload_last_seen_chunks(
    threads: &[(String, ThreadKind)],
    batch_size: usize,
) -> Vec<(Vec<String>, Vec<String>)> {
    let step = batch_size.max(1);
    let mut group_ids: Vec<String> = Vec::new();
    let mut group_seen: HashSet<String> = HashSet::new();
    let mut oneone_ids: Vec<String> = Vec::new();
    let mut oneone_seen: HashSet<String> = HashSet::new();

    for (raw_id, kind) in threads {
        if *kind == ThreadKind::Cloud {
            continue;
        }
        let trimmed = raw_id.trim();
        if trimmed.is_empty()
            || trimmed == "0"
            || trimmed == "-1"
            || trimmed.eq_ignore_ascii_case("cloud-me")
            || trimmed.to_ascii_lowercase().starts_with("cloud_")
        {
            continue;
        }
        let is_group = *kind == ThreadKind::Group
            || trimmed.starts_with("group_")
            || trimmed.starts_with('g')
            || trimmed.starts_with('G');
        if is_group {
            let bare = clean_group_id(trimmed).trim().to_string();
            if !bare.is_empty() && bare != "0" && group_seen.insert(bare.clone()) {
                group_ids.push(bare);
            }
        } else {
            let bare = clean_uid(trimmed);
            if !bare.is_empty() && bare != "0" && oneone_seen.insert(bare.clone()) {
                oneone_ids.push(bare);
            }
        }
    }

    let total_chunks = group_ids
        .len()
        .div_ceil(step)
        .max(oneone_ids.len().div_ceil(step));
    let mut out = Vec::with_capacity(total_chunks);
    for idx in 0..total_chunks {
        let g_start = (idx * step).min(group_ids.len());
        let g_end = ((idx + 1) * step).min(group_ids.len());
        let u_start = (idx * step).min(oneone_ids.len());
        let u_end = ((idx + 1) * step).min(oneone_ids.len());
        let g_slice = group_ids[g_start..g_end].to_vec();
        let u_slice = oneone_ids[u_start..u_end].to_vec();
        if !g_slice.is_empty() || !u_slice.is_empty() {
            out.push((g_slice, u_slice));
        }
    }
    out
}

/// Build the exact encrypted-params JSON body for `GET {chat}/api/preloadconvers/get-last-seen` (`12009`):
/// `{ "param": JSON.stringify({ "group": [...], "oneone": [...] }) }`.
pub fn build_preload_last_seen_body(group_ids: &[String], oneone_ids: &[String]) -> Value {
    let inner = json!({
        "group": group_ids,
        "oneone": oneone_ids,
    });
    let serialized = serde_json::to_string(&inner)
        .unwrap_or_else(|_| r#"{"group":[],"oneone":[]}"#.to_string());
    obj(&[("param", json!(serialized))])
}

fn plausible_epoch_ms_from_cli_id(raw: &str) -> i64 {
    let trimmed = raw.trim();
    if trimmed.len() == 13 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(v) = trimmed.parse::<i64>() {
            if (1_000_000_000_000..=4_102_444_800_000).contains(&v) {
                return v;
            }
        }
    }
    0
}

fn extract_ts_from_keys(item: &Value, keys: &[&str]) -> i64 {
    for k in keys {
        if let Some(v) = item.get(*k) {
            if let Some(n) = value_as_i64(v).filter(|&n| n > 0) {
                return normalize_ts_ms(n);
            }
        }
    }
    0
}

fn parse_single_seen_item(
    item: &Value,
    default_is_group: Option<bool>,
    is_peer_seen_bucket: bool,
) -> Option<PreloadSeenEntry> {
    let obj_map = item.as_object()?;
    let raw_id = pick_str(
        item,
        &[
            "idTo",
            "toUid",
            "threadId",
            "convId",
            "conversId",
            "groupId",
            "grid",
            "uid",
            "userId",
            "id",
        ],
    )?;
    let trimmed_id = raw_id.trim();
    if trimmed_id.is_empty() || trimmed_id == "0" || trimmed_id == "-1" {
        return None;
    }
    let is_group = default_is_group.unwrap_or_else(|| {
        is_group_flag(item)
            || obj_map.get("is_group").and_then(value_as_bool) == Some(true)
            || obj_map.get("grid").is_some()
            || obj_map.get("groupId").is_some()
            || trimmed_id.starts_with("group_")
            || trimmed_id.starts_with('g')
            || trimmed_id.starts_with('G')
    });
    let thread_id = if is_group {
        clean_group_id(trimmed_id).trim().to_string()
    } else {
        clean_uid(trimmed_id)
    };
    if thread_id.is_empty() || thread_id == "0" {
        return None;
    }

    let raw_msg_id = pick_str(item, &["lastMsgId", "msgId", "globalMsgId", "realMsgId"])
        .filter(|s| is_valid_preload_server_msg_id(s));
    let last_cli_msg_id = pick_str(item, &["lastCliMsgId", "cliMsgId", "clientMsgId"])
        .filter(|s| !s.is_empty() && s != "0" && s != "-1");
    let cli_ts_fallback = last_cli_msg_id
        .as_deref()
        .map(plausible_epoch_ms_from_cli_id)
        .unwrap_or(0);

    let explicit_peer_ts = extract_ts_from_keys(
        item,
        &[
            "peerSeenTs",
            "peer_seen_ts",
            "peerReadTs",
            "peer_read_ts",
            "seenTs",
            "seen_ts",
            "seenTime",
            "seen_time",
        ],
    );
    let generic_ts = extract_ts_from_keys(
        item,
        &[
            "ts",
            "time",
            "readTs",
            "read_ts",
            "lastReadTs",
            "last_read_ts",
            "lastSeenTs",
            "last_seen_ts",
            "receiveAt",
            "actionTime",
            "updatedAt",
        ],
    );
    let has_peer_seen_signal = is_peer_seen_bucket
        || explicit_peer_ts > 0
        || obj_map.get("seen").and_then(value_as_i64) == Some(1)
        || obj_map
            .get("seenUids")
            .or_else(|| obj_map.get("seen_uids"))
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());

    let (last_read_in_ts, peer_read_ts) = if is_peer_seen_bucket {
        let peer_ts = explicit_peer_ts
            .max(generic_ts)
            .max(cli_ts_fallback);
        (0, peer_ts)
    } else {
        let read_ts = generic_ts.max(cli_ts_fallback);
        let peer_ts = if has_peer_seen_signal {
            explicit_peer_ts.max(generic_ts).max(cli_ts_fallback)
        } else {
            explicit_peer_ts
        };
        (read_ts, peer_ts)
    };

    let (last_msg_id, peer_seen_msg_id) = if is_peer_seen_bucket {
        (None, raw_msg_id)
    } else if has_peer_seen_signal {
        (raw_msg_id.clone(), raw_msg_id)
    } else {
        (raw_msg_id, None)
    };

    if last_msg_id.is_none()
        && peer_seen_msg_id.is_none()
        && last_cli_msg_id.is_none()
        && last_read_in_ts <= 0
        && peer_read_ts <= 0
    {
        return None;
    }

    Some(PreloadSeenEntry {
        thread_id,
        is_group,
        last_msg_id,
        peer_seen_msg_id,
        last_cli_msg_id,
        last_read_in_ts,
        peer_read_ts,
    })
}

fn merge_seen_entry(acc: &mut HashMap<(String, bool), PreloadSeenEntry>, entry: PreloadSeenEntry) {
    let key = (entry.thread_id.clone(), entry.is_group);
    match acc.get_mut(&key) {
        Some(existing) => {
            existing.last_read_in_ts = existing.last_read_in_ts.max(entry.last_read_in_ts);
            existing.peer_read_ts = existing.peer_read_ts.max(entry.peer_read_ts);
            if existing.last_msg_id.is_none() {
                existing.last_msg_id = entry.last_msg_id;
            }
            if existing.peer_seen_msg_id.is_none() {
                existing.peer_seen_msg_id = entry.peer_seen_msg_id;
            }
            if existing.last_cli_msg_id.is_none() {
                existing.last_cli_msg_id = entry.last_cli_msg_id;
            }
        }
        None => {
            acc.insert(key, entry);
        }
    }
}

fn collect_seen_entries_from_node(
    node: &Value,
    depth: u8,
    acc: &mut HashMap<(String, bool), PreloadSeenEntry>,
) {
    let owned = unwrap_json_field(node);
    let current = owned.as_ref().unwrap_or(node);
    match current {
        Value::Array(arr) => {
            for item in arr {
                let item_owned = unwrap_json_field(item);
                let eff = item_owned.as_ref().unwrap_or(item);
                if let Some(entry) = parse_single_seen_item(eff, None, false) {
                    merge_seen_entry(acc, entry);
                }
            }
        }
        Value::Object(map) => {
            let bucket_specs: &[(&str, Option<bool>, bool)] = &[
                ("clearUnreadInfo", None, false),
                ("clearUnreads", None, false),
                ("clear_unreads", None, false),
                ("seens", None, true),
                ("seen", None, true),
                ("peerSeens", None, true),
                ("groupSeens", Some(true), true),
                ("group", Some(true), false),
                ("oneone", Some(false), false),
            ];
            for &(bucket, default_grp, is_peer_bucket) in bucket_specs {
                if let Some(raw) = map.get(bucket) {
                    let unwrapped = unwrap_json_field(raw);
                    let val = unwrapped.as_ref().unwrap_or(raw);
                    if let Some(arr) = val.as_array() {
                        for item in arr {
                            let item_owned = unwrap_json_field(item);
                            let eff = item_owned.as_ref().unwrap_or(item);
                            if let Some(entry) =
                                parse_single_seen_item(eff, default_grp, is_peer_bucket)
                            {
                                merge_seen_entry(acc, entry);
                            }
                        }
                    }
                }
            }
            if depth > 0 {
                if let Some(inner) = map.get("data") {
                    collect_seen_entries_from_node(inner, depth - 1, acc);
                }
            }
        }
        _ => {}
    }
}

/// Parse a `GET {conversation}/api/preloadconvers/get-last-msgs` (`10053`) JSON response
/// into parsed rich `MessageDto` items, preview `ThreadDto` hints, and embedded seen/read entries.
pub fn parse_preload_last_msgs_response(
    resp: &Value,
    my_uid: &str,
    send2me_id: &str,
    extra_names: &HashMap<String, String>,
) -> Result<PreloadLastMsgsResponse> {
    ensure_error_code_zero(resp, "preloadconvers/get-last-msgs lỗi")?;
    let unwrapped = unwrap_data_str(resp.clone());
    let mut preview_threads: Vec<ThreadDto> = Vec::new();
    let (_rk, messages, _last_msg_ids) = apply_last_msgs_to_threads_with_ids(
        &mut preview_threads,
        &unwrapped,
        my_uid,
        send2me_id,
        extra_names,
    );
    let mut seen_acc: HashMap<(String, bool), PreloadSeenEntry> = HashMap::new();
    collect_seen_entries_from_node(&unwrapped, 3, &mut seen_acc);
    let mut seen_entries: Vec<PreloadSeenEntry> = seen_acc.into_values().collect();
    seen_entries.sort_by(|a, b| a.thread_id.cmp(&b.thread_id));
    Ok(PreloadLastMsgsResponse {
        messages,
        seen_entries,
        preview_threads,
    })
}

/// Parse a `GET {chat}/api/preloadconvers/get-last-seen` (`12009`) JSON response into
/// normalized monotonic seen/read watermark entries.
pub fn parse_preload_last_seen_response(resp: &Value) -> Result<Vec<PreloadSeenEntry>> {
    ensure_error_code_zero(resp, "preloadconvers/get-last-seen lỗi")?;
    let unwrapped = unwrap_data_str(resp.clone());
    let mut acc: HashMap<(String, bool), PreloadSeenEntry> = HashMap::new();
    collect_seen_entries_from_node(&unwrapped, 3, &mut acc);
    let mut out: Vec<PreloadSeenEntry> = acc.into_values().collect();
    out.sort_by(|a, b| a.thread_id.cmp(&b.thread_id));
    Ok(out)
}

async fn get_preload_last_msgs_chunk_raw(
    session: &Session,
    thread_local_msg_map: &Map<String, Value>,
) -> Result<Value> {
    let body = build_preload_last_msgs_body(thread_local_msg_map, &session.imei);
    let params = session
        .encoded_params(&body)
        .map(|p| format!("params={p}"))
        .unwrap_or_else(|_| Session::plain_params(&body));

    let mut conv_hosts = session.domains.candidates("conversation");
    if conv_hosts.is_empty() && !session.domains.conversation.is_empty() {
        push_unique_host(&mut conv_hosts, &session.domains.conversation);
    }
    if conv_hosts.is_empty() {
        anyhow::bail!("Thiếu cấu hình máy chủ conversation cho preloadconvers/get-last-msgs");
    }

    let mut last_err: Option<anyhow::Error> = None;
    for host in &conv_hosts {
        let url = format!(
            "{}/api/preloadconvers/get-last-msgs?{}&{params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let decrypted = match session
                    .maybe_decrypt_strict(raw, Some(session.session_key_bytes()))
                {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!(
                            "[litechat][preloadconvers] get-last-msgs ({host}) decrypt error: {e}"
                        );
                        last_err = Some(e);
                        continue;
                    }
                };
                let resp = unwrap_data_str(decrypted);
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    return Ok(resp);
                }
                let msg = pick_str(&resp, &["error_message", "message"])
                    .unwrap_or_else(|| format!("error_code={code}"));
                eprintln!(
                    "[litechat][preloadconvers] get-last-msgs ({host}) error_code={code}: {msg}"
                );
                last_err = Some(anyhow::anyhow!(
                    "preloadconvers/get-last-msgs ({host}) lỗi {code}: {msg}"
                ));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][preloadconvers] get-last-msgs ({host}) error: {e}");
                last_err = Some(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| {
        anyhow::anyhow!("Không thể tải preloadconvers/get-last-msgs từ máy chủ")
    }))
}

/// Fetch `GET {conversation}/api/preloadconvers/get-last-msgs` (`10053`) matching Zalo PC 26.11.12
/// (`getLocalMsgIdForPreload`, `max_preload_msg: 40`): sends a single request with up to 40 most
/// recent threads that have a persisted server `msg_id` (or `{}` when none exist locally yet).
pub async fn preload_convers_last_msgs(
    session: &Session,
    thread_local_msgs: &[(String, ThreadKind, Option<String>)],
    extra_names: &HashMap<String, String>,
) -> Result<PreloadLastMsgsResponse> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let local_map = build_preload_last_msgs_local_map(thread_local_msgs, PRELOAD_LAST_MSGS_BATCH_SIZE);
    let chunk_maps: Vec<Map<String, Value>> = vec![local_map];

    let mut all_messages: Vec<MessageDto> = Vec::new();
    let mut seen_msg_keys: HashSet<(String, String)> = HashSet::new();
    let mut seen_acc: HashMap<(String, bool), PreloadSeenEntry> = HashMap::new();
    let mut preview_by_id: HashMap<String, ThreadDto> = HashMap::new();
    let mut any_ok = false;
    let mut last_err: Option<anyhow::Error> = None;

    for chunk_map in &chunk_maps {
        match get_preload_last_msgs_chunk_raw(session, chunk_map).await {
            Ok(resp) => {
                match parse_preload_last_msgs_response(
                    &resp,
                    &session.profile.uid,
                    &session.profile.send2me_id,
                    extra_names,
                ) {
                    Ok(parsed) => {
                        any_ok = true;
                        for msg in parsed.messages {
                            let key = (msg.thread_id.clone(), msg.msg_id.clone());
                            if seen_msg_keys.insert(key) {
                                all_messages.push(msg);
                            }
                        }
                        for entry in parsed.seen_entries {
                            merge_seen_entry(&mut seen_acc, entry);
                        }
                        for t in parsed.preview_threads {
                            match preview_by_id.get_mut(&t.id) {
                                Some(cur) => {
                                    if t.last_ts > cur.last_ts
                                        || (t.last_ts == cur.last_ts
                                            && cur.last_preview.is_empty()
                                            && !t.last_preview.is_empty())
                                    {
                                        *cur = t;
                                    }
                                }
                                None => {
                                    preview_by_id.insert(t.id.clone(), t);
                                }
                            }
                        }
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => last_err = Some(e),
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }

    if !any_ok {
        if let Some(err) = last_err {
            return Err(err);
        }
    }

    let mut seen_entries: Vec<PreloadSeenEntry> = seen_acc.into_values().collect();
    seen_entries.sort_by(|a, b| a.thread_id.cmp(&b.thread_id));
    let mut preview_threads: Vec<ThreadDto> = preview_by_id.into_values().collect();
    preview_threads.sort_by(|a, b| b.last_ts.cmp(&a.last_ts).then_with(|| a.id.cmp(&b.id)));
    Ok(PreloadLastMsgsResponse {
        messages: all_messages,
        seen_entries,
        preview_threads,
    })
}

/// Fetch `GET {chat}/api/preloadconvers/get-last-seen` (`12009`) in chunks of 50 group + 50 direct
/// thread IDs, matching Zalo PC 26.11.12 `_fetchLastSeenThenProcess`.
pub async fn preload_convers_last_seen(
    session: &Session,
    threads: &[(String, ThreadKind)],
) -> Result<Vec<PreloadSeenEntry>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let chunks = build_preload_last_seen_chunks(threads, PRELOAD_LAST_SEEN_BATCH_SIZE);
    if chunks.is_empty() {
        return Ok(Vec::new());
    }
    let mut chat_hosts = session.domains.candidates("chat");
    if chat_hosts.is_empty() && !session.domains.chat.is_empty() {
        push_unique_host(&mut chat_hosts, &session.domains.chat);
    }
    if chat_hosts.is_empty() {
        anyhow::bail!("Thiếu cấu hình máy chủ chat cho preloadconvers/get-last-seen");
    }

    let mut acc: HashMap<(String, bool), PreloadSeenEntry> = HashMap::new();
    let mut any_ok = false;
    let mut last_err: Option<anyhow::Error> = None;

    for (group_chunk, oneone_chunk) in &chunks {
        let body = build_preload_last_seen_body(group_chunk, oneone_chunk);
        let params = session
            .encoded_params(&body)
            .map(|p| format!("params={p}"))
            .unwrap_or_else(|_| Session::plain_params(&body));

        let mut chunk_ok = false;
        for host in &chat_hosts {
            let url = format!(
                "{}/api/preloadconvers/get-last-seen?{}&{params}",
                host.trim_end_matches('/'),
                session.common_params()
            );
            match session.get_json(&url).await {
                Ok(raw) => {
                    let decrypted = match session
                        .maybe_decrypt_strict(raw, Some(session.session_key_bytes()))
                    {
                        Ok(v) => v,
                        Err(e) => {
                            eprintln!(
                                "[litechat][preloadconvers] get-last-seen ({host}) decrypt error: {e}"
                            );
                            last_err = Some(e);
                            continue;
                        }
                    };
                    let resp = unwrap_data_str(decrypted);
                    ensure_not_expired(&resp)?;
                    match parse_preload_last_seen_response(&resp) {
                        Ok(entries) => {
                            for entry in entries {
                                merge_seen_entry(&mut acc, entry);
                            }
                            chunk_ok = true;
                            any_ok = true;
                            break;
                        }
                        Err(e) if is_expired_err(&e) => return Err(e),
                        Err(e) => {
                            last_err = Some(e);
                        }
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(e) => {
                    last_err = Some(e);
                }
            }
        }
        if !chunk_ok {
            eprintln!("[litechat][threads] preloadconvers/get-last-seen chunk failed");
        }
    }

    if !any_ok {
        if let Some(err) = last_err {
            return Err(err);
        }
    }

    let mut out: Vec<PreloadSeenEntry> = acc.into_values().collect();
    out.sort_by(|a, b| a.thread_id.cmp(&b.thread_id));
    Ok(out)
}

fn is_numeric_direct_uid(uid: &str) -> bool {
    !uid.is_empty() && uid != "0" && uid.chars().all(|c| c.is_ascii_digit())
}

fn parse_pinned_thread_ids_split(resp: &Value) -> (HashSet<String>, HashSet<String>) {
    let mut all_pinned = HashSet::new();
    let mut direct_pinned = HashSet::new();
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let inner_owned = data.get("data").and_then(unwrap_json_field);
    let effective = inner_owned.as_ref().unwrap_or(data);

    let mut raw_arrays: Vec<Vec<Value>> = Vec::new();
    if let Some(arr) = effective.as_array() {
        raw_arrays.push(arr.clone());
    }
    for key in ["conversations", "pinConvers", "list", "items"] {
        if let Some(raw) = effective.get(key) {
            let unwrapped = unwrap_json_field(raw);
            let val = unwrapped.as_ref().unwrap_or(raw);
            if let Some(arr) = val.as_array() {
                raw_arrays.push(arr.clone());
            }
        }
    }

    for arr in raw_arrays {
        for item in arr {
            let (raw_id, explicit_group) = match &item {
                Value::String(s) => (Some(s.trim().to_string()), false),
                Value::Number(n) => (Some(n.to_string()), false),
                Value::Object(_) => {
                    let is_grp = is_group_flag(&item)
                        || item.get("is_group").and_then(value_as_bool) == Some(true)
                        || item.get("type").and_then(value_as_i64) == Some(1)
                        || item.get("grid").is_some()
                        || item.get("groupId").is_some();
                    (
                        pick_str(&item, &["id", "threadId", "conversId", "grid", "uid"]),
                        is_grp,
                    )
                }
                _ => (None, false),
            };
            if let Some(id) = raw_id {
                let prefixed_group = id.starts_with("group_")
                    || id.starts_with('g')
                    || id.starts_with('G');
                let is_grp = explicit_group || prefixed_group;
                let clean = if is_grp {
                    clean_group_id(&id).to_string()
                } else {
                    let stripped = id
                        .strip_prefix('u')
                        .or_else(|| id.strip_prefix('U'))
                        .filter(|rest| rest.bytes().next().is_some_and(|b| b.is_ascii_digit()))
                        .unwrap_or(&id);
                    clean_uid(stripped)
                };
                if !clean.is_empty() && clean != "0" {
                    all_pinned.insert(clean.clone());
                    if !is_grp && is_numeric_direct_uid(&clean) {
                        direct_pinned.insert(clean);
                    }
                }
            }
        }
    }
    (all_pinned, direct_pinned)
}

async fn fetch_pinned_thread_ids_split(
    session: &Session,
) -> Result<(HashSet<String>, HashSet<String>)> {
    if !session.is_authenticated() {
        return Ok((HashSet::new(), HashSet::new()));
    }
    let hosts = session.domains.candidates("conversation");
    if hosts.is_empty() {
        return Ok((HashSet::new(), HashSet::new()));
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let params = session
        .encoded_params(&body)
        .map(|p| format!("params={p}"))
        .unwrap_or_else(|_| Session::plain_params(&body));
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/pinconvers/list?{}&{params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp =
                    unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    return Ok(parse_pinned_thread_ids_split(&resp));
                }
                last_err = Some(anyhow::anyhow!("pinconvers/list error_code={code}"));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    if let Some(err) = last_err {
        return Err(err);
    }
    Ok((HashSet::new(), HashSet::new()))
}

fn unwrap_unread_mark_data_node(resp: &Value) -> Option<Value> {
    let first = unwrap_history_data_node(resp)?;
    if let Some(inner) = first.get("data") {
        match inner {
            Value::String(s) => {
                let trimmed = s.trim();
                if trimmed.starts_with('{') && trimmed.ends_with('}') {
                    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                        if parsed.is_object() {
                            return Some(parsed);
                        }
                    }
                }
            }
            Value::Object(_) => return Some(inner.clone()),
            _ => {}
        }
    }
    if first.is_object() {
        Some(first)
    } else {
        None
    }
}

fn collect_unread_mark_ids(
    node: &Value,
    keys: &[&str],
    is_group: bool,
    out: &mut HashSet<String>,
) -> bool {
    let mut found = false;
    for key in keys {
        let Some(raw) = node.get(*key) else {
            continue;
        };
        found = true;
        let parsed_arr: Option<Vec<Value>> = match raw {
            Value::Array(arr) => Some(arr.clone()),
            Value::String(s) if s.trim().starts_with('[') => {
                serde_json::from_str::<Vec<Value>>(s.trim()).ok()
            }
            _ => None,
        };
        let Some(arr) = parsed_arr else {
            continue;
        };
        for item in arr {
            let raw_id = match &item {
                Value::String(s) => Some(s.trim().to_string()),
                Value::Number(n) => Some(n.to_string()),
                Value::Object(_) => {
                    if is_group {
                        pick_str(&item, &["id", "grid", "groupId", "threadId", "conversId"])
                    } else {
                        pick_str(&item, &["id", "uid", "userId", "threadId", "conversId"])
                    }
                }
                _ => None,
            };
            if let Some(id_str) = raw_id {
                let clean = if is_group
                    || id_str.starts_with("group_")
                    || id_str.starts_with('g')
                    || id_str.starts_with('G')
                {
                    clean_group_id(&id_str).to_string()
                } else {
                    id_str.trim().to_string()
                };
                if !clean.is_empty() && clean != "0" {
                    out.insert(clean);
                }
            }
        }
    }
    found
}

fn parse_unread_marks_split(resp: &Value) -> Option<(HashSet<String>, HashSet<String>)> {
    if let Some(code) = resp.get("error_code").and_then(value_as_i64) {
        if code != 0 {
            return None;
        }
    }
    let data_node = unwrap_unread_mark_data_node(resp)?;
    let mut user_ids = HashSet::new();
    let mut group_ids = HashSet::new();
    let found_users =
        collect_unread_mark_ids(&data_node, &["convsUser", "convs_user"], false, &mut user_ids);
    let found_groups = collect_unread_mark_ids(
        &data_node,
        &["convsGroup", "convs_group"],
        true,
        &mut group_ids,
    );
    if !found_users && !found_groups {
        return None;
    }
    Some((user_ids, group_ids))
}

/// Parse `/api/convers/get-unread-mark` response into the set of unread thread IDs.
/// Returns `None` on non-zero `error_code` or unrecognized response structure so callers
/// safely fall back without clobbering local unread state.
pub fn parse_unread_marks_response(resp: &Value) -> Option<HashSet<String>> {
    let (mut users, groups) = parse_unread_marks_split(resp)?;
    users.extend(groups);
    Some(users)
}

async fn fetch_unread_marks_split(
    session: &Session,
) -> Result<Option<(HashSet<String>, HashSet<String>)>> {
    if !session.is_authenticated() {
        return Ok(None);
    }
    let mut conv_hosts = session.domains.candidates("conversation");
    if conv_hosts.is_empty() && !session.domains.conversation.is_empty() {
        push_unique_host(&mut conv_hosts, &session.domains.conversation);
    }
    if conv_hosts.is_empty() {
        return Ok(None);
    }
    let attempts = [
        ("api/conv/getUnreadMark", json!({})),
        (
            "api/convers/get-unread-mark",
            obj(&[("imei", json!(session.imei))]),
        ),
    ];
    for (path, body) in attempts {
        let params = session
            .encoded_params(&body)
            .map(|p| format!("params={p}"))
            .unwrap_or_else(|_| Session::plain_params(&body));
        for base_host in &conv_hosts {
            let url = format!(
                "{}/{path}?{}&{params}",
                base_host.trim_end_matches('/'),
                session.common_params()
            );
            let raw = match session.get_json(&url).await {
                Ok(v) => v,
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => continue,
            };
            let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
            ensure_not_expired(&resp)?;
            if let Some(parsed) = parse_unread_marks_split(&resp) {
                return Ok(Some(parsed));
            }
        }
    }
    Ok(None)
}

/// Best-effort fetch of `/api/conv/getUnreadMark` (with fallback to legacy
/// `/api/convers/get-unread-mark`) on the `conversation` service host.
/// Propagates `SessionError::Expired`; falls back to `Ok(None)` on network errors or unknown schema.
pub async fn fetch_unread_marks(session: &Session) -> Result<Option<HashSet<String>>> {
    Ok(fetch_unread_marks_split(session)
        .await?
        .map(|(mut users, groups)| {
            users.extend(groups);
            users
        }))
}

fn apply_unread_marks_to_threads(
    threads: &mut [ThreadDto],
    unread_ids: &HashSet<String>,
    remote_read_known: &mut HashSet<String>,
) {
    // `/api/convers/get-unread-mark` tracks manual "Mark as Unread" flags (`add-unread-mark`),
    // NOT normal unread incoming messages. Absence from `unread_ids` therefore does NOT prove
    // a thread has 0 unread messages; only explicit read-state evidence from `get-last-msgs`
    // marks a thread authoritative for clearing local unread to 0.
    for t in threads.iter_mut() {
        let is_marked_unread =
            unread_ids.contains(&t.id) || unread_ids.contains(clean_group_id(&t.id));
        if is_marked_unread {
            t.unread_count = t.unread_count.max(1);
            remote_read_known.insert(t.id.clone());
        }
    }
}

/// Build encrypted params for `GET {alias}/api/alias/list/v2` (`12205`).
pub fn build_alias_list_v2_body(page: u32, count: u32, imei: &str) -> Value {
    obj(&[
        ("page", json!(page)),
        ("count", json!(count)),
        ("src", json!(0)),
        ("imei", json!(imei)),
    ])
}

/// Parse one page of `/api/alias/list/v2` or `/api/alias/list` response into `(entries, has_more)`.
pub fn parse_alias_list_page(
    resp: &Value,
    expected_count: usize,
) -> Result<(Vec<(String, String)>, bool)> {
    ensure_not_expired(resp)?;
    if let Some(code) = resp.get("error_code").and_then(value_as_i64) {
        if code != 0 {
            let msg = pick_str(resp, &["error_message", "message"])
                .unwrap_or_else(|| format!("alias/list lỗi {code}"));
            anyhow::bail!("{msg}");
        }
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let items_owned = data
        .get("items")
        .or_else(|| data.get("list"))
        .and_then(unwrap_json_field);
    let items = items_owned
        .as_ref()
        .and_then(Value::as_array)
        .or_else(|| data.as_array());

    let mut out = Vec::new();
    let mut raw_count = 0usize;
    if let Some(arr) = items {
        raw_count = arr.len();
        for item in arr {
            if let (Some(uid), Some(alias)) = (
                pick_str(item, &["userId", "uid", "friendId", "id"]),
                pick_str(item, &["alias", "displayName", "name"]),
            ) {
                let clean = clean_uid(&uid);
                let clean_alias = alias.trim().to_string();
                if !clean.is_empty() && clean != "0" && !clean_alias.is_empty() {
                    out.push((clean, clean_alias));
                }
            }
        }
    }

    let has_more = if let Some(hm) = data
        .get("hasMore")
        .or_else(|| data.get("has_more"))
        .and_then(value_as_bool)
    {
        hm
    } else {
        expected_count > 0 && raw_count >= expected_count
    };
    Ok((out, has_more && raw_count > 0))
}

/// Apply user-defined aliases onto direct threads while preserving `original_name`.
pub fn apply_alias_map_to_threads(threads: &mut [ThreadDto], aliases: &HashMap<String, String>) {
    if aliases.is_empty() {
        return;
    }
    for t in threads.iter_mut() {
        if t.kind == ThreadKind::Direct {
            if let Some(alias) = aliases.get(&t.id) {
                let clean_alias = alias.trim();
                if clean_alias.is_empty() {
                    continue;
                }
                if t.original_name.trim().is_empty()
                    && t.alias.trim().is_empty()
                    && !t.title.trim().is_empty()
                    && t.title != t.id
                    && !is_raw_numeric_id(&t.title)
                {
                    t.original_name = t.title.clone();
                }
                t.alias = clean_alias.to_string();
                t.title = clean_alias.to_string();
            }
        }
    }
}

async fn fetch_alias_map_v1_fallback(session: &Session) -> Result<HashMap<String, String>> {
    const COUNT: u32 = 500;
    const MAX_PAGES: u32 = 20;
    let mut aliases = HashMap::new();
    for page in 1..=MAX_PAGES {
        let body = obj(&[
            ("page", json!(page)),
            ("count", json!(COUNT)),
            ("imei", json!(session.imei)),
        ]);
        let params = session
            .encoded_params(&body)
            .map(|p| format!("params={p}"))
            .unwrap_or_else(|_| Session::plain_params(&body));
        let path_and_query = format!("/api/alias/list?{}&{params}", session.common_params());
        let raw = session.get_endpoint("alias", &path_and_query).await?;
        let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
        let (entries, has_more) = parse_alias_list_page(&resp, COUNT as usize)?;
        for (uid, alias) in entries {
            aliases.insert(uid, alias);
        }
        if !has_more {
            break;
        }
    }
    Ok(aliases)
}

/// Fetch all contact aliases by paginating `GET {alias}/api/alias/list/v2` (`12205`,
/// `{ page, count: 200, src: 0, imei }` while `hasMore == true`), falling back to `/api/alias/list`.
pub async fn fetch_alias_map(session: &Session) -> Result<HashMap<String, String>> {
    if !session.is_authenticated() {
        return Ok(HashMap::new());
    }
    const COUNT: u32 = 200;
    const MAX_PAGES: u32 = 50;
    let mut aliases = HashMap::new();
    for page in 1..=MAX_PAGES {
        let body = build_alias_list_v2_body(page, COUNT, &session.imei);
        let params = session
            .encoded_params(&body)
            .map(|p| format!("params={p}"))
            .unwrap_or_else(|_| Session::plain_params(&body));
        let path_and_query = format!("/api/alias/list/v2?{}&{params}", session.common_params());
        let page_res: Result<(Vec<(String, String)>, bool)> = async {
            let raw = session.get_endpoint("alias", &path_and_query).await?;
            let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
            parse_alias_list_page(&resp, COUNT as usize)
        }
        .await;
        match page_res {
            Ok((entries, has_more)) => {
                for (uid, alias) in entries {
                    aliases.insert(uid, alias);
                }
                if !has_more {
                    return Ok(aliases);
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(_) if page == 1 => {
                return fetch_alias_map_v1_fallback(session).await;
            }
            Err(_) => {
                // Return aliases gathered from earlier pages rather than losing them on a tail error.
                return Ok(aliases);
            }
        }
    }
    Ok(aliases)
}

fn parse_remote_label_direct_uids(resp: &Value) -> Vec<String> {
    if resp
        .get("error_code")
        .and_then(value_as_i64)
        .is_some_and(|c| c != 0)
    {
        return Vec::new();
    }
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return Vec::new();
    };
    let mut raw_labels: Vec<Value> = Vec::new();
    if let Some(arr) = data_node.as_array() {
        raw_labels.extend(arr.iter().cloned());
    } else {
        if let Some(ld) = data_node.get("labelData").and_then(unwrap_json_field) {
            if let Some(arr) = ld.as_array() {
                raw_labels.extend(arr.iter().cloned());
            }
        }
        if raw_labels.is_empty() {
            for key in ["labels", "items", "list"] {
                if let Some(arr) = data_node.get(key).and_then(Value::as_array) {
                    raw_labels.extend(arr.iter().cloned());
                    break;
                }
            }
        }
    }

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in raw_labels {
        for key in ["conversations", "conversationIds", "threadIds", "convs"] {
            let Some(node) = item.get(key) else {
                continue;
            };
            let unwrapped = unwrap_json_field(node);
            let val = unwrapped.as_ref().unwrap_or(node);
            let Some(arr) = val.as_array() else {
                continue;
            };
            for entry in arr {
                let raw_tid = match entry {
                    Value::String(s) => Some(s.trim().to_string()),
                    Value::Number(n) => Some(n.to_string()),
                    Value::Object(_) => {
                        let is_grp = is_group_flag(entry)
                            || entry.get("is_group").and_then(value_as_bool) == Some(true)
                            || entry.get("type").and_then(value_as_i64) == Some(1)
                            || entry.get("grid").is_some()
                            || entry.get("groupId").is_some();
                        if is_grp {
                            None
                        } else {
                            pick_str(entry, &["thread_id", "threadId", "id", "uid", "userId"])
                        }
                    }
                    _ => None,
                };
                if let Some(raw) = raw_tid {
                    if raw.starts_with("group_") || raw.starts_with('g') || raw.starts_with('G') {
                        continue;
                    }
                    let clean = clean_uid(&raw);
                    if is_numeric_direct_uid(&clean) && seen.insert(clean.clone()) {
                        out.push(clean);
                    }
                }
            }
            break;
        }
    }
    out
}

const STRANGER_HISTORY_MISS_TTL: Duration = Duration::from_secs(30 * 60);
const STRANGER_HISTORY_MISS_MAX_ENTRIES: usize = 512;

fn stranger_history_miss_cache() -> &'static Mutex<HashMap<(String, String), Instant>> {
    static CACHE: OnceLock<Mutex<HashMap<(String, String), Instant>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_stranger_history_miss_cached(my_uid: &str, tid: &str, now: Instant) -> bool {
    let Ok(mut map) = stranger_history_miss_cache().lock() else {
        return false;
    };
    let key = (my_uid.to_string(), tid.to_string());
    if let Some(&recorded_at) = map.get(&key) {
        if now.saturating_duration_since(recorded_at) < STRANGER_HISTORY_MISS_TTL {
            return true;
        }
        map.remove(&key);
    }
    false
}

fn record_stranger_history_miss(my_uid: &str, tid: &str, now: Instant) {
    let Ok(mut map) = stranger_history_miss_cache().lock() else {
        return;
    };
    if map.len() >= STRANGER_HISTORY_MISS_MAX_ENTRIES {
        map.retain(|_, ts| now.saturating_duration_since(*ts) < STRANGER_HISTORY_MISS_TTL);
        if map.len() >= STRANGER_HISTORY_MISS_MAX_ENTRIES {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, ts)| *ts)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
    }
    map.insert((my_uid.to_string(), tid.to_string()), now);
}

fn clear_stranger_history_miss(my_uid: &str, tid: &str) {
    if let Ok(mut map) = stranger_history_miss_cache().lock() {
        map.remove(&(my_uid.to_string(), tid.to_string()));
    }
}

fn build_remote_labels_path_and_query(common_params: &str, encoded_params: &str) -> String {
    format!("/api/convlabel/get?{common_params}&params={encoded_params}")
}

fn build_archived_chat_list_body(imei: &str) -> Value {
    obj(&[("version", json!(1)), ("imei", json!(imei))])
}

fn build_archived_chat_list_path_and_query(common_params: &str, encoded_params: &str) -> String {
    format!("/api/archivedchat/list?{common_params}&params={encoded_params}")
}

async fn fetch_remote_label_direct_uids(session: &Session) -> Result<Vec<String>> {
    if !session.is_authenticated() {
        return Ok(Vec::new());
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let params = session.encoded_params(&body)?;
    let path_and_query = build_remote_labels_path_and_query(&session.common_params(), &params);
    let raw = session.get_endpoint("label", &path_and_query).await?;
    let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_not_expired(&resp)?;
    Ok(parse_remote_label_direct_uids(&resp))
}

fn parse_direct_thread_ids_from_conv_list(resp: &Value) -> Vec<String> {
    if resp
        .get("error_code")
        .and_then(value_as_i64)
        .is_some_and(|c| c != 0)
    {
        return Vec::new();
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let inner_owned = data.get("data").and_then(unwrap_json_field);
    let effective = inner_owned.as_ref().unwrap_or(data);

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_entry = |entry: &Value, force_direct: bool| {
        let (raw_id, explicit_group) = match entry {
            Value::String(s) => (Some(s.trim().to_string()), false),
            Value::Number(n) => (Some(n.to_string()), false),
            Value::Object(_) => {
                let is_grp = !force_direct
                    && (is_group_flag(entry)
                        || entry.get("is_group").and_then(value_as_bool) == Some(true)
                        || entry.get("type").and_then(value_as_i64) == Some(1)
                        || entry.get("grid").is_some()
                        || entry.get("groupId").is_some());
                let id = pick_str(
                    entry,
                    &["thread_id", "threadId", "id", "uid", "userId", "conversId"],
                );
                (id, is_grp)
            }
            _ => (None, false),
        };
        let Some(raw) = raw_id else {
            return;
        };
        if explicit_group
            || (!force_direct
                && (raw.starts_with("group_") || raw.starts_with('g') || raw.starts_with('G')))
        {
            return;
        }
        let clean = clean_uid(&raw);
        if is_numeric_direct_uid(&clean) && seen.insert(clean.clone()) {
            out.push(clean);
        }
    };

    if let Some(arr) = effective.as_array() {
        for entry in arr {
            push_entry(entry, false);
        }
    }
    for key in ["convsUser", "convs_user"] {
        if let Some(raw) = effective.get(key) {
            let unwrapped = unwrap_json_field(raw);
            let val = unwrapped.as_ref().unwrap_or(raw);
            if let Some(arr) = val.as_array() {
                for entry in arr {
                    push_entry(entry, true);
                }
            }
        }
    }
    for key in [
        "threads",
        "items",
        "conversations",
        "convs",
        "archivedChats",
        "archived_chats",
        "hiddenConvers",
        "hidden_convers",
        "list",
    ] {
        if let Some(raw) = effective.get(key) {
            let unwrapped = unwrap_json_field(raw);
            let val = unwrapped.as_ref().unwrap_or(raw);
            if let Some(arr) = val.as_array() {
                for entry in arr {
                    push_entry(entry, false);
                }
            }
        }
    }
    out
}

fn conversation_and_chat_hosts(session: &Session) -> Vec<String> {
    let mut hosts = session.domains.candidates("conversation");
    if hosts.is_empty() && !session.domains.conversation.is_empty() {
        push_unique_host(&mut hosts, &session.domains.conversation);
    }
    for h in session.domains.candidates("chat") {
        push_unique_host(&mut hosts, &h);
    }
    hosts
}

/// Fetch all archived conversation IDs (both direct UIDs and `g{group_id}` group IDs)
/// from `/api/archivedchat/list` — matching Zalo PC `ArchivedChatManager.forceGetArchivedChatList`
/// triggered on WS `cmd=601` `archived_chat` `act: "update"`.
///
/// Strictly returns `Err(...)` on undecryptable payloads, non-zero `error_code`, or missing
/// archived-list containers so callers never mistake a transient error for an empty archived list.
pub async fn fetch_archived_thread_ids(session: &Session) -> Result<Vec<String>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let body = build_archived_chat_list_body(&session.imei);
    let params = session.encoded_params(&body)?;
    let path_and_query =
        build_archived_chat_list_path_and_query(&session.common_params(), &params);
    let raw = session.get_endpoint("label", &path_and_query).await?;
    let decrypted = session.maybe_decrypt_strict(raw, Some(session.session_key_bytes()))?;
    let resp = unwrap_data_str(decrypted);
    ensure_not_expired(&resp)?;
    parse_all_thread_ids_from_archived_list_strict(&resp)
}

fn parse_all_thread_ids_from_archived_list_strict(resp: &Value) -> Result<Vec<String>> {
    if let Some(code) = resp.get("error_code").and_then(value_as_i64) {
        if code != 0 {
            let msg = resp
                .get("error_message")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            anyhow::bail!("archivedchat/list returned error_code={code}: {msg}");
        }
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let inner_owned = data.get("data").and_then(unwrap_json_field);
    let effective = inner_owned.as_ref().unwrap_or(data);

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut found_list_container = false;
    let mut push_entry = |entry: &Value| {
        let (raw_id, is_group) = match entry {
            Value::String(s) => (Some(s.trim().to_string()), false),
            Value::Number(n) => (Some(n.to_string()), false),
            Value::Object(_) => {
                let grp = is_group_flag(entry)
                    || entry.get("is_group").and_then(value_as_bool) == Some(true)
                    || entry.get("type").and_then(value_as_i64) == Some(1)
                    || entry.get("grid").is_some()
                    || entry.get("groupId").is_some();
                let id = pick_str(
                    entry,
                    &[
                        "thread_id",
                        "threadId",
                        "id",
                        "grid",
                        "groupId",
                        "uid",
                        "userId",
                        "conversId",
                    ],
                );
                (id, grp)
            }
            _ => (None, false),
        };
        let Some(raw) = raw_id else {
            return;
        };
        let t = raw.trim();
        if t.is_empty() || t == "0" || t == "-1" {
            return;
        }
        let normalized = if is_group
            || t.starts_with("group_")
            || t.starts_with('g')
            || t.starts_with('G')
        {
            let bare = t
                .strip_prefix("group_")
                .or_else(|| t.strip_prefix('g'))
                .or_else(|| t.strip_prefix('G'))
                .unwrap_or(t)
                .trim();
            if bare.is_empty() || bare == "0" {
                return;
            }
            format!("g{bare}")
        } else {
            let bare = t
                .strip_prefix('u')
                .or_else(|| t.strip_prefix('U'))
                .filter(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit()))
                .unwrap_or(t);
            bare.to_string()
        };
        if seen.insert(normalized.clone()) {
            out.push(normalized);
        }
    };

    for key in ["items", "archivedChats", "archived_chats", "conversations", "list"] {
        if let Some(arr) = effective.get(key).and_then(Value::as_array) {
            found_list_container = true;
            for entry in arr {
                push_entry(entry);
            }
        }
    }
    if let Some(arr) = effective.as_array() {
        found_list_container = true;
        for entry in arr {
            push_entry(entry);
        }
    }
    if !found_list_container {
        anyhow::bail!("archivedchat/list response missing expected list container");
    }
    Ok(out)
}

#[derive(Debug, Clone, Default)]
pub struct ArchivedChatsSync {
    pub all_ids: HashSet<String>,
    pub direct_ids: Vec<String>,
    pub version: i64,
}

#[derive(Debug, Clone, Default)]
pub struct HiddenChatsSync {
    pub all_ids: HashSet<String>,
    pub direct_ids: Vec<String>,
    pub pin_md5: Option<String>,
    pub pin_cleared: bool,
}

fn parse_archived_chats_full(resp: &Value) -> Result<ArchivedChatsSync> {
    let all = parse_all_thread_ids_from_archived_list_strict(resp)?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let inner_owned = data.get("data").and_then(unwrap_json_field);
    let effective = inner_owned.as_ref().unwrap_or(data);
    let version = effective
        .get("version")
        .or_else(|| data.get("version"))
        .and_then(value_as_i64)
        .unwrap_or(0);
    let direct_ids = parse_direct_thread_ids_from_conv_list(resp);
    let mut all_ids = HashSet::new();
    for id in all {
        let bare = clean_group_id(&id).to_string();
        all_ids.insert(id);
        if !bare.is_empty() {
            all_ids.insert(bare);
        }
    }
    for id in &direct_ids {
        all_ids.insert(id.clone());
    }
    Ok(ArchivedChatsSync {
        all_ids,
        direct_ids,
        version,
    })
}

async fn fetch_archived_chats_full(session: &Session) -> Result<ArchivedChatsSync> {
    if !session.is_authenticated() {
        return Ok(ArchivedChatsSync::default());
    }
    let body = build_archived_chat_list_body(&session.imei);
    let params = session.encoded_params(&body)?;
    let path_and_query =
        build_archived_chat_list_path_and_query(&session.common_params(), &params);
    let raw = session.get_endpoint("label", &path_and_query).await?;
    let decrypted = session.maybe_decrypt_strict(raw, Some(session.session_key_bytes()))?;
    let resp = unwrap_data_str(decrypted);
    ensure_not_expired(&resp)?;
    parse_archived_chats_full(&resp)
}

/// Update archived status on Zalo server (`POST {label}/api/archivedchat/update`, cmd `12077`).
/// `archived = true` -> `actionType = 0` (add), `archived = false` -> `actionType = 1` (remove).
/// Returns the new server version when present.
pub async fn update_archived_chat(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    archived: bool,
    version: i64,
) -> Result<i64> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let is_group = kind == ThreadKind::Group;
    let clean_id = if is_group {
        clean_group_id(thread_id).trim().to_string()
    } else {
        clean_uid(thread_id)
    };
    if clean_id.is_empty() {
        anyhow::bail!("Mã cuộc trò chuyện không hợp lệ");
    }
    let body = obj(&[
        ("ids", json!([{ "id": clean_id, "type": if is_group { 1 } else { 0 } }])),
        ("version", json!(version)),
        ("actionType", json!(if archived { 0 } else { 1 })),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let hosts = session.domains.candidates("label");
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/api/archivedchat/update?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    let data = resp.get("data").unwrap_or(&resp);
                    let new_ver = data
                        .get("version")
                        .and_then(value_as_i64)
                        .unwrap_or(version);
                    return Ok(new_ver);
                }
                let msg = pick_str(&resp, &["error_message", "message"])
                    .unwrap_or_else(|| format!("archivedchat/update lỗi {code}"));
                last_err = Some(anyhow::anyhow!("{msg}"));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("archivedchat/update thất bại")))
}

fn parse_hidden_chats_full(resp: &Value) -> Result<HiddenChatsSync> {
    if let Some(code) = resp.get("error_code").and_then(value_as_i64) {
        if code != 0 {
            anyhow::bail!("hiddenconvers/get-all error_code={code}");
        }
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let inner_owned = data.get("data").and_then(unwrap_json_field);
    let effective = inner_owned.as_ref().unwrap_or(data);

    let raw_pin = effective
        .get("pin")
        .or_else(|| effective.get("pinCode"))
        .or_else(|| effective.get("pin_code"))
        .or_else(|| data.get("pin"))
        .or_else(|| data.get("pinCode"))
        .or_else(|| data.get("pin_code"));
    let pin_cleared = raw_pin
        .and_then(Value::as_str)
        .is_some_and(|s| s.trim().is_empty());
    let pin_md5 = pick_str(effective, &["pin", "pinCode", "pin_code"])
        .or_else(|| pick_str(data, &["pin", "pinCode", "pin_code"]))
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()));

    let mut all_ids = HashSet::new();
    let mut direct_ids = Vec::new();
    let mut seen_direct = HashSet::new();
    let mut found_container = raw_pin.is_some();
    let mut push_entry = |entry: &Value| {
        let (raw_id, is_group) = match entry {
            Value::String(s) => (Some(s.trim().to_string()), false),
            Value::Number(n) => (Some(n.to_string()), false),
            Value::Object(_) => {
                let grp = is_group_flag(entry)
                    || entry.get("is_group").and_then(value_as_bool) == Some(true)
                    || entry.get("type").and_then(value_as_i64) == Some(1)
                    || entry.get("grid").is_some()
                    || entry.get("groupId").is_some();
                let id = pick_str(
                    entry,
                    &["thread_id", "threadId", "id", "grid", "groupId", "uid", "userId"],
                );
                (id, grp)
            }
            _ => (None, false),
        };
        let Some(raw) = raw_id else {
            return;
        };
        let t = raw.trim();
        if t.is_empty() || t == "0" || t == "-1" {
            return;
        }
        if is_group || t.starts_with("group_") || t.starts_with('g') || t.starts_with('G') {
            let bare = clean_group_id(t).trim().to_string();
            if !bare.is_empty() && bare != "0" {
                all_ids.insert(format!("g{bare}"));
                all_ids.insert(bare);
            }
        } else {
            let clean = clean_uid(t);
            if !clean.is_empty() && clean != "0" {
                all_ids.insert(clean.clone());
                if is_numeric_direct_uid(&clean) && seen_direct.insert(clean.clone()) {
                    direct_ids.push(clean);
                }
            }
        }
    };

    for key in ["threads", "hiddenConvers", "hidden_convers", "items", "conversations", "list"] {
        if let Some(raw) = effective.get(key) {
            let unwrapped = unwrap_json_field(raw);
            let val = unwrapped.as_ref().unwrap_or(raw);
            if let Some(arr) = val.as_array() {
                found_container = true;
                for entry in arr {
                    push_entry(entry);
                }
            }
        }
    }
    if let Some(arr) = effective.as_array() {
        found_container = true;
        for entry in arr {
            push_entry(entry);
        }
    }
    if !found_container {
        anyhow::bail!("hiddenconvers/get-all response missing expected threads/pin container");
    }
    Ok(HiddenChatsSync {
        all_ids,
        direct_ids,
        pin_md5,
        pin_cleared,
    })
}

async fn fetch_hidden_chats_full(session: &Session) -> Result<HiddenChatsSync> {
    if !session.is_authenticated() {
        return Ok(HiddenChatsSync::default());
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let hosts = conversation_and_chat_hosts(session);
    let params = session
        .encoded_params(&body)
        .map(|p| format!("params={p}"))
        .unwrap_or_else(|_| Session::plain_params(&body));
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/hiddenconvers/get-all?{}&{params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let decrypted =
                    match session.maybe_decrypt_strict(raw, Some(session.session_key_bytes())) {
                        Ok(d) => d,
                        Err(e) => {
                            last_err = Some(e);
                            continue;
                        }
                    };
                let resp = unwrap_data_str(decrypted);
                ensure_not_expired(&resp)?;
                match parse_hidden_chats_full(&resp) {
                    Ok(sync) => return Ok(sync),
                    Err(e) => last_err = Some(e),
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("hiddenconvers/get-all thất bại")))
}

/// Add/remove hidden conversations on Zalo server (`POST /api/hiddenconvers/add-remove`, cmd `10049`).
pub async fn update_hidden_chats(
    session: &Session,
    add_threads: &[(String, ThreadKind)],
    del_threads: &[(String, ThreadKind)],
) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let fmt_list = |items: &[(String, ThreadKind)]| -> Value {
        let arr: Vec<Value> = items
            .iter()
            .filter_map(|(tid, kind)| {
                let is_group = *kind == ThreadKind::Group;
                let clean = if is_group {
                    clean_group_id(tid).trim().to_string()
                } else {
                    clean_uid(tid)
                };
                if clean.is_empty() {
                    None
                } else {
                    Some(json!({ "thread_id": clean, "is_group": if is_group { 1 } else { 0 } }))
                }
            })
            .collect();
        Value::Array(arr)
    };
    let add_json = serde_json::to_string(&fmt_list(add_threads))?;
    let del_json = serde_json::to_string(&fmt_list(del_threads))?;
    let body = obj(&[
        ("add_threads", json!(add_json)),
        ("del_threads", json!(del_json)),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let hosts = conversation_and_chat_hosts(session);
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/hiddenconvers/add-remove?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    return Ok(());
                }
                let msg = pick_str(&resp, &["error_message", "message"])
                    .unwrap_or_else(|| format!("hiddenconvers/add-remove lỗi {code}"));
                last_err = Some(anyhow::anyhow!("{msg}"));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("hiddenconvers/add-remove thất bại")))
}

/// Update hidden-chat 4-digit PIN on Zalo server (`GET /api/hiddenconvers/update-pin`, cmd `10050`).
/// Wire format sends `md5(pin)` in `new_pin`.
pub async fn update_hidden_pin_remote(session: &Session, pin_4_digits: &str) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let pin_md5 = crate::crypto::md5_hex(pin_4_digits);
    let body = obj(&[("new_pin", json!(pin_md5)), ("imei", json!(session.imei))]);
    let params = session.encoded_params(&body)?;
    let hosts = conversation_and_chat_hosts(session);
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/hiddenconvers/update-pin?{}&params={params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    return Ok(());
                }
                let msg = pick_str(&resp, &["error_message", "message"])
                    .unwrap_or_else(|| format!("hiddenconvers/update-pin lỗi {code}"));
                last_err = Some(anyhow::anyhow!("{msg}"));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("hiddenconvers/update-pin thất bại")))
}

/// Reset hidden-chat PIN on Zalo server (`GET /api/hiddenconvers/reset`, cmd `10051`).
pub async fn reset_hidden_pin_remote(session: &Session) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let hosts = conversation_and_chat_hosts(session);
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/hiddenconvers/reset?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    return Ok(());
                }
                let msg = pick_str(&resp, &["error_message", "message"])
                    .unwrap_or_else(|| format!("hiddenconvers/reset lỗi {code}"));
                last_err = Some(anyhow::anyhow!("{msg}"));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("hiddenconvers/reset thất bại")))
}

fn parse_muted_conversations_response(resp: &Value, now_ms: i64) -> Result<HashMap<String, i64>> {
    if let Some(code) = resp.get("error_code").and_then(value_as_i64) {
        if code != 0 {
            anyhow::bail!("profile/getmute error_code={code}");
        }
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let mut out: HashMap<String, i64> = HashMap::new();

    let mut parse_entries = |entries: &[Value], is_group: bool| {
        for item in entries {
            let Some(raw_id) = pick_str(item, &["id", "threadId", "grid", "uid", "userId"]) else {
                continue;
            };
            let clean = if is_group {
                clean_group_id(&raw_id).trim().to_string()
            } else {
                clean_uid(&raw_id)
            };
            if clean.is_empty() || clean == "0" {
                continue;
            }
            let duration = item.get("duration").and_then(value_as_i64).unwrap_or(-1);
            let start_time = item
                .get("startTime")
                .or_else(|| item.get("start_time"))
                .and_then(value_as_i64)
                .unwrap_or(0);
            let system_time = item
                .get("systemTime")
                .or_else(|| item.get("system_time"))
                .and_then(value_as_i64)
                .unwrap_or(0);
            let current_time = item
                .get("currentTime")
                .or_else(|| item.get("current_time"))
                .and_then(value_as_i64)
                .unwrap_or(0);
            // duration == -1 => permanently muted (muted_until_ts = 0);
            // duration > 0 => timed mute:
            //   - if startTime > 0: expires at startTime + duration
            //   - else if systemTime > 0: elapsed = currentTime - systemTime (when currentTime > 0),
            //     remaining = duration - elapsed -> expires at now + remaining (or systemTime + duration)
            //   - else fallback to currentTime (or now) + duration.
            let muted_until_ms = if duration < 0 {
                0_i64
            } else if duration == 0 {
                continue;
            } else {
                let dur_ms = duration.saturating_mul(1000);
                if start_time > 0 {
                    let until = normalize_ts_ms(start_time).saturating_add(dur_ms);
                    if until <= now_ms {
                        continue;
                    }
                    until
                } else if system_time > 0 {
                    let sys_ms = normalize_ts_ms(system_time);
                    if current_time > 0 {
                        let cur_ms = normalize_ts_ms(current_time);
                        let elapsed_ms = cur_ms.saturating_sub(sys_ms);
                        let remaining_ms = dur_ms.saturating_sub(elapsed_ms);
                        if remaining_ms <= 0 {
                            continue;
                        }
                        now_ms.saturating_add(remaining_ms)
                    } else {
                        let until = sys_ms.saturating_add(dur_ms);
                        if until <= now_ms {
                            continue;
                        }
                        until
                    }
                } else {
                    let base_ms = if current_time > 0 {
                        normalize_ts_ms(current_time)
                    } else {
                        now_ms
                    };
                    let until = base_ms.saturating_add(dur_ms);
                    if until <= now_ms {
                        continue;
                    }
                    until
                }
            };
            out.insert(clean.clone(), muted_until_ms);
            if is_group {
                out.insert(format!("g{clean}"), muted_until_ms);
            }
        }
    };

    for key in ["chatEntries", "chat_entries"] {
        if let Some(arr) = data.get(key).and_then(Value::as_array) {
            parse_entries(arr, false);
        }
    }
    for key in ["groupChatEntries", "group_chat_entries"] {
        if let Some(arr) = data.get(key).and_then(Value::as_array) {
            parse_entries(arr, true);
        }
    }
    Ok(out)
}

/// Fetch all muted 1-1 and group conversations (`GET {profile}/api/social/profile/getmute`, cmd `11280`).
pub async fn fetch_muted_conversations(session: &Session) -> Result<HashMap<String, i64>> {
    if !session.is_authenticated() {
        return Ok(HashMap::new());
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let params = session.encoded_params(&body)?;
    let path_and_query = format!(
        "/api/social/profile/getmute?{}&params={params}",
        session.common_params()
    );
    let raw = session.get_endpoint("profile", &path_and_query).await?;
    let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_not_expired(&resp)?;
    parse_muted_conversations_response(&resp, chrono::Utc::now().timestamp_millis())
}

/// Set/update a contact's alias/nickname on Zalo server (`GET {alias}/api/alias/update`, cmd `12201`).
pub async fn update_alias(session: &Session, friend_id: &str, alias: &str) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_fid = clean_uid(friend_id);
    let clean_alias = alias.trim();
    if clean_fid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    if clean_alias.is_empty() {
        return remove_alias(session, &clean_fid).await;
    }
    let body = obj(&[
        ("friendId", json!(clean_fid)),
        ("alias", json!(clean_alias)),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let path_and_query = format!(
        "/api/alias/update?{}&params={params}",
        session.common_params()
    );
    let raw = session.get_endpoint("alias", &path_and_query).await?;
    let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_not_expired(&resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(&resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("alias/update lỗi {code}"));
        anyhow::bail!("{msg}");
    }
    Ok(())
}

/// Remove a contact's alias/nickname on Zalo server (`GET {alias}/api/alias/remove`, cmd `12202`).
pub async fn remove_alias(session: &Session, friend_id: &str) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_fid = clean_uid(friend_id);
    if clean_fid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("friendId", json!(clean_fid))]);
    let params = session.encoded_params(&body)?;
    let path_and_query = format!(
        "/api/alias/remove?{}&params={params}",
        session.common_params()
    );
    let raw = session.get_endpoint("alias", &path_and_query).await?;
    let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_not_expired(&resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(&resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("alias/remove lỗi {code}"));
        anyhow::bail!("{msg}");
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn materialize_discovered_direct_threads(
    threads: &mut Vec<ThreadDto>,
    my_uid: &str,
    send2me_id: &str,
    unread_user_ids: &HashSet<String>,
    pinned_direct_ids: &HashSet<String>,
    alias_map: &HashMap<String, String>,
    label_direct_ids: &[String],
    archived_direct_ids: &[String],
    hidden_direct_ids: &[String],
) -> Vec<String> {
    let mut seen: HashSet<String> = threads.iter().map(|t| t.id.clone()).collect();
    let clean_my_uid = clean_uid(my_uid);
    let mut created = Vec::new();

    let mut candidate_uids: Vec<String> = Vec::new();
    let mut push_candidate = |raw: &str| {
        let uid = clean_uid(raw);
        if is_numeric_direct_uid(&uid)
            && (clean_my_uid.is_empty() || uid != clean_my_uid)
            && (send2me_id.is_empty() || uid != send2me_id)
            && !seen.contains(&uid)
            && !candidate_uids.iter().any(|x| x == &uid)
        {
            candidate_uids.push(uid);
        }
    };

    // Prioritize unread & pinned non-friend conversations first.
    let mut unread_sorted: Vec<&String> = unread_user_ids.iter().collect();
    unread_sorted.sort();
    for uid in unread_sorted {
        push_candidate(uid);
    }
    let mut pinned_sorted: Vec<&String> = pinned_direct_ids.iter().collect();
    pinned_sorted.sort();
    for uid in pinned_sorted {
        push_candidate(uid);
    }
    for uid in archived_direct_ids {
        push_candidate(uid);
    }
    for uid in hidden_direct_ids {
        push_candidate(uid);
    }
    for uid in label_direct_ids {
        push_candidate(uid);
    }
    let mut alias_uids: Vec<&String> = alias_map.keys().collect();
    alias_uids.sort();
    for uid in alias_uids {
        push_candidate(uid);
    }

    for uid in candidate_uids {
        if !seen.insert(uid.clone()) {
            continue;
        }
        let alias_opt = alias_map.get(&uid).cloned();
        let alias = alias_opt.clone().unwrap_or_default();
        let title = alias_opt.unwrap_or_else(|| uid.clone());
        let is_pinned = pinned_direct_ids.contains(&uid);
        let unread_count = u32::from(unread_user_ids.contains(&uid));
        threads.push(ThreadDto {
            id: uid.clone(),
            title,
            original_name: String::new(),
            alias,
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: String::new(),
            last_ts: 0,
            unread_count,
            is_pinned,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
        });
        created.push(uid);
    }
    created
}

/// Synchronize friends, groups, Cloud thread, non-friend conversations, pinned state, aliases,
/// and latest conversation previews.
pub async fn sync_threads_full(session: &Session) -> Result<SyncedThreads> {
    let mut threads = match get_friends(session).await {
        Ok(list) => list,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] get_friends failed: {e}");
            Vec::new()
        }
    };
    let friend_ids: HashSet<String> = threads
        .iter()
        .filter(|t| t.kind == ThreadKind::Direct)
        .map(|t| t.id.clone())
        .collect();
    let mut seen: HashSet<String> = threads.iter().map(|t| t.id.clone()).collect();

    let group_member_uids = match get_groups_with_member_uids(session).await {
        Ok((groups, member_map)) => {
            for g in groups {
                if seen.insert(g.id.clone()) {
                    threads.push(g);
                }
            }
            member_map
        }
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] get_groups failed: {e}");
            HashMap::new()
        }
    };

    let (
        last_msgs_res,
        aliases_res,
        unread_res,
        pinned_res,
        labels_res,
        archived_res,
        hidden_res,
        muted_res,
    ) = tokio::join!(
        get_last_msgs(session),
        fetch_alias_map(session),
        fetch_unread_marks_split(session),
        fetch_pinned_thread_ids_split(session),
        fetch_remote_label_direct_uids(session),
        fetch_archived_chats_full(session),
        fetch_hidden_chats_full(session),
        fetch_muted_conversations(session),
    );

    let last_msgs_opt = match last_msgs_res {
        Ok(v) => Some(v),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] get_last_msgs failed: {e}");
            None
        }
    };
    let (aliases_synced, aliases) = match aliases_res {
        Ok(map) => (true, map),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_alias_map failed: {e}");
            (false, HashMap::new())
        }
    };
    let (unread_user_ids, unread_all_ids) = match unread_res {
        Ok(Some((users, groups))) => {
            let mut all = users.clone();
            all.extend(groups);
            (users, Some(all))
        }
        Ok(None) => (HashSet::new(), None),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_unread_marks failed: {e}");
            (HashSet::new(), None)
        }
    };
    let (pinned_synced, all_pinned_ids, direct_pinned_ids) = match pinned_res {
        Ok((all_pinned, direct_pinned)) => (true, all_pinned, direct_pinned),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_pinned_thread_ids failed: {e}");
            (false, HashSet::new(), HashSet::new())
        }
    };
    let label_direct_ids = match labels_res {
        Ok(ids) => ids,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_remote_label_direct_uids failed: {e}");
            Vec::new()
        }
    };
    let (archived_synced, archived_sync) = match archived_res {
        Ok(s) => (true, s),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_archived_chats_full failed: {e}");
            (false, ArchivedChatsSync::default())
        }
    };
    let (hidden_synced, hidden_sync) = match hidden_res {
        Ok(s) => (true, s),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_hidden_chats_full failed: {e}");
            (false, HiddenChatsSync::default())
        }
    };
    let (muted_synced, muted_map) = match muted_res {
        Ok(m) => (true, m),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][threads] fetch_muted_conversations failed: {e}");
            (false, HashMap::new())
        }
    };

    let newly_discovered_direct_ids = materialize_discovered_direct_threads(
        &mut threads,
        &session.profile.uid,
        &session.profile.send2me_id,
        &unread_user_ids,
        &direct_pinned_ids,
        &aliases,
        &label_direct_ids,
        &archived_sync.direct_ids,
        &hidden_sync.direct_ids,
    );

    // Separate direct non-friend / unresolved thread UIDs from group sender UIDs so direct
    // stranger profiles are ALWAYS resolved first and never truncated by group-sender caps.
    let mut direct_thread_need_uids: Vec<String> = Vec::new();
    let mut group_sender_need_uids: Vec<String> = Vec::new();
    let known_ids: HashSet<String> = threads.iter().map(|t| t.id.clone()).collect();
    let clean_my_uid = clean_uid(&session.profile.uid);

    for t in &threads {
        if t.kind == ThreadKind::Direct
            && t.id != clean_my_uid
            && t.id != session.profile.send2me_id
        {
            let is_non_friend = !friend_ids.contains(&t.id);
            let needs_title =
                t.title.trim().is_empty() || t.title == t.id || is_raw_numeric_id(&t.title);
            if (needs_title || (is_non_friend && t.avatar.is_empty()))
                && !direct_thread_need_uids.iter().any(|x| x == &t.id)
            {
                direct_thread_need_uids.push(t.id.clone());
            }
        }
    }

    if let Some(ref last_msgs) = last_msgs_opt {
        let entries = collect_last_msg_entries(last_msgs);
        for (in_group, item) in &entries {
            if let Some((tid, is_grp)) = resolve_last_msg_thread_id(
                item,
                *in_group,
                &session.profile.uid,
                &session.profile.send2me_id,
            ) {
                if !is_grp
                    && !tid.is_empty()
                    && tid != "0"
                    && tid != clean_my_uid
                    && tid != session.profile.send2me_id
                    && !friend_ids.contains(&tid)
                    && !direct_thread_need_uids.iter().any(|x| x == &tid)
                {
                    direct_thread_need_uids.push(tid);
                }
            }
            let uid_from =
                pick_str(item, &["uidFrom", "fromUid", "fromId", "senderId"]).unwrap_or_default();
            let clean_sender = clean_uid(&uid_from);
            if !clean_sender.is_empty()
                && clean_sender != "0"
                && clean_sender != clean_my_uid
                && clean_sender != session.profile.send2me_id
                && !known_ids.contains(&clean_sender)
                && !direct_thread_need_uids.iter().any(|x| x == &clean_sender)
                && !group_sender_need_uids.iter().any(|x| x == &clean_sender)
            {
                group_sender_need_uids.push(clean_sender);
            }
        }
    }

    let mut extra_profiles: Map<String, Value> = Map::new();
    let mut name_map: HashMap<String, String> = HashMap::new();

    // 1. Resolve ALL direct stranger / unresolved threads first (no `.take(3)` truncation).
    for chunk in direct_thread_need_uids.chunks(50) {
        match get_mini_profiles(session, chunk).await {
            Ok(mp) => {
                for (k, v) in mp {
                    if let Some(name) =
                        pick_str(&v, &["displayName", "zaloName", "name", "display_name"])
                    {
                        name_map.insert(k.clone(), name);
                    }
                    extra_profiles.insert(k, v);
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][threads] direct get_mini_profiles failed: {e}");
            }
        }
    }

    // 2. Resolve group message sender names (bounded to avoid excessive startup calls).
    let remaining_group_senders: Vec<String> = group_sender_need_uids
        .into_iter()
        .filter(|uid| !extra_profiles.contains_key(uid))
        .collect();
    for chunk in remaining_group_senders.chunks(50).take(3) {
        match get_mini_profiles(session, chunk).await {
            Ok(mp) => {
                for (k, v) in mp {
                    if let Some(name) =
                        pick_str(&v, &["displayName", "zaloName", "name", "display_name"])
                    {
                        name_map.insert(k.clone(), name);
                    }
                    extra_profiles.insert(k, v);
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][threads] group sender get_mini_profiles failed: {e}");
            }
        }
    }

    let mut remote_read_known: HashSet<String> = HashSet::new();
    let mut last_messages: Vec<MessageDto> = Vec::new();
    let mut last_msg_ids: HashMap<String, String> = HashMap::new();
    if let Some(ref last_msgs) = last_msgs_opt {
        let (rk, collected, msg_ids) = apply_last_msgs_to_threads_with_ids(
            &mut threads,
            last_msgs,
            &session.profile.uid,
            &session.profile.send2me_id,
            &name_map,
        );
        remote_read_known = rk;
        last_messages = collected;
        last_msg_ids = msg_ids;
    }

    if let Some(ref unread_ids) = unread_all_ids {
        apply_unread_marks_to_threads(&mut threads, unread_ids, &mut remote_read_known);
    }

    if pinned_synced {
        for t in &mut threads {
            if all_pinned_ids.contains(clean_group_id(&t.id)) || all_pinned_ids.contains(&t.id) {
                t.is_pinned = true;
            }
        }
    }

    if archived_synced {
        for t in &mut threads {
            let bare = clean_group_id(&t.id);
            if archived_sync.all_ids.contains(&t.id)
                || archived_sync.all_ids.contains(bare)
                || archived_sync.all_ids.contains(&format!("g{bare}"))
            {
                t.is_archived = true;
            }
        }
    }

    if hidden_synced {
        for t in &mut threads {
            let bare = clean_group_id(&t.id);
            if hidden_sync.all_ids.contains(&t.id)
                || hidden_sync.all_ids.contains(bare)
                || hidden_sync.all_ids.contains(&format!("g{bare}"))
            {
                t.is_hidden = true;
            }
        }
    }

    if muted_synced {
        for t in &mut threads {
            let bare = clean_group_id(&t.id);
            if let Some(&until_ms) = muted_map
                .get(&t.id)
                .or_else(|| muted_map.get(bare))
                .or_else(|| muted_map.get(&format!("g{bare}")))
            {
                t.is_muted = true;
                t.muted_until_ts = until_ms;
            }
        }
    }

    for t in &mut threads {
        if t.kind == ThreadKind::Direct {
            if let Some(p) = extra_profiles.get(&t.id) {
                if let Some(name) =
                    pick_str(p, &["displayName", "zaloName", "name", "display_name"])
                {
                    if t.original_name.trim().is_empty()
                        || t.original_name == t.id
                        || is_raw_numeric_id(&t.original_name)
                    {
                        t.original_name = name.clone();
                    }
                    if t.alias.trim().is_empty()
                        && (t.title.trim().is_empty()
                            || t.title == t.id
                            || is_raw_numeric_id(&t.title))
                    {
                        t.title = name;
                    }
                }
                if t.avatar.is_empty() {
                    if let Some(avt) = pick_str(p, &["avatar", "avt", "profile_avatar"]) {
                        t.avatar = normalize_avatar_url(&avt);
                    }
                }
            }
        }
    }

    // Apply user-defined aliases AFTER all threads (including strangers) are created & populated,
    // preserving `original_name` before setting `title = alias`.
    apply_alias_map_to_threads(&mut threads, &aliases);

    // Hydrate up to 12 newly discovered non-friend direct threads that still have `last_ts == 0`
    // (e.g., from pinned/unread/archived/hidden/label lists) so they show real previews & times.
    let newly_discovered_set: HashSet<&str> =
        newly_discovered_direct_ids.iter().map(String::as_str).collect();
    let mut hydrate_indices: Vec<usize> = threads
        .iter()
        .enumerate()
        .filter(|(_, t)| {
            t.kind == ThreadKind::Direct
                && t.last_ts == 0
                && !friend_ids.contains(&t.id)
                && (newly_discovered_set.contains(t.id.as_str())
                    || t.is_pinned
                    || t.unread_count > 0)
        })
        .map(|(idx, _)| idx)
        .collect();
    hydrate_indices.sort_by(|&a, &b| {
        let ta = &threads[a];
        let tb = &threads[b];
        tb.is_pinned
            .cmp(&ta.is_pinned)
            .then_with(|| (tb.unread_count > 0).cmp(&(ta.unread_count > 0)))
            .then_with(|| ta.id.cmp(&tb.id))
    });
    hydrate_indices.truncate(12);
    let now = Instant::now();
    for idx in hydrate_indices {
        let tid = threads[idx].id.clone();
        if is_stranger_history_miss_cached(&session.profile.uid, &tid, now) {
            continue;
        }
        match fetch_thread_history_page(session, &tid, ThreadKind::Direct, 1).await {
            Ok(page) => {
                if let Some(last_msg) = page.messages.last() {
                    clear_stranger_history_miss(&session.profile.uid, &tid);
                    if last_msg.ts > threads[idx].last_ts {
                        threads[idx].last_ts = last_msg.ts;
                    }
                    let preview = format_thread_preview(
                        &last_msg.text,
                        last_msg.is_outgoing,
                        &last_msg.sender_name,
                        false,
                    );
                    if !preview.is_empty() {
                        threads[idx].last_preview = preview;
                    }
                    if !last_msg.is_outgoing
                        && !last_msg.sender_name.trim().is_empty()
                        && !is_raw_numeric_id(&last_msg.sender_name)
                    {
                        if threads[idx].original_name.trim().is_empty()
                            || threads[idx].original_name == threads[idx].id
                            || is_raw_numeric_id(&threads[idx].original_name)
                        {
                            threads[idx].original_name = last_msg.sender_name.clone();
                        }
                        if threads[idx].alias.trim().is_empty()
                            && (threads[idx].title.trim().is_empty()
                                || threads[idx].title == threads[idx].id
                                || is_raw_numeric_id(&threads[idx].title))
                        {
                            threads[idx].title = last_msg.sender_name.clone();
                        }
                    }
                    last_messages.push(last_msg.clone());
                } else {
                    record_stranger_history_miss(&session.profile.uid, &tid, Instant::now());
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][threads] hydrate history for stranger {tid} failed: {e}");
            }
        }
    }

    sort_threads_by_recent(&mut threads);

    let mut friend_names = name_map;
    for t in &threads {
        if t.kind == ThreadKind::Direct && !t.title.is_empty() && t.title != t.id {
            friend_names
                .entry(t.id.clone())
                .or_insert_with(|| t.title.clone());
        }
    }

    Ok(SyncedThreads {
        threads,
        friend_names,
        group_member_uids,
        pinned_synced,
        aliases_synced,
        remote_read_known,
        last_messages,
        last_msg_ids,
        archived_synced,
        archived_ids: archived_sync.all_ids,
        archived_version: archived_sync.version,
        hidden_synced,
        hidden_ids: hidden_sync.all_ids,
        hidden_pin_md5: hidden_sync.pin_md5,
        hidden_pin_cleared: hidden_sync.pin_cleared,
        muted_synced,
        muted_map,
    })
}

pub async fn sync_threads(session: &Session) -> Result<Vec<ThreadDto>> {
    Ok(sync_threads_full(session).await?.threads)
}

pub fn sort_threads_by_recent(threads: &mut [ThreadDto]) {
    threads.sort_by(|a, b| {
        b.is_pinned
            .cmp(&a.is_pinned)
            .then_with(|| b.last_ts.cmp(&a.last_ts))
            .then_with(|| a.id.cmp(&b.id))
    });
}

#[derive(Debug, Clone)]
pub struct SyncedThreads {
    pub threads: Vec<ThreadDto>,
    pub friend_names: HashMap<String, String>,
    pub group_member_uids: HashMap<String, Vec<String>>,
    pub pinned_synced: bool,
    pub aliases_synced: bool,
    pub remote_read_known: HashSet<String>,
    pub last_messages: Vec<MessageDto>,
    pub last_msg_ids: HashMap<String, String>,
    pub archived_synced: bool,
    pub archived_ids: HashSet<String>,
    pub archived_version: i64,
    pub hidden_synced: bool,
    pub hidden_ids: HashSet<String>,
    pub hidden_pin_md5: Option<String>,
    pub hidden_pin_cleared: bool,
    pub muted_synced: bool,
    pub muted_map: HashMap<String, i64>,
}

impl SyncedThreads {
    pub fn is_remote_read_authoritative(&self, thread_id: &str) -> bool {
        self.remote_read_known.contains(thread_id)
            || self.remote_read_known.contains(clean_group_id(thread_id))
    }
}

#[derive(Debug, Clone)]
pub struct RemoteHistoryPage {
    pub messages: Vec<MessageDto>,
    pub has_more: bool,
    pub error_code: i64,
}

pub(super) fn value_as_i64(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_u64().and_then(|u| i64::try_from(u).ok()))
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

pub(super) fn value_as_bool(v: &Value) -> Option<bool> {
    v.as_bool()
        .or_else(|| value_as_i64(v).map(|n| n != 0))
        .or_else(|| match v.as_str().map(str::trim) {
            Some("true") | Some("1") => Some(true),
            Some("false") | Some("0") => Some(false),
            _ => None,
        })
}

fn has_history_container_keys(v: &Value) -> bool {
    v.is_array()
        || v.as_object().is_some_and(|map| {
            ["msgs", "groupMsgs", "pageMsgs", "list", "items", "hasMore", "has_more", "more"]
                .iter()
                .any(|k| map.contains_key(*k))
        })
}

fn unwrap_history_data_node(resp: &Value) -> Option<Value> {
    let mut cur = match resp {
        Value::String(s) => serde_json::from_str::<Value>(s.trim()).ok()?,
        other => other.clone(),
    };
    let mut unwrapped_any = false;
    for _ in 0..3 {
        if has_history_container_keys(&cur) {
            return Some(cur);
        }
        let Some(inner) = cur.get("data") else {
            break;
        };
        unwrapped_any = true;
        cur = match inner {
            Value::String(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    return None;
                }
                serde_json::from_str::<Value>(trimmed).ok()?
            }
            Value::Null => return None,
            other => other.clone(),
        };
    }
    if unwrapped_any && (cur.is_array() || cur.is_object()) {
        Some(cur)
    } else {
        None
    }
}

fn is_empty_history_error_code(err_code: i64) -> bool {
    // `-69`: end of cloud message history; `10002` ("Successful."): thread has no group/cloud
    // message bucket on `group_cloud_message` (common for non-friend / alias direct UIDs).
    matches!(err_code, -69 | 10002)
}

pub fn extract_history_items(resp: &Value) -> Result<Vec<Value>> {
    let err_code = resp
        .get("error_code")
        .and_then(value_as_i64)
        .unwrap_or(0);
    if is_empty_history_error_code(err_code) {
        return Ok(Vec::new());
    }
    ensure_not_expired(resp)?;
    if err_code != 0 {
        let msg = resp
            .get("error_message")
            .and_then(|v| v.as_str())
            .unwrap_or("Không thể tải lịch sử tin nhắn");
        return Err(anyhow::anyhow!("{msg} (code {err_code})"));
    }
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return Ok(Vec::new());
    };
    if let Some(arr) = data_node.as_array() {
        return Ok(arr.clone());
    }
    for key in ["msgs", "groupMsgs", "pageMsgs", "list", "items"] {
        if let Some(arr) = data_node.get(key).and_then(|v| v.as_array()) {
            return Ok(arr.clone());
        }
    }
    Ok(Vec::new())
}

pub fn extract_history_has_more(resp: &Value, item_count: usize) -> bool {
    let err_code = resp
        .get("error_code")
        .and_then(value_as_i64)
        .unwrap_or(0);
    if is_empty_history_error_code(err_code) {
        return false;
    }
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return item_count > 0;
    };
    if let Some(filtered) = data_node
        .get("isFiltered")
        .or_else(|| data_node.get("is_filtered"))
        .and_then(value_as_bool)
    {
        if filtered {
            return true;
        }
    }
    for key in ["hasMore", "has_more", "more"] {
        if let Some(has_more) = data_node.get(key).and_then(value_as_bool) {
            return has_more;
        }
    }
    item_count > 0
}

fn strip_redundant_trunk_zero(digits: &str, country_code: &str) -> Option<String> {
    const TRUNK_ZERO_CODES: &[&str] = &[
        "886", "84", "82", "81", "44", "61", "66", "60", "62", "63", "49", "33",
    ];
    if !TRUNK_ZERO_CODES.contains(&country_code) {
        return None;
    }
    let rest = digits.strip_prefix(country_code)?.strip_prefix('0')?;
    if rest.is_empty() {
        return None;
    }
    Some(format!("{country_code}{rest}"))
}

pub fn normalize_phone_number(raw: &str, default_country: &str) -> Result<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, ' ' | '-' | '.' | '(' | ')' | '\t' | '\u{00A0}'))
        .collect();
    let (is_international, digits) = if let Some(rest) = cleaned.strip_prefix('+') {
        (true, rest)
    } else if let Some(rest) = cleaned.strip_prefix("00") {
        (true, rest)
    } else {
        (false, cleaned.as_str())
    };
    if digits.is_empty()
        || !digits.chars().all(|c| c.is_ascii_digit())
        || (is_international && digits.starts_with('0'))
    {
        return Err(anyhow::anyhow!("Số điện thoại không hợp lệ"));
    }

    let cc_clean: String = default_country
        .trim()
        .trim_start_matches('+')
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    let cc = if cc_clean.is_empty() {
        "84"
    } else {
        cc_clean.as_str()
    };

    let normalized = if is_international {
        const TRUNK_ZERO_CODES: &[&str] = &[
            "886", "84", "82", "81", "44", "61", "66", "60", "62", "63", "49", "33",
        ];
        TRUNK_ZERO_CODES
            .iter()
            .find_map(|code| strip_redundant_trunk_zero(digits, code))
            .unwrap_or_else(|| digits.to_string())
    } else if let Some(fixed) = strip_redundant_trunk_zero(digits, cc) {
        fixed
    } else if cc == "84" {
        if let Some(fixed_kr) = strip_redundant_trunk_zero(digits, "82")
            .filter(|s| (11..=12).contains(&s.len()))
        {
            fixed_kr
        } else if let Some(rest) = digits.strip_prefix('0') {
            format!("84{rest}")
        } else if (digits.starts_with("84") && digits.len() >= 10)
            || (digits.starts_with("82") && (11..=12).contains(&digits.len()))
        {
            digits.to_string()
        } else if digits.len() == 9 {
            format!("84{digits}")
        } else {
            digits.to_string()
        }
    } else if let Some(rest) = digits.strip_prefix('0') {
        format!("{cc}{rest}")
    } else if digits.starts_with(cc) && digits.len() >= 10 {
        digits.to_string()
    } else if digits.len() <= 10 {
        format!("{cc}{digits}")
    } else {
        digits.to_string()
    };

    let min_len = if is_international { 8 } else { 10 };
    if !(min_len..=15).contains(&normalized.len()) {
        return Err(anyhow::anyhow!(
            "Số điện thoại không hợp lệ (cần 10-15 chữ số kèm mã quốc gia)"
        ));
    }
    Ok(normalized)
}

pub fn normalize_vn_phone(raw: &str) -> Result<String> {
    normalize_phone_number(raw, "84")
}

pub fn parse_phone_profile_response(
    resp: &Value,
    fallback_phone: &str,
    self_uid: &str,
) -> Result<UserProfileDto> {
    ensure_not_expired(resp)?;
    let err_code = resp
        .get("error_code")
        .and_then(value_as_i64)
        .unwrap_or(0);
    if err_code == 216 || err_code == 212 {
        return Err(anyhow::anyhow!(
            "Không tìm thấy tài khoản nào với số điện thoại này"
        ));
    }
    if err_code == 221 {
        return Err(anyhow::anyhow!(
            "Bạn đã tìm kiếm quá nhanh, vui lòng thử lại sau ít phút"
        ));
    }
    if err_code != 0 {
        let msg = resp
            .get("error_message")
            .and_then(|v| v.as_str())
            .unwrap_or("Không tìm thấy người dùng");
        return Err(anyhow::anyhow!("{msg}"));
    }
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return Err(anyhow::anyhow!(
            "Không tìm thấy tài khoản nào với số điện thoại này"
        ));
    };
    let uid = pick_str(&data_node, &["uid", "userId", "id"]).ok_or_else(|| {
        anyhow::anyhow!("Không tìm thấy tài khoản nào với số điện thoại này")
    })?;
    let display_name = pick_str(&data_node, &["displayName", "zaloName", "name", "display_name"])
        .unwrap_or_else(|| fallback_phone.to_string());
    let zalo_name = pick_str(&data_node, &["zaloName", "displayName", "name"])
        .unwrap_or_else(|| display_name.clone());
    let avatar = pick_str(&data_node, &["avatar", "avt", "profile_avatar"])
        .map(|a| normalize_avatar_url(&a))
        .unwrap_or_default();
    let cover = pick_str(&data_node, &["cover", "bgavatar", "bgurl"])
        .map(|c| normalize_media_url(&c))
        .filter(|u| !u.is_empty() && !u.trim_end_matches('/').ends_with("/default"))
        .unwrap_or_default();
    let status = pick_str(&data_node, &["status", "bio"]).unwrap_or_default();
    let sdob = pick_str(&data_node, &["sdob", "dobStr", "dob"]).unwrap_or_default();
    let gender = data_node
        .get("gender")
        .and_then(value_as_i64)
        .and_then(|g| u8::try_from(g).ok());
    let phone_number = pick_str(&data_node, &["phoneNumber", "phone"])
        .unwrap_or_else(|| fallback_phone.to_string());
    let is_friend = data_node
        .get("isFr")
        .or_else(|| data_node.get("isFriend"))
        .and_then(value_as_bool);
    let is_blocked = data_node
        .get("isBlocked")
        .or_else(|| data_node.get("is_blocked"))
        .and_then(value_as_bool);
    let is_self = !self_uid.is_empty() && uid == self_uid;
    Ok(UserProfileDto {
        uid,
        display_name,
        zalo_name,
        avatar,
        cover,
        status,
        gender,
        sdob,
        phone_number,
        is_friend,
        is_blocked,
        is_self,
        mutual_groups: Vec::new(),
        local_message_count: 0,
        local_media_count: 0,
        last_interaction_ts: 0,
    })
}

fn pick_non_zero_str(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(raw) = v.get(*k) {
            let s = match raw {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if !s.is_empty() && s != "0" {
                return Some(s);
            }
        }
    }
    None
}

fn extract_explicit_pin_flag(node: &Value, outer: &Value) -> Option<bool> {
    for target in [node, outer] {
        for key in ["isPin", "is_pin", "isPinned", "is_pinned", "needPin"] {
            if let Some(v) = target.get(key) {
                if let Some(b) = value_as_bool(v) {
                    return Some(b);
                }
            }
        }
        if let Some(pin_act) = target.get("pinAct").and_then(value_as_i64) {
            if pin_act == 1 {
                return Some(true);
            }
            if pin_act == 2 {
                return Some(false);
            }
        }
    }
    None
}

fn pinned_fallback_label_for_msg_type(msg_type: &str) -> Option<&'static str> {
    match msg_type.trim().to_ascii_lowercase().as_str() {
        "chat.photo" | "photo" | "2" | "32" => Some("[Hình ảnh]"),
        "chat.video.msg" | "video" | "44" => Some("[Video]"),
        "share.file" | "file" | "46" => Some("[Tệp đính kèm]"),
        "chat.voice" | "voice" | "3" | "31" => Some("[Tin nhắn thoại]"),
        "chat.sticker" | "sticker" | "36" => Some("[Sticker]"),
        "chat.gif" | "gif" | "49" => Some("[GIF]"),
        "chat.link" | "link" | "38" => Some("[Liên kết]"),
        "chat.location" | "chat.location.new" | "location" => Some("[Vị trí]"),
        "chat.recommended" | "chat.ecard" | "chat.card" => Some("[Danh thiếp]"),
        "chat.poll" => Some("[Bình chọn]"),
        _ => None,
    }
}

fn collect_pinned_board_raw_items(container: &Value, raw_items: &mut Vec<Value>, depth: u8) {
    if let Some(arr) = container.as_array() {
        raw_items.extend(arr.iter().cloned());
        return;
    }
    if !container.is_object() {
        return;
    }
    for key in [
        "items",
        "list",
        "msgs",
        "boardItems",
        "topics",
        "topic",
        "pinTopics",
        "pinTopic",
        "pinnedMsgs",
        "pinnedMsg",
        "data",
    ] {
        if let Some(raw_node) = container.get(key) {
            let unwrapped = unwrap_json_field(raw_node);
            let node = unwrapped.as_ref().unwrap_or(raw_node);
            if let Some(arr) = node.as_array() {
                raw_items.extend(arr.iter().cloned());
            } else if node.is_object() {
                raw_items.push(node.clone());
            }
        }
    }
    if depth == 0 {
        for nested_key in ["extraInfo", "pinInfo", "boardInfo"] {
            if let Some(nested_raw) = container.get(nested_key) {
                if let Some(nested) = unwrap_json_field(nested_raw) {
                    collect_pinned_board_raw_items(&nested, raw_items, 1);
                }
            }
        }
    }
}

fn count_raw_board_list_items(resp: &Value) -> usize {
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return 0;
    };
    if let Some(arr) = data_node.as_array() {
        return arr.len();
    }
    for key in ["items", "list", "boardItems", "data"] {
        if let Some(arr) = data_node.get(key).and_then(Value::as_array) {
            return arr.len();
        }
    }
    0
}

pub fn parse_pinned_board_response(
    resp: &Value,
    thread_id: &str,
    self_uid: &str,
    send2me: &str,
    is_group: bool,
    friend_names: &HashMap<String, String>,
) -> Vec<MessageDto> {
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return Vec::new();
    };
    let mut raw_items: Vec<Value> = Vec::new();
    collect_pinned_board_raw_items(&data_node, &mut raw_items, 0);
    let mut out: Vec<MessageDto> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for item in raw_items {
        let entry_board_type = item
            .get("boardType")
            .or_else(|| item.get("board_type"))
            .and_then(value_as_i64);
        let inner_owned = item
            .get("data")
            .or_else(|| item.get("groupTopic"))
            .or_else(|| item.get("topic"))
            .and_then(unwrap_json_field);
        let node = inner_owned
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(&item);

        if node
            .get("isDeleted")
            .or_else(|| node.get("deleted"))
            .or_else(|| item.get("isDeleted"))
            .and_then(value_as_bool)
            == Some(true)
        {
            continue;
        }

        let topic_type = node
            .get("type")
            .or_else(|| node.get("topicType"))
            .or_else(|| node.get("topic_type"))
            .and_then(value_as_i64);
        let explicit_is_pin = extract_explicit_pin_flag(node, &item);
        if explicit_is_pin == Some(false) {
            continue;
        }
        let is_pin_type = entry_board_type == Some(2) || topic_type == Some(2);
        let is_non_pin_board_item = is_group
            && !is_pin_type
            && (matches!(entry_board_type, Some(1 | 3))
                || matches!(topic_type, Some(0 | 1 | 3))
                || node.get("poll_id").is_some()
                || node.get("pollId").is_some()
                || node.get("question").is_some());
        if is_non_pin_board_item && explicit_is_pin != Some(true) {
            continue;
        }

        let mut parsed_msg: Option<MessageDto> = None;
        if let Some(inner) = node
            .get("msg")
            .or_else(|| node.get("message"))
            .or_else(|| item.get("msg"))
            .or_else(|| item.get("message"))
            .filter(|v| v.is_object())
        {
            parsed_msg = parse_chat_message(inner, Some(thread_id), self_uid, send2me, is_group);
        }
        if parsed_msg.is_none()
            && node.get("content").is_some()
            && (node.get("msgId").is_some() || node.get("cliMsgId").is_some())
        {
            parsed_msg = parse_chat_message(node, Some(thread_id), self_uid, send2me, is_group);
        }
        let mut dto = if let Some(mut m) = parsed_msg {
            m.is_pinned = true;
            m
        } else {
            let params_obj = node
                .get("params")
                .or_else(|| item.get("params"))
                .and_then(unwrap_json_field)
                .filter(|v| v.is_object())
                .unwrap_or(Value::Null);
            let msg_id = pick_non_zero_str(
                &params_obj,
                &[
                    "global_msg_id",
                    "globalMsgId",
                    "msgId",
                    "client_msg_id",
                    "clientMsgId",
                    "cliMsgId",
                    "id",
                ],
            )
            .or_else(|| {
                pick_non_zero_str(
                    node,
                    &[
                        "global_msg_id",
                        "globalMsgId",
                        "msgId",
                        "client_msg_id",
                        "clientMsgId",
                        "cliMsgId",
                        "topicId",
                        "id",
                    ],
                )
            })
            .or_else(|| {
                pick_non_zero_str(
                    &item,
                    &[
                        "global_msg_id",
                        "globalMsgId",
                        "msgId",
                        "cliMsgId",
                        "topicId",
                        "id",
                    ],
                )
            })
            .unwrap_or_default();
            if msg_id.is_empty() {
                continue;
            }
            let raw_sender_id = pick_str(&params_obj, &["senderUid", "uidFrom", "creatorId"])
                .or_else(|| {
                    pick_str(
                        node,
                        &["creatorId", "uidFrom", "senderId", "senderUid", "creator"],
                    )
                })
                .or_else(|| pick_str(&item, &["creatorId", "uidFrom", "senderId", "senderUid"]))
                .unwrap_or_default();
            let sender_id = clean_uid(&raw_sender_id);
            let mut sender_name = pick_str(&params_obj, &["senderName", "dName"])
                .or_else(|| pick_str(node, &["creatorName", "dName", "senderName"]))
                .or_else(|| pick_str(&item, &["creatorName", "dName", "senderName"]))
                .unwrap_or_default();
            if sender_name.is_empty() && !sender_id.is_empty() {
                if sender_id == self_uid {
                    sender_name = "Bạn".to_string();
                } else if let Some(name) = friend_names.get(&sender_id) {
                    sender_name = name.clone();
                }
            }
            let mut text = pick_str(
                &params_obj,
                &[
                    "title",
                    "linkTitle",
                    "linkCaption",
                    "message",
                    "msg",
                    "text",
                    "content",
                    "description",
                    "question",
                ],
            )
            .or_else(|| {
                pick_str(
                    node,
                    &[
                        "title",
                        "question",
                        "content",
                        "text",
                        "message",
                        "description",
                    ],
                )
            })
            .or_else(|| pick_str(&item, &["title", "content", "text", "message", "description"]))
            .unwrap_or_default();
            let msg_type = pick_str(&params_obj, &["msgType", "msg_type"])
                .or_else(|| pick_str(node, &["msgType", "msg_type"]))
                .or_else(|| pick_str(&item, &["msgType", "msg_type"]))
                .unwrap_or_else(|| "chat.text".to_string());
            let is_link_or_card = matches!(
                msg_type.to_ascii_lowercase().as_str(),
                "chat.link"
                    | "link"
                    | "chat.location"
                    | "chat.location.new"
                    | "chat.recommended"
                    | "chat.ecard"
            );
            let attachment_url = if is_link_or_card {
                pick_str(&params_obj, &["thumb", "thumbUrl"])
                    .or_else(|| pick_str(node, &["thumb", "thumbUrl"]))
                    .or_else(|| pick_str(&item, &["thumb", "thumbUrl"]))
                    .and_then(|u| crate::session::normalize_allowed_media_url(&u).ok())
                    .map(|u| u.to_string())
            } else {
                pick_str(&params_obj, &["oriUrl", "hdUrl", "fileUrl", "href", "url", "thumb"])
                    .or_else(|| {
                        pick_str(node, &["oriUrl", "hdUrl", "fileUrl", "href", "url", "thumb"])
                    })
                    .or_else(|| {
                        pick_str(&item, &["oriUrl", "hdUrl", "fileUrl", "href", "url", "thumb"])
                    })
                    .map(|u| normalize_media_url(&u))
                    .filter(|u| !u.is_empty())
            };
            let thumb_url = pick_str(&params_obj, &["thumb", "thumbUrl"])
                .or_else(|| pick_str(node, &["thumb", "thumbUrl"]))
                .map(|u| normalize_media_url(&u))
                .filter(|u| !u.is_empty());
            let explicit_file_name = pick_str(&params_obj, &["fileName"])
                .or_else(|| pick_str(node, &["fileName"]));
            let attachment_name = explicit_file_name
                .clone()
                .or_else(|| pick_str(&params_obj, &["title"]).filter(|_| attachment_url.is_some()));
            if text.is_empty() {
                if let Some(fname) = explicit_file_name {
                    text = fname;
                } else if let Some(label) = pinned_fallback_label_for_msg_type(&msg_type) {
                    text = label.to_string();
                }
            }
            if text.is_empty() && attachment_url.is_none() {
                continue;
            }
            let raw_ts = params_obj
                .get("ts")
                .or_else(|| params_obj.get("createTime"))
                .or_else(|| node.get("createTime"))
                .or_else(|| node.get("create_time"))
                .or_else(|| node.get("editTime"))
                .or_else(|| node.get("edit_time"))
                .or_else(|| node.get("ts"))
                .or_else(|| node.get("time"))
                .or_else(|| item.get("createTime"))
                .or_else(|| item.get("editTime"))
                .or_else(|| item.get("ts"))
                .or_else(|| item.get("time"))
                .and_then(value_as_i64)
                .unwrap_or(0);
            let ts = normalize_ts_ms(raw_ts);
            let is_outgoing = !self_uid.is_empty() && sender_id == self_uid;
            let cli_msg_id =
                pick_non_zero_str(&params_obj, &["client_msg_id", "clientMsgId", "cliMsgId"])
                    .or_else(|| {
                        pick_non_zero_str(node, &["client_msg_id", "clientMsgId", "cliMsgId"])
                    })
                    .or_else(|| {
                        pick_non_zero_str(&item, &["client_msg_id", "clientMsgId", "cliMsgId"])
                    });
            MessageDto {
                msg_id,
                cli_msg_id,
                thread_id: thread_id.to_string(),
                sender_id,
                sender_name,
                text,
                msg_type,
                ts,
                is_outgoing,
                is_recalled: false,
                is_pinned: true,
                quote: None,
                reactions: Vec::new(),
                attachment_url,
                attachment_name,
                thumb_url,
                ..Default::default()
            }
        };
        if !self_uid.is_empty() && dto.sender_id == self_uid {
            dto.is_outgoing = true;
            if dto.sender_name.is_empty() {
                dto.sender_name = "Bạn".to_string();
            }
        } else if dto.sender_name.is_empty() {
            if let Some(name) = friend_names.get(&dto.sender_id) {
                dto.sender_name = name.clone();
            }
        }
        if seen.insert(dto.msg_id.clone()) {
            out.push(dto);
        }
    }
    out.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));
    out
}

fn extract_last_msg_read_state(item: &Value, is_outgoing: bool, my_uid: &str) -> (u32, bool) {
    if is_outgoing {
        return (0, true);
    }
    for key in ["unread", "unreadCount", "totalUnread", "unread_count"] {
        if let Some(v) = item.get(key) {
            if let Some(n) = value_as_i64(v) {
                return (n.max(0) as u32, true);
            }
            if let Some(b) = value_as_bool(v) {
                return (u32::from(b), true);
            }
        }
    }
    for key in ["isUnread", "is_unread"] {
        if let Some(b) = item.get(key).and_then(value_as_bool) {
            return (u32::from(b), true);
        }
    }
    for key in ["seen", "isSeen", "is_seen", "isRead", "is_read", "read"] {
        if let Some(b) = item.get(key).and_then(value_as_bool) {
            return (if b { 0 } else { 1 }, true);
        }
    }
    if let Some(raw) = item.get("seenUids").or_else(|| item.get("seen_uids")) {
        let parsed_arr: Option<Vec<Value>> = match raw {
            Value::Array(arr) => Some(arr.clone()),
            Value::String(s) if s.trim().starts_with('[') => {
                serde_json::from_str::<Vec<Value>>(s.trim()).ok()
            }
            _ => None,
        };
        if let Some(arr) = parsed_arr {
            let self_seen = arr.iter().any(|v| {
                let s = match v {
                    Value::String(s) => s.trim().to_string(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                };
                let clean = s.split('_').next().unwrap_or(s.as_str());
                clean == "0" || (!my_uid.is_empty() && !clean.is_empty() && (s == my_uid || clean == my_uid))
            });
            if self_seen {
                return (0, true);
            }
        }
    }
    (0, false)
}

pub fn apply_last_msgs_to_threads(
    threads: &mut Vec<ThreadDto>,
    last_msgs: &Value,
    my_uid: &str,
    send2me_id: &str,
) {
    let _ = apply_last_msgs_to_threads_with_read_state(
        threads,
        last_msgs,
        my_uid,
        send2me_id,
        &HashMap::new(),
    );
}

pub fn apply_last_msgs_to_threads_with_names(
    threads: &mut Vec<ThreadDto>,
    last_msgs: &Value,
    my_uid: &str,
    send2me_id: &str,
    extra_names: &HashMap<String, String>,
) {
    let _ = apply_last_msgs_to_threads_with_read_state(
        threads,
        last_msgs,
        my_uid,
        send2me_id,
        extra_names,
    );
}

pub fn apply_last_msgs_to_threads_with_read_state(
    threads: &mut Vec<ThreadDto>,
    last_msgs: &Value,
    my_uid: &str,
    send2me_id: &str,
    extra_names: &HashMap<String, String>,
) -> HashSet<String> {
    apply_last_msgs_to_threads_collecting(threads, last_msgs, my_uid, send2me_id, extra_names).0
}

pub fn apply_last_msgs_to_threads_collecting(
    threads: &mut Vec<ThreadDto>,
    last_msgs: &Value,
    my_uid: &str,
    send2me_id: &str,
    extra_names: &HashMap<String, String>,
) -> (HashSet<String>, Vec<MessageDto>) {
    let (rk, collected, _) =
        apply_last_msgs_to_threads_with_ids(threads, last_msgs, my_uid, send2me_id, extra_names);
    (rk, collected)
}

fn resolve_last_msg_thread_id(
    item: &Value,
    in_group: bool,
    my_uid: &str,
    send2me_id: &str,
) -> Option<(String, bool)> {
    let clean_my_uid = clean_uid(my_uid);
    let is_valid_resolved = |tid: &str, is_grp: bool| -> bool {
        !tid.is_empty()
            && tid != "0"
            && (is_grp
                || clean_my_uid.is_empty()
                || tid != clean_my_uid
                || tid == send2me_id)
    };
    let is_wrapper = item.get("lastMsg").is_some() || item.get("last_msg").is_some();
    let has_group_name = pick_str(item, &["groupName"]).is_some();
    if is_wrapper {
        if let Some(raw_id) = pick_str(item, &["grid", "groupId", "id", "threadId", "conversId"]) {
            let looks_group = in_group
                || is_group_flag(item)
                || has_group_name
                || item.get("grid").is_some()
                || item.get("groupId").is_some()
                || raw_id.starts_with("group_")
                || raw_id.starts_with('g')
                || raw_id.starts_with('G');
            if looks_group {
                let clean = clean_group_id(&raw_id);
                let clean = clean.split('_').next().unwrap_or(clean).trim().to_string();
                if is_valid_resolved(&clean, true) {
                    return Some((clean, true));
                }
            }
        }
    }
    if let Some((tid, is_grp)) = extract_thread_id(item, in_group, my_uid, send2me_id) {
        if is_valid_resolved(&tid, is_grp) {
            return Some((tid, is_grp));
        }
    }
    let raw_id = pick_str(item, &["id", "uid", "threadId", "conversId"])?;
    let grp = in_group
        || is_group_flag(item)
        || has_group_name
        || raw_id.starts_with("group_")
        || raw_id.starts_with('g')
        || raw_id.starts_with('G');
    let clean = if grp {
        clean_group_id(&raw_id).to_string()
    } else if !send2me_id.is_empty() && raw_id == send2me_id {
        raw_id
    } else {
        clean_uid(&raw_id)
    };
    if is_valid_resolved(&clean, grp) {
        Some((clean, grp))
    } else {
        None
    }
}

pub fn extract_last_messages_for_thread(
    last_msgs: &Value,
    target_thread_id: &str,
    is_group: bool,
    my_uid: &str,
    send2me_id: &str,
    extra_names: &HashMap<String, String>,
) -> Vec<MessageDto> {
    let target = target_thread_id.trim();
    if target.is_empty() {
        return Vec::new();
    }
    let mut dummy_threads = Vec::new();
    let (_, collected, _) = apply_last_msgs_to_threads_with_ids(
        &mut dummy_threads,
        last_msgs,
        my_uid,
        send2me_id,
        extra_names,
    );
    let bare_target = clean_group_id(target);
    let target_is_group = is_group
        || target.starts_with("group_")
        || target.starts_with('g')
        || target.starts_with('G');
    let mut matched = Vec::new();
    for mut msg in collected {
        let is_match = msg.thread_id == target
            || (target_is_group
                && !bare_target.is_empty()
                && clean_group_id(&msg.thread_id) == bare_target);
        if is_match {
            msg.thread_id = target.to_string();
            matched.push(msg);
        }
    }
    matched
}

pub fn apply_last_msgs_to_threads_with_ids(
    threads: &mut Vec<ThreadDto>,
    last_msgs: &Value,
    my_uid: &str,
    send2me_id: &str,
    extra_names: &HashMap<String, String>,
) -> (HashSet<String>, Vec<MessageDto>, HashMap<String, String>) {
    let mut friend_names: HashMap<String, String> = extra_names.clone();
    for t in threads.iter() {
        if t.kind == ThreadKind::Direct && !t.title.is_empty() && t.title != t.id {
            friend_names.entry(t.id.clone()).or_insert_with(|| t.title.clone());
        }
    }

    struct PreviewInfo {
        preview: String,
        ts: i64,
        msg_id: Option<String>,
        is_grp: bool,
        is_outgoing: bool,
        unread: u32,
        read_state_known: bool,
        fallback_title: Option<String>,
    }

    let mut previews: HashMap<String, PreviewInfo> = HashMap::new();
    let mut collected_msgs: Vec<MessageDto> = Vec::new();
    let mut seen_msg_keys: HashSet<(String, String)> = HashSet::new();
    let clean_my_uid = clean_uid(my_uid);
    let entries = collect_last_msg_entries(last_msgs);
    let is_valid_persisted_id = |id: &str| -> bool {
        let trimmed = id.trim();
        !trimmed.is_empty()
            && trimmed != "0"
            && trimmed != "-1"
            && !trimmed.starts_with("local-")
            && !trimmed.starts_with("out_")
    };
    for (in_group, item) in &entries {
        let Some((tid, is_grp)) =
            resolve_last_msg_thread_id(item, *in_group, my_uid, send2me_id)
        else {
            continue;
        };
        let parsed = parse_chat_message(item, Some(&tid), my_uid, send2me_id, is_grp);
        let pick_valid_id = |keys: &[&str]| -> Option<String> {
            for k in keys {
                if let Some(s) = pick_str(item, &[*k]) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() && trimmed != "0" && trimmed != "-1" {
                        return Some(trimmed.to_string());
                    }
                }
            }
            None
        };
        let raw_cli_msg_id = pick_valid_id(&["cliMsgId", "clientMsgId", "cMsgID", "cMsgId"]);
        let raw_msg_id = parsed
            .as_ref()
            .map(|m| m.msg_id.clone())
            .filter(|s| {
                let t = s.trim();
                !t.is_empty() && t != "0" && t != "-1"
            })
            .or_else(|| pick_valid_id(&["msgId", "realMsgId", "globalMsgId"]))
            .or_else(|| raw_cli_msg_id.clone());
        let raw_ts = ["ts", "sendTime", "cliMsgId"]
            .into_iter()
            .find_map(|k| {
                item.get(k)
                    .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
                    .filter(|&n| n > 0)
            })
            .map(normalize_ts_ms)
            .unwrap_or(0);
        let ts = parsed.as_ref().map(|m| m.ts).filter(|&t| t > 0).unwrap_or(raw_ts);
        // Prefer structured `parsed.text` first so reminders (`Nhắc hẹn: ...`), calls,
        // polls, contact cards, stickers, and recalls never fall back to raw `description`
        // (e.g., `"Thứ Ba, 1 tháng 12 lúc 10:30"` on Zalo reminder ecards).
        let raw_text = parsed
            .as_ref()
            .map(|m| m.text.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| item.get("content").and_then(extract_content_text))
            .or_else(|| pick_str(item, &["msg", "message"]))
            .unwrap_or_default();
        let uid_from = pick_str(item, &["uidFrom", "fromUid", "fromId", "senderId"])
            .unwrap_or_default();
        let clean_sender = uid_from.split('_').next().unwrap_or(&uid_from);
        let explicit_is_self = [item.get("isSelf"), item.get("is_self")]
            .into_iter()
            .flatten()
            .find_map(|v| {
                v.as_bool()
                    .or_else(|| v.as_i64().map(|n| n != 0))
                    .or_else(|| {
                        let s = v.as_str()?.trim();
                        if s == "1" || s.eq_ignore_ascii_case("true") {
                            Some(true)
                        } else if s == "0" || s.eq_ignore_ascii_case("false") {
                            Some(false)
                        } else {
                            None
                        }
                    })
            });
        let is_outgoing = parsed.as_ref().map(|m| m.is_outgoing).unwrap_or_else(|| {
            let matches_self = (!my_uid.is_empty()
                && (clean_sender == my_uid || clean_sender == clean_my_uid))
                || (!send2me_id.is_empty() && clean_sender == send2me_id);
            match explicit_is_self {
                Some(true) => true,
                Some(false) => matches_self,
                None => clean_sender == "0" || clean_sender.is_empty() || matches_self,
            }
        });
        let mut sender_name = parsed
            .as_ref()
            .map(|m| m.sender_name.clone())
            .or_else(|| pick_str(item, &["dName", "displayName", "fromName", "senderName"]))
            .unwrap_or_default();
        if !is_outgoing
            && (sender_name.is_empty() || sender_name == uid_from || is_raw_numeric_id(&sender_name))
        {
            if let Some(resolved) = friend_names.get(clean_sender) {
                sender_name = resolved.clone();
            }
        }
        // Persistable snapshot of this last message so offline reminders / 1-1 direct messages
        // (which Zalo's `/api/cm/getrecentv2` does not serve) are never lost from chat history.
        let is_poll_activity =
            extract_poll_activity_update(item, is_grp, my_uid, send2me_id).is_some();
        let msg_type_raw = pick_str(item, &["msgType", "type", "cmd"])
            .unwrap_or_else(|| "chat.text".to_string());
        let is_non_msg_control = msg_type_raw.eq_ignore_ascii_case("chat.reaction")
            || msg_type_raw.eq_ignore_ascii_case("chat.delete");
        let candidate_msg: Option<MessageDto> = if let Some(mut msg) = parsed {
            if !is_valid_persisted_id(&msg.msg_id) {
                if let Some(fallback_id) = raw_msg_id
                    .as_deref()
                    .or(raw_cli_msg_id.as_deref())
                    .filter(|id| is_valid_persisted_id(id))
                {
                    msg.msg_id = fallback_id.to_string();
                }
            }
            if msg.cli_msg_id.is_none() {
                msg.cli_msg_id = raw_cli_msg_id.clone();
            }
            if msg.ts <= 0 && ts > 0 {
                msg.ts = ts;
            }
            Some(msg)
        } else if !is_poll_activity
            && !is_non_msg_control
            && ts > 0
            && !raw_text.trim().is_empty()
        {
            raw_msg_id
                .as_deref()
                .or(raw_cli_msg_id.as_deref())
                .filter(|id| is_valid_persisted_id(id))
                .map(|fallback_id| MessageDto {
                    msg_id: fallback_id.to_string(),
                    cli_msg_id: raw_cli_msg_id.clone(),
                    thread_id: tid.clone(),
                    sender_id: if is_outgoing {
                        my_uid.to_string()
                    } else if !uid_from.is_empty() {
                        uid_from.clone()
                    } else if !is_grp {
                        tid.clone()
                    } else {
                        String::new()
                    },
                    sender_name: if is_outgoing {
                        "Bạn".to_string()
                    } else if !sender_name.is_empty() {
                        sender_name.clone()
                    } else {
                        uid_from.clone()
                    },
                    text: raw_text.trim().to_string(),
                    msg_type: msg_type_raw.clone(),
                    ts,
                    is_outgoing,
                    ..Default::default()
                })
        } else {
            None
        };
        if let Some(mut msg) = candidate_msg {
            if is_valid_persisted_id(&msg.msg_id) && msg.ts > 0 && !is_poll_activity {
                msg.thread_id = tid.clone();
                if !msg.is_outgoing && !sender_name.is_empty() && !is_raw_numeric_id(&sender_name) {
                    msg.sender_name = sender_name.clone();
                }
                let key = (msg.thread_id.clone(), msg.msg_id.clone());
                if seen_msg_keys.insert(key) {
                    collected_msgs.push(msg);
                }
            }
        }
        let preview = format_thread_preview(&raw_text, is_outgoing, &sender_name, is_grp);
        let (unread, read_state_known) =
            extract_last_msg_read_state(item, is_outgoing, my_uid);
        let fallback_title = if is_grp {
            pick_str(item, &["groupName", "name"])
        } else if !is_outgoing {
            pick_str(item, &["dName", "displayName", "senderName", "name"])
                .or_else(|| friend_names.get(&tid).cloned())
        } else {
            friend_names.get(&tid).cloned()
        };

        match previews.get_mut(&tid) {
            Some(existing) => {
                if ts > existing.ts
                    || (ts == existing.ts && existing.preview.is_empty() && !preview.is_empty())
                {
                    existing.ts = ts;
                    if raw_msg_id.is_some() {
                        existing.msg_id = raw_msg_id;
                    }
                    if !preview.is_empty() {
                        existing.preview = preview;
                    }
                    existing.is_grp |= is_grp;
                    existing.is_outgoing = is_outgoing;
                    if is_outgoing {
                        existing.unread = 0;
                        existing.read_state_known = true;
                    } else if read_state_known {
                        existing.unread = unread;
                        existing.read_state_known = true;
                    } else {
                        existing.unread = existing.unread.max(unread);
                        existing.read_state_known = false;
                    }
                    if existing.fallback_title.is_none() {
                        existing.fallback_title = fallback_title;
                    }
                }
            }
            None => {
                previews.insert(
                    tid,
                    PreviewInfo {
                        preview,
                        ts,
                        msg_id: raw_msg_id,
                        is_grp,
                        is_outgoing,
                        unread,
                        read_state_known,
                        fallback_title,
                    },
                );
            }
        }
    }

    let mut remote_read_known: HashSet<String> = HashSet::new();
    let mut last_msg_ids: HashMap<String, String> = HashMap::new();
    let mut seen_ids: HashSet<String> = HashSet::with_capacity(threads.len());
    for t in threads.iter_mut() {
        seen_ids.insert(t.id.clone());
        if let Some(info) = previews.get(&t.id) {
            let supersedes = info.ts >= t.last_ts;
            if supersedes && !info.preview.is_empty() {
                t.last_preview = info.preview.clone();
            }
            if info.ts > t.last_ts {
                t.last_ts = info.ts;
            }
            if supersedes {
                if let Some(ref mid) = info.msg_id {
                    last_msg_ids.insert(t.id.clone(), mid.clone());
                }
            }
            if info.is_outgoing && supersedes {
                t.unread_count = 0;
                remote_read_known.insert(t.id.clone());
            } else if info.read_state_known && supersedes {
                t.unread_count = info.unread;
                remote_read_known.insert(t.id.clone());
            } else if info.unread > t.unread_count {
                t.unread_count = info.unread;
            }
        }
    }

    for (tid, info) in previews {
        if seen_ids.contains(&tid) || (info.preview.is_empty() && info.ts <= 0) {
            continue;
        }
        if info.read_state_known {
            remote_read_known.insert(tid.clone());
        }
        if let Some(mid) = info.msg_id {
            last_msg_ids.insert(tid.clone(), mid);
        }
        let kind = if info.is_grp {
            ThreadKind::Group
        } else if !send2me_id.is_empty() && tid == send2me_id {
            ThreadKind::Cloud
        } else {
            ThreadKind::Direct
        };
        let resolved_title = info.fallback_title.unwrap_or_else(|| tid.clone());
        let original_name = if resolved_title != tid && !is_raw_numeric_id(&resolved_title) {
            resolved_title.clone()
        } else {
            String::new()
        };
        threads.push(ThreadDto {
            id: tid,
            title: resolved_title,
            original_name,
            alias: String::new(),
            avatar: String::new(),
            kind,
            last_preview: info.preview,
            last_ts: info.ts,
            unread_count: info.unread,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
        });
    }

    sort_threads_by_recent(threads);
    (remote_read_known, collected_msgs, last_msg_ids)
}

fn fold_reaction_action_into_message(
    msg: &mut MessageDto,
    actors: &mut HashMap<String, String>,
    actor_id: Option<&str>,
    emoji: Option<&str>,
    me: bool,
    removed: bool,
) {
    let actor_key = if me {
        Some("__me__".to_string())
    } else {
        actor_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0")
            .map(|s| format!("u:{s}"))
    };

    if removed {
        if me {
            actors.remove("__me__");
            if let Some(pos) = msg
                .reactions
                .iter()
                .position(|r| r.me && emoji.is_none_or(|t| r.emoji == t))
            {
                msg.reactions[pos].me = false;
                msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(1);
                if msg.reactions[pos].count == 0 {
                    msg.reactions.remove(pos);
                }
            }
        } else {
            let target = actor_key
                .as_deref()
                .and_then(|k| actors.remove(k))
                .or_else(|| emoji.map(str::to_string));
            if let Some(t) = target {
                if let Some(pos) = msg
                    .reactions
                    .iter()
                    .position(|r| r.emoji == t && r.count > u32::from(r.me))
                {
                    msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(1);
                    if msg.reactions[pos].count == 0 {
                        msg.reactions.remove(pos);
                    }
                }
            }
        }
        return;
    }

    let Some(target) = emoji.filter(|s| !s.trim().is_empty()) else {
        return;
    };

    if me {
        if msg.reactions.iter().any(|r| r.emoji == target && r.me) {
            actors.insert("__me__".to_string(), target.to_string());
            return;
        }
        if let Some(prev_pos) = msg.reactions.iter().position(|r| r.me) {
            msg.reactions[prev_pos].me = false;
            msg.reactions[prev_pos].count = msg.reactions[prev_pos].count.saturating_sub(1);
            if msg.reactions[prev_pos].count == 0 {
                msg.reactions.remove(prev_pos);
            }
        }
        actors.insert("__me__".to_string(), target.to_string());
    } else if let Some(ref ak) = actor_key {
        if actors.get(ak).map(String::as_str) == Some(target) {
            return;
        }
        if let Some(prev_emoji) = actors.get(ak).cloned() {
            if let Some(prev_pos) = msg
                .reactions
                .iter()
                .position(|r| r.emoji == prev_emoji && r.count > u32::from(r.me))
            {
                msg.reactions[prev_pos].count = msg.reactions[prev_pos].count.saturating_sub(1);
                if msg.reactions[prev_pos].count == 0 {
                    msg.reactions.remove(prev_pos);
                }
            }
        }
        actors.insert(ak.clone(), target.to_string());
    }

    if let Some(existing) = msg.reactions.iter_mut().find(|r| r.emoji == target) {
        existing.count += 1;
        if me {
            existing.me = true;
        }
    } else {
        msg.reactions.push(ReactionSummary {
            emoji: target.to_string(),
            count: 1,
            me,
        });
    }
}

fn extract_message_poll_dto(msg: &MessageDto) -> Option<PollDto> {
    let raw = msg.attachment_name.as_deref()?.strip_prefix("teza-poll:")?;
    serde_json::from_str::<PollDto>(raw).ok()
}

fn apply_merged_poll_to_message(msg: &mut MessageDto, incoming_poll: &PollDto) {
    let merged = match extract_message_poll_dto(msg) {
        Some(existing) => merge_poll_dto(&existing, incoming_poll),
        None => incoming_poll.clone(),
    };
    if let Ok(poll_json) = serde_json::to_string(&merged) {
        msg.msg_type = "chat.poll".to_string();
        msg.attachment_url = None;
        msg.attachment_name = Some(format!("teza-poll:{poll_json}"));
        let has_real_q = !merged.question.trim().is_empty()
            && merged.question.trim() != "Bình chọn"
            && !is_poll_activity_text(&merged.question);
        if has_real_q
            && (msg.text.trim().is_empty()
                || msg.text.trim() == "[Bình chọn]"
                || msg.text.trim() == "Bình chọn"
                || is_poll_activity_text(&msg.text))
        {
            msg.text = format!("Bình chọn: {}", merged.question);
        }
    }
}

fn parse_remote_history_page(
    resp: &Value,
    thread_id: &str,
    my_uid: &str,
    send2me: &str,
    is_group: bool,
    exclude_msg_id: Option<&str>,
) -> Result<RemoteHistoryPage> {
    let error_code = resp
        .get("error_code")
        .and_then(value_as_i64)
        .unwrap_or(0);
    let items = extract_history_items(resp)?;
    let raw_count = items.len();
    let has_more = extract_history_has_more(resp, raw_count);
    let mut reaction_actions: Vec<WsParsedAction> = Vec::new();
    let mut poll_activity_updates: Vec<(i64, PollDto)> = Vec::new();
    let mut msgs: Vec<MessageDto> = Vec::new();
    for item in &items {
        if pick_str(item, &["msgType", "type"])
            .is_some_and(|t| t.eq_ignore_ascii_case("chat.reaction"))
        {
            parse_reaction_item(item, is_group, my_uid, send2me, &mut reaction_actions);
            continue;
        }
        if let Some((_, activity_poll_id)) =
            extract_poll_activity_update(item, is_group, my_uid, send2me)
        {
            if let Some(dto) = extract_poll_activity_dto(item, activity_poll_id) {
                let ts = item
                    .get("ts")
                    .or_else(|| item.get("cliMsgId"))
                    .or_else(|| item.get("sendTime"))
                    .and_then(value_as_i64)
                    .map(normalize_ts_ms)
                    .unwrap_or(0);
                poll_activity_updates.push((ts, dto));
            }
            continue;
        }
        if let Some(msg) = parse_chat_message(item, Some(thread_id), my_uid, send2me, is_group) {
            if exclude_msg_id.map(|ex| msg.msg_id != ex).unwrap_or(true) {
                msgs.push(msg);
            }
        }
    }
    if let Some(data_node) = unwrap_history_data_node(resp) {
        if data_node.get("reacts").is_some() || data_node.get("reactGroups").is_some() {
            collect_reactions_from_node(&data_node, is_group, my_uid, send2me, &mut reaction_actions);
        }
    }
    if !reaction_actions.is_empty() && !msgs.is_empty() {
        let mut actor_maps: Vec<HashMap<String, String>> = vec![HashMap::new(); msgs.len()];
        for act in reaction_actions {
            if let WsParsedAction::Reaction {
                msg_id,
                cli_msg_id,
                actor_id,
                emoji,
                me,
                removed,
                ..
            } = act
            {
                let target_idx = msgs.iter().position(|m| {
                    m.msg_id == msg_id
                        || m.cli_msg_id.as_deref() == Some(msg_id.as_str())
                        || cli_msg_id.as_deref().is_some_and(|cid| {
                            m.cli_msg_id.as_deref() == Some(cid) || m.msg_id == cid
                        })
                });
                if let Some(idx) = target_idx {
                    fold_reaction_action_into_message(
                        &mut msgs[idx],
                        &mut actor_maps[idx],
                        actor_id.as_deref(),
                        emoji.as_deref(),
                        me,
                        removed,
                    );
                }
            }
        }
    }
    msgs.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));

    // Fold any duplicate poll messages sharing `(thread_id, poll_id)` (where `poll_id > 0`) into
    // a single canonical message keeping the earliest `msg_id`/`ts` and merging `PollDto` state.
    let mut folded: Vec<MessageDto> = Vec::with_capacity(msgs.len());
    let mut poll_idx_by_key: HashMap<(String, i64), usize> = HashMap::new();
    for msg in msgs {
        if let Some(incoming_poll) = extract_message_poll_dto(&msg) {
            if incoming_poll.poll_id > 0 {
                let key = (msg.thread_id.clone(), incoming_poll.poll_id);
                if let Some(&idx) = poll_idx_by_key.get(&key) {
                    apply_merged_poll_to_message(&mut folded[idx], &incoming_poll);
                    folded[idx].is_pinned |= msg.is_pinned;
                    continue;
                }
                poll_idx_by_key.insert(key, folded.len());
            }
        }
        folded.push(msg);
    }

    // Apply any vote/update/end activity payloads in chronological order to matching poll cards.
    if !poll_activity_updates.is_empty() && !poll_idx_by_key.is_empty() {
        poll_activity_updates.sort_by_key(|(ts, _)| *ts);
        for (_, dto) in poll_activity_updates {
            if dto.poll_id > 0 {
                let key = (thread_id.to_string(), dto.poll_id);
                if let Some(&idx) = poll_idx_by_key.get(&key) {
                    apply_merged_poll_to_message(&mut folded[idx], &dto);
                }
            }
        }
    }

    Ok(RemoteHistoryPage {
        messages: folded,
        has_more,
        error_code,
    })
}

fn cloud_msg_hosts(session: &Session) -> Vec<String> {
    let mut hosts = session.domains.candidates("group_cloud_message");
    if !session.domains.cloud_msg.is_empty() {
        push_unique_host(&mut hosts, &session.domains.cloud_msg);
    }
    if hosts.is_empty() {
        push_unique_host(&mut hosts, crate::endpoints::CLOUD_MSG_FALLBACK);
    }
    hosts
}

fn build_cloud_history_url(
    host: &str,
    endpoint: &str,
    common_params: &str,
    params: &str,
) -> String {
    // Zalo PC 26.11.12 `getCM` passes `idReq` to `_get` (`iNuq`), which appends
    // `param_nretry(idReq)` (`&nretry=0` on attempt 0). Omitting `&nretry=0` causes
    // `tt-group-cm.api.zaloapp.com` to reject requests at the gateway with `error_code: 604`.
    format!(
        "{}/api/cm/{endpoint}?{common_params}&params={params}&nretry=0",
        host.trim_end_matches('/'),
    )
}

async fn fetch_cloud_history_page_from_hosts(
    session: &Session,
    endpoint: &str,
    params: &str,
    thread_id: &str,
    kind: ThreadKind,
    exclude_msg_id: Option<&str>,
) -> Result<RemoteHistoryPage> {
    let my_uid = session.profile.uid.as_str();
    let send2me = session.profile.send2me_id.as_str();
    let hosts = cloud_msg_hosts(session);
    let common_params = session.common_params();
    let mut last_err: Option<anyhow::Error> = None;

    for host in &hosts {
        let url = build_cloud_history_url(host, endpoint, &common_params, params);
        match session.get_json(&url).await {
            Ok(raw) => {
                let decrypted = match session
                    .maybe_decrypt_strict(raw, Some(session.session_key_bytes()))
                {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!(
                            "[litechat][history] {endpoint} ({host}, kind={kind:?}) decrypt error: {e}"
                        );
                        last_err = Some(e);
                        continue;
                    }
                };
                let resp = unwrap_data_str(decrypted);
                match parse_remote_history_page(
                    &resp,
                    thread_id,
                    my_uid,
                    send2me,
                    kind == ThreadKind::Group,
                    exclude_msg_id,
                ) {
                    Ok(page) => return Ok(page),
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => {
                        eprintln!(
                            "[litechat][history] {endpoint} ({host}, kind={kind:?}) error: {e}"
                        );
                        last_err = Some(e);
                    }
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                eprintln!("[litechat][history] {endpoint} ({host}, kind={kind:?}) error: {e}");
                last_err = Some(e);
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        anyhow::anyhow!("Không thể tải lịch sử tin nhắn từ máy chủ ({endpoint})")
    }))
}

pub async fn fetch_thread_history_page(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    count: u32,
) -> Result<RemoteHistoryPage> {
    if !session.is_authenticated() {
        return Ok(RemoteHistoryPage {
            messages: Vec::new(),
            has_more: false,
            error_code: 0,
        });
    }
    let clean = clean_group_id(thread_id);
    let send2me = session.profile.send2me_id.as_str();

    let mut m = Map::new();
    m.insert("groupId".into(), json!(clean));
    m.insert("globalMsgId".into(), json!("9223372036854775808"));
    m.insert("count".into(), json!(count));
    m.insert("msgIds".into(), json!([]));
    m.insert("imei".into(), json!(session.imei));
    if kind == ThreadKind::Cloud || clean == send2me {
        m.insert("isOA".into(), json!(1));
    }
    m.insert("src".into(), json!(1));
    let params = session.encoded_params(&Value::Object(m))?;
    fetch_cloud_history_page_from_hosts(session, "getrecentv2", &params, thread_id, kind, None)
        .await
}

pub async fn fetch_thread_history(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    count: u32,
) -> Result<Vec<MessageDto>> {
    Ok(fetch_thread_history_page(session, thread_id, kind, count)
        .await?
        .messages)
}

/// Fetch older messages strictly before `before_msg_id` via `/api/cm/getoldv2`.
pub async fn fetch_older_thread_history_page(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    before_msg_id: &str,
    count: u32,
) -> Result<RemoteHistoryPage> {
    if !session.is_authenticated()
        || before_msg_id.is_empty()
        || before_msg_id.starts_with("local-")
        || before_msg_id.starts_with("out_")
    {
        return Ok(RemoteHistoryPage {
            messages: Vec::new(),
            has_more: false,
            error_code: 0,
        });
    }
    let clean = clean_group_id(thread_id);
    let send2me = session.profile.send2me_id.as_str();

    let mut m = Map::new();
    m.insert("groupId".into(), json!(clean));
    m.insert("globalMsgId".into(), json!(before_msg_id));
    m.insert("count".into(), json!(count));
    m.insert("msgIds".into(), json!([]));
    m.insert("imei".into(), json!(session.imei));
    if kind == ThreadKind::Cloud || clean == send2me {
        m.insert("isOA".into(), json!(1));
    }
    m.insert("src".into(), json!(3));

    let params = session.encoded_params(&Value::Object(m))?;
    fetch_cloud_history_page_from_hosts(
        session,
        "getoldv2",
        &params,
        thread_id,
        kind,
        Some(before_msg_id),
    )
    .await
}

pub async fn fetch_older_thread_history(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    before_msg_id: &str,
    count: u32,
) -> Result<Vec<MessageDto>> {
    Ok(
        fetch_older_thread_history_page(session, thread_id, kind, before_msg_id, count)
            .await?
            .messages,
    )
}

pub(super) fn clean_uid(raw: &str) -> String {
    raw.trim()
        .split('_')
        .next()
        .unwrap_or(raw.trim())
        .trim()
        .to_string()
}

fn extract_group_roles_and_member_ids(
    info: &Value,
) -> (String, Vec<String>, Vec<String>, Option<u32>) {
    let creator_id = pick_str(info, &["creatorId"])
        .map(|s| clean_uid(&s))
        .unwrap_or_default();
    let mut admin_ids: Vec<String> = Vec::new();
    if let Some(admins) = info.get("adminIds").and_then(Value::as_array) {
        for a in admins {
            if let Some(raw) = a
                .as_str()
                .map(str::to_string)
                .or_else(|| a.as_u64().map(|n| n.to_string()))
            {
                let aid = clean_uid(&raw);
                if !aid.is_empty() && !admin_ids.iter().any(|x| x == &aid) {
                    admin_ids.push(aid);
                }
            }
        }
    }

    let mut ordered_ids: Vec<String> = Vec::new();
    if !creator_id.is_empty() {
        ordered_ids.push(creator_id.clone());
    }
    for aid in &admin_ids {
        if !ordered_ids.iter().any(|x| x == aid) {
            ordered_ids.push(aid.clone());
        }
    }
    if let Some(arr) = info.get("memVerList").and_then(Value::as_array) {
        for item in arr {
            let raw = item
                .as_str()
                .map(str::to_string)
                .or_else(|| item.as_u64().map(|n| n.to_string()));
            if let Some(s) = raw {
                let uid = clean_uid(&s);
                if !uid.is_empty() && !ordered_ids.iter().any(|x| x == &uid) {
                    ordered_ids.push(uid);
                }
            }
        }
    }

    let total_members = info
        .get("totalMember")
        .and_then(Value::as_u64)
        .map(|n| n as u32)
        .or_else(|| (!ordered_ids.is_empty()).then_some(ordered_ids.len() as u32));

    (creator_id, admin_ids, ordered_ids, total_members)
}

pub fn build_group_details_from_info(
    info: &Value,
    profiles: &Map<String, Value>,
    self_uid: &str,
    self_display_name: &str,
    self_avatar: &str,
    known_profiles: &HashMap<String, (String, String)>,
) -> GroupDetailsResult {
    let (creator_id, admin_ids, ordered_ids, total_members) =
        extract_group_roles_and_member_ids(info);

    let members = ordered_ids
        .into_iter()
        .map(|uid| {
            let p = profiles.get(&uid);
            let mut name = p
                .and_then(|v| pick_str(v, &["displayName", "zaloName", "name", "display_name"]))
                .unwrap_or_default();
            let mut avatar = p
                .and_then(|v| pick_str(v, &["avatar", "avt", "profile_avatar"]))
                .map(|u| normalize_avatar_url(&u))
                .unwrap_or_default();

            if !self_uid.is_empty() && uid == self_uid {
                if name.is_empty() && !self_display_name.is_empty() {
                    name = format!("{self_display_name} (Bạn)");
                }
                if avatar.is_empty() && !self_avatar.is_empty() {
                    avatar = normalize_avatar_url(self_avatar);
                }
            }
            if let Some((local_name, local_ava)) = known_profiles.get(&uid) {
                if name.is_empty() && !local_name.is_empty() && local_name != &uid {
                    name = local_name.clone();
                }
                if avatar.is_empty() && !local_ava.is_empty() {
                    avatar = local_ava.clone();
                }
            }
            if name.is_empty() {
                name = uid.clone();
            }

            let role = if uid == creator_id {
                "Trưởng nhóm".to_string()
            } else if admin_ids.iter().any(|aid| aid == &uid) {
                "Phó nhóm".to_string()
            } else {
                "Thành viên".to_string()
            };
            ThreadMemberDto {
                id: uid,
                name,
                avatar,
                role,
            }
        })
        .collect();

    GroupDetailsResult {
        total_members,
        members,
        creator_id,
        admin_ids,
        settings: crate::chat::groups::parse_group_settings_from_info(info),
    }
}

pub async fn fetch_group_details(
    session: &Session,
    thread_id: &str,
    known_profiles: &HashMap<String, (String, String)>,
) -> Result<GroupDetailsResult> {
    if !session.is_authenticated() {
        return Ok(GroupDetailsResult::default());
    }
    let clean = clean_group_id(thread_id).to_string();
    let (info_map, _) = fetch_group_profiles(session, std::slice::from_ref(&clean)).await?;
    let Some(info) = info_map.get(&clean).or_else(|| info_map.get(thread_id)) else {
        return Ok(GroupDetailsResult::default());
    };

    let (_, _, ordered_ids, _) = extract_group_roles_and_member_ids(info);
    let mut profiles = Map::new();
    for chunk in ordered_ids.chunks(50) {
        match get_mini_profiles(session, chunk).await {
            Ok(mp) => {
                for (k, v) in mp {
                    profiles.insert(k, v);
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(_) => {}
        }
    }

    Ok(build_group_details_from_info(
        info,
        &profiles,
        &session.profile.uid,
        &session.profile.display_name,
        &session.profile.avatar,
        known_profiles,
    ))
}

/// Returns `true` when `sdob` is an unmasked, valid full calendar date (`DD/MM/YYYY` or `YYYY-MM-DD`).
pub fn is_valid_full_calendar_sdob(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('*') || trimmed.contains('•') {
        return false;
    }
    chrono::NaiveDate::parse_from_str(trimmed, "%d/%m/%Y").is_ok()
        || chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_ok()
}

/// Convert a non-zero Zalo Unix `dob` timestamp in seconds (including pre-1970 negative epochs)
/// into `DD/MM/YYYY` using UTC+7 (`Asia/Ho_Chi_Minh`, matching Zalo VN birthday timestamps).
pub fn format_dob_unix_secs_to_sdob(dob_sec: i64) -> Option<String> {
    if dob_sec == 0 || !(-2_208_988_800..=4_102_444_800).contains(&dob_sec) {
        return None;
    }
    let tz = chrono::FixedOffset::east_opt(7 * 3600)?;
    let dt = chrono::DateTime::from_timestamp(dob_sec, 0)?;
    Some(dt.with_timezone(&tz).format("%d/%m/%Y").to_string())
}

/// Convert an ISO `YYYY-MM-DD` date string into Zalo's display `DD/MM/YYYY` `sdob` format.
pub fn format_iso_dob_to_sdob(iso_dob: &str) -> Option<String> {
    chrono::NaiveDate::parse_from_str(iso_dob.trim(), "%Y-%m-%d")
        .ok()
        .map(|d| d.format("%d/%m/%Y").to_string())
}

pub fn build_user_profile_dto(
    clean_uid_str: &str,
    remote_val: Option<&Value>,
    self_uid: &str,
    self_display_name: &str,
    self_avatar: &str,
    known_profiles: &HashMap<String, (String, String)>,
) -> UserProfileDto {
    let is_self = !self_uid.is_empty() && clean_uid_str == self_uid;
    let rv = remote_val;
    let mut display_name = rv
        .and_then(|v| pick_str(v, &["displayName", "alias", "zaloName", "name", "display_name"]))
        .unwrap_or_default();
    let zalo_name = rv
        .and_then(|v| pick_str(v, &["zaloName", "displayName"]))
        .unwrap_or_default();
    let mut avatar = rv
        .and_then(|v| pick_str(v, &["avatar", "avt", "profile_avatar"]))
        .map(|u| normalize_avatar_url(&u))
        .unwrap_or_default();
    let cover = rv
        .and_then(|v| pick_str(v, &["cover", "bgavatar"]))
        .map(|u| normalize_media_url(&u))
        .filter(|u| !u.is_empty() && !u.trim_end_matches('/').ends_with("/default"))
        .unwrap_or_default();
    let status = rv
        .and_then(|v| pick_str(v, &["status", "bio"]))
        .unwrap_or_default();
    let gender = rv
        .and_then(|v| v.get("gender").and_then(Value::as_u64))
        .map(|g| g as u8);
    let mut sdob = rv
        .and_then(|v| pick_str(v, &["sdob", "dobStr"]))
        .unwrap_or_default();
    if !is_valid_full_calendar_sdob(&sdob) {
        if let Some(formatted) = rv
            .and_then(|v| v.get("dob"))
            .and_then(value_as_i64)
            .and_then(format_dob_unix_secs_to_sdob)
        {
            sdob = formatted;
        }
    }
    let phone_number = rv
        .and_then(|v| pick_str(v, &["phoneNumber", "phone"]))
        .unwrap_or_default();
    let is_friend = rv
        .and_then(|v| v.get("isFr").or_else(|| v.get("isFriend")))
        .and_then(value_as_bool);
    let is_blocked = rv
        .and_then(|v| v.get("isBlocked").or_else(|| v.get("is_blocked")))
        .and_then(value_as_bool);

    if is_self {
        if display_name.is_empty() && !self_display_name.is_empty() {
            display_name = self_display_name.to_string();
        }
        if avatar.is_empty() && !self_avatar.is_empty() {
            avatar = normalize_avatar_url(self_avatar);
        }
    }
    if let Some((local_name, local_ava)) = known_profiles.get(clean_uid_str) {
        if display_name.is_empty() && !local_name.is_empty() && local_name != clean_uid_str {
            display_name = local_name.clone();
        }
        if avatar.is_empty() && !local_ava.is_empty() {
            avatar = local_ava.clone();
        }
    }
    if display_name.is_empty() {
        display_name = clean_uid_str.to_string();
    }

    UserProfileDto {
        uid: clean_uid_str.to_string(),
        display_name,
        zalo_name,
        avatar,
        cover,
        status,
        gender,
        sdob,
        phone_number,
        is_friend,
        is_blocked,
        is_self,
        mutual_groups: Vec::new(),
        local_message_count: 0,
        local_media_count: 0,
        last_interaction_ts: 0,
    }
}

pub async fn fetch_user_profile(
    session: &Session,
    user_id: &str,
    known_profiles: &HashMap<String, (String, String)>,
) -> Result<UserProfileDto> {
    let clean = clean_uid(user_id);

    let mut remote_val: Option<Value> = None;
    if session.is_authenticated() && !clean.is_empty() {
        let mut profile_hosts = session.domains.candidates("profile");
        for extra in ["https://profile-wpa.zaloapp.com", "https://tt-profile-wpa.chat.zalo.me"] {
            if !profile_hosts.iter().any(|h| h == extra) {
                profile_hosts.push(extra.to_string());
            }
        }
        let body = obj(&[
            ("friend_pversion_map", json!([format!("{clean}_0")])),
            ("avatar_size", json!(240)),
            ("language", json!("vi")),
        ]);
        if let Ok(params) = session.encoded_params(&body) {
            for host in &profile_hosts {
                let url = format!(
                    "{}/api/social/friend/getprofiles/v2?{}",
                    host.trim_end_matches('/'),
                    session.common_params()
                );
                match session.post_form(&url, format!("params={params}")).await {
                    Ok(raw) => {
                        let resp = unwrap_data_str(
                            session.maybe_decrypt(raw, session.session_key_bytes()),
                        );
                        ensure_not_expired(&resp)?;
                        let map = parse_profiles_response(&resp);
                        if let Some(found) = map.get(&clean) {
                            remote_val = Some(found.clone());
                            break;
                        }
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(_) => {}
                }
            }
        }
        if remote_val.is_none() {
            match get_mini_profiles(session, std::slice::from_ref(&clean)).await {
                Ok(mp) => {
                    if let Some(found) = mp.get(&clean) {
                        remote_val = Some(found.clone());
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => {}
            }
        }
    }

    Ok(build_user_profile_dto(
        &clean,
        remote_val.as_ref(),
        &session.profile.uid,
        &session.profile.display_name,
        &session.profile.avatar,
        known_profiles,
    ))
}

pub fn group_info_has_member(info: &Value, target_uid: &str) -> bool {
    let uid = target_uid.trim().split('_').next().unwrap_or("");
    if uid.is_empty() {
        return false;
    }
    if pick_str(info, &["creatorId"]).as_deref() == Some(uid) {
        return true;
    }
    for key in ["adminIds", "memVerList", "memberIds"] {
        if let Some(arr) = info.get(key).and_then(Value::as_array) {
            for item in arr {
                let raw = item
                    .as_str()
                    .map(str::to_string)
                    .or_else(|| item.as_u64().map(|n| n.to_string()))
                    .unwrap_or_default();
                if raw.trim().split('_').next() == Some(uid) {
                    return true;
                }
            }
        }
    }
    false
}

pub async fn fetch_mutual_groups(
    session: &Session,
    target_uid: &str,
    group_threads: &[ThreadDto],
) -> Vec<MutualGroupDto> {
    if !session.is_authenticated() || target_uid.trim().is_empty() || group_threads.is_empty() {
        return Vec::new();
    }
    let clean_ids: Vec<String> = group_threads
        .iter()
        .map(|t| clean_group_id(&t.id).to_string())
        .collect();
    let mut info_map = Map::new();
    for chunk in clean_ids.chunks(50) {
        match fetch_group_profiles(session, chunk).await {
            Ok((partial, _)) => {
                for (k, v) in partial {
                    info_map.insert(k, v);
                }
            }
            Err(e) if is_expired_err(&e) => break,
            Err(_) => {}
        }
    }
    let mut out = Vec::new();
    for t in group_threads {
        let clean = clean_group_id(&t.id);
        let Some(info) = info_map.get(clean).or_else(|| info_map.get(&t.id)) else {
            continue;
        };
        if group_info_has_member(info, target_uid) {
            let total_members = info
                .get("totalMember")
                .and_then(Value::as_u64)
                .map(|n| n as u32);
            out.push(MutualGroupDto {
                id: t.id.clone(),
                title: t.title.clone(),
                avatar: t.avatar.clone(),
                total_members,
            });
        }
    }
    out
}

pub async fn find_user_by_phone(session: &Session, raw_phone: &str) -> Result<UserProfileDto> {
    find_user_by_phone_with_country(session, raw_phone, "84").await
}

pub async fn find_user_by_phone_with_country(
    session: &Session,
    raw_phone: &str,
    default_country: &str,
) -> Result<UserProfileDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let phone = normalize_phone_number(raw_phone, default_country)?;
    let body = obj(&[
        ("phone", json!(phone)),
        ("avatar_size", json!(240)),
        ("language", json!("vi")),
        ("imei", json!(session.imei)),
        ("reqSrc", json!(40)),
    ]);
    let params = session.encoded_params(&body)?;
    let mut hosts = session.domains.candidates("friend");
    for extra in [
        "https://friend-wpa.chat.zalo.me",
        "https://tt-friend-wpa.chat.zalo.me",
    ] {
        if !hosts.iter().any(|h| h == extra) {
            hosts.push(extra.to_string());
        }
    }
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/friend/profile/get?{}&params={params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                return parse_phone_profile_response(&resp, &phone, &session.profile.uid);
            }
            Err(e) => {
                if is_expired_err(&e) {
                    return Err(e);
                }
                last_err = Some(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không tìm thấy người dùng với số điện thoại này")))
}

fn build_board_list_body_with_type(clean_gid: &str, board_type: i32, imei: &str) -> Value {
    obj(&[
        ("group_id", json!(clean_gid)),
        ("board_type", json!(board_type)),
        ("page", json!(1)),
        ("count", json!(20)),
        ("last_id", json!(0)),
        ("last_type", json!(0)),
        ("imei", json!(imei)),
    ])
}

fn build_board_list_body(clean_gid: &str, imei: &str) -> Value {
    build_board_list_body_with_type(clean_gid, 0, imei)
}

fn merge_unique_pinned_messages(
    dest: &mut Vec<MessageDto>,
    seen: &mut std::collections::HashSet<String>,
    incoming: Vec<MessageDto>,
) {
    for pm in incoming {
        if seen.insert(pm.msg_id.clone()) {
            dest.push(pm);
        }
    }
}

/// Fetch pinned messages from Zalo along with whether the server returned an authoritative
/// (`error_code == 0`) response that callers can use to unpin stale local pins.
pub async fn fetch_pinned_messages_sync(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    friend_names: &HashMap<String, String>,
) -> Result<(Vec<MessageDto>, bool)> {
    if !session.is_authenticated() {
        return Ok((Vec::new(), false));
    }
    let my_uid = session.profile.uid.as_str();
    let send2me = session.profile.send2me_id.as_str();
    let clean = clean_group_id(thread_id);

    if kind == ThreadKind::Group {
        let hosts = group_board_service_hosts(session);
        let mut merged: Vec<MessageDto> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut authoritative = false;
        let mut first_page_raw_count = 0usize;

        let body_all = build_board_list_body(clean, &session.imei);
        if let Ok(params) = session.encoded_params(&body_all) {
            for host in &hosts {
                let url = format!(
                    "{}/api/board/list?{}&params={params}",
                    host.trim_end_matches('/'),
                    session.common_params()
                );
                match session.get_json(&url).await {
                    Ok(raw) => {
                        let resp = unwrap_data_str(
                            session.maybe_decrypt(raw, session.session_key_bytes()),
                        );
                        ensure_not_expired(&resp)?;
                        let ok_code = resp.get("error_code").and_then(value_as_i64) == Some(0);
                        let raw_count = count_raw_board_list_items(&resp);
                        let parsed = parse_pinned_board_response(
                            &resp,
                            thread_id,
                            my_uid,
                            send2me,
                            true,
                            friend_names,
                        );
                        if !parsed.is_empty() || ok_code {
                            if ok_code {
                                authoritative = true;
                            }
                            first_page_raw_count = raw_count;
                            merge_unique_pinned_messages(&mut merged, &mut seen, parsed);
                            break;
                        }
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(_) => {}
                }
            }
        }

        // If `board_type: 0` returned no pins or hit a full 20-item page (e.g. many notes/reminders
        // pushing older pinned messages off page 1), also query `board_type: 2` (pinned topics).
        if merged.is_empty() || first_page_raw_count >= 20 {
            let body_pins = build_board_list_body_with_type(clean, 2, &session.imei);
            if let Ok(params) = session.encoded_params(&body_pins) {
                for host in &hosts {
                    let url = format!(
                        "{}/api/board/list?{}&params={params}",
                        host.trim_end_matches('/'),
                        session.common_params()
                    );
                    match session.get_json(&url).await {
                        Ok(raw) => {
                            let resp = unwrap_data_str(
                                session.maybe_decrypt(raw, session.session_key_bytes()),
                            );
                            ensure_not_expired(&resp)?;
                            let ok_code = resp.get("error_code").and_then(value_as_i64) == Some(0);
                            let parsed = parse_pinned_board_response(
                                &resp,
                                thread_id,
                                my_uid,
                                send2me,
                                true,
                                friend_names,
                            );
                            if !parsed.is_empty() || ok_code {
                                if ok_code {
                                    authoritative = true;
                                }
                                merge_unique_pinned_messages(&mut merged, &mut seen, parsed);
                                break;
                            }
                        }
                        Err(e) if is_expired_err(&e) => return Err(e),
                        Err(_) => {}
                    }
                }
            }
        }

        if merged.is_empty() {
            match fetch_group_profiles(session, &[clean.to_string()]).await {
                Ok((info_map, _)) => {
                    if let Some(info) = info_map.get(clean).or_else(|| info_map.get(thread_id)) {
                        let wrapped = json!({ "data": info });
                        let parsed = parse_pinned_board_response(
                            &wrapped,
                            thread_id,
                            my_uid,
                            send2me,
                            true,
                            friend_names,
                        );
                        if !parsed.is_empty() {
                            merge_unique_pinned_messages(&mut merged, &mut seen, parsed);
                            authoritative = true;
                        }
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => {}
            }
        }

        merged.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));
        return Ok((merged, authoritative));
    }

    let conv_id = if kind == ThreadKind::Cloud || thread_id == send2me {
        send2me
    } else {
        thread_id
    };
    if conv_id.is_empty() {
        return Ok((Vec::new(), false));
    }
    let hosts = friend_board_service_hosts(session);
    let body = obj(&[
        ("conversationId", json!(conv_id)),
        ("version", json!(0)),
        ("imei", json!(session.imei)),
    ]);
    if let Ok(params) = session.encoded_params(&body) {
        for host in &hosts {
            let url = format!(
                "{}/api/friendboard/list?{}&params={params}",
                host.trim_end_matches('/'),
                session.common_params()
            );
            match session.get_json(&url).await {
                Ok(raw) => {
                    let resp = unwrap_data_str(
                        session.maybe_decrypt(raw, session.session_key_bytes()),
                    );
                    ensure_not_expired(&resp)?;
                    let ok_code = resp.get("error_code").and_then(value_as_i64) == Some(0);
                    let parsed = parse_pinned_board_response(
                        &resp,
                        thread_id,
                        my_uid,
                        send2me,
                        false,
                        friend_names,
                    );
                    if !parsed.is_empty() || ok_code {
                        return Ok((parsed, ok_code));
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => {}
            }
        }
    }
    Ok((Vec::new(), false))
}

pub async fn fetch_pinned_messages(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    friend_names: &HashMap<String, String>,
) -> Result<Vec<MessageDto>> {
    fetch_pinned_messages_sync(session, thread_id, kind, friend_names)
        .await
        .map(|(pins, _)| pins)
}

pub fn parse_remote_labels_response(resp: &Value) -> Vec<ChatFolderDto> {
    let Some(data_node) = unwrap_history_data_node(resp) else {
        return Vec::new();
    };
    let mut raw_labels: Vec<Value> = Vec::new();
    if let Some(arr) = data_node.as_array() {
        raw_labels.extend(arr.iter().cloned());
    } else {
        if let Some(ld) = data_node.get("labelData") {
            match ld {
                Value::String(s) => {
                    if let Ok(parsed) = serde_json::from_str::<Value>(s.trim()) {
                        if let Some(arr) = parsed.as_array() {
                            raw_labels.extend(arr.iter().cloned());
                        }
                    }
                }
                Value::Array(arr) => raw_labels.extend(arr.iter().cloned()),
                _ => {}
            }
        }
        if raw_labels.is_empty() {
            for key in ["labels", "items", "list"] {
                if let Some(arr) = data_node.get(key).and_then(Value::as_array) {
                    raw_labels.extend(arr.iter().cloned());
                    break;
                }
            }
        }
    }

    let mut out = Vec::new();
    let mut seen_ids = HashSet::new();
    for (idx, item) in raw_labels.into_iter().enumerate() {
        let Some(raw_id) = pick_str(&item, &["id", "labelId"]).or_else(|| {
            item.get("id")
                .or_else(|| item.get("labelId"))
                .and_then(value_as_i64)
                .map(|n| n.to_string())
        }) else {
            continue;
        };
        let Some(name) = pick_str(&item, &["text", "name", "labelName", "title"]) else {
            continue;
        };
        if !seen_ids.insert(raw_id.clone()) {
            continue;
        }
        let color = pick_str(&item, &["color"]).unwrap_or_default();
        let mut thread_ids = Vec::new();
        let mut seen_tids = HashSet::new();
        for key in ["conversations", "conversationIds", "threadIds", "convs"] {
            if let Some(node) = item.get(key) {
                let parsed_arr: Option<Vec<Value>> = match node {
                    Value::Array(arr) => Some(arr.clone()),
                    Value::String(s) if s.trim().starts_with('[') => {
                        serde_json::from_str::<Vec<Value>>(s.trim()).ok()
                    }
                    _ => None,
                };
                if let Some(arr) = parsed_arr {
                    for entry in arr {
                        let tid_raw = entry
                            .as_str()
                            .map(str::to_string)
                            .or_else(|| value_as_i64(&entry).map(|n| n.to_string()));
                        if let Some(raw_tid) = tid_raw {
                            let clean = clean_group_id(raw_tid.trim()).to_string();
                            if !clean.is_empty() && seen_tids.insert(clean.clone()) {
                                thread_ids.push(clean);
                            }
                        }
                    }
                    break;
                }
            }
        }
        out.push(ChatFolderDto {
            id: format!("label-{raw_id}"),
            name,
            icon: "tag".to_string(),
            color,
            thread_ids,
            excluded_thread_ids: Vec::new(),
            include_kinds: Vec::new(),
            only_unread: false,
            exclude_muted: false,
            position: 100 + idx as i64,
            remote_label_id: Some(raw_id),
        });
    }
    out
}

#[derive(Debug, Clone, Default)]
pub struct RemoteLabelsSync {
    pub folders: Vec<ChatFolderDto>,
    pub version: i64,
}

pub fn parse_remote_labels_with_version(resp: &Value) -> RemoteLabelsSync {
    let folders = parse_remote_labels_response(resp);
    let version = unwrap_history_data_node(resp)
        .and_then(|d| {
            d.get("version")
                .or_else(|| d.get("lastUpdateTime"))
                .and_then(value_as_i64)
        })
        .unwrap_or(0);
    RemoteLabelsSync { folders, version }
}

pub async fn fetch_remote_labels_with_version(session: &Session) -> Result<RemoteLabelsSync> {
    if !session.is_authenticated() {
        return Ok(RemoteLabelsSync::default());
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let params = session.encoded_params(&body)?;
    let path_and_query = build_remote_labels_path_and_query(&session.common_params(), &params);
    let raw = session.get_endpoint("label", &path_and_query).await?;
    let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_not_expired(&resp)?;
    Ok(parse_remote_labels_with_version(&resp))
}

pub async fn fetch_remote_labels(session: &Session) -> Result<Vec<ChatFolderDto>> {
    Ok(fetch_remote_labels_with_version(session).await?.folders)
}

#[derive(Debug, Clone)]
pub enum LabelManageAction {
    Add {
        text: String,
        color: String,
        emoji: Option<String>,
        add_conversations: Vec<String>,
    },
    Update {
        id: String,
        text: String,
        color: String,
        offset: i64,
        add_conversations: Vec<String>,
        remove_conversations: Vec<String>,
    },
    Delete {
        label_ids: Vec<String>,
    },
    Reorder {
        ordered: Vec<(String, i64)>,
    },
}

/// Format a conversation ID for Zalo `convlabel` payloads, preserving any existing `"g"` prefix
/// and adding `"g"` for group conversations when needed.
pub fn format_label_conversation_id(thread_id: &str, is_group: bool) -> String {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with('g') || trimmed.starts_with('G') {
        return format!("g{}", trimmed[1..].trim());
    }
    if is_group {
        format!("g{trimmed}")
    } else {
        trimmed.to_string()
    }
}

pub fn build_update_labels_body(
    folders: &[ChatFolderDto],
    version: i64,
    imei: &str,
) -> Value {
    let items: Vec<Value> = folders
        .iter()
        .enumerate()
        .filter_map(|(idx, f)| {
            let rid = f.remote_label_id.as_deref()?;
            let id_val = rid
                .parse::<i64>()
                .map(|n| json!(n))
                .unwrap_or_else(|_| json!(rid));
            let color = if f.color.trim().is_empty() {
                "#0068FF"
            } else {
                f.color.trim()
            };
            // Preserve `"g"` prefix on group conversation IDs verbatim.
            let convs: Vec<String> = f
                .thread_ids
                .iter()
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .collect();
            Some(json!({
                "id": id_val,
                "text": f.name,
                "color": color,
                "offset": idx as i64,
                "conversations": convs,
            }))
        })
        .collect();
    let label_data = serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string());
    obj(&[
        ("labelData", json!(label_data)),
        ("version", json!(version.max(0))),
        ("imei", json!(imei)),
    ])
}

/// Sync the full conversation-label table to Zalo via `POST /api/convlabel/update`.
/// Returns the updated server label version when reported, or `Err` on non-zero `error_code` (e.g. `230`).
pub async fn update_conversation_labels(
    session: &Session,
    folders: &[ChatFolderDto],
    version: i64,
) -> Result<i64> {
    if !session.is_authenticated() {
        return Ok(version);
    }
    let body = build_update_labels_body(folders, version, &session.imei);
    let params = session.encoded_params(&body)?;
    let hosts = session.domains.candidates("label");
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/api/convlabel/update?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_error_code_zero(&resp, "Không thể đồng bộ nhãn hội thoại")?;
                let new_ver = unwrap_history_data_node(&resp)
                    .and_then(|d| {
                        d.get("version")
                            .or_else(|| d.get("lastUpdateTime"))
                            .and_then(value_as_i64)
                    })
                    .unwrap_or(version + 1);
                return Ok(new_ver);
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không thể đồng bộ nhãn hội thoại")))
}

pub fn build_manage_label_request(action: &LabelManageAction, imei: &str) -> (&'static str, Value) {
    match action {
        LabelManageAction::Add {
            text,
            color,
            emoji,
            add_conversations,
        } => {
            let mut info = Map::new();
            info.insert("text".to_string(), json!(text));
            info.insert(
                "color".to_string(),
                json!(if color.trim().is_empty() {
                    "#0068FF"
                } else {
                    color.trim()
                }),
            );
            if let Some(em) = emoji.as_deref().filter(|s| !s.trim().is_empty()) {
                info.insert("emoji".to_string(), json!(em));
            }
            // Match Zalo PC `_serializeRequestPayload`: JSON-stringify `labelInfo` before encrypting outer `params`,
            // and preserve `"g"` prefix on group conversation IDs in `add`.
            let label_info_str = Value::Object(info).to_string();
            let add_list: Vec<String> = add_conversations
                .iter()
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .collect();
            (
                "/api/convlabel/manage/add",
                obj(&[
                    ("labelInfo", json!(label_info_str)),
                    ("add", json!(add_list)),
                    ("imei", json!(imei)),
                ]),
            )
        }
        LabelManageAction::Update {
            id,
            text,
            color,
            offset,
            add_conversations,
            remove_conversations,
        } => {
            let id_val = id
                .parse::<i64>()
                .map(|n| json!(n))
                .unwrap_or_else(|_| json!(id));
            let label_info_str = json!({
                "id": id_val,
                "text": text,
                "color": if color.trim().is_empty() { "#0068FF" } else { color.trim() },
                "offset": offset,
            })
            .to_string();
            let add_list: Vec<String> = add_conversations
                .iter()
                .map(|c| c.trim().to_string())
                .filter(|c| !c.is_empty())
                .collect();
            let remove_list: Vec<String> = remove_conversations
                .iter()
                .map(|c| c.trim().to_string())
                .filter(|c| !c.is_empty())
                .collect();
            (
                "/api/convlabel/manage/update",
                obj(&[
                    ("labelInfo", json!(label_info_str)),
                    ("add", json!(add_list)),
                    ("remove", json!(remove_list)),
                    ("imei", json!(imei)),
                ]),
            )
        }
        LabelManageAction::Delete { label_ids } => {
            let ids: Vec<Value> = label_ids
                .iter()
                .map(|id| {
                    id.parse::<i64>()
                        .map(|n| json!(n))
                        .unwrap_or_else(|_| json!(id))
                })
                .collect();
            (
                "/api/convlabel/manage/delete",
                obj(&[("labelIds", json!(ids)), ("imei", json!(imei))]),
            )
        }
        LabelManageAction::Reorder { ordered } => {
            let ls: Vec<Value> = ordered
                .iter()
                .map(|(id, offset)| {
                    let id_val = id
                        .parse::<i64>()
                        .map(|n| json!(n))
                        .unwrap_or_else(|_| json!(id));
                    json!({ "id": id_val, "offset": offset })
                })
                .collect();
            // Match Zalo PC `_serializeRequestPayload`: JSON-stringify `lsLabelInfo`.
            let ls_str = serde_json::to_string(&ls).unwrap_or_else(|_| "[]".to_string());
            (
                "/api/convlabel/manage/reorder",
                obj(&[("lsLabelInfo", json!(ls_str)), ("imei", json!(imei))]),
            )
        }
    }
}

/// Incremental Zalo PC 26.11.12 label mutation (`POST /api/convlabel/manage/{add,update,delete,reorder}`).
/// Returns `Err` when server reports a non-zero `error_code` (e.g. version conflict `230`).
pub async fn manage_conversation_label(
    session: &Session,
    action: &LabelManageAction,
) -> Result<Value> {
    if !session.is_authenticated() {
        return Ok(Value::Null);
    }
    let (endpoint, body) = build_manage_label_request(action, &session.imei);
    let params = session.encoded_params(&body)?;
    let hosts = session.domains.candidates("label");
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}{endpoint}?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_error_code_zero(&resp, "Không thể cập nhật nhãn hội thoại")?;
                return Ok(resp);
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không thể cập nhật nhãn hội thoại")))
}

fn friend_board_service_hosts(session: &Session) -> Vec<String> {
    let mut hosts = Vec::new();
    for h in session.domains.candidates("friend_board") {
        push_unique_host(&mut hosts, &h);
    }
    for h in session.domains.candidates("friendboard") {
        push_unique_host(&mut hosts, &h);
    }
    push_unique_host(&mut hosts, crate::endpoints::FRIEND_BOARD);
    hosts
}

fn build_pin_message_topic_params(msg: &MessageDto) -> String {
    let cli_id = msg
        .cli_msg_id
        .as_deref()
        .filter(|s| !s.is_empty() && *s != "0")
        .unwrap_or(&msg.msg_id);
    let mut params = Map::new();
    params.insert("client_msg_id".to_string(), json!(cli_id));
    params.insert("global_msg_id".to_string(), json!(msg.msg_id));
    params.insert("senderUid".to_string(), json!(msg.sender_id));
    params.insert("senderName".to_string(), json!(msg.sender_name));
    params.insert("title".to_string(), json!(msg.text));
    params.insert(
        "msg_type".to_string(),
        json!(super::messaging::quote_cli_msg_type(&msg.msg_type)),
    );
    if let Some(ref thumb) = msg.thumb_url {
        params.insert("thumb".to_string(), json!(thumb));
    }
    if let Some(ref url) = msg.attachment_url {
        params.insert("oriUrl".to_string(), json!(url));
    }
    if let Some(ref name) = msg.attachment_name {
        params.insert("fileName".to_string(), json!(name));
    }
    Value::Object(params).to_string()
}

fn find_matching_board_topic(resp: &Value, msg_id: &str, cli_msg_id: Option<&str>) -> (i64, Option<(String, i64)>) {
    let Some(data) = unwrap_history_data_node(resp) else {
        return (0, None);
    };
    let version = data
        .get("boardVersion")
        .or_else(|| data.get("version"))
        .and_then(value_as_i64)
        .unwrap_or(0);
    let mut items: Vec<&Value> = Vec::new();
    if let Some(arr) = data.get("items").and_then(Value::as_array) {
        items.extend(arr.iter());
    }
    if let Some(arr) = data.get("data").and_then(Value::as_array) {
        items.extend(arr.iter());
    }
    if let Some(arr) = data.as_array() {
        items.extend(arr.iter());
    }
    for entry in items {
        let inner_owned = entry
            .get("data")
            .or_else(|| entry.get("groupTopic"))
            .or_else(|| entry.get("topic"))
            .and_then(unwrap_json_field);
        let node = inner_owned
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(entry);
        let params_obj = node
            .get("params")
            .and_then(unwrap_json_field)
            .filter(|v| v.is_object())
            .unwrap_or(Value::Null);
        let topic_id = pick_str(node, &["id", "topicId"])
            .or_else(|| pick_str(entry, &["id", "topicId"]));
        let topic_type = node
            .get("type")
            .or_else(|| entry.get("boardType"))
            .and_then(value_as_i64)
            .unwrap_or(2);
        let cand_global = pick_non_zero_str(&params_obj, &["global_msg_id", "globalMsgId", "msgId"])
            .or_else(|| pick_non_zero_str(node, &["global_msg_id", "globalMsgId", "msgId"]));
        let cand_cli = pick_non_zero_str(&params_obj, &["client_msg_id", "clientMsgId", "cliMsgId"])
            .or_else(|| pick_non_zero_str(node, &["client_msg_id", "clientMsgId", "cliMsgId"]));
        let matches_global = cand_global.as_deref() == Some(msg_id);
        let matches_cli = cand_cli.as_deref() == Some(msg_id)
            || cli_msg_id.is_some_and(|c| cand_cli.as_deref() == Some(c) || cand_global.as_deref() == Some(c));
        let matches_topic = topic_id.as_deref() == Some(msg_id);
        if matches_global || matches_cli || matches_topic {
            if let Some(tid) = topic_id {
                return (version, Some((tid, topic_type)));
            }
        }
    }
    (version, None)
}

/// Pin a message in a group via `POST /api/board/topic/createv2` (`pinAct: 1`, `type: 2`).
pub async fn pin_group_message(
    session: &Session,
    group_id: &str,
    msg: &MessageDto,
) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let clean = clean_group_id(group_id);
    let hosts = group_board_service_hosts(session);
    let body = obj(&[
        ("grid", json!(clean)),
        ("type", json!(2)),
        ("color", json!(-16777216)),
        ("emoji", json!("")),
        ("startTime", json!(-1)),
        ("duration", json!(-1)),
        ("params", json!(build_pin_message_topic_params(msg))),
        ("repeat", json!(0)),
        ("src", json!(-1)),
        ("imei", json!(session.imei)),
        ("pinAct", json!(1)),
    ]);
    let resp = post_form_across_hosts(session, &hosts, "api/board/topic/createv2", &body).await?;
    ensure_not_expired(&resp)?;
    Ok(())
}

/// Unpin a message in a group via `/api/board/unpinv2` (falling back to `/api/board/multi_unpin`).
pub async fn unpin_group_message(
    session: &Session,
    group_id: &str,
    msg_id: &str,
    cli_msg_id: Option<&str>,
) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let clean = clean_group_id(group_id);
    let hosts = group_board_service_hosts(session);
    let mut board_version = 0_i64;
    let mut matched_topic: Option<(String, i64)> = None;
    for board_type in [0_i32, 2_i32] {
        let list_body = build_board_list_body_with_type(clean, board_type, &session.imei);
        if let Ok(params) = session.encoded_params(&list_body) {
            for host in &hosts {
                let url = format!(
                    "{}/api/board/list?{}&params={params}",
                    host.trim_end_matches('/'),
                    session.common_params()
                );
                match session.get_json(&url).await {
                    Ok(raw) => {
                        let resp = unwrap_data_str(
                            session.maybe_decrypt(raw, session.session_key_bytes()),
                        );
                        ensure_not_expired(&resp)?;
                        let (ver, found) = find_matching_board_topic(&resp, msg_id, cli_msg_id);
                        if ver > 0 {
                            board_version = ver;
                        }
                        if found.is_some() {
                            matched_topic = found;
                            break;
                        }
                        if resp.get("error_code").and_then(value_as_i64) == Some(0) {
                            break;
                        }
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(_) => {}
                }
            }
        }
        if matched_topic.is_some() {
            break;
        }
    }
    let has_matched_topic = matched_topic.is_some();
    let (topic_id, topic_type) = matched_topic.unwrap_or_else(|| (msg_id.to_string(), 2));
    let topic_obj = json!({ "topicId": topic_id, "topicType": topic_type });
    let unpin_body = obj(&[
        ("grid", json!(clean)),
        ("topic", topic_obj.clone()),
        ("boardVersion", json!(board_version)),
        ("imei", json!(session.imei)),
    ]);
    let mut unpinned_ok = false;
    let mut last_err: Option<anyhow::Error> = None;
    if let Ok(params) = session.encoded_params(&unpin_body) {
        for host in &hosts {
            let url = format!(
                "{}/api/board/unpinv2?{}&params={params}",
                host.trim_end_matches('/'),
                session.common_params()
            );
            match session.get_json(&url).await {
                Ok(raw) => {
                    let resp =
                        unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                    match ensure_error_code_zero(&resp, "Bỏ ghim tin nhắn nhóm thất bại") {
                        Ok(()) => {
                            unpinned_ok = true;
                            break;
                        }
                        Err(e) if is_expired_err(&e) => return Err(e),
                        Err(e) => last_err = Some(e),
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(e) => last_err = Some(e),
            }
        }
    }
    if !unpinned_ok {
        let multi_body = obj(&[
            ("grid", json!(clean)),
            ("topics", json!([topic_obj])),
            ("boardVersion", json!(board_version)),
            ("imei", json!(session.imei)),
        ]);
        if let Ok(params) = session.encoded_params(&multi_body) {
            for host in &hosts {
                let url = format!(
                    "{}/api/board/multi_unpin?{}&params={params}",
                    host.trim_end_matches('/'),
                    session.common_params()
                );
                match session.get_json(&url).await {
                    Ok(raw) => {
                        let resp = unwrap_data_str(
                            session.maybe_decrypt(raw, session.session_key_bytes()),
                        );
                        match ensure_error_code_zero(&resp, "Bỏ ghim tin nhắn nhóm thất bại") {
                            Ok(()) => {
                                unpinned_ok = true;
                                break;
                            }
                            Err(e) if is_expired_err(&e) => return Err(e),
                            Err(e) => last_err = Some(e),
                        }
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => last_err = Some(e),
                }
            }
        }
    }
    // Live Zalo verification confirmed that `/api/board/unpinv2` only clears top pin-bar
    // highlights while leaving `boardType == 2` pinned-message topics in `/api/board/list`.
    // For dedicated pinned-message topics (`topic_type == 2`, never notes/reminders/polls),
    // also remove the topic via `/api/board/topic/remove` so it disappears from pinned lists.
    if has_matched_topic && topic_type == 2 {
        let remove_body =
            crate::chat::board::build_remove_group_topic_body(clean, &topic_id, &session.imei);
        match post_form_across_hosts(session, &hosts, "api/board/topic/remove", &remove_body).await
        {
            Ok(_) => return Ok(()),
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                if unpinned_ok {
                    return Ok(());
                }
                last_err = Some(e);
            }
        }
    }
    if unpinned_ok {
        return Ok(());
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Bỏ ghim tin nhắn nhóm thất bại")))
}

async fn fetch_friendboard_version_and_topic(
    session: &Session,
    hosts: &[String],
    conv_id: &str,
    msg_id: Option<&str>,
    cli_msg_id: Option<&str>,
) -> Result<(i64, Option<(String, i64)>)> {
    let list_body = obj(&[
        ("conversationId", json!(conv_id)),
        ("version", json!(0)),
        ("imei", json!(session.imei)),
    ]);
    let mut version = 0_i64;
    let mut matched_topic: Option<(String, i64)> = None;
    if let Ok(params) = session.encoded_params(&list_body) {
        for host in hosts {
            let url = format!(
                "{}/api/friendboard/list?{}&params={params}",
                host.trim_end_matches('/'),
                session.common_params()
            );
            match session.get_json(&url).await {
                Ok(raw) => {
                    let resp =
                        unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                    ensure_not_expired(&resp)?;
                    let (ver, found) =
                        find_matching_board_topic(&resp, msg_id.unwrap_or(""), cli_msg_id);
                    if ver > 0 {
                        version = ver;
                    }
                    if msg_id.is_some() && found.is_some() {
                        matched_topic = found;
                        break;
                    }
                    if resp.get("error_code").and_then(value_as_i64) == Some(0) {
                        break;
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => {}
            }
        }
    }
    Ok((version, matched_topic))
}

/// Pin a message in a 1-1 or Cloud chat via `GET /api/friendboard/create`.
pub async fn pin_friend_message(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let conv_id = if kind == ThreadKind::Cloud || thread_id == session.profile.send2me_id {
        session.profile.send2me_id.as_str()
    } else {
        thread_id
    };
    if conv_id.is_empty() {
        return Ok(());
    }
    let hosts = friend_board_service_hosts(session);
    let (board_version, _) =
        fetch_friendboard_version_and_topic(session, &hosts, conv_id, None, None).await?;
    let body = obj(&[
        ("conversationId", json!(conv_id)),
        (
            "topic",
            json!({
                "color": -16777216,
                "duration": -1,
                "emoji": "",
                "params": build_pin_message_topic_params(msg),
                "repeat": 0,
                "startTime": -1,
                "type": 2,
                "pinAct": 1,
                "src": -1,
            }),
        ),
        ("version", json!(board_version)),
        ("lang", json!("vi")),
    ]);
    let params = session.encoded_params(&body)?;
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/friendboard/create?{}&params={params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                match ensure_error_code_zero(&resp, "Ghim tin nhắn thất bại") {
                    Ok(()) => return Ok(()),
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => last_err = Some(e),
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Ghim tin nhắn thất bại")))
}

/// Unpin a message in a 1-1 or Cloud chat via `GET /api/friendboard/multi_unpin`.
pub async fn unpin_friend_message(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg_id: &str,
    cli_msg_id: Option<&str>,
) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let conv_id = if kind == ThreadKind::Cloud || thread_id == session.profile.send2me_id {
        session.profile.send2me_id.as_str()
    } else {
        thread_id
    };
    if conv_id.is_empty() {
        return Ok(());
    }
    let hosts = friend_board_service_hosts(session);
    let (version, matched_topic) = fetch_friendboard_version_and_topic(
        session,
        &hosts,
        conv_id,
        Some(msg_id),
        cli_msg_id,
    )
    .await?;
    let (topic_id, topic_type) = matched_topic.unwrap_or_else(|| (msg_id.to_string(), 2));
    let unpin_body = obj(&[
        ("conversationId", json!(conv_id)),
        (
            "topics",
            json!([{ "topicId": topic_id, "topicType": topic_type }]),
        ),
        ("version", json!(version)),
        ("lang", json!("vi")),
    ]);
    let params = session.encoded_params(&unpin_body)?;
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/api/friendboard/multi_unpin?{}&params={params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                match ensure_error_code_zero(&resp, "Bỏ ghim tin nhắn thất bại") {
                    Ok(()) => return Ok(()),
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => last_err = Some(e),
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Bỏ ghim tin nhắn thất bại")))
}

/// Unified pin/unpin message sync across Group, Direct, and Cloud conversations.
pub async fn sync_pin_message(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
    pin: bool,
) -> Result<()> {
    match (kind, pin) {
        (ThreadKind::Group, true) => pin_group_message(session, thread_id, msg).await,
        (ThreadKind::Group, false) => {
            unpin_group_message(session, thread_id, &msg.msg_id, msg.cli_msg_id.as_deref()).await
        }
        (_, true) => pin_friend_message(session, thread_id, kind, msg).await,
        (_, false) => {
            unpin_friend_message(
                session,
                thread_id,
                kind,
                &msg.msg_id,
                msg.cli_msg_id.as_deref(),
            )
            .await
        }
    }
}

pub fn build_delete_conversation_body(
    thread_id: &str,
    kind: ThreadKind,
    last_msg: Option<&MessageDto>,
    my_uid: &str,
    send2me_id: &str,
    imei: &str,
    action_cli_msg_id: i64,
) -> (&'static str, &'static str, Value) {
    let (owner_id, last_cli, last_global) = if let Some(m) = last_msg {
        let owner = if m.is_outgoing {
            my_uid.to_string()
        } else if !m.sender_id.is_empty() {
            m.sender_id.clone()
        } else {
            clean_group_id(thread_id).to_string()
        };
        let cli = m
            .cli_msg_id
            .as_deref()
            .filter(|s| !s.is_empty() && *s != "0")
            .unwrap_or(&m.msg_id)
            .to_string();
        (owner, cli, m.msg_id.clone())
    } else {
        (my_uid.to_string(), action_cli_msg_id.to_string(), "0".to_string())
    };
    let conver = json!({
        "ownerId": owner_id,
        "cliMsgId": last_cli,
        "globalMsgId": last_global,
    });
    let action_cli_str = action_cli_msg_id.to_string();
    if kind == ThreadKind::Group {
        (
            "group",
            "/api/group/deleteconver",
            obj(&[
                ("grid", json!(clean_group_id(thread_id))),
                ("cliMsgId", json!(action_cli_str)),
                ("conver", conver),
                ("onlyMe", json!(1)),
                ("imei", json!(imei)),
            ]),
        )
    } else {
        let toid = if kind == ThreadKind::Cloud || thread_id == send2me_id {
            send2me_id
        } else {
            thread_id
        };
        (
            "chat",
            "/api/message/deleteconver",
            obj(&[
                ("toid", json!(toid)),
                ("cliMsgId", json!(action_cli_str)),
                ("conver", conver),
                ("onlyMe", json!(1)),
                ("imei", json!(imei)),
            ]),
        )
    }
}

/// Delete a conversation remotely on Zalo server (`POST /api/message/deleteconver` or `/api/group/deleteconver`).
/// Skips remote call cleanly (`Ok(())`) when no valid server-backed last message exists instead of fabricating `globalMsgId: "0"`.
pub async fn delete_conversation_remote(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    last_msg: Option<&MessageDto>,
) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let valid_last_msg = last_msg.filter(|m| {
        let mid = m.msg_id.trim();
        !mid.is_empty()
            && mid != "0"
            && !mid.starts_with("local-")
            && !mid.starts_with("out_")
            && !mid.starts_with("opt-")
    });
    let Some(last_msg_ref) = valid_last_msg else {
        return Ok(());
    };
    let action_cli = chrono::Utc::now().timestamp_millis();
    let (service, endpoint, body) = build_delete_conversation_body(
        thread_id,
        kind,
        Some(last_msg_ref),
        &session.profile.uid,
        &session.profile.send2me_id,
        &session.imei,
        action_cli,
    );
    let params = session.encoded_params(&body)?;
    let hosts = session.domains.candidates(service);
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}{endpoint}?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                match ensure_error_code_zero(&resp, "Không thể xóa hội thoại trên máy chủ") {
                    Ok(()) => return Ok(()),
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => last_err = Some(e),
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không thể xóa hội thoại trên máy chủ")))
}

pub fn parse_media_store_response(
    resp: &Value,
    fallback_thread_id: &str,
    fallback_media_type: &str,
) -> MediaStorePageDto {
    let Some(data) = unwrap_history_data_node(resp) else {
        return MediaStorePageDto::default();
    };
    let raw_items = data
        .get("items")
        .or_else(|| data.get("data"))
        .and_then(Value::as_array)
        .cloned()
        .or_else(|| data.as_array().cloned())
        .unwrap_or_default();

    let mut items = Vec::with_capacity(raw_items.len());
    for entry in raw_items {
        let id = pick_str(&entry, &["id", "global_msg_id", "globalMsgId", "client_msg_id"])
            .unwrap_or_default();
        let global_msg_id =
            pick_str(&entry, &["global_msg_id", "globalMsgId", "msgId"]).unwrap_or_else(|| id.clone());
        let client_msg_id =
            pick_str(&entry, &["client_msg_id", "clientMsgId", "cliMsgId"]).unwrap_or_default();
        let src_url = pick_str(
            &entry,
            &[
                "src_url",
                "srcUrl",
                "fileUrl",
                "file_url",
                "downloadUrl",
                "download_url",
                "oriUrl",
                "hdUrl",
                "url",
                "href",
                "src",
            ],
        )
            .map(|u| normalize_media_url(&u))
            .unwrap_or_default();
        let thumb_url = pick_str(&entry, &["thumb_url", "thumbUrl", "thumb"])
            .map(|u| normalize_media_url(&u))
            .unwrap_or_default();
        if id.is_empty() && src_url.is_empty() && thumb_url.is_empty() {
            continue;
        }
        let media_type = pick_str(&entry, &["type", "media_type", "mediaType"])
            .unwrap_or_else(|| fallback_media_type.to_string());
        let sub_type = entry
            .get("sub_type")
            .or_else(|| entry.get("subType"))
            .and_then(value_as_i64)
            .unwrap_or(0);
        let file_name = pick_str(&entry, &["file_name", "fileName", "name"]).unwrap_or_default();
        let title = pick_str(&entry, &["title", "desc", "description"]).unwrap_or_default();
        let file_size = entry
            .get("file_size")
            .or_else(|| entry.get("fileSize"))
            .and_then(value_as_i64)
            .filter(|&v| v > 0)
            .map(|v| v as u64)
            .unwrap_or(0);
        let duration_ms = entry
            .get("duration")
            .or_else(|| entry.get("duration_ms"))
            .and_then(value_as_i64)
            .filter(|&v| v > 0)
            .map(|v| v as u64);
        let width = entry
            .get("width")
            .and_then(value_as_i64)
            .filter(|&v| v > 0)
            .map(|v| v as u32);
        let height = entry
            .get("height")
            .and_then(value_as_i64)
            .filter(|&v| v > 0)
            .map(|v| v as u32);
        let raw_ts = entry
            .get("created_time")
            .or_else(|| entry.get("createdTime"))
            .or_else(|| entry.get("ts"))
            .and_then(value_as_i64)
            .unwrap_or(0);
        let ts = if raw_ts > 0 { normalize_ts_ms(raw_ts) } else { 0 };
        let owner_id = pick_str(&entry, &["owner_id", "ownerId", "uidFrom"]).unwrap_or_default();
        let thread_id = pick_str(&entry, &["group_id", "groupId"])
            .unwrap_or_else(|| fallback_thread_id.to_string());
        items.push(MediaStoreItemDto {
            id: if id.is_empty() { global_msg_id.clone() } else { id },
            global_msg_id,
            client_msg_id,
            thread_id,
            owner_id,
            media_type,
            sub_type,
            src_url,
            thumb_url,
            file_name,
            title,
            file_size,
            duration_ms,
            width,
            height,
            ts,
        });
    }

    let has_more = data
        .get("has_more")
        .or_else(|| data.get("hasMore"))
        .and_then(value_as_bool)
        .unwrap_or(false);
    let last_id = pick_str(&data, &["last_id", "lastId"])
        .or_else(|| items.last().map(|i| i.id.clone()).filter(|s| !s.is_empty()));

    MediaStorePageDto {
        items,
        has_more,
        last_id,
    }
}

static CLOUD_MEDIA_STORE_UNSUPPORTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Returns `true` once Zalo's Cloud (`media_store_send2me`) endpoint has responded with HTTP 404/405/410
/// across all candidate hosts in the current session so callers skip redundant dead HTTP probes.
pub fn is_cloud_media_store_unsupported() -> bool {
    CLOUD_MEDIA_STORE_UNSUPPORTED.load(std::sync::atomic::Ordering::Relaxed)
}

fn is_http_endpoint_missing_err(err: &anyhow::Error) -> bool {
    matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Http {
            status: 404 | 405 | 410,
            ..
        })
    )
}

/// Fetch full server-side Media / File / Link storage for a conversation via
/// `GET /api/mediastore/list` (cmd 11841) or `GET /api/media/oneone/list` (cmd 12220 for Cloud).
pub async fn fetch_media_store(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    media_type: &str,
    limit: u32,
    last_id: Option<&str>,
) -> Result<MediaStorePageDto> {
    if !session.is_authenticated() {
        return Ok(MediaStorePageDto::default());
    }
    let mt = match media_type.trim().to_ascii_lowercase().as_str() {
        "file" | "files" => "file",
        "link" | "links" => "link",
        _ => "media",
    };
    let is_cloud = kind == ThreadKind::Cloud
        || (!session.profile.send2me_id.is_empty() && thread_id == session.profile.send2me_id);
    // Zalo PC only supports server MediaStore for Group (`/api/mediastore/list`) and My Cloud (`/api/media/oneone/list`).
    // 1-1 Direct chats do not use server MediaStore and rely on local indexed media.
    if !is_cloud && kind != ThreadKind::Group {
        return Ok(MediaStorePageDto::default());
    }
    if is_cloud && is_cloud_media_store_unsupported() {
        return Ok(MediaStorePageDto::default());
    }
    let lim = limit.clamp(10, 100);
    let mut body = Map::new();
    body.insert("media_type".to_string(), json!(mt));
    body.insert("limit".to_string(), json!(lim));
    if let Some(lid) = last_id.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("last_id".to_string(), json!(lid));
    }
    let (service_key, endpoint) = if is_cloud {
        ("media_store_send2me", "/api/media/oneone/list")
    } else {
        body.insert(
            "group_id".to_string(),
            json!(clean_group_id(thread_id)),
        );
        body.insert("imei".to_string(), json!(session.imei));
        ("media_store", "/api/mediastore/list")
    };
    let hosts = session.domains.candidates(service_key);
    if hosts.is_empty() {
        return Ok(MediaStorePageDto::default());
    }
    let params = session.encoded_params(&Value::Object(body))?;
    let mut saw_missing_endpoint = false;
    let mut saw_transient_err = false;
    for host in hosts {
        let url = format!(
            "{}{}?{}&params={params}",
            host.trim_end_matches('/'),
            endpoint,
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let resp = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&resp)?;
                if resp.get("error_code").and_then(value_as_i64) == Some(0) {
                    return Ok(parse_media_store_response(&resp, thread_id, mt));
                }
                saw_transient_err = true;
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) if is_http_endpoint_missing_err(&e) => {
                saw_missing_endpoint = true;
            }
            Err(_) => {
                saw_transient_err = true;
            }
        }
    }
    if is_cloud && saw_missing_endpoint && !saw_transient_err {
        CLOUD_MEDIA_STORE_UNSUPPORTED.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    Ok(MediaStorePageDto::default())
}

fn format_pin_conv_id(thread_id: &str, kind: ThreadKind) -> String {
    if kind == ThreadKind::Group {
        format!("g{}", clean_group_id(thread_id).trim())
    } else {
        let clean_id = if kind == ThreadKind::Cloud {
            thread_id.trim().to_string()
        } else {
            clean_uid(thread_id)
        };
        if clean_id.starts_with('u') || clean_id.starts_with('g') {
            clean_id
        } else {
            format!("u{clean_id}")
        }
    }
}

fn build_sync_pin_thread_body(thread_id: &str, kind: ThreadKind, pinned: bool) -> Value {
    let conv_id = format_pin_conv_id(thread_id, kind);
    obj(&[
        ("actionType", json!(if pinned { 1 } else { 2 })),
        ("conversations", json!([conv_id])),
        ("tab", json!(0)),
    ])
}

pub async fn sync_pin_thread(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    pinned: bool,
) -> Result<()> {
    if !session.is_authenticated() || session.domains.conversation.is_empty() {
        return Ok(());
    }
    let body = build_sync_pin_thread_body(thread_id, kind, pinned);
    let params = session.encoded_params(&body)?;
    let url = format!(
        "{}/api/pinconvers/updatev2?{}",
        session.domains.conversation.trim_end_matches('/'),
        session.common_params()
    );
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_error_code_zero(&dec, "Cập nhật ghim hội thoại thất bại")
}

fn build_conv_unread_mark_body(
    id_val: &str,
    is_group: bool,
    unread: bool,
    ts_ms: i64,
    imei: &str,
) -> Value {
    let inner = if unread {
        let entry = json!({
            "id": id_val,
            "cliMsgId": ts_ms.to_string(),
            "fromUid": "0",
            "ts": ts_ms,
        });
        json!({
            "convsGroup": if is_group { json!([entry]) } else { json!([]) },
            "convsUser": if is_group { json!([]) } else { json!([entry]) },
            "imei": imei,
        })
    } else {
        let data_entry = json!({ "id": id_val, "ts": ts_ms });
        json!({
            "convsGroup": if is_group { json!([id_val]) } else { json!([]) },
            "convsUser": if is_group { json!([]) } else { json!([id_val]) },
            "convsGroupData": if is_group { json!([data_entry]) } else { json!([]) },
            "convsUserData": if is_group { json!([]) } else { json!([data_entry]) },
        })
    };
    obj(&[("param", json!(inner.to_string()))])
}

pub async fn sync_unread_mark(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    unread: bool,
) -> Result<()> {
    if !session.is_authenticated() || session.domains.conversation.is_empty() {
        return Ok(());
    }
    let is_group = kind == ThreadKind::Group;
    let id_val = if is_group {
        clean_group_id(thread_id).to_string()
    } else {
        thread_id.to_string()
    };
    let ts_ms = chrono::Utc::now().timestamp_millis();
    let base_host = session.domains.conversation.trim_end_matches('/');

    // Canonical Zalo endpoint (`/api/conv/addUnreadMark` / `/api/conv/removeUnreadMark`).
    let conv_endpoint = if unread {
        "api/conv/addUnreadMark"
    } else {
        "api/conv/removeUnreadMark"
    };
    let conv_body = build_conv_unread_mark_body(&id_val, is_group, unread, ts_ms, &session.imei);
    let conv_params = session.encoded_params(&conv_body)?;
    let conv_url = format!("{base_host}/{conv_endpoint}?{}", session.common_params());
    let primary_err: Option<anyhow::Error> = match session
        .post_form(&conv_url, format!("params={conv_params}"))
        .await
    {
        Ok(raw) => {
            let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
            ensure_not_expired(&dec)?;
            let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
            if code == 0 {
                return Ok(());
            }
            Some(anyhow::anyhow!("conv unread mark error_code={code}"))
        }
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => Some(e),
    };

    // Legacy fallback (`/api/convers/add-unread-mark` / `/api/convers/remove-unread-mark`).
    let entry = json!({ "id": id_val, "ts": ts_ms.to_string() });
    let legacy_inner = json!({
        "convsGroup": if is_group { json!([entry]) } else { json!([]) },
        "convsUser": if is_group { json!([]) } else { json!([entry]) },
        "imei": session.imei,
    });
    let legacy_body = obj(&[("param", json!(legacy_inner.to_string()))]);
    let legacy_params = session.encoded_params(&legacy_body)?;
    let legacy_endpoint = if unread {
        "add-unread-mark"
    } else {
        "remove-unread-mark"
    };
    let legacy_url = format!(
        "{base_host}/api/convers/{legacy_endpoint}?{}",
        session.common_params()
    );
    match session
        .post_form(&legacy_url, format!("params={legacy_params}"))
        .await
    {
        Ok(raw) => {
            let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
            ensure_error_code_zero(&dec, "Cập nhật trạng thái chưa đọc thất bại")
        }
        Err(e) if is_expired_err(&e) => Err(e),
        Err(e) => Err(primary_err.unwrap_or(e)),
    }
}

pub async fn sync_mute_thread(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    muted: bool,
    duration_secs: Option<i64>,
) -> Result<()> {
    if !session.is_authenticated() || session.domains.profile.is_empty() {
        return Ok(());
    }
    let is_group = kind == ThreadKind::Group;
    let toid = if is_group {
        clean_group_id(thread_id).to_string()
    } else {
        thread_id.to_string()
    };
    let now_sec = chrono::Utc::now().timestamp();
    let duration = if muted {
        duration_secs.filter(|d| *d > 0).unwrap_or(-1)
    } else {
        -1
    };
    let body = obj(&[
        ("toid", json!(toid)),
        ("duration", json!(duration)),
        ("action", json!(if muted { 1 } else { 3 })),
        ("startTime", json!(now_sec)),
        ("muteType", json!(if is_group { 2 } else { 1 })),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let url = format!(
        "{}/api/social/profile/setmute?{}",
        session.domains.profile.trim_end_matches('/'),
        session.common_params()
    );
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_error_code_zero(&dec, "Cập nhật tắt thông báo hội thoại thất bại")
}

fn build_seen_event_item(
    msg_id: &str,
    cli_msg_id: Option<&str>,
    sender: &str,
    id_val: &str,
    is_group: bool,
    msg_type: &str,
    ts: i64,
) -> Value {
    let normalized_msg_type = {
        let trimmed = msg_type.trim();
        if trimmed.is_empty() || trimmed == "chat.text" {
            "webchat"
        } else {
            trimmed
        }
    };
    let gmi = msg_id.trim();
    let cmi = cli_msg_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0")
        .unwrap_or(gmi);
    let di = if is_group { id_val } else { "0" };
    let normalized_ts = if ts > 0 { normalize_ts_ms(ts) } else { -1 };
    json!({
        "cmi": cmi,
        "gmi": gmi,
        "si": sender,
        "di": di,
        "mt": normalized_msg_type,
        "st": -1,
        "at": -1,
        "cmd": -1,
        "ts": normalized_ts,
    })
}

fn build_seen_event_msg_infos(item: Value, id_val: &str, is_group: bool) -> Value {
    if is_group {
        json!({ "data": [item], "grid": id_val })
    } else {
        json!({ "data": [item], "senderId": id_val })
    }
}

fn build_seen_event_body(msg_infos: &Value, imei: &str) -> Value {
    obj(&[
        ("msgInfos", json!(msg_infos.to_string())),
        ("imei", json!(imei)),
    ])
}

fn build_seen_event_url(base_host: &str, is_group: bool, common_params: &str) -> String {
    let path = if is_group {
        "api/group/seenv2"
    } else {
        "api/message/seenv2"
    };
    format!("{}/{path}?{common_params}", base_host.trim_end_matches('/'))
}

pub async fn send_seen_event(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg_id: &str,
    sender_id: &str,
) -> Result<()> {
    send_seen_event_with_meta(
        session,
        thread_id,
        kind,
        msg_id,
        None,
        sender_id,
        "chat.text",
        0,
    )
    .await
}

pub async fn send_seen_event_with_type(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg_id: &str,
    sender_id: &str,
    msg_type: &str,
) -> Result<()> {
    send_seen_event_with_meta(session, thread_id, kind, msg_id, None, sender_id, msg_type, 0).await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_seen_event_with_meta(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg_id: &str,
    cli_msg_id: Option<&str>,
    sender_id: &str,
    msg_type: &str,
    ts: i64,
) -> Result<()> {
    if !session.is_authenticated() || kind == ThreadKind::Cloud || msg_id.trim().is_empty() {
        return Ok(());
    }
    let is_group = kind == ThreadKind::Group;
    let id_val = if is_group {
        clean_group_id(thread_id).to_string()
    } else {
        thread_id.to_string()
    };
    let sender = if sender_id.trim().is_empty() {
        id_val.as_str()
    } else {
        sender_id.trim()
    };
    let item = build_seen_event_item(msg_id, cli_msg_id, sender, &id_val, is_group, msg_type, ts);
    let msg_infos = build_seen_event_msg_infos(item, &id_val, is_group);
    let base_host = if is_group {
        if session.domains.group.is_empty() {
            crate::endpoints::service("group").unwrap_or("https://tt-group-wpa.chat.zalo.me")
        } else {
            session.domains.group.trim_end_matches('/')
        }
    } else if session.domains.chat.is_empty()
        || session.domains.chat.contains("-msg-chat.")
        || session.domains.chat.contains("tt-chat2-wpa")
    {
        crate::endpoints::service("chat").unwrap_or("https://tt-chat3-wpa.chat.zalo.me")
    } else {
        session.domains.chat.trim_end_matches('/')
    };
    let body = build_seen_event_body(&msg_infos, &session.imei);
    let params = session.encoded_params(&body)?;
    let url = build_seen_event_url(base_host, is_group, &session.common_params());
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
    ensure_error_code_zero(&dec, "Gửi trạng thái đã xem thất bại")
}

fn push_unique_host(hosts: &mut Vec<String>, host: &str) {
    let trimmed = host.trim().trim_end_matches('/');
    if !trimmed.is_empty() && !hosts.iter().any(|h| h == trimmed) {
        hosts.push(trimmed.to_string());
    }
}

async fn post_form_across_hosts(
    session: &Session,
    hosts: &[String],
    path: &str,
    body: &Value,
) -> Result<Value> {
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut first_proto_err: Option<anyhow::Error> = None;
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/{}?{}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                    if code == 0 {
                        return Ok(dec);
                    }
                    let msg = pick_str(&dec, &["error_message", "message"])
                        .unwrap_or_else(|| format!("Mã lỗi {code}"));
                    if first_proto_err.is_none() {
                        first_proto_err = Some(anyhow::anyhow!("{msg}"));
                    }
                    last_err = Some(anyhow::anyhow!("{msg}"));
                } else {
                    last_err = Some(anyhow::anyhow!(
                        "Phản hồi không hợp lệ từ máy chủ cho {clean_path}"
                    ));
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(first_proto_err
        .or(last_err)
        .unwrap_or_else(|| anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}")))
}

async fn get_across_hosts(
    session: &Session,
    hosts: &[String],
    path: &str,
    body: &Value,
) -> Result<Value> {
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut first_proto_err: Option<anyhow::Error> = None;
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/{}?{}&params={params}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                    if code == 0 {
                        return Ok(dec);
                    }
                    let msg = pick_str(&dec, &["error_message", "message"])
                        .unwrap_or_else(|| format!("Mã lỗi {code}"));
                    if first_proto_err.is_none() {
                        first_proto_err = Some(anyhow::anyhow!("{msg}"));
                    }
                    last_err = Some(anyhow::anyhow!("{msg}"));
                } else {
                    last_err = Some(anyhow::anyhow!(
                        "Phản hồi không hợp lệ từ máy chủ cho {clean_path}"
                    ));
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(first_proto_err
        .or(last_err)
        .unwrap_or_else(|| anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}")))
}

pub(super) fn collect_id_list(v: Option<&Value>) -> Vec<String> {
    let Some(val) = v else {
        return Vec::new();
    };
    let mut out = Vec::new();
    match val {
        Value::Array(arr) => {
            for item in arr {
                let id = item
                    .as_str()
                    .map(str::trim)
                    .map(str::to_string)
                    .or_else(|| item.as_i64().map(|n| n.to_string()))
                    .or_else(|| pick_str(item, &["uid", "userId", "id"]));
                if let Some(s) = id.filter(|x| !x.is_empty()) {
                    if !out.contains(&s) {
                        out.push(s);
                    }
                }
            }
        }
        Value::Object(map) => {
            for (k, _) in map {
                let s = k.trim().to_string();
                if !s.is_empty() && !out.contains(&s) {
                    out.push(s);
                }
            }
        }
        _ => {}
    }
    out
}

pub fn parse_add_group_members_response(
    resp: &Value,
    requested_ids: &[String],
) -> AddGroupMembersResultDto {
    let data = resp.get("data").unwrap_or(resp);
    let mut failed = collect_id_list(data.get("errorMembers"));
    for extra in collect_id_list(data.get("error_data")) {
        if !failed.contains(&extra) {
            failed.push(extra);
        }
    }
    let pending = collect_id_list(
        data.get("pendingMembers")
            .or_else(|| data.get("pending_members")),
    );
    let added: Vec<String> = requested_ids
        .iter()
        .filter(|id| !failed.contains(id) && !pending.contains(id))
        .cloned()
        .collect();
    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_default();
    AddGroupMembersResultDto {
        added,
        pending,
        failed,
        message,
    }
}

const ADD_GROUP_MEMBERS_ENDPOINT: &str = "api/group/invite/v2";

fn build_add_group_members_body(
    clean_gid: &str,
    clean_members: &[String],
    imei: &str,
) -> Value {
    let member_types = vec![-1_i64; clean_members.len()];
    obj(&[
        ("grid", json!(clean_gid)),
        ("members", json!(clean_members)),
        ("memberTypes", json!(member_types)),
        ("imei", json!(imei)),
        ("clientLang", json!("vi")),
    ])
}

pub async fn add_group_members(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
) -> Result<AddGroupMembersResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id);
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_members: Vec<String> = member_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_add_group_members_body(clean_gid, &clean_members, &session.imei);
    let mut hosts = session.domains.candidates("group");
    if let Some(svc) = crate::endpoints::service("group") {
        push_unique_host(&mut hosts, svc);
    }
    let resp = post_form_across_hosts(session, &hosts, ADD_GROUP_MEMBERS_ENDPOINT, &body).await?;
    Ok(parse_add_group_members_response(&resp, &clean_members))
}

pub(super) fn protocol_service_hosts(session: &Session, svc: &str) -> Vec<String> {
    let profile_host = session.domains.profile.trim().trim_end_matches('/');
    let mut hosts = Vec::new();
    for raw in session.domains.candidates(svc) {
        let trimmed = raw.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        if svc == "friend" {
            let lower = trimmed.to_ascii_lowercase();
            if (!profile_host.is_empty() && trimmed.eq_ignore_ascii_case(profile_host))
                || lower.contains("profile-wpa")
            {
                continue;
            }
        }
        push_unique_host(&mut hosts, trimmed);
    }
    if let Some(default_host) = crate::endpoints::service(svc) {
        push_unique_host(&mut hosts, default_host);
    }
    hosts
}

pub(super) async fn post_form_protocol_hosts(
    session: &Session,
    svc: &str,
    path: &str,
    body: &Value,
) -> Result<Value> {
    let hosts = protocol_service_hosts(session, svc);
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut last_err = anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}");
    for host in &hosts {
        let url = format!(
            "{}/{}?{}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = anyhow::anyhow!("Phản hồi không hợp lệ từ máy chủ cho {clean_path}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub(super) async fn get_protocol_hosts(
    session: &Session,
    svc: &str,
    path: &str,
    body: &Value,
) -> Result<Value> {
    let hosts = protocol_service_hosts(session, svc);
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut last_err = anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}");
    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={params}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = anyhow::anyhow!("Phản hồi không hợp lệ từ máy chủ cho {clean_path}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub(super) fn unwrap_json_field(val: &Value) -> Option<Value> {
    match val {
        Value::Object(_) | Value::Array(_) => Some(val.clone()),
        Value::String(s) => {
            let trimmed = s.trim();
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                serde_json::from_str::<Value>(trimmed).ok()
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn parse_friend_action_response(
    resp: &Value,
    user_id: &str,
    action: &str,
) -> Result<FriendActionResultDto> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Thao tác thất bại (mã {code})"));
        return Err(anyhow::anyhow!("{msg}"));
    }
    Ok(FriendActionResultDto {
        ok: true,
        user_id: user_id.to_string(),
        action: action.to_string(),
        already_friends: false,
        auto_accepted: false,
        message: pick_str(resp, &["error_message", "message"]).unwrap_or_default(),
    })
}

pub fn parse_send_friend_request_response(
    resp: &Value,
    user_id: &str,
) -> Result<FriendActionResultDto> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    match code {
        0 => Ok(FriendActionResultDto {
            ok: true,
            user_id: user_id.to_string(),
            action: "send_request".to_string(),
            already_friends: false,
            auto_accepted: false,
            message: String::new(),
        }),
        225 => Ok(FriendActionResultDto {
            ok: true,
            user_id: user_id.to_string(),
            action: "send_request".to_string(),
            already_friends: true,
            auto_accepted: false,
            message: "Hai người đã là bạn bè.".to_string(),
        }),
        222 => Ok(FriendActionResultDto {
            ok: true,
            user_id: user_id.to_string(),
            action: "send_request".to_string(),
            already_friends: false,
            auto_accepted: true,
            message: "Người này đã gửi lời mời trước đó — đã tự động trở thành bạn bè.".to_string(),
        }),
        215 => Err(anyhow::anyhow!(
            "Không thể gửi lời mời kết bạn do cài đặt quyền riêng tư hoặc tài khoản đã chặn (mã 215)."
        )),
        _ => {
            let msg = pick_str(resp, &["error_message", "message"])
                .unwrap_or_else(|| format!("Không thể gửi lời mời kết bạn (mã {code})"));
            Err(anyhow::anyhow!("{msg}"))
        }
    }
}

fn parse_sent_friend_request_entry(
    fallback_uid: Option<&str>,
    val: &Value,
) -> Option<FriendRequestItemDto> {
    if !val.is_object() {
        return None;
    }
    let raw_uid = pick_str(val, &["userId", "uid", "id"])
        .or_else(|| fallback_uid.map(str::to_string))?;
    let user_id = clean_uid(&raw_uid);
    if user_id.is_empty() || user_id == "0" {
        return None;
    }
    let display_name = pick_str(val, &["displayName", "zaloName", "name", "display_name"])
        .unwrap_or_else(|| user_id.clone());
    let account_name = pick_str(val, &["zaloName"]).unwrap_or_default();
    let avatar = pick_str(val, &["avatar", "avt", "profile_avatar"])
        .map(|u| normalize_avatar_url(&u))
        .unwrap_or_default();
    let freq_info = val.get("fReqInfo").and_then(unwrap_json_field);
    let message = freq_info
        .as_ref()
        .and_then(|f| pick_str(f, &["message", "msg", "customText"]))
        .or_else(|| pick_str(val, &["message", "msg"]))
        .unwrap_or_default();
    let created_ts = freq_info
        .as_ref()
        .and_then(|f| {
            f.get("time")
                .or_else(|| f.get("createdTime"))
                .or_else(|| f.get("ts"))
                .and_then(value_as_i64)
        })
        .or_else(|| {
            val.get("time")
                .or_else(|| val.get("createdTime"))
                .or_else(|| val.get("ts"))
                .and_then(value_as_i64)
        })
        .map(normalize_ts_ms)
        .unwrap_or(0);
    let is_seen = val
        .get("isSeenFriendReq")
        .or_else(|| freq_info.as_ref().and_then(|f| f.get("isSeen")))
        .and_then(value_as_bool)
        .unwrap_or(false);

    Some(FriendRequestItemDto {
        user_id,
        display_name,
        account_name,
        avatar,
        message,
        created_ts,
        direction: "sent".to_string(),
        is_seen,
    })
}

pub fn parse_sent_friend_requests_response(resp: &Value) -> Result<Vec<FriendRequestItemDto>> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 112 {
        return Ok(Vec::new());
    }
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không tải được danh sách lời mời đã gửi (mã {code})"));
        return Err(anyhow::anyhow!("{msg}"));
    }

    let Some(data_node) = resp.get("data").and_then(unwrap_json_field) else {
        return Ok(Vec::new());
    };
    let effective = match &data_node {
        Value::Object(m) if m.len() == 1 && m.get("data").is_some_and(Value::is_object) => {
            m.get("data").unwrap_or(&data_node)
        }
        _ => &data_node,
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    match effective {
        Value::Object(map) => {
            for (k, v) in map {
                if let Some(item) = parse_sent_friend_request_entry(Some(k), v) {
                    if seen.insert(item.user_id.clone()) {
                        out.push(item);
                    }
                }
            }
        }
        Value::Array(arr) => {
            for v in arr {
                if let Some(item) = parse_sent_friend_request_entry(None, v) {
                    if seen.insert(item.user_id.clone()) {
                        out.push(item);
                    }
                }
            }
        }
        _ => {}
    }

    out.sort_by(|a, b| {
        b.created_ts
            .cmp(&a.created_ts)
            .then_with(|| a.user_id.cmp(&b.user_id))
    });
    Ok(out)
}

pub fn parse_received_friend_requests_response(resp: &Value) -> Result<Vec<FriendRequestItemDto>> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 112 {
        return Ok(Vec::new());
    }
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không tải được danh sách lời mời kết bạn (mã {code})"));
        return Err(anyhow::anyhow!("{msg}"));
    }

    let Some(data_node) = resp.get("data").and_then(unwrap_json_field) else {
        return Ok(Vec::new());
    };
    let inner = data_node
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or(data_node);
    let Some(items) = inner.get("recommItems").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for entry in items {
        let info = entry
            .get("dataInfo")
            .filter(|v| v.is_object())
            .unwrap_or(entry);
        // Strictly filter to recommType == 2 (ReceivedFriendRequest); skip recommType == 1 (suggestions).
        if info.get("recommType").and_then(value_as_i64) != Some(2) {
            continue;
        }
        let Some(raw_uid) = pick_str(info, &["userId", "uid", "id"]) else {
            continue;
        };
        let user_id = clean_uid(&raw_uid);
        if user_id.is_empty() || user_id == "0" || !seen.insert(user_id.clone()) {
            continue;
        }
        let display_name = pick_str(info, &["displayName", "zaloName", "name", "display_name"])
            .unwrap_or_else(|| user_id.clone());
        let account_name = pick_str(info, &["zaloName"]).unwrap_or_default();
        let avatar = pick_str(info, &["avatar", "avt", "profile_avatar"])
            .map(|u| normalize_avatar_url(&u))
            .unwrap_or_default();
        let recomm_info = info.get("recommInfo").and_then(unwrap_json_field);
        let message = recomm_info
            .as_ref()
            .and_then(|r| pick_str(r, &["message", "customText", "msg"]))
            .or_else(|| pick_str(info, &["message", "msg"]))
            .unwrap_or_default();
        let created_ts = info
            .get("recommTime")
            .or_else(|| {
                recomm_info
                    .as_ref()
                    .and_then(|r| r.get("time").or_else(|| r.get("createdTime")))
            })
            .and_then(value_as_i64)
            .map(normalize_ts_ms)
            .unwrap_or(0);
        let is_seen = info
            .get("isSeenFriendReq")
            .or_else(|| entry.get("isSeenFriendReq"))
            .and_then(value_as_bool)
            .unwrap_or(false);

        out.push(FriendRequestItemDto {
            user_id,
            display_name,
            account_name,
            avatar,
            message,
            created_ts,
            direction: "received".to_string(),
            is_seen,
        });
    }

    out.sort_by(|a, b| {
        b.created_ts
            .cmp(&a.created_ts)
            .then_with(|| a.user_id.cmp(&b.user_id))
    });
    Ok(out)
}

pub fn parse_leave_group_response(resp: &Value, clean_gid: &str) -> Result<LeaveGroupResultDto> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 166 {
        return Err(anyhow::anyhow!(
            "Không thể rời nhóm này. Bạn có thể không còn trong nhóm, hoặc trưởng nhóm cần chuyển quyền trưởng nhóm hoặc giải tán nhóm trước khi rời (mã 166)."
        ));
    }
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể rời nhóm (mã {code})"));
        return Err(anyhow::anyhow!("{msg}"));
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let member_error = collect_id_list(
        data.get("memberError")
            .or_else(|| data.get("member_error")),
    );
    let left = member_error.is_empty();
    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_else(|| {
        if left {
            String::new()
        } else {
            "Không thể rời nhóm này.".to_string()
        }
    });
    Ok(LeaveGroupResultDto {
        group_id: clean_gid.to_string(),
        left,
        member_error,
        message,
    })
}

pub fn parse_kick_group_members_response(
    resp: &Value,
    clean_gid: &str,
    requested_ids: &[String],
) -> Result<KickGroupMembersResultDto> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 165 {
        return Err(anyhow::anyhow!("Thành viên không còn trong nhóm (mã 165)."));
    }
    if code == 166 {
        return Err(anyhow::anyhow!(
            "Bạn không có quyền xóa thành viên này hoặc không còn trong nhóm (mã 166)."
        ));
    }
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể xóa thành viên khỏi nhóm (mã {code})"));
        return Err(anyhow::anyhow!("{msg}"));
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let mut failed = Vec::new();
    for raw in collect_id_list(
        data.get("errorMembers")
            .or_else(|| data.get("error_members")),
    ) {
        let uid = clean_uid(&raw);
        if !uid.is_empty() && !failed.contains(&uid) {
            failed.push(uid);
        }
    }
    let removed: Vec<String> = requested_ids
        .iter()
        .filter(|id| !failed.contains(id))
        .cloned()
        .collect();
    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_default();
    Ok(KickGroupMembersResultDto {
        group_id: clean_gid.to_string(),
        removed,
        failed,
        message,
    })
}

fn build_send_friend_request_body(uid: &str, message: Option<&str>, imei: &str) -> Value {
    let msg = message
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Xin chào, kết bạn với mình nhé!");
    let src_params = json!({ "uidTo": uid }).to_string();
    obj(&[
        ("toid", json!(uid)),
        ("msg", json!(msg)),
        ("reqsrc", json!(30)),
        ("imei", json!(imei)),
        ("language", json!("vi")),
        ("srcParams", json!(src_params)),
    ])
}

fn build_leave_group_body(clean_gid: &str, imei: &str, silent: bool) -> Value {
    obj(&[
        ("grids", json!([clean_gid])),
        ("imei", json!(imei)),
        ("silent", json!(if silent { 1 } else { 0 })),
        ("language", json!("vi")),
    ])
}

fn build_kick_group_members_body(clean_gid: &str, clean_members: &[String], imei: &str) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("members", json!(clean_members)),
        ("imei", json!(imei)),
    ])
}

pub async fn remove_friend(session: &Session, user_id: &str) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("fid", json!(uid)), ("imei", json!(session.imei))]);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/remove", &body).await?;
    let res = parse_friend_action_response(&resp, &uid, "remove")?;
    if res.ok {
        invalidate_friends_cache(&session.profile.uid);
    }
    Ok(res)
}

pub async fn send_friend_request(
    session: &Session,
    user_id: &str,
    message: Option<&str>,
) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = build_send_friend_request_body(&uid, message, &session.imei);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/sendreq", &body).await?;
    let res = parse_send_friend_request_response(&resp, &uid)?;
    if res.auto_accepted {
        invalidate_friends_cache(&session.profile.uid);
    }
    Ok(res)
}

pub async fn accept_friend_request(
    session: &Session,
    user_id: &str,
) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("fid", json!(uid)), ("language", json!("vi"))]);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/accept", &body).await?;
    let res = parse_friend_action_response(&resp, &uid, "accept")?;
    if res.ok {
        invalidate_friends_cache(&session.profile.uid);
    }
    Ok(res)
}

pub async fn reject_friend_request(
    session: &Session,
    user_id: &str,
) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("fid", json!(uid))]);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/reject", &body).await?;
    parse_friend_action_response(&resp, &uid, "reject")
}

pub async fn undo_friend_request(
    session: &Session,
    user_id: &str,
) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("fid", json!(uid))]);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/undo", &body).await?;
    parse_friend_action_response(&resp, &uid, "undo")
}

pub async fn list_sent_friend_requests(session: &Session) -> Result<Vec<FriendRequestItemDto>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let resp = get_protocol_hosts(session, "friend", "api/friend/requested/list", &body).await?;
    parse_sent_friend_requests_response(&resp)
}

pub async fn list_received_friend_requests(session: &Session) -> Result<Vec<FriendRequestItemDto>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let resp = get_protocol_hosts(session, "friend", "api/friend/recommendsv2/list", &body).await?;
    parse_received_friend_requests_response(&resp)
}

pub async fn list_friend_requests(session: &Session) -> Result<FriendRequestsListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let (recv_res, sent_res) = tokio::join!(
        list_received_friend_requests(session),
        list_sent_friend_requests(session),
    );
    match (recv_res, sent_res) {
        (Err(e), _) if is_expired_err(&e) => Err(e),
        (_, Err(e)) if is_expired_err(&e) => Err(e),
        (Ok(received), Ok(sent)) => Ok(FriendRequestsListDto { received, sent }),
        (Ok(received), Err(e)) => {
            eprintln!("[litechat][friends] list_sent_friend_requests error: {e}");
            Ok(FriendRequestsListDto {
                received,
                sent: Vec::new(),
            })
        }
        (Err(e), Ok(sent)) => {
            eprintln!("[litechat][friends] list_received_friend_requests error: {e}");
            Ok(FriendRequestsListDto {
                received: Vec::new(),
                sent,
            })
        }
        (Err(e), Err(_)) => Err(e),
    }
}

pub async fn block_user(session: &Session, user_id: &str) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("fid", json!(uid)), ("imei", json!(session.imei))]);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/block", &body).await?;
    let res = parse_friend_action_response(&resp, &uid, "block")?;
    if res.ok {
        invalidate_friends_cache(&session.profile.uid);
    }
    Ok(res)
}

pub async fn unblock_user(session: &Session, user_id: &str) -> Result<FriendActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let uid = clean_uid(user_id);
    if uid.is_empty() {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    let body = obj(&[("fid", json!(uid)), ("imei", json!(session.imei))]);
    let resp = post_form_protocol_hosts(session, "friend", "api/friend/unblock", &body).await?;
    let res = parse_friend_action_response(&resp, &uid, "unblock")?;
    if res.ok {
        invalidate_friends_cache(&session.profile.uid);
    }
    Ok(res)
}

async fn get_protocol_hosts_custom(
    session: &Session,
    svc: &str,
    path: &str,
    body: Option<&Value>,
    extra_query: Option<&str>,
) -> Result<Value> {
    let hosts = protocol_service_hosts(session, svc);
    let encoded = match body {
        Some(b) => Some(session.encoded_params(b)?),
        None => None,
    };
    let clean_path = path.trim_start_matches('/');
    let mut last_err = anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}");
    for host in &hosts {
        let mut url = format!(
            "{}/{}?{}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        if let Some(ref p) = encoded {
            url.push_str("&params=");
            url.push_str(p);
        }
        if let Some(extra) = extra_query.filter(|s| !s.is_empty()) {
            url.push('&');
            url.push_str(extra.trim_start_matches('&'));
        }
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = anyhow::anyhow!("Phản hồi không hợp lệ từ máy chủ cho {clean_path}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

/// Build encrypted params for `GET {profile}/api/social/friend/getfriends` (`11137`).
pub fn build_all_friends_body(imei: &str) -> Value {
    obj(&[
        ("incInvalid", json!(1)),
        ("page", json!(1)),
        ("count", json!(20000)),
        ("avatar_size", json!(160)),
        ("actiontime", json!(0)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for `GET {profile}/api/social/friend/onlines` (`11290`).
pub fn build_friend_onlines_body(imei: &str) -> Value {
    obj(&[("imei", json!(imei))])
}

/// Build encrypted params for `GET {friend}/api/friend/blocklistv2` (`11429`).
pub fn build_blocked_users_body(page: u32) -> Value {
    obj(&[("page", json!(page)), ("count", json!(50)), ("avatar", json!(75))])
}

/// Parse `GET {profile}/api/social/friend/getclosedfriends` (`11141`) response into a UID set.
pub fn parse_close_friends_response(resp: &Value) -> HashSet<String> {
    let mut out = HashSet::new();
    if resp
        .get("error_code")
        .and_then(value_as_i64)
        .is_some_and(|c| c != 0)
    {
        return out;
    }
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let candidates: Option<&Vec<Value>> = data.as_array().or_else(|| {
        for key in [
            "closedFriends",
            "closeFriends",
            "closed_friends",
            "close_friends",
            "friends",
            "items",
            "list",
            "data",
        ] {
            if let Some(arr) = data.get(key).and_then(Value::as_array) {
                return Some(arr);
            }
        }
        None
    });
    if let Some(arr) = candidates {
        for item in arr {
            let raw = match item {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                Value::Object(_) => pick_str(item, &["userId", "uid", "id", "friendId"]),
                _ => None,
            };
            if let Some(s) = raw {
                let uid = clean_uid(&s);
                if !uid.is_empty() && uid != "0" {
                    out.insert(uid);
                }
            }
        }
    }
    out
}

/// Zalo PC `26.11.12` `online_configs.user_active_time` threshold (3 minutes = 180,000 ms).
pub const FRIEND_ACTIVE_THRESHOLD_MS: i64 = 180_000;

/// Parse `GET {profile}/api/social/friend/getfriends` (`11137`) response merged with close-friend
/// UIDs and alias map into rich [`ContactFriendDto`] items preserving both `display_name`/`zalo_name` and `alias`,
/// evaluating online recency relative to `now_ms`.
pub fn parse_contact_friends_response_at(
    resp: &Value,
    close_friend_ids: &HashSet<String>,
    aliases: &HashMap<String, String>,
    my_uid: &str,
    send2me_id: &str,
    now_ms: i64,
) -> Result<Vec<ContactFriendDto>> {
    ensure_error_code_zero(resp, "Không thể tải danh sách bạn bè")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data_root = data_owned.as_ref().unwrap_or(resp);
    let items: &[Value] = match data_root {
        Value::Array(arr) => arr.as_slice(),
        Value::Object(o) if o.get("friends").and_then(Value::as_array).is_some() => {
            o["friends"].as_array().map(Vec::as_slice).unwrap_or(&[])
        }
        Value::Object(o) if o.get("data").and_then(Value::as_array).is_some() => {
            o["data"].as_array().map(Vec::as_slice).unwrap_or(&[])
        }
        Value::Object(o) if o.get("items").and_then(Value::as_array).is_some() => {
            o["items"].as_array().map(Vec::as_slice).unwrap_or(&[])
        }
        _ => &[],
    };

    let clean_me = clean_uid(my_uid);
    let clean_cloud = clean_uid(send2me_id);
    let mut seen = HashSet::with_capacity(items.len());
    let mut out = Vec::with_capacity(items.len());

    for item in items {
        let Some(uid) = pick_str(item, &["userId", "uid", "id", "friendId", "globalId"])
            .map(|s| clean_uid(&s))
            .filter(|s| !s.is_empty() && s != "0")
        else {
            continue;
        };
        if (!clean_me.is_empty() && uid == clean_me)
            || (!clean_cloud.is_empty() && uid == clean_cloud)
            || !seen.insert(uid.clone())
        {
            continue;
        }
        let profile = item.get("profile");
        let zalo_name = pick_str(item, &["zaloName", "zalo_name", "username"])
            .or_else(|| profile.and_then(|p| pick_str(p, &["zaloName", "zalo_name"])))
            .unwrap_or_default();
        let display_name = pick_str(item, &["displayName", "display_name", "name"])
            .or_else(|| profile.and_then(|p| pick_str(p, &["displayName", "display_name", "name"])))
            .or_else(|| (!zalo_name.is_empty()).then(|| zalo_name.clone()))
            .unwrap_or_else(|| uid.clone());
        let alias = aliases
            .get(&uid)
            .cloned()
            .or_else(|| pick_str(item, &["alias"]))
            .or_else(|| profile.and_then(|p| pick_str(p, &["alias"])))
            .unwrap_or_default();
        let avatar = pick_str(item, &["avatar", "avt", "profile_avatar"])
            .or_else(|| profile.and_then(|p| pick_str(p, &["avatar", "avt"])))
            .map(|u| normalize_avatar_url(&u))
            .unwrap_or_default();
        let phone = pick_str(item, &["phoneNumber", "phone_number", "phone"])
            .or_else(|| profile.and_then(|p| pick_str(p, &["phoneNumber", "phone"])))
            .unwrap_or_default();
        let is_close_friend = close_friend_ids.contains(&uid)
            || item
                .get("isCloseFriend")
                .or_else(|| item.get("isClosedFriend"))
                .or_else(|| item.get("is_close_friend"))
                .and_then(value_as_bool)
                .unwrap_or(false);
        let is_blocked = item
            .get("isBlocked")
            .or_else(|| item.get("is_blocked"))
            .and_then(value_as_bool)
            .unwrap_or(false);
        let last_action_ts = item
            .get("lastActionTime")
            .or_else(|| item.get("lastAction"))
            .or_else(|| item.get("last_action_ts"))
            .and_then(value_as_i64)
            .map(normalize_ts_ms)
            .unwrap_or(0);
        let raw_last_online_ts = item
            .get("lastOnlineTime")
            .or_else(|| item.get("lastOnline"))
            .or_else(|| item.get("last_online_ts"))
            .and_then(value_as_i64)
            .map(normalize_ts_ms)
            .unwrap_or(0);
        let last_online_ts = if raw_last_online_ts == 0 && last_action_ts > 0 {
            last_action_ts
        } else {
            raw_last_online_ts
        };
        let explicit_is_online = item
            .get("isOnline")
            .or_else(|| item.get("is_online"))
            .or_else(|| item.get("online"))
            .and_then(value_as_bool);
        let is_online = explicit_is_online.unwrap_or_else(|| {
            last_online_ts > 0
                && now_ms > 0
                && now_ms.saturating_sub(last_online_ts) <= FRIEND_ACTIVE_THRESHOLD_MS
        });

        out.push(ContactFriendDto {
            uid,
            display_name,
            zalo_name,
            alias,
            avatar,
            phone,
            is_close_friend,
            is_blocked,
            is_online,
            last_online_ts,
            last_action_ts,
        });
    }

    Ok(out)
}

/// Parse `GET {profile}/api/social/friend/getfriends` (`11137`) response merged with close-friend
/// UIDs and alias map into rich [`ContactFriendDto`] items preserving both `display_name`/`zalo_name` and `alias`.
pub fn parse_contact_friends_response(
    resp: &Value,
    close_friend_ids: &HashSet<String>,
    aliases: &HashMap<String, String>,
    my_uid: &str,
    send2me_id: &str,
) -> Result<Vec<ContactFriendDto>> {
    parse_contact_friends_response_at(
        resp,
        close_friend_ids,
        aliases,
        my_uid,
        send2me_id,
        chrono::Utc::now().timestamp_millis(),
    )
}

/// Derive [`FriendOnlineStatusDto`] entries from parsed [`ContactFriendDto`] items
/// (used when `/api/social/friend/onlines` is unavailable / returns 404).
pub fn friend_onlines_from_contact_friends(
    friends: &[ContactFriendDto],
) -> Vec<FriendOnlineStatusDto> {
    friends
        .iter()
        .filter(|f| f.last_online_ts > 0 || f.is_online)
        .map(|f| FriendOnlineStatusDto {
            uid: f.uid.clone(),
            is_online: f.is_online,
            last_online_ts: f.last_online_ts,
            status: if f.is_online {
                "online".to_string()
            } else {
                "offline".to_string()
            },
        })
        .collect()
}

/// Fetch full contact friends list (`GET {profile}/api/social/friend/getfriends` + `&init=1`),
/// merged with close friends (`GET {profile}/api/social/friend/getclosedfriends`) and paginated
/// aliases (`fetch_alias_map`), preserving both `display_name`/`zalo_name` and `alias`.
pub async fn fetch_all_friends(session: &Session) -> Result<Vec<ContactFriendDto>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let cache_key = friends_cache_key(session);
    let skip_close_friends = is_close_friends_404_cooled_down_at(&cache_key, Instant::now());
    let (friends_res, close_res, aliases_res) = tokio::join!(
        fetch_raw_friends_cached(session),
        async {
            if skip_close_friends {
                return Ok(Value::Null);
            }
            get_protocol_hosts_custom(
                session,
                "profile",
                "api/social/friend/getclosedfriends",
                None,
                None,
            )
            .await
        },
        fetch_alias_map(session),
    );
    let friends_resp = friends_res?;
    let close_ids = match close_res {
        Ok(Value::Null) => HashSet::new(),
        Ok(v) => parse_close_friends_response(&v),
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            if is_http_404_err(&e) {
                mark_close_friends_404_at(&cache_key, Instant::now());
            } else {
                eprintln!("[litechat][contacts] getclosedfriends failed: {e}");
            }
            HashSet::new()
        }
    };
    let aliases = match aliases_res {
        Ok(m) => m,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][contacts] fetch_alias_map failed: {e}");
            HashMap::new()
        }
    };
    parse_contact_friends_response(
        &friends_resp,
        &close_ids,
        &aliases,
        &session.profile.uid,
        &session.profile.send2me_id,
    )
}

/// Parse `GET {profile}/api/social/friend/onlines` (`11290`) response into [`FriendOnlineStatusDto`].
pub fn parse_friend_onlines_response(resp: &Value) -> Result<Vec<FriendOnlineStatusDto>> {
    ensure_error_code_zero(resp, "Không thể tải trạng thái trực tuyến bạn bè")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let onlines_owned = data
        .get("onlines")
        .or_else(|| resp.get("onlines"))
        .and_then(unwrap_json_field);
    let items: &[Value] = onlines_owned
        .as_ref()
        .and_then(Value::as_array)
        .or_else(|| data.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut seen = HashSet::with_capacity(items.len());
    let mut out = Vec::with_capacity(items.len());
    for entry in items {
        let Some(uid) = pick_str(entry, &["userId", "uid", "id", "friendId"])
            .map(|s| clean_uid(&s))
            .filter(|s| !s.is_empty() && s != "0")
        else {
            continue;
        };
        if !seen.insert(uid.clone()) {
            continue;
        }
        let raw_status = pick_str(entry, &["status"]).unwrap_or_default();
        // Zalo sometimes embeds a JSON string inside `status`, e.g. `{"status":"online"}`.
        let status = if raw_status.starts_with('{') && raw_status.ends_with('}') {
            serde_json::from_str::<Value>(&raw_status)
                .ok()
                .and_then(|v| pick_str(&v, &["status", "state"]))
                .unwrap_or(raw_status)
        } else {
            raw_status
        };
        let last_online_ts = entry
            .get("lastOnline")
            .or_else(|| entry.get("last_online"))
            .or_else(|| entry.get("lastOnlineTime"))
            .or_else(|| entry.get("lastActionTime"))
            .and_then(value_as_i64)
            .map(normalize_ts_ms)
            .unwrap_or(0);
        let is_online = if let Some(explicit) = entry
            .get("isOnline")
            .or_else(|| entry.get("is_online"))
            .or_else(|| entry.get("online"))
            .and_then(value_as_bool)
        {
            explicit
        } else {
            let low = status.trim().to_ascii_lowercase();
            !matches!(low.as_str(), "offline" | "invisible" | "0" | "false")
        };
        out.push(FriendOnlineStatusDto {
            uid,
            is_online,
            last_online_ts,
            status,
        });
    }
    Ok(out)
}

/// Fetch friend online / last-seen statuses (`GET {profile}/api/social/friend/onlines`, cmd `11290`).
/// Caches HTTP 404 cooldown per account (`FRIEND_ONLINES_404_COOLDOWN`) so nginx isn't hammered
/// on every call, and falls back to the coalesced `getfriends` cache using `lastActionTime` and
/// `FRIEND_ACTIVE_THRESHOLD_MS`.
pub async fn fetch_friend_onlines(session: &Session) -> Result<Vec<FriendOnlineStatusDto>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let cache_key = friends_cache_key(session);
    let mut primary_err: Option<anyhow::Error> = None;

    if !is_friend_onlines_404_cooled_down_at(&cache_key, Instant::now()) {
        let body = build_friend_onlines_body(&session.imei);
        let primary_res = match get_protocol_hosts(session, "profile", "api/social/friend/onlines", &body).await {
            Ok(resp) => parse_friend_onlines_response(&resp),
            Err(e) => Err(e),
        };
        match primary_res {
            Ok(list) => return Ok(list),
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => {
                if is_http_404_err(&e) {
                    mark_friend_onlines_404_at(&cache_key, Instant::now());
                }
                primary_err = Some(e);
            }
        }
    }

    let friends_resp = match fetch_raw_friends_cached(session).await {
        Ok(v) => v,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(fallback_err) => return Err(primary_err.unwrap_or(fallback_err)),
    };
    let empty_close = HashSet::new();
    let empty_aliases = HashMap::new();
    let friends = parse_contact_friends_response(
        &friends_resp,
        &empty_close,
        &empty_aliases,
        &session.profile.uid,
        &session.profile.send2me_id,
    )?;
    Ok(friend_onlines_from_contact_friends(&friends))
}

/// Parse one page of `GET {friend}/api/friend/blocklistv2` (`11429`) response into `(users, has_more)`.
pub fn parse_blocked_users_page(resp: &Value) -> Result<(Vec<BlockedUserDto>, bool)> {
    ensure_error_code_zero(resp, "Không thể tải danh sách người đã chặn")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let profiles_owned = data
        .get("profiles")
        .or_else(|| data.get("items"))
        .or_else(|| data.get("list"))
        .or_else(|| data.get("users"))
        .and_then(unwrap_json_field);
    let profiles: &[Value] = profiles_owned
        .as_ref()
        .and_then(Value::as_array)
        .or_else(|| data.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut out = Vec::with_capacity(profiles.len());
    for p in profiles {
        let Some(uid) = pick_str(p, &["userId", "uid", "id", "friendId"])
            .map(|s| clean_uid(&s))
            .filter(|s| !s.is_empty() && s != "0")
        else {
            continue;
        };
        let display_name = pick_str(p, &["displayName", "zaloName", "dName", "name", "display_name"])
            .unwrap_or_else(|| uid.clone());
        let avatar = pick_str(p, &["avatar", "avt", "profile_avatar"])
            .map(|u| normalize_avatar_url(&u))
            .unwrap_or_default();
        out.push(BlockedUserDto {
            uid,
            display_name,
            avatar,
        });
    }

    let has_more = data
        .get("has_more")
        .or_else(|| data.get("hasMore"))
        .and_then(value_as_bool)
        .unwrap_or(false);
    Ok((out, has_more && !profiles.is_empty()))
}

/// Fetch all blocked users by paginating `GET {friend}/api/friend/blocklistv2` (`11429`,
/// `{ page, count: 50, avatar: 75 }` while `has_more` is truthy, capped at 50 pages).
pub async fn fetch_blocked_users(session: &Session) -> Result<Vec<BlockedUserDto>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    const MAX_PAGES: u32 = 50;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for page in 1..=MAX_PAGES {
        let body = build_blocked_users_body(page);
        let resp = get_protocol_hosts(session, "friend", "api/friend/blocklistv2", &body).await?;
        let (items, has_more) = parse_blocked_users_page(&resp)?;
        for user in items {
            if seen.insert(user.uid.clone()) {
                out.push(user);
            }
        }
        if !has_more {
            break;
        }
    }
    Ok(out)
}

pub async fn leave_group(
    session: &Session,
    group_id: &str,
    silent: bool,
) -> Result<LeaveGroupResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id);
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_leave_group_body(clean_gid, &session.imei, silent);
    let resp = post_form_protocol_hosts(session, "group", "api/group/leave", &body).await?;
    parse_leave_group_response(&resp, clean_gid)
}

pub async fn kick_group_members(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
) -> Result<KickGroupMembersResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id);
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let mut clean_members = Vec::new();
    for raw in member_ids {
        let uid = clean_uid(raw);
        if !uid.is_empty() && !clean_members.contains(&uid) {
            clean_members.push(uid);
        }
    }
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_kick_group_members_body(clean_gid, &clean_members, &session.imei);
    let resp = post_form_protocol_hosts(session, "group", "api/group/kickout", &body).await?;
    parse_kick_group_members_response(&resp, clean_gid, &clean_members)
}

/// Minimum recommended lead time (ms) enforced at the Tauri IPC boundary for new reminders.
pub const REMINDER_MIN_LEAD_MS: i64 = 30_000;

/// Normalizes and validates a reminder start timestamp, ensuring it is positive and strictly
/// after `now_ms + min_lead_ms`.
pub fn validate_reminder_start_time(
    start_time_ms: i64,
    now_ms: i64,
    min_lead_ms: i64,
) -> Result<i64> {
    let normalized_start = normalize_ts_ms(start_time_ms);
    if normalized_start <= 0 {
        anyhow::bail!("Thời gian nhắc hẹn không hợp lệ");
    }
    let normalized_now = normalize_ts_ms(now_ms);
    let lead = min_lead_ms.max(0);
    let min_allowed = normalized_now.saturating_add(lead);
    if normalized_start <= min_allowed {
        if lead >= 1_000 {
            let secs = lead / 1_000;
            anyhow::bail!("Thời gian nhắc hẹn phải cách hiện tại ít nhất {secs} giây");
        }
        anyhow::bail!("Thời gian nhắc hẹn phải nằm trong tương lai");
    }
    Ok(normalized_start)
}

const ONEONE_REMINDER_CREATE_ENDPOINT: &str = "api/board/oneone/create";
const GROUP_REMINDER_CREATE_ENDPOINT: &str = "api/board/topic/createv2";
const REMINDER_DEFAULT_COLOR: i64 = -16_245_706;
const REMINDER_SRC_CHATBAR_ONEONE: i32 = 100;
const REMINDER_SRC_CHATBAR_GROUP: i32 = 1;
const REMINDER_PIN_ACT_CREATE: i32 = 0;

pub(super) fn group_board_service_hosts(session: &Session) -> Vec<String> {
    let mut hosts = Vec::new();
    for h in session.domains.candidates("group_board") {
        push_unique_host(&mut hosts, &h);
    }
    push_unique_host(&mut hosts, crate::endpoints::GROUP_BOARD);
    push_unique_host(&mut hosts, crate::endpoints::BOARD);
    hosts
}

pub(super) fn build_reminder_repeat_rule(repeat: i32) -> &'static str {
    match repeat {
        1 => r#"["RRULE:FREQ=DAILY;INTERVAL=1;"]"#,
        2 => r#"["RRULE:FREQ=WEEKLY;INTERVAL=1;"]"#,
        3 => r#"["RRULE:FREQ=MONTHLY;INTERVAL=1;"]"#,
        4 => r#"["RRULE:FREQ=YEARLY;INTERVAL=1;"]"#,
        _ => "",
    }
}

fn is_group_reminder_target(thread_id: &str, kind: ThreadKind) -> bool {
    if kind == ThreadKind::Group {
        return true;
    }
    let trimmed = thread_id.trim();
    if trimmed.starts_with("group_") {
        return true;
    }
    if let Some(rest) = trimmed.strip_prefix(['g', 'G']) {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit());
    }
    false
}

fn resolve_oneone_reminder_to_uid(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
) -> Result<String> {
    let is_cloud = kind == ThreadKind::Cloud
        || (!session.profile.send2me_id.is_empty()
            && thread_id.trim() == session.profile.send2me_id.trim());
    let resolved = if is_cloud {
        let s2m = session.profile.send2me_id.trim();
        if !s2m.is_empty() {
            s2m.to_string()
        } else {
            thread_id.trim().to_string()
        }
    } else {
        clean_uid(thread_id)
            .trim_start_matches(['u', 'U'])
            .trim()
            .to_string()
    };
    if resolved.is_empty() {
        anyhow::bail!("Không xác định được người nhận nhắc hẹn");
    }
    Ok(resolved)
}

fn build_oneone_reminder_body(
    to_uid: &str,
    creator_uid: &str,
    clean_title: &str,
    normalized_start: i64,
    repeat: i32,
    imei: &str,
) -> Value {
    let clamped_repeat = repeat.clamp(0, 3);
    let object_data = json!({
        "toUid": to_uid,
        "creatorUid": creator_uid,
        "type": 0,
        "color": REMINDER_DEFAULT_COLOR,
        "emoji": "⏰",
        "startTime": normalized_start,
        "duration": -1,
        "params": { "title": clean_title },
        "needPin": false,
        "repeat": clamped_repeat,
        "repeatRule": build_reminder_repeat_rule(clamped_repeat),
        "onlyMe": 0,
        "src": REMINDER_SRC_CHATBAR_ONEONE,
    })
    .to_string();
    obj(&[("objectData", json!(object_data)), ("imei", json!(imei))])
}

fn build_group_reminder_body(
    clean_gid: &str,
    clean_title: &str,
    normalized_start: i64,
    repeat: i32,
    imei: &str,
) -> Value {
    let clamped_repeat = repeat.clamp(0, 3);
    let inner_params = json!({ "title": clean_title }).to_string();
    obj(&[
        ("grid", json!(clean_gid)),
        ("type", json!(0)),
        ("color", json!(REMINDER_DEFAULT_COLOR)),
        ("emoji", json!("⏰")),
        ("startTime", json!(normalized_start)),
        ("duration", json!(-1)),
        ("params", json!(inner_params)),
        ("pinAct", json!(REMINDER_PIN_ACT_CREATE)),
        ("repeat", json!(clamped_repeat)),
        ("repeatRule", json!(build_reminder_repeat_rule(clamped_repeat))),
        ("onlyMe", json!(0)),
        ("src", json!(REMINDER_SRC_CHATBAR_GROUP)),
        ("imei", json!(imei)),
    ])
}

pub(super) fn format_reminder_board_error(code: i64, raw_msg: Option<&str>) -> String {
    match code {
        166 => format!("Chỉ trưởng nhóm hoặc phó nhóm mới có quyền tạo nhắc hẹn (mã {code})"),
        161 => format!("Nhóm không còn tồn tại (mã {code})"),
        164 => format!("Bạn không còn là thành viên của nhóm này (mã {code})"),
        258 => format!("Nội dung nhắc hẹn quá dài (mã {code})"),
        -20017 => format!("Chỉ có thể tạo nhắc hẹn với người đã kết bạn (mã {code})"),
        -20018 => format!("Không thể tạo nhắc hẹn do cuộc trò chuyện đang bị chặn (mã {code})"),
        -20022 => format!("Không thể tạo nhắc hẹn cho cuộc trò chuyện này (mã {code})"),
        -20013 => match raw_msg.map(str::trim).filter(|m| !m.is_empty()) {
            Some(msg) => format!("Dữ liệu nhắc hẹn không hợp lệ: {msg} (mã {code})"),
            None => format!("Dữ liệu nhắc hẹn không hợp lệ hoặc thời gian quá sát hiện tại (mã {code})"),
        },
        _ => match raw_msg.map(str::trim).filter(|m| !m.is_empty()) {
            Some(msg) => format!("{msg} (mã {code})"),
            None => format!("Mã lỗi {code}"),
        },
    }
}

async fn post_reminder_across_hosts(
    session: &Session,
    hosts: &[String],
    path: &str,
    body: &Value,
) -> Result<Value> {
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/{}?{}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                    if code == 0 {
                        return Ok(dec);
                    }
                    let raw_msg = pick_str(&dec, &["error_message", "message"]);
                    return Err(anyhow::anyhow!(
                        "{}",
                        format_reminder_board_error(code, raw_msg.as_deref())
                    ));
                }
                last_err = Some(anyhow::anyhow!(
                    "Phản hồi không hợp lệ từ máy chủ cho {clean_path}"
                ));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err
        .unwrap_or_else(|| anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}")))
}

pub async fn create_reminder(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    title: &str,
    start_time_ms: i64,
    repeat: i32,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        anyhow::bail!("Nội dung nhắc hẹn không được để trống");
    }
    let clamped_repeat = repeat.clamp(0, 3);
    let req_now_ms = crate::session::server_now_ms();
    let normalized_start = validate_reminder_start_time(start_time_ms, req_now_ms, 0)?;
    let hosts = group_board_service_hosts(session);
    let resp = if is_group_reminder_target(thread_id, kind) {
        let clean_gid = clean_group_id(thread_id);
        if clean_gid.is_empty() {
            anyhow::bail!("Không xác định được nhóm để tạo nhắc hẹn");
        }
        let body = build_group_reminder_body(
            clean_gid,
            clean_title,
            normalized_start,
            clamped_repeat,
            &session.imei,
        );
        post_reminder_across_hosts(session, &hosts, GROUP_REMINDER_CREATE_ENDPOINT, &body).await?
    } else {
        let to_uid = resolve_oneone_reminder_to_uid(session, thread_id, kind)?;
        let creator_uid = clean_uid(&session.profile.uid)
            .trim_start_matches(['u', 'U'])
            .trim()
            .to_string();
        if creator_uid.is_empty() {
            anyhow::bail!("Không xác định được tài khoản tạo nhắc hẹn (thiếu UID). Vui lòng tải lại phiên đăng nhập.");
        }
        let body = build_oneone_reminder_body(
            &to_uid,
            &creator_uid,
            clean_title,
            normalized_start,
            clamped_repeat,
            &session.imei,
        );
        post_reminder_across_hosts(session, &hosts, ONEONE_REMINDER_CREATE_ENDPOINT, &body).await?
    };

    let data = resp.get("data").unwrap_or(&resp);
    let reminder_id =
        pick_str(data, &["id", "reminderId", "topicId", "eventId"]).unwrap_or_default();
    let now_ms = data
        .get("createTime")
        .and_then(value_as_i64)
        .map(normalize_ts_ms)
        .filter(|&t| t > 0)
        .unwrap_or_else(crate::session::server_now_ms);
    let msg_id = if !reminder_id.is_empty() {
        format!("rem-{reminder_id}")
    } else {
        format!("rem-{now_ms}")
    };
    let meta = json!({
        "id": reminder_id,
        "title": clean_title,
        "startTime": normalized_start,
        "repeat": clamped_repeat,
        "reminderId": reminder_id,
    })
    .to_string();
    Ok(MessageDto {
        msg_id,
        cli_msg_id: None,
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".to_string(),
        text: format!("Nhắc hẹn: {clean_title}"),
        msg_type: "chat.reminder".to_string(),
        ts: now_ms,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!("teza-reminder:{meta}")),
        ..Default::default()
    })
}

/// All 5 poll endpoints prefer `zpwServiceMap.group_poll` first, then `group`
/// (`tt-group-wpa.chat.zalo.me`), keeping `group_board` / `board` as secondary fallbacks.
fn poll_service_hosts(session: &Session) -> Vec<String> {
    let mut hosts = Vec::new();
    for h in session.domains.candidates("group_poll") {
        push_unique_host(&mut hosts, &h);
    }
    for h in session.domains.candidates("group") {
        push_unique_host(&mut hosts, &h);
    }
    if let Some(svc) = crate::endpoints::service("group") {
        push_unique_host(&mut hosts, svc);
    }
    for h in session.domains.candidates("group_board") {
        push_unique_host(&mut hosts, &h);
    }
    push_unique_host(&mut hosts, crate::endpoints::GROUP_BOARD);
    push_unique_host(&mut hosts, crate::endpoints::BOARD);
    hosts
}

#[allow(clippy::too_many_arguments)]
fn build_create_poll_body(
    clean_gid: &str,
    clean_q: &str,
    clean_opts: &[String],
    expired_time_ms: i64,
    allow_multi: bool,
    allow_add_option: bool,
    is_anonymous: bool,
    imei: &str,
) -> Value {
    let normalized_expiry = if expired_time_ms > 0 {
        normalize_ts_ms(expired_time_ms)
    } else {
        0
    };
    obj(&[
        ("group_id", json!(clean_gid)),
        ("question", json!(clean_q)),
        ("options", json!(clean_opts)),
        ("expired_time", json!(normalized_expiry)),
        ("pinAct", json!(false)),
        ("allow_multi_choices", json!(allow_multi)),
        ("allow_add_new_option", json!(allow_add_option)),
        ("is_hide_vote_preview", json!(false)),
        ("is_anonymous", json!(is_anonymous)),
        ("poll_type", json!(0)),
        ("src", json!(1)),
        ("imei", json!(imei)),
    ])
}

fn build_poll_detail_body(poll_id: i64, imei: &str) -> Value {
    obj(&[("poll_id", json!(poll_id)), ("imei", json!(imei))])
}

fn build_vote_poll_body(poll_id: i64, option_ids: &[i64], imei: &str) -> Value {
    obj(&[
        ("poll_id", json!(poll_id)),
        ("option_ids", json!(option_ids)),
        ("imei", json!(imei)),
    ])
}

fn build_add_poll_options_body(
    poll_id: i64,
    new_options: &[String],
    voted_option_ids: &[i64],
) -> Result<Value> {
    let clean_opts: Vec<String> = new_options
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean_opts.is_empty() {
        anyhow::bail!("Vui lòng nhập ít nhất 1 lựa chọn mới");
    }
    let opts_json: Vec<Value> = clean_opts
        .iter()
        .map(|opt| json!({ "content": opt, "voted": true }))
        .collect();
    let encoded_opts = serde_json::to_string(&opts_json)?;
    Ok(obj(&[
        ("poll_id", json!(poll_id)),
        ("new_options", json!(encoded_opts)),
        ("voted_option_ids", json!(voted_option_ids)),
    ]))
}

fn build_lock_poll_body(poll_id: i64, imei: &str) -> Value {
    obj(&[("poll_id", json!(poll_id)), ("imei", json!(imei))])
}

/// Merge an incoming (possibly partial, e.g. `/api/poll/vote` options-only or sparse
/// message payload with empty options) `PollDto` into an existing `PollDto` without
/// wiping question/flags metadata or re-opening a locked poll.
pub fn merge_poll_dto(existing: &PollDto, incoming: &PollDto) -> PollDto {
    let incoming_has_real_question = !incoming.question.trim().is_empty()
        && incoming.question.trim() != "Bình chọn"
        && !is_poll_activity_text(&incoming.question);
    let existing_has_real_question = !existing.question.trim().is_empty()
        && existing.question.trim() != "Bình chọn"
        && !is_poll_activity_text(&existing.question);
    let is_partial = (!incoming_has_real_question && existing_has_real_question)
        || (incoming.options.is_empty() && !existing.options.is_empty());

    let poll_id = if incoming.poll_id > 0 {
        incoming.poll_id
    } else {
        existing.poll_id
    };
    let question = if incoming_has_real_question {
        incoming.question.clone()
    } else if existing_has_real_question {
        existing.question.clone()
    } else if !incoming.question.trim().is_empty() && !is_poll_activity_text(&incoming.question) {
        incoming.question.clone()
    } else {
        "Bình chọn".to_string()
    };
    let options = if !incoming.options.is_empty() {
        incoming
            .options
            .iter()
            .map(|inc| {
                let mut merged = inc.clone();
                if merged.voters.is_empty() {
                    if let Some(ex) = existing.options.iter().find(|o| o.id == inc.id) {
                        if !ex.voters.is_empty() && inc.votes == ex.votes {
                            merged.voters = ex.voters.clone();
                        }
                    }
                }
                merged
            })
            .collect()
    } else {
        existing.options.clone()
    };
    let expired_time = if incoming.expired_time > 0 {
        incoming.expired_time
    } else {
        existing.expired_time
    };
    // Closing/locking a poll is irreversible on Zalo; history re-sync of an older creation
    // payload with `closed: false` must never re-open an already locked poll.
    let closed = existing.closed || incoming.closed;

    if is_partial {
        PollDto {
            poll_id,
            question,
            options,
            allow_multi: existing.allow_multi || incoming.allow_multi,
            allow_add_option: existing.allow_add_option || incoming.allow_add_option,
            is_anonymous: existing.is_anonymous || incoming.is_anonymous,
            expired_time,
            closed,
        }
    } else {
        PollDto {
            poll_id,
            question,
            options,
            allow_multi: incoming.allow_multi,
            allow_add_option: incoming.allow_add_option,
            is_anonymous: incoming.is_anonymous,
            expired_time,
            closed,
        }
    }
}

pub fn parse_poll_dto(resp: &Value, fallback_poll_id: i64) -> Option<PollDto> {
    if let Some(data_owned) = resp.get("data").and_then(unwrap_json_field) {
        if let Some(inner_data) = data_owned.get("data").and_then(unwrap_json_field) {
            if let Some(dto) = parse_poll_value(&inner_data, fallback_poll_id) {
                return Some(dto);
            }
        }
        if let Some(dto) = parse_poll_value(&data_owned, fallback_poll_id) {
            return Some(dto);
        }
    }
    parse_poll_value(resp, fallback_poll_id)
}

#[allow(clippy::too_many_arguments)]
pub async fn create_poll(
    session: &Session,
    group_id: &str,
    question: &str,
    options: &[String],
    expired_time_ms: i64,
    allow_multi: bool,
    allow_add_option: bool,
    is_anonymous: bool,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id);
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_q = question.trim();
    if clean_q.is_empty() {
        anyhow::bail!("Câu hỏi bình chọn không được để trống");
    }
    let clean_opts: Vec<String> = options
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean_opts.len() < 2 {
        anyhow::bail!("Cần ít nhất 2 lựa chọn để tạo bình chọn");
    }

    let body = build_create_poll_body(
        clean_gid,
        clean_q,
        &clean_opts,
        expired_time_ms,
        allow_multi,
        allow_add_option,
        is_anonymous,
        &session.imei,
    );
    let hosts = poll_service_hosts(session);

    let resp = post_form_across_hosts(session, &hosts, "api/poll/create", &body).await?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    let normalized_expiry = if expired_time_ms > 0 {
        normalize_ts_ms(expired_time_ms)
    } else {
        0
    };
    let build_local_fallback = |poll_id: i64| PollDto {
        poll_id,
        question: clean_q.to_string(),
        options: clean_opts
            .iter()
            .enumerate()
            .map(|(i, c)| PollOptionDto {
                id: (i + 1) as i64,
                content: c.clone(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            })
            .collect(),
        allow_multi,
        allow_add_option,
        is_anonymous,
        expired_time: normalized_expiry,
        closed: false,
    };

    let poll = match parse_poll_dto(&resp, 0) {
        Some(mut parsed) if parsed.poll_id > 0 => {
            if parsed.options.is_empty() {
                match get_poll_detail(session, parsed.poll_id).await {
                    Ok(detail) if !detail.options.is_empty() => detail,
                    Err(e) if is_expired_err(&e) => return Err(e),
                    _ => {
                        let base = build_local_fallback(parsed.poll_id);
                        merge_poll_dto(&base, &parsed)
                    }
                }
            } else {
                if parsed.question == "Bình chọn" && clean_q != "Bình chọn" {
                    parsed.question = clean_q.to_string();
                }
                parsed
            }
        }
        _ => build_local_fallback(now_ms),
    };

    let poll_json = serde_json::to_string(&poll)?;
    Ok(MessageDto {
        msg_id: format!("poll-{}", poll.poll_id),
        cli_msg_id: None,
        thread_id: group_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".to_string(),
        text: format!("Bình chọn: {}", poll.question),
        msg_type: "chat.poll".to_string(),
        ts: now_ms,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!("teza-poll:{poll_json}")),
        ..Default::default()
    })
}

const POLL_DETAIL_ENDPOINT: &str = "api/poll/detail";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PollDetailAttempt {
    Get,
    PostFormFallback,
}

const POLL_DETAIL_PRIMARY_METHOD: PollDetailAttempt = PollDetailAttempt::Get;

fn should_fallback_poll_detail_to_post(err: &anyhow::Error) -> bool {
    matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Http { status: 405, .. })
    )
}

async fn request_poll_detail_with_method(
    session: &Session,
    hosts: &[String],
    body: &Value,
    method: PollDetailAttempt,
) -> Result<Value> {
    match method {
        PollDetailAttempt::Get => get_across_hosts(session, hosts, POLL_DETAIL_ENDPOINT, body).await,
        PollDetailAttempt::PostFormFallback => {
            post_form_across_hosts(session, hosts, POLL_DETAIL_ENDPOINT, body).await
        }
    }
}

pub async fn get_poll_detail(session: &Session, poll_id: i64) -> Result<PollDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    if poll_id <= 0 {
        anyhow::bail!("Mã bình chọn không hợp lệ");
    }
    let body = build_poll_detail_body(poll_id, &session.imei);
    let hosts = poll_service_hosts(session);
    let resp = match request_poll_detail_with_method(
        session,
        &hosts,
        &body,
        POLL_DETAIL_PRIMARY_METHOD,
    )
    .await
    {
        Ok(v) => v,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(get_err) if should_fallback_poll_detail_to_post(&get_err) => {
            match request_poll_detail_with_method(
                session,
                &hosts,
                &body,
                PollDetailAttempt::PostFormFallback,
            )
            .await
            {
                Ok(v) => v,
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => return Err(get_err),
            }
        }
        Err(get_err) => return Err(get_err),
    };
    parse_poll_dto(&resp, poll_id).ok_or_else(|| anyhow::anyhow!("Không đọc được dữ liệu bình chọn"))
}

pub async fn vote_poll(
    session: &Session,
    poll_id: i64,
    option_ids: &[i64],
) -> Result<PollDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    if poll_id <= 0 {
        anyhow::bail!("Mã bình chọn không hợp lệ");
    }
    let body = build_vote_poll_body(poll_id, option_ids, &session.imei);
    let hosts = poll_service_hosts(session);
    let resp = match get_across_hosts(session, &hosts, "api/poll/vote", &body).await {
        Ok(v) => v,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(get_err) => match post_form_across_hosts(session, &hosts, "api/poll/vote", &body).await
        {
            Ok(v) => v,
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(_) => return Err(get_err),
        },
    };
    let voted_partial = parse_poll_dto(&resp, poll_id);
    // `/api/poll/vote` only returns `{ options: [...] }` without question/flags metadata.
    // Always fetch fresh detail so metadata is never wiped.
    match get_poll_detail(session, poll_id).await {
        Ok(detail) => {
            if detail.options.is_empty() {
                if let Some(partial) = voted_partial.as_ref().filter(|p| !p.options.is_empty()) {
                    return Ok(merge_poll_dto(&detail, partial));
                }
            }
            Ok(detail)
        }
        Err(e) if is_expired_err(&e) => Err(e),
        Err(detail_err) => voted_partial
            .filter(|p| !p.options.is_empty())
            .ok_or(detail_err),
    }
}

pub async fn add_poll_options(
    session: &Session,
    poll_id: i64,
    new_options: &[String],
    voted_option_ids: &[i64],
) -> Result<PollDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    if poll_id <= 0 {
        anyhow::bail!("Mã bình chọn không hợp lệ");
    }
    let body = build_add_poll_options_body(poll_id, new_options, voted_option_ids)?;
    let hosts = poll_service_hosts(session);
    let resp = match get_across_hosts(session, &hosts, "api/poll/option/add", &body).await {
        Ok(v) => v,
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(get_err) => {
            match post_form_across_hosts(session, &hosts, "api/poll/option/add", &body).await {
                Ok(v) => v,
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => return Err(get_err),
            }
        }
    };
    let added_partial = parse_poll_dto(&resp, poll_id);
    match get_poll_detail(session, poll_id).await {
        Ok(detail) => {
            if detail.options.is_empty() {
                if let Some(partial) = added_partial.as_ref().filter(|p| !p.options.is_empty()) {
                    return Ok(merge_poll_dto(&detail, partial));
                }
            }
            Ok(detail)
        }
        Err(e) if is_expired_err(&e) => Err(e),
        Err(detail_err) => added_partial
            .filter(|p| !p.options.is_empty())
            .ok_or(detail_err),
    }
}

pub async fn lock_poll(session: &Session, poll_id: i64) -> Result<PollDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    if poll_id <= 0 {
        anyhow::bail!("Mã bình chọn không hợp lệ");
    }
    let body = build_lock_poll_body(poll_id, &session.imei);
    let hosts = poll_service_hosts(session);
    let resp = post_form_across_hosts(session, &hosts, "api/poll/end", &body).await?;
    match get_poll_detail(session, poll_id).await {
        Ok(mut detail) => {
            detail.closed = true;
            Ok(detail)
        }
        Err(e) if is_expired_err(&e) => Err(e),
        Err(detail_err) => {
            if let Some(mut partial) = parse_poll_dto(&resp, poll_id) {
                partial.closed = true;
                Ok(partial)
            } else {
                Err(detail_err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn apply_last_msgs_resolves_incoming_partner_normalizes_ts_and_sorts_newest_first() {
        let mut threads = vec![
            ThreadDto {
                id: "cloud-1".into(),
                title: "Cloud".into(),
                avatar: String::new(),
                kind: ThreadKind::Cloud,
                last_preview: String::new(),
                last_ts: 1_700_000_010_000,
                unread_count: 0,
                is_pinned: true,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "friend-a".into(),
                title: "Friend A".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: "old".into(),
                last_ts: 1_700_000_000_000,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "888111".into(),
                title: "Group 1".into(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: String::new(),
                last_ts: 1_700_000_020_000,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
        ];

        let last_msgs = json!({
            "data": {
                "msgs": [
                    {
                        "uidFrom": "friend-a",
                        "idTo": "me-999",
                        "content": "Tin nhan moi nhat tu Friend A",
                        "ts": "1700000050"
                    },
                    {
                        "uidFrom": "stranger-b",
                        "idTo": "me-999",
                        "dName": "Stranger B",
                        "content": "Chao ban",
                        "ts": 1_700_000_030_000_i64
                    }
                ],
                "groupMsgs": [
                    {
                        "grid": "g888111",
                        "uidFrom": "member-1",
                        "dName": "An",
                        "content": "Tin nhom cu hon",
                        "ts": 1_700_000_025_000_i64
                    }
                ]
            }
        });

        apply_last_msgs_to_threads(&mut threads, &last_msgs, "me-999", "cloud-1");

        // Pinned cloud-1 stays above read unpinned threads; unpinned sort newest first
        let ids: Vec<&str> = threads.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["cloud-1", "friend-a", "stranger-b", "888111"]);
        assert_eq!(threads[1].last_ts, 1_700_000_050_000);
        assert_eq!(threads[1].last_preview, "Tin nhan moi nhat tu Friend A");
        assert_eq!(threads[3].last_preview, "An: Tin nhom cu hon");
        assert!(!threads.iter().any(|t| t.id == "me-999"));

        // Unread thread keeps timestamp position (does not jump above pinned or newer threads)
        threads[3].unread_count = 2;
        sort_threads_by_recent(&mut threads);
        let ids_after_unread: Vec<&str> = threads.iter().map(|t| t.id.as_str()).collect();
        // Zalo sort order: pinned threads first, then newest timestamp regardless of unread badge
        assert_eq!(ids_after_unread, vec!["cloud-1", "friend-a", "stranger-b", "888111"]);
    }

    #[test]
    fn outgoing_never_marks_unread_and_group_sender_uid_resolves_name() {
        let mut threads = vec![
            ThreadDto {
                id: "111222333".into(),
                title: "Minh Anh".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 2,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "999888777".into(),
                title: "Nhom Du An".into(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
        ];

        let last_msgs = json!({
            "data": {
                "msgs": [
                    {
                        "uidFrom": "555666777",
                        "idTo": "111222333",
                        "content": "Tin toi vua gui",
                        "unread": 3,
                        "ts": 1_700_000_090_000_i64
                    }
                ],
                "groupMsgs": [
                    {
                        "grid": "999888777",
                        "uidFrom": "111222333",
                        "content": "Da xong phan API",
                        "ts": 1_700_000_080_000_i64
                    }
                ]
            }
        });

        apply_last_msgs_to_threads(&mut threads, &last_msgs, "555666777", "");

        let direct = threads.iter().find(|t| t.id == "111222333").unwrap();
        assert_eq!(direct.unread_count, 0);
        assert_eq!(direct.last_preview, "Bạn: Tin toi vua gui");

        let grp = threads.iter().find(|t| t.id == "999888777").unwrap();
        assert_eq!(grp.last_preview, "Minh Anh: Da xong phan API");
    }

    #[test]
    fn extract_history_helpers_support_group_msgs_and_filtered_flag() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "groupMsgs": [
                    { "msgId": "g1", "uidFrom": "u1", "idTo": "grp1", "content": "Hello", "ts": 1_700_000_001_000_i64 }
                ],
                "isFiltered": 1,
                "hasMore": false
            }
        });
        let items = extract_history_items(&resp).unwrap();
        assert_eq!(items.len(), 1);
        assert!(extract_history_has_more(&resp, items.len()));

        let end_resp = json!({
            "error_code": -69,
            "error_message": "End of history",
            "data": { "msgs": [] }
        });
        assert!(extract_history_items(&end_resp).unwrap().is_empty());
        assert!(!extract_history_has_more(&end_resp, 0));

        // Direct / stranger UIDs without cloud-message buckets return code 10002 ("Successful.").
        let no_bucket_resp = json!({
            "error_code": 10002,
            "error_message": "Successful.",
            "data": ""
        });
        assert!(extract_history_items(&no_bucket_resp).unwrap().is_empty());
        assert!(!extract_history_has_more(&no_bucket_resp, 0));
        let page = parse_remote_history_page(&no_bucket_resp, "1161481530544789589", "999", "", false, None).unwrap();
        assert!(page.messages.is_empty());
        assert!(!page.has_more);
        assert_eq!(page.error_code, 10002);

        // Real server errors and expired session codes must still surface as Err.
        let server_err = json!({
            "error_code": 500,
            "error_message": "Internal error"
        });
        assert!(extract_history_items(&server_err).is_err());
        let expired_err = json!({
            "error_code": -102,
            "error_message": "Session expired"
        });
        assert!(is_expired_err(&extract_history_items(&expired_err).unwrap_err()));
    }

    #[test]
    fn remote_label_and_archived_endpoints_and_stranger_cooldown_work() {
        let label_path = build_remote_labels_path_and_query("zpw_ver=663&zpw_type=30", "ENC1");
        assert_eq!(
            label_path,
            "/api/convlabel/get?zpw_ver=663&zpw_type=30&params=ENC1"
        );

        let archived_body = build_archived_chat_list_body("imei-test");
        assert_eq!(archived_body["version"], json!(1));
        assert_eq!(archived_body["imei"], json!("imei-test"));
        let archived_path =
            build_archived_chat_list_path_and_query("zpw_ver=663&zpw_type=30", "ENC2");
        assert_eq!(
            archived_path,
            "/api/archivedchat/list?zpw_ver=663&zpw_type=30&params=ENC2"
        );

        let t0 = Instant::now();
        clear_stranger_history_miss("u_cache_test", "stranger_1");
        assert!(!is_stranger_history_miss_cached("u_cache_test", "stranger_1", t0));
        record_stranger_history_miss("u_cache_test", "stranger_1", t0);
        assert!(is_stranger_history_miss_cached(
            "u_cache_test",
            "stranger_1",
            t0 + Duration::from_secs(60)
        ));
        assert!(!is_stranger_history_miss_cached(
            "u_cache_test",
            "stranger_1",
            t0 + STRANGER_HISTORY_MISS_TTL + Duration::from_secs(1)
        ));
    }

    #[test]
    fn normalize_vn_phone_and_parse_profile_work() {
        assert_eq!(normalize_vn_phone("0912 345 678").unwrap(), "84912345678");
        assert_eq!(normalize_vn_phone("+84-912-345-678").unwrap(), "84912345678");
        assert_eq!(normalize_vn_phone("912345678").unwrap(), "84912345678");
        assert!(normalize_vn_phone("abc123").is_err());
        assert!(normalize_vn_phone("0123").is_err());

        let resp = json!({
            "error_code": 0,
            "data": {
                "userId": "778899",
                "displayName": "Le Thi Hoa",
                "zaloName": "Hoa Le",
                "avatar": "//ava.zdn.vn/hoa.jpg",
                "sdob": "01/05/1995",
                "gender": 1,
                "isFr": 0
            }
        });
    let prof = parse_phone_profile_response(&resp, "84912345678", "999").unwrap();
    assert_eq!(prof.uid, "778899");
    assert_eq!(prof.display_name, "Le Thi Hoa");
    assert_eq!(prof.phone_number, "84912345678");
    assert_eq!(prof.sdob, "01/05/1995");
    assert_eq!(prof.gender, Some(1));
    assert_eq!(prof.is_friend, Some(false));
    assert!(!prof.is_self);

    let not_found = json!({ "error_code": 216, "error_message": "Not found" });
    assert!(parse_phone_profile_response(&not_found, "84912345678", "999").is_err());
    }

    #[test]
    fn parse_pinned_board_response_extracts_embedded_params_and_messages() {
        let mut names = HashMap::new();
        names.insert("1001".to_string(), "Minh".to_string());
        let resp = json!({
            "error_code": 0,
            "data": {
                "items": [
                    {
                        "id": "board-1",
                        "creatorId": "1001",
                        "createTime": 1_700_000_050_000_i64,
                        "params": "{\"clientMsgId\":\"m-pin-1\",\"msgId\":\"m-pin-1\",\"senderUid\":\"1001\",\"title\":\"Hop luc 14h\"}"
                    },
                    {
                        "msgId": "m-pin-2",
                        "uidFrom": "1002",
                        "dName": "Lan",
                        "content": "Ban doc moi",
                        "msgType": "chat.text",
                        "ts": 1_700_000_060_000_i64
                    }
                ]
            }
        });
        let pins = parse_pinned_board_response(&resp, "grp-9", "9999", "", true, &names);
        assert_eq!(pins.len(), 2);
        assert_eq!(pins[0].msg_id, "m-pin-1");
        assert_eq!(pins[0].sender_name, "Minh");
        assert_eq!(pins[0].text, "Hop luc 14h");
        assert!(pins[0].is_pinned);
        assert_eq!(pins[1].msg_id, "m-pin-2");
        assert_eq!(pins[1].sender_name, "Lan");
    }

    #[test]
    fn parse_remote_labels_response_parses_stringified_label_data() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "labelData": "[{\"id\":1,\"text\":\"Khach hang\",\"color\":\"#CFA13A\",\"conversations\":[\"12345\",\"g998877\",\"12345\"]},{\"labelId\":\"work\",\"labelName\":\"Cong viec\",\"conversations\":\"[\\\"555\\\"]\"}]"
            }
        });
        let folders = parse_remote_labels_response(&resp);
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0].id, "label-1");
        assert_eq!(folders[0].name, "Khach hang");
        assert_eq!(folders[0].thread_ids, vec!["12345", "998877"]);
        assert_eq!(folders[0].remote_label_id.as_deref(), Some("1"));
        assert_eq!(folders[1].id, "label-work");
        assert_eq!(folders[1].thread_ids, vec!["555"]);
    }

    #[test]
    fn group_info_has_member_checks_creator_admins_and_mem_ver_list() {
        let info = json!({
            "creatorId": "1001",
            "adminIds": ["2002"],
            "memVerList": ["3003_1", "4004_0"]
        });
        assert!(group_info_has_member(&info, "1001"));
        assert!(group_info_has_member(&info, "2002"));
        assert!(group_info_has_member(&info, "3003"));
        assert!(group_info_has_member(&info, "4004_9"));
        assert!(!group_info_has_member(&info, "9999"));
        assert!(!group_info_has_member(&info, ""));
    }

    #[test]
    fn parse_add_group_members_handles_error_and_pending() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "errorMembers": ["u2"],
                "pendingMembers": [{ "uid": "u3" }]
            }
        });
        let req = vec!["u1".to_string(), "u2".to_string(), "u3".to_string()];
        let out = parse_add_group_members_response(&resp, &req);
        assert_eq!(out.added, vec!["u1"]);
        assert_eq!(out.failed, vec!["u2"]);
        assert_eq!(out.pending, vec!["u3"]);
    }

    #[test]
    fn parse_poll_dto_extracts_options_and_flags() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "poll_id": 5511_i64,
                "question": "Cuối tuần đi đâu?",
                "allow_multi_choices": true,
                "allow_add_new_option": false,
                "is_anonymous": true,
                "expired_time": 1700010000_i64,
                "closed": false,
                "options": [
                    { "option_id": 10, "content": "Đà Lạt", "total_vote": 4, "voted": false },
                    { "option_id": 11, "content": "Vũng Tàu", "total_vote": 2, "voted": true }
                ]
            }
        });
        let dto = parse_poll_dto(&resp, 0).unwrap();
        assert_eq!(dto.poll_id, 5511);
        assert_eq!(dto.question, "Cuối tuần đi đâu?");
        assert!(dto.allow_multi);
        assert!(!dto.allow_add_option);
        assert!(dto.is_anonymous);
        assert_eq!(dto.expired_time, 1_700_010_000_000);
        assert_eq!(dto.options[0].votes, 4);
        assert!(dto.options[1].voted);
    }

    #[test]
    fn parse_pinned_board_response_filters_empty_and_external_link_urls() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "items": [
                    {
                        "id": "b-empty",
                        "creatorId": "1001",
                        "createTime": 1_700_000_050_000_i64,
                        "params": "{\"msgId\":\"pin-bad-url\",\"title\":\"Ghi chú\",\"href\":\"http://evil.example/a.png\"}"
                    },
                    {
                        "id": "b-link",
                        "creatorId": "1001",
                        "createTime": 1_700_000_051_000_i64,
                        "params": "{\"msgId\":\"pin-link\",\"msgType\":\"chat.link\",\"title\":\"Link ngoài\",\"href\":\"https://vnexpress.net/bai-1\"}"
                    }
                ]
            }
        });
        let pins = parse_pinned_board_response(&resp, "grp-9", "9999", "", true, &HashMap::new());
        assert_eq!(pins.len(), 2);
        assert!(pins[0].attachment_url.is_none());
        assert!(pins[1].attachment_url.is_none());
    }

    #[test]
    fn parse_pinned_board_response_unwraps_zalo_group_board_entries_and_filters_unpinned_items() {
        let mut names = HashMap::new();
        names.insert("100".to_string(), "Nguyễn Văn A".to_string());
        names.insert("200".to_string(), "Trần Thị B".to_string());

        let resp = json!({
            "error_code": 0,
            "data": {
                "items": [
                    {
                        "boardType": 2,
                        "data": {
                            "id": "topic-pin-1",
                            "type": 2,
                            "creatorId": "100_0",
                            "createTime": 1_760_000_100_i64,
                            "params": "{\"global_msg_id\":\"777001\",\"client_msg_id\":\"1760000100123\",\"senderUid\":\"200_0\",\"senderName\":\"Trần Thị B\",\"title\":\"Thông báo họp sáng thứ Hai\",\"msg_type\":\"chat.text\"}"
                        }
                    },
                    {
                        "boardType": 2,
                        "data": {
                            "id": "topic-pin-photo",
                            "type": 2,
                            "creatorId": "100_0",
                            "createTime": 1_760_000_110_i64,
                            "params": "{\"global_msg_id\":\"0\",\"client_msg_id\":\"1760000110555\",\"senderUid\":\"100_0\",\"title\":\"\",\"msg_type\":\"chat.photo\"}"
                        }
                    },
                    {
                        "boardType": 1,
                        "data": {
                            "id": "note-pinned",
                            "type": 0,
                            "isPin": 1,
                            "creatorId": "100_0",
                            "createTime": 1_760_000_120_i64,
                            "params": "{\"title\":\"Nội quy nhóm\"}"
                        }
                    },
                    {
                        "boardType": 1,
                        "data": {
                            "id": "rem-unpinned",
                            "type": 0,
                            "startTime": 1_800_000_000_i64,
                            "creatorId": "100_0",
                            "createTime": 1_760_000_130_i64,
                            "params": "{\"title\":\"Nhắc hẹn không ghim\"}"
                        }
                    },
                    {
                        "boardType": 2,
                        "data": {
                            "id": "topic-unpinned-explicit",
                            "type": 2,
                            "isPin": 0,
                            "creatorId": "100_0",
                            "createTime": 1_760_000_140_i64,
                            "params": "{\"global_msg_id\":\"777099\",\"title\":\"Đã bỏ ghim\"}"
                        }
                    },
                    {
                        "boardType": 3,
                        "data": {
                            "poll_id": 9988,
                            "question": "Trưa nay ăn gì?",
                            "creator": "200",
                            "created_time": 1_760_000_150_i64
                        }
                    }
                ]
            }
        });

        let pins = parse_pinned_board_response(&resp, "g554433", "999", "", true, &names);
        assert_eq!(pins.len(), 3);

        assert_eq!(pins[0].msg_id, "777001");
        assert_eq!(pins[0].cli_msg_id.as_deref(), Some("1760000100123"));
        assert_eq!(pins[0].sender_id, "200");
        assert_eq!(pins[0].sender_name, "Trần Thị B");
        assert_eq!(pins[0].text, "Thông báo họp sáng thứ Hai");
        assert_eq!(pins[0].ts, 1_760_000_100_000);
        assert!(pins[0].is_pinned);

        assert_eq!(pins[1].msg_id, "1760000110555");
        assert_eq!(pins[1].sender_id, "100");
        assert_eq!(pins[1].sender_name, "Nguyễn Văn A");
        assert_eq!(pins[1].text, "[Hình ảnh]");

        assert_eq!(pins[2].msg_id, "note-pinned");
        assert_eq!(pins[2].sender_id, "100");
        assert_eq!(pins[2].text, "Nội quy nhóm");
    }

    #[test]
    fn parse_pinned_board_response_handles_friendboard_and_group_profile_pin_topics() {
        let friendboard_resp = json!({
            "error_code": 0,
            "data": {
                "version": 7,
                "data": [
                    {
                        "id": "fb-1",
                        "type": 2,
                        "creatorId": "300_0",
                        "createTime": 1_760_000_200_i64,
                        "params": "{\"global_msg_id\":\"888111\",\"client_msg_id\":\"1760000200999\",\"senderUid\":\"300_0\",\"senderName\":\"Hải\",\"title\":\"Số tài khoản 123456\",\"msg_type\":\"chat.text\"}"
                    }
                ]
            }
        });
        let direct_pins =
            parse_pinned_board_response(&friendboard_resp, "300", "999", "999", false, &HashMap::new());
        assert_eq!(direct_pins.len(), 1);
        assert_eq!(direct_pins[0].msg_id, "888111");
        assert_eq!(direct_pins[0].cli_msg_id.as_deref(), Some("1760000200999"));
        assert_eq!(direct_pins[0].sender_id, "300");
        assert_eq!(direct_pins[0].text, "Số tài khoản 123456");

        let group_profile_resp = json!({
            "data": {
                "groupId": "554433",
                "extraInfo": "{\"pinTopics\":[{\"id\":\"tp-profile-1\",\"type\":2,\"creatorId\":\"400_0\",\"createTime\":1760000300,\"params\":\"{\\\"global_msg_id\\\":\\\"999111\\\",\\\"title\\\":\\\"Ghim từ getmg-v2\\\"}\"}]}"
            }
        });
        let profile_pins = parse_pinned_board_response(
            &group_profile_resp,
            "g554433",
            "999",
            "",
            true,
            &HashMap::new(),
        );
        assert_eq!(profile_pins.len(), 1);
        assert_eq!(profile_pins[0].msg_id, "999111");
        assert_eq!(profile_pins[0].sender_id, "400");
        assert_eq!(profile_pins[0].text, "Ghim từ getmg-v2");
    }

    #[test]
    fn parse_unread_marks_response_handles_nested_string_empty_and_unknown_schema() {
        let nested_resp = json!({
            "error_code": 0,
            "data": {
                "data": "{\"convsUser\":[{\"id\":\"111\",\"ts\":\"1700\"},\"222\"],\"convsGroup\":[{\"id\":\"g888111\"},\"group_888222\"]}",
                "status": 1
            }
        });
        let parsed = parse_unread_marks_response(&nested_resp).unwrap();
        assert!(parsed.contains("111"));
        assert!(parsed.contains("222"));
        assert!(parsed.contains("888111"));
        assert!(parsed.contains("888222"));
        assert_eq!(parsed.len(), 4);

        let empty_valid = json!({
            "error_code": 0,
            "data": { "convsUser": [], "convsGroup": [] }
        });
        let parsed_empty = parse_unread_marks_response(&empty_valid).unwrap();
        assert!(parsed_empty.is_empty());

        let err_resp = json!({
            "error_code": -1,
            "data": { "convsUser": [], "convsGroup": [] }
        });
        assert!(parse_unread_marks_response(&err_resp).is_none());

        let unknown_schema = json!({
            "error_code": 0,
            "data": { "unexpected": true }
        });
        assert!(parse_unread_marks_response(&unknown_schema).is_none());
    }

    #[test]
    fn apply_last_msgs_extracts_explicit_read_state_and_merges_unread_marks() {
        let mut threads = vec![
            ThreadDto {
                id: "u-read-explicit".into(),
                title: "A".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 2,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "u-seen-bool".into(),
                title: "B".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 1,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "u-unknown".into(),
                title: "C".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "u-no-last-msg".into(),
                title: "D".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
        ];

        let last_msgs = json!({
            "data": {
                "msgs": [
                    {
                        "uidFrom": "u-read-explicit",
                        "idTo": "me-1",
                        "content": "hello",
                        "ts": 1_700_000_010_000_i64,
                        "unreadCount": 0
                    },
                    {
                        "uidFrom": "u-seen-bool",
                        "idTo": "me-1",
                        "content": "seen already",
                        "ts": 1_700_000_020_000_i64,
                        "seen": true
                    },
                    {
                        "uidFrom": "u-unknown",
                        "idTo": "me-1",
                        "content": "no unread field",
                        "ts": 1_700_000_030_000_i64
                    }
                ]
            }
        });

        let mut known = apply_last_msgs_to_threads_with_read_state(
            &mut threads,
            &last_msgs,
            "me-1",
            "",
            &HashMap::new(),
        );
        assert!(known.contains("u-read-explicit"));
        assert!(known.contains("u-seen-bool"));
        assert!(!known.contains("u-unknown"));
        assert!(!known.contains("u-no-last-msg"));
        assert_eq!(
            threads.iter().find(|t| t.id == "u-read-explicit").unwrap().unread_count,
            0
        );
        assert_eq!(
            threads.iter().find(|t| t.id == "u-seen-bool").unwrap().unread_count,
            0
        );

        let mut unread_marks = HashSet::new();
        unread_marks.insert("u-seen-bool".to_string());
        apply_unread_marks_to_threads(&mut threads, &unread_marks, &mut known);
        // Explicit manual unread mark overrides read state
        assert_eq!(
            threads.iter().find(|t| t.id == "u-seen-bool").unwrap().unread_count,
            1
        );
        assert!(known.contains("u-seen-bool"));
        // Explicit read state from get-last-msgs stays authoritative
        assert!(known.contains("u-read-explicit"));
        // Absence from get-unread-mark must NOT mark a thread with no explicit get-last-msgs
        // read/unread field as authoritative (prevents wiping normal incoming unread badges)
        assert!(!known.contains("u-unknown"));
        assert!(!known.contains("u-no-last-msg"));
    }

    #[test]
    fn build_seen_event_item_preserves_msg_type_with_text_fallback() {
        let photo = build_seen_event_item(
            "m-10",
            Some("c-10"),
            "u-1",
            "u-1",
            false,
            "chat.photo",
            1_700_000_010_000,
        );
        assert_eq!(photo["mt"], "chat.photo");
        assert_eq!(photo["cmi"], "c-10");
        assert_eq!(photo["gmi"], "m-10");
        assert_eq!(photo["si"], "u-1");
        assert_eq!(photo["di"], "0");
        assert_eq!(photo["st"], -1);
        assert_eq!(photo["at"], -1);
        assert_eq!(photo["cmd"], -1);
        assert_eq!(photo["ts"], 1_700_000_010_000_i64);

        let dm_infos = build_seen_event_msg_infos(photo, "u-1", false);
        assert_eq!(dm_infos["senderId"], "u-1");
        assert!(dm_infos.get("grid").is_none());
        let dm_body = build_seen_event_body(&dm_infos, "imei-seen");
        assert_eq!(dm_body["imei"], "imei-seen");
        assert!(dm_body["msgInfos"].as_str().is_some());

        let dm_text = build_seen_event_item(
            "m-12",
            Some("c-12"),
            "u-1",
            "u-1",
            false,
            "chat.text",
            1_700_000_020_000,
        );
        assert_eq!(dm_text["mt"], "webchat");
        assert_eq!(dm_text["st"], -1);
        assert_eq!(dm_text["at"], -1);
        assert_eq!(dm_text["cmd"], -1);

        let grp = build_seen_event_item("m-11", None, "u-2", "9001", true, "   ", 0);
        assert_eq!(grp["mt"], "webchat");
        assert_eq!(grp["cmi"], "m-11");
        assert_eq!(grp["gmi"], "m-11");
        assert_eq!(grp["si"], "u-2");
        assert_eq!(grp["di"], "9001");
        assert_eq!(grp["st"], -1);
        assert_eq!(grp["at"], -1);
        assert_eq!(grp["cmd"], -1);
        assert_eq!(grp["ts"], -1);

        let grp_infos = build_seen_event_msg_infos(grp, "9001", true);
        assert_eq!(grp_infos["grid"], "9001");
        assert!(grp_infos.get("senderId").is_none());
        let grp_body = build_seen_event_body(&grp_infos, "imei-seen");
        assert_eq!(grp_body["imei"], "imei-seen");

        let dm_url = build_seen_event_url(
            "https://tt-chat3-wpa.chat.zalo.me/",
            false,
            "zpw_ver=697&zpw_type=30",
        );
        assert_eq!(
            dm_url,
            "https://tt-chat3-wpa.chat.zalo.me/api/message/seenv2?zpw_ver=697&zpw_type=30"
        );
        assert!(!dm_url.contains("nretry"));

        let grp_url = build_seen_event_url(
            "https://tt-group-wpa.chat.zalo.me",
            true,
            "zpw_ver=697&zpw_type=30",
        );
        assert_eq!(
            grp_url,
            "https://tt-group-wpa.chat.zalo.me/api/group/seenv2?zpw_ver=697&zpw_type=30"
        );
        assert!(!grp_url.contains("nretry"));
    }

    #[test]
    fn build_conv_unread_mark_body_matches_zalo_add_and_remove_schemas() {
        let add_dm = build_conv_unread_mark_body("111", false, true, 1_700_000_000_000, "imei-1");
        let add_inner: Value = serde_json::from_str(add_dm["param"].as_str().unwrap()).unwrap();
        assert_eq!(add_inner["convsUser"][0]["id"], "111");
        assert_eq!(add_inner["convsUser"][0]["fromUid"], "0");
        assert_eq!(add_inner["convsUser"][0]["cliMsgId"], "1700000000000");
        assert_eq!(add_inner["convsGroup"].as_array().unwrap().len(), 0);
        assert_eq!(add_inner["imei"], "imei-1");

        let rm_grp = build_conv_unread_mark_body("888", true, false, 1_700_000_000_123, "imei-1");
        let rm_inner: Value = serde_json::from_str(rm_grp["param"].as_str().unwrap()).unwrap();
        assert_eq!(rm_inner["convsGroup"], json!(["888"]));
        assert_eq!(rm_inner["convsGroupData"][0]["id"], "888");
        assert_eq!(rm_inner["convsGroupData"][0]["ts"], 1_700_000_000_123_i64);
        assert_eq!(rm_inner["convsUser"].as_array().unwrap().len(), 0);
        assert_eq!(rm_inner["convsUserData"].as_array().unwrap().len(), 0);

        let seen_zero = json!({ "seenUids": "[\"0\"]" });
        assert_eq!(extract_last_msg_read_state(&seen_zero, false, "456"), (0, true));
    }

    #[test]
    fn protocol_service_hosts_excludes_profile_for_friend_endpoints() {
        let mut session = Session::new().unwrap();
        session.domains.friend = "https://tt-friend-wpa.chat.zalo.me".into();
        session.domains.profile = "https://tt-profile-wpa.chat.zalo.me".into();
        session.domains.group = "https://tt-group-wpa.chat.zalo.me".into();

        // `domains.candidates("friend")` includes `self.profile`, which would overwrite
        // real business errors on `/api/friend/*` if retried.
        let raw_candidates = session.domains.candidates("friend");
        assert!(raw_candidates.iter().any(|h| h == "https://tt-profile-wpa.chat.zalo.me"));

        let friend_hosts = protocol_service_hosts(&session, "friend");
        assert!(!friend_hosts.is_empty());
        assert!(friend_hosts.iter().any(|h| h == "https://tt-friend-wpa.chat.zalo.me"));
        assert!(!friend_hosts.iter().any(|h| h.contains("profile-wpa")));

        let group_hosts = protocol_service_hosts(&session, "group");
        assert!(group_hosts.iter().any(|h| h == "https://tt-group-wpa.chat.zalo.me"));
    }

    #[test]
    fn parse_sent_friend_requests_map_and_error_112_empty() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "111001": {
                    "userId": "111001",
                    "zaloName": "alice_acc",
                    "displayName": "Alice Nguyen",
                    "avatar": "//s160-ava-talk.zadn.vn/alice.jpg",
                    "fReqInfo": {
                        "message": "Chào Alice!",
                        "src": 30,
                        "time": 1_700_000_010_i64
                    }
                },
                "222002": {
                    "userId": "222002",
                    "zaloName": "bob_acc",
                    "displayName": "Bob Tran",
                    "avatar": "https://s160-ava-talk.zadn.vn/default",
                    "fReqInfo": {
                        "message": "Kết bạn nhé",
                        "src": 30,
                        "time": 1_700_000_050_i64
                    }
                }
            }
        });
        let items = parse_sent_friend_requests_response(&resp).unwrap();
        assert_eq!(items.len(), 2);
        // Sorted newest first
        assert_eq!(items[0].user_id, "222002");
        assert_eq!(items[0].display_name, "Bob Tran");
        assert_eq!(items[0].account_name, "bob_acc");
        assert_eq!(items[0].avatar, "");
        assert_eq!(items[0].message, "Kết bạn nhé");
        assert_eq!(items[0].created_ts, 1_700_000_050_000);
        assert_eq!(items[0].direction, "sent");

        assert_eq!(items[1].user_id, "111001");
        assert_eq!(items[1].account_name, "alice_acc");
        assert_eq!(items[1].avatar, "https://s160-ava-talk.zadn.vn/alice.jpg");
        assert_eq!(items[1].created_ts, 1_700_000_010_000);
        assert_eq!(items[1].direction, "sent");

        // error_code == 112 MUST be treated as empty list, NOT error
        let empty_112 = json!({ "error_code": 112, "error_message": "Empty", "data": "" });
        assert!(parse_sent_friend_requests_response(&empty_112).unwrap().is_empty());

        // Real non-112 error must fail cleanly
        let err_resp = json!({ "error_code": 500, "error_message": "Server busy" });
        assert!(parse_sent_friend_requests_response(&err_resp).is_err());
    }

    #[test]
    fn parse_received_friend_requests_filters_recomm_type_2_only() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "expiredDuration": 86400,
                "recommItems": [
                    {
                        "recommItemType": 1,
                        "dataInfo": {
                            "userId": "900001",
                            "zaloName": "suggested_user",
                            "displayName": "Suggested Person",
                            "avatar": "https://ava.zdn.vn/s.jpg",
                            "recommType": 1,
                            "recommTime": 1_700_000_200_i64,
                            "recommInfo": { "message": "Có thể bạn quen" },
                            "isSeenFriendReq": 0
                        }
                    },
                    {
                        "recommItemType": 2,
                        "dataInfo": {
                            "userId": "333003",
                            "zaloName": "carol_acc",
                            "displayName": "Carol Le",
                            "avatar": "https://ava.zdn.vn/carol.jpg",
                            "recommType": 2,
                            "recommTime": 1_700_000_100_i64,
                            "recommInfo": { "message": "Mình là Carol ở dự án X" },
                            "isSeenFriendReq": 1
                        }
                    },
                    {
                        "recommItemType": 2,
                        "dataInfo": {
                            "userId": "444004",
                            "zaloName": "dave_acc",
                            "displayName": "Dave Pham",
                            "avatar": "",
                            "recommType": 2,
                            "recommTime": 1_700_000_300_i64,
                            "recommInfo": { "customText": "Xin chào!" },
                            "isSeenFriendReq": false
                        }
                    }
                ]
            }
        });
        let items = parse_received_friend_requests_response(&resp).unwrap();
        assert_eq!(items.len(), 2);
        // RecommType == 1 MUST be excluded
        assert!(!items.iter().any(|i| i.user_id == "900001"));

        assert_eq!(items[0].user_id, "444004");
        assert_eq!(items[0].account_name, "dave_acc");
        assert_eq!(items[0].message, "Xin chào!");
        assert_eq!(items[0].created_ts, 1_700_000_300_000);
        assert_eq!(items[0].direction, "received");
        assert!(!items[0].is_seen);

        assert_eq!(items[1].user_id, "333003");
        assert_eq!(items[1].account_name, "carol_acc");
        assert_eq!(items[1].message, "Mình là Carol ở dự án X");
        assert_eq!(items[1].created_ts, 1_700_000_100_000);
        assert_eq!(items[1].direction, "received");
        assert!(items[1].is_seen);
    }

    #[test]
    fn send_friend_request_payload_and_special_error_codes_222_225_215() {
        let body = build_send_friend_request_body("555666", Some("Xin chào"), "imei-1");
        assert_eq!(body["toid"], "555666");
        assert_eq!(body["msg"], "Xin chào");
        assert_eq!(body["reqsrc"], 30);
        assert_eq!(body["imei"], "imei-1");
        assert_eq!(body["language"], "vi");
        assert_eq!(body["srcParams"], "{\"uidTo\":\"555666\"}");

        let ok_res = parse_send_friend_request_response(&json!({ "error_code": 0, "data": "" }), "555666").unwrap();
        assert!(ok_res.ok);
        assert!(!ok_res.already_friends);
        assert!(!ok_res.auto_accepted);
        assert_eq!(ok_res.action, "send_request");

        let code_225 = parse_send_friend_request_response(
            &json!({ "error_code": 225, "error_message": "Already friends" }),
            "555666",
        )
        .unwrap();
        assert!(code_225.ok);
        assert!(code_225.already_friends);
        assert!(!code_225.auto_accepted);

        let code_222 = parse_send_friend_request_response(
            &json!({ "error_code": 222, "error_message": "Already requested" }),
            "555666",
        )
        .unwrap();
        assert!(code_222.ok);
        assert!(!code_222.already_friends);
        assert!(code_222.auto_accepted);

        let err_215 = parse_send_friend_request_response(
            &json!({ "error_code": 215, "error_message": "Privacy" }),
            "555666",
        )
        .unwrap_err();
        assert!(err_215.to_string().contains("215"));
    }

    #[test]
    fn leave_group_and_kick_members_payloads_and_response_parsing() {
        let leave_body = build_leave_group_body("888999", "imei-1", true);
        assert_eq!(leave_body["grids"], json!(["888999"]));
        assert_eq!(leave_body["silent"], 1);
        assert_eq!(leave_body["language"], "vi");
        assert_eq!(leave_body["imei"], "imei-1");

        let leave_ok = parse_leave_group_response(
            &json!({ "error_code": 0, "data": { "memberError": [] } }),
            "888999",
        )
        .unwrap();
        assert_eq!(leave_ok.group_id, "888999");
        assert!(leave_ok.left);
        assert!(leave_ok.member_error.is_empty());

        let leave_partial = parse_leave_group_response(
            &json!({ "error_code": 0, "data": { "memberError": ["888999"] } }),
            "888999",
        )
        .unwrap();
        assert!(!leave_partial.left);
        assert_eq!(leave_partial.member_error, vec!["888999"]);

        let leave_166 = parse_leave_group_response(
            &json!({ "error_code": 166, "error_message": "Not allowed" }),
            "888999",
        )
        .unwrap_err();
        assert!(leave_166.to_string().contains("166"));

        let kick_members = vec!["u1".to_string(), "u2".to_string(), "u3".to_string()];
        let kick_body = build_kick_group_members_body("888999", &kick_members, "imei-1");
        assert_eq!(kick_body["grid"], "888999");
        assert_eq!(kick_body["members"], json!(["u1", "u2", "u3"]));
        assert_eq!(kick_body["imei"], "imei-1");

        let kick_ok = parse_kick_group_members_response(
            &json!({ "error_code": 0, "data": { "errorMembers": ["u2"] } }),
            "888999",
            &kick_members,
        )
        .unwrap();
        assert_eq!(kick_ok.group_id, "888999");
        assert_eq!(kick_ok.removed, vec!["u1", "u3"]);
        assert_eq!(kick_ok.failed, vec!["u2"]);

        let kick_165 = parse_kick_group_members_response(
            &json!({ "error_code": 165 }),
            "888999",
            &kick_members,
        )
        .unwrap_err();
        assert!(kick_165.to_string().contains("165"));

        let kick_166 = parse_kick_group_members_response(
            &json!({ "error_code": 166 }),
            "888999",
            &kick_members,
        )
        .unwrap_err();
        assert!(kick_166.to_string().contains("166"));
    }

    #[test]
    fn group_details_populates_creator_id_and_admin_ids_and_user_profile_extracts_is_blocked() {
        let group_info = json!({
            "creatorId": "1001",
            "adminIds": ["2002", 3003_u64, "2002"],
            "memVerList": ["1001_0", "2002_1", "3003_0", "4004_2"],
            "totalMember": 4
        });
        let mut profiles = Map::new();
        profiles.insert("1001".into(), json!({ "displayName": "Leader" }));
        profiles.insert("2002".into(), json!({ "displayName": "Deputy A" }));
        profiles.insert("4004".into(), json!({ "displayName": "Member D" }));

        let details = build_group_details_from_info(
            &group_info,
            &profiles,
            "1001",
            "Me",
            "",
            &HashMap::new(),
        );
        assert_eq!(details.total_members, Some(4));
        assert_eq!(details.creator_id, "1001");
        assert_eq!(details.admin_ids, vec!["2002", "3003"]);
        assert_eq!(details.members.len(), 4);
        assert_eq!(details.members[0].role, "Trưởng nhóm");
        assert_eq!(details.members[1].role, "Phó nhóm");
        assert_eq!(details.members[2].role, "Phó nhóm");
        assert_eq!(details.members[3].role, "Thành viên");

        let blocked_num = json!({
            "displayName": "Spammer",
            "zaloName": "spam_acc",
            "isFr": 0,
            "isBlocked": 1
        });
        let p1 = build_user_profile_dto("7001", Some(&blocked_num), "1001", "Me", "", &HashMap::new());
        assert_eq!(p1.is_friend, Some(false));
        assert_eq!(p1.is_blocked, Some(true));

        let unblocked_bool = json!({
            "displayName": "Friend",
            "isFr": 1,
            "isBlocked": false
        });
        let p2 = build_user_profile_dto("7002", Some(&unblocked_bool), "1001", "Me", "", &HashMap::new());
        assert_eq!(p2.is_friend, Some(true));
        assert_eq!(p2.is_blocked, Some(false));
    }

    #[test]
    fn parse_remote_history_page_preserves_cli_msg_id_and_folds_reactions() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "hasMore": 0,
                "groupMsgs": [
                    {
                        "msgId": "75001",
                        "cliMsgId": "1782286269001",
                        "uidFrom": "200",
                        "idTo": "888111",
                        "msgType": "chat.text",
                        "content": "Tin nhan 1",
                        "ts": 1_782_286_269_500_i64,
                        "reactions": [
                            { "rIcon": "/-strong", "uids": ["300"] },
                            { "rIcon": "", "rType": -1, "uid": "400" }
                        ]
                    },
                    {
                        "msgId": "75002",
                        "cliMsgId": "1782286269002",
                        "uidFrom": "100",
                        "idTo": "888111",
                        "msgType": "chat.text",
                        "content": "Tin nhan 2",
                        "ts": 1_782_286_269_600_i64
                    },
                    {
                        "msgId": "75009",
                        "cliMsgId": "1782286269099",
                        "uidFrom": "0",
                        "idTo": "888111",
                        "msgType": "chat.reaction",
                        "content": "{\"rMsg\":[{\"gMsgID\":0,\"cMsgID\":1782286269001,\"msgType\":1}],\"rIcon\":\"/-heart\",\"rType\":5}"
                    }
                ],
                "reactGroups": [
                    {
                        "uidFrom": "200",
                        "idTo": "888111",
                        "content": "{\"rMsg\":[{\"gMsgID\":75002,\"cMsgID\":1782286269002,\"msgType\":1}],\"rIcon\":\":>\",\"rType\":0}"
                    },
                    {
                        "uidFrom": "200",
                        "idTo": "888111",
                        "content": "{\"rMsg\":[{\"gMsgID\":75002,\"cMsgID\":1782286269002,\"msgType\":1}],\"rIcon\":\":o\",\"rType\":32}"
                    }
                ]
            }
        });

        let page = parse_remote_history_page(&resp, "888111", "100", "", true, None).unwrap();
        assert_eq!(page.messages.len(), 2);

        let m1 = &page.messages[0];
        assert_eq!(m1.msg_id, "75001");
        assert_eq!(m1.cli_msg_id.as_deref(), Some("1782286269001"));
        assert_eq!(m1.reactions.len(), 2);
        let like = m1.reactions.iter().find(|r| r.emoji == "👍").unwrap();
        assert_eq!(like.count, 1);
        assert!(!like.me);
        let heart = m1.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
        assert_eq!(heart.count, 1);
        assert!(heart.me);

        // Peer switched 😆 -> 😮 in reactGroups
        let m2 = &page.messages[1];
        assert_eq!(m2.msg_id, "75002");
        assert_eq!(m2.cli_msg_id.as_deref(), Some("1782286269002"));
        assert_eq!(m2.reactions.len(), 1);
        assert_eq!(m2.reactions[0].emoji, "😮");
        assert_eq!(m2.reactions[0].count, 1);
        assert!(!m2.reactions[0].me);
    }

    #[test]
    fn poll_service_hosts_prioritizes_group_poll_then_group_then_group_board() {
        let mut session = Session::new().unwrap();
        session.domains.group = "https://tt-group-wpa.chat.zalo.me".into();
        session.domains.service_map_candidates.insert(
            "group_board".into(),
            vec!["https://groupboard-wpa.chat.zalo.me".into()],
        );
        let hosts = poll_service_hosts(&session);
        assert!(!hosts.is_empty());
        assert_eq!(hosts[0], "https://tt-group-wpa.chat.zalo.me");
        let grp_idx = hosts
            .iter()
            .position(|h| h == "https://tt-group-wpa.chat.zalo.me")
            .unwrap();
        let gb_idx = hosts
            .iter()
            .position(|h| h == crate::endpoints::GROUP_BOARD)
            .unwrap();
        let board_idx = hosts
            .iter()
            .position(|h| h == crate::endpoints::BOARD)
            .unwrap();
        assert!(grp_idx < gb_idx);
        assert!(gb_idx < board_idx);

        let mut custom_session = Session::new().unwrap();
        custom_session.domains.apply_service_map(&json!({
            "group_poll": ["https://poll-wpa.chat.zalo.me"],
            "group": ["https://tt-group-wpa.chat.zalo.me"],
            "group_board": ["https://custom-gb-wpa.chat.zalo.me"]
        }));
        let custom_hosts = poll_service_hosts(&custom_session);
        assert_eq!(custom_hosts[0], "https://poll-wpa.chat.zalo.me");
        let poll_idx = custom_hosts
            .iter()
            .position(|h| h == "https://poll-wpa.chat.zalo.me")
            .unwrap();
        let custom_grp_idx = custom_hosts
            .iter()
            .position(|h| h == "https://tt-group-wpa.chat.zalo.me")
            .unwrap();
        let custom_gb_idx = custom_hosts
            .iter()
            .position(|h| h == "https://custom-gb-wpa.chat.zalo.me")
            .unwrap();
        let custom_board_idx = custom_hosts
            .iter()
            .position(|h| h == crate::endpoints::BOARD)
            .unwrap();
        assert!(poll_idx < custom_grp_idx);
        assert!(custom_grp_idx < custom_gb_idx);
        assert!(custom_gb_idx < custom_board_idx);
    }

    #[test]
    fn poll_payload_builders_match_zalo_wire_protocol() {
        let create_body = build_create_poll_body(
            "888111",
            "Trưa nay ăn gì?",
            &["Phở".into(), "Bún".into()],
            0,
            true,
            true,
            false,
            "imei-poll",
        );
        assert_eq!(create_body["group_id"], "888111");
        assert_eq!(create_body["question"], "Trưa nay ăn gì?");
        assert_eq!(create_body["options"], json!(["Phở", "Bún"]));
        assert_eq!(create_body["allow_multi_choices"], true);
        assert_eq!(create_body["allow_add_new_option"], true);
        assert_eq!(create_body["is_anonymous"], false);
        assert_eq!(create_body["pinAct"], false);
        assert_eq!(create_body["is_hide_vote_preview"], false);
        assert_eq!(create_body["poll_type"], 0);
        assert_eq!(create_body["src"], 1);
        assert_eq!(create_body["imei"], "imei-poll");

        // vote_poll MUST send plural "option_ids" (never singular "option_id")
        let vote_body = build_vote_poll_body(98765, &[101, 102], "imei-poll");
        assert_eq!(vote_body["poll_id"], 98765);
        assert_eq!(vote_body["option_ids"], json!([101, 102]));
        assert!(vote_body.get("option_id").is_none());
        assert_eq!(vote_body["imei"], "imei-poll");

        // add_poll_options encodes new_options as JSON string of { content, voted: true }
        let add_body = build_add_poll_options_body(
            98765,
            &["  Cơm tấm  ".into(), "".into(), "Bánh mì".into()],
            &[101],
        )
        .unwrap();
        assert_eq!(add_body["poll_id"], 98765);
        assert_eq!(add_body["voted_option_ids"], json!([101]));
        let parsed_new_opts: Value =
            serde_json::from_str(add_body["new_options"].as_str().unwrap()).unwrap();
        assert_eq!(
            parsed_new_opts,
            json!([
                { "content": "Cơm tấm", "voted": true },
                { "content": "Bánh mì", "voted": true }
            ])
        );
        assert!(build_add_poll_options_body(98765, &["   ".into()], &[]).is_err());

        // lock_poll sends { poll_id, imei }
        let lock_body = build_lock_poll_body(98765, "imei-poll");
        assert_eq!(lock_body["poll_id"], 98765);
        assert_eq!(lock_body["imei"], "imei-poll");
    }

    #[test]
    fn parse_poll_dto_unwraps_nested_data_and_merge_preserves_metadata() {
        let nested_resp = json!({
            "error_code": 0,
            "data": {
                "data": {
                    "poll_id": 774411_i64,
                    "question": "Chốt lịch team building",
                    "allow_multi_choices": true,
                    "allow_add_new_option": true,
                    "is_anonymous": false,
                    "expired_time": 0,
                    "options": [
                        { "option_id": 501, "content": "Thứ 7", "votes": 3, "voted": true, "voters": ["u1", "u2", "u3"] },
                        { "option_id": 502, "content": "Chủ nhật", "votes": 1, "voted": false, "voters": ["u4"] }
                    ]
                }
            }
        });
        let full = parse_poll_dto(&nested_resp, 0).unwrap();
        assert_eq!(full.poll_id, 774411);
        assert_eq!(full.question, "Chốt lịch team building");
        assert!(full.allow_multi);
        assert!(full.allow_add_option);
        assert_eq!(full.options[0].id, 501);
        assert_eq!(full.options[0].votes, 3);

        // Simulate partial `/api/poll/vote` response containing ONLY options (no question/flags)
        let vote_only_resp = json!({
            "error_code": 0,
            "data": {
                "options": [
                    { "option_id": 501, "content": "Thứ 7", "votes": 4, "voted": true },
                    { "option_id": 502, "content": "Chủ nhật", "votes": 1, "voted": false }
                ]
            }
        });
        let partial = parse_poll_dto(&vote_only_resp, 774411).unwrap();
        assert_eq!(partial.question, "Bình chọn");
        let merged = merge_poll_dto(&full, &partial);
        assert_eq!(merged.poll_id, 774411);
        assert_eq!(merged.question, "Chốt lịch team building");
        assert!(merged.allow_multi);
        assert!(merged.allow_add_option);
        assert_eq!(merged.options[0].votes, 4);
    }

    #[test]
    fn merge_poll_dto_preserves_flags_on_sparse_payload_and_never_reopens_locked_poll() {
        let existing = PollDto {
            poll_id: 99001,
            question: "Chọn địa điểm họp".into(),
            options: vec![
                PollOptionDto {
                    id: 10,
                    content: "Phòng A".into(),
                    votes: 3,
                    voted: true,
                    voters: Vec::new(),
                },
                PollOptionDto {
                    id: 11,
                    content: "Phòng B".into(),
                    votes: 1,
                    voted: false,
                    voters: Vec::new(),
                },
            ],
            allow_multi: true,
            allow_add_option: true,
            is_anonymous: true,
            expired_time: 1_900_000_000_000,
            closed: false,
        };

        // (a) Sparse incoming payload with real question + empty options must preserve flags & options
        let sparse_incoming = PollDto {
            poll_id: 99001,
            question: "Chọn địa điểm họp".into(),
            options: Vec::new(),
            allow_multi: false,
            allow_add_option: false,
            is_anonymous: false,
            expired_time: 0,
            closed: false,
        };
        let merged_sparse = merge_poll_dto(&existing, &sparse_incoming);
        assert_eq!(merged_sparse.poll_id, 99001);
        assert_eq!(merged_sparse.question, "Chọn địa điểm họp");
        assert_eq!(merged_sparse.options.len(), 2);
        assert_eq!(merged_sparse.options[0].votes, 3);
        assert!(merged_sparse.allow_multi);
        assert!(merged_sparse.allow_add_option);
        assert!(merged_sparse.is_anonymous);
        assert_eq!(merged_sparse.expired_time, 1_900_000_000_000);
        assert!(!merged_sparse.closed);

        // (b) History re-sync of an old creation payload (`closed: false`, with options)
        // must NEVER re-open an already locked poll (`closed: true`)
        let mut locked_existing = existing.clone();
        locked_existing.closed = true;
        let stale_history_creation = PollDto {
            poll_id: 99001,
            question: "Chọn địa điểm họp".into(),
            options: existing.options.clone(),
            allow_multi: true,
            allow_add_option: true,
            is_anonymous: true,
            expired_time: 1_900_000_000_000,
            closed: false,
        };
        let merged_locked = merge_poll_dto(&locked_existing, &stale_history_creation);
        assert!(merged_locked.closed);
    }

    #[test]
    fn normalize_phone_number_supports_korean_international_and_vn_formats() {
        // Explicit international prefixes preserve country code and strip redundant trunk 0
        assert_eq!(
            normalize_phone_number("+82 10-1234-5678", "84").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("+82-010-1234-5678", "84").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("+84 912 345 678", "82").unwrap(),
            "84912345678"
        );
        assert_eq!(
            normalize_phone_number("+84 0912 345 678", "84").unwrap(),
            "84912345678"
        );
        assert_eq!(
            normalize_phone_number("+1 (415) 555-2671", "84").unwrap(),
            "14155552671"
        );

        // Korean local number with default_country == "82"
        assert_eq!(
            normalize_phone_number("010-1234-5678", "82").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("010-1234-5678", "+82").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("10-1234-5678", "82").unwrap(),
            "821012345678"
        );

        // VN default ("84") preserves existing VN behavior and does not mangle 82... numbers
        assert_eq!(
            normalize_phone_number("0912 345 678", "84").unwrap(),
            "84912345678"
        );
        assert_eq!(
            normalize_phone_number("912345678", "84").unwrap(),
            "84912345678"
        );
        assert_eq!(
            normalize_phone_number("821012345678", "84").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("8201012345678", "84").unwrap(),
            "821012345678"
        );

        // International `00` prefix behaves identically to `+` (strips `00`, never prepends default cc)
        assert_eq!(
            normalize_phone_number("0084912345678", "84").unwrap(),
            "84912345678"
        );
        assert_eq!(
            normalize_phone_number("0084 0912 345 678", "84").unwrap(),
            "84912345678"
        );
        assert_eq!(
            normalize_phone_number("0082 10-1234-5678", "84").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("0082-010-1234-5678", "84").unwrap(),
            "821012345678"
        );
        assert_eq!(
            normalize_phone_number("001 (415) 555-2671", "82").unwrap(),
            "14155552671"
        );

        // Invalid inputs rejected
        assert!(normalize_phone_number("abc123", "82").is_err());
        assert!(normalize_phone_number("0123", "82").is_err());
        assert!(normalize_phone_number("00", "84").is_err());
        assert!(normalize_phone_number("00084912345678", "84").is_err());
        assert!(normalize_phone_number("+084912345678", "84").is_err());
    }

    #[test]
    fn validate_reminder_start_time_rejects_past_and_enforces_lead_time() {
        let now_ms = 1_760_000_000_000_i64;
        assert!(validate_reminder_start_time(0, now_ms, 0).is_err());
        assert!(validate_reminder_start_time(-1_000, now_ms, 0).is_err());
        assert!(validate_reminder_start_time(now_ms - 1, now_ms, 0).is_err());
        assert!(validate_reminder_start_time(now_ms, now_ms, 0).is_err());
        assert_eq!(
            validate_reminder_start_time(now_ms + 1, now_ms, 0).unwrap(),
            now_ms + 1
        );

        // With standard 30s lead time
        assert!(validate_reminder_start_time(now_ms + 15_000, now_ms, REMINDER_MIN_LEAD_MS).is_err());
        assert!(
            validate_reminder_start_time(now_ms + REMINDER_MIN_LEAD_MS, now_ms, REMINDER_MIN_LEAD_MS)
                .is_err()
        );
        assert_eq!(
            validate_reminder_start_time(
                now_ms + REMINDER_MIN_LEAD_MS + 1,
                now_ms,
                REMINDER_MIN_LEAD_MS
            )
            .unwrap(),
            now_ms + REMINDER_MIN_LEAD_MS + 1
        );

        // Normalizes 10-digit Unix seconds
        let future_secs = (now_ms / 1_000) + 60;
        assert_eq!(
            validate_reminder_start_time(future_secs, now_ms, REMINDER_MIN_LEAD_MS).unwrap(),
            future_secs * 1_000
        );
    }

    #[test]
    fn parse_remote_history_page_folds_duplicate_polls_and_vote_notices_preserving_question() {
        // Remote history often arrives newest-first and mixes poll creation, duplicate poll frames,
        // vote activity notices, and end-poll notices for the same `poll_id`.
        let resp = json!({
            "error_code": 0,
            "data": {
                "hasMore": 0,
                "groupMsgs": [
                    {
                        "msgId": "m-poll-4",
                        "uidFrom": "100",
                        "grid": "888111",
                        "msgType": "group.action",
                        "ts": 1_760_000_004_000_i64,
                        "content": {
                            "action": "end_poll",
                            "title": "Bình chọn đã kết thúc",
                            "params": "{\"topic\":{\"id\":555001}}"
                        }
                    },
                    {
                        "msgId": "m-poll-3",
                        "uidFrom": "200",
                        "grid": "888111",
                        "msgType": "group.action",
                        "ts": 1_760_000_003_000_i64,
                        "content": {
                            "action": "vote_poll",
                            "title": "Bình đã tham gia bình chọn",
                            "params": "{\"poll_id\":555001,\"options\":[{\"option_id\":1,\"content\":\"Phở\",\"votes\":3,\"voted\":true},{\"option_id\":2,\"content\":\"Bún\",\"votes\":1,\"voted\":false}]}"
                        }
                    },
                    {
                        "msgId": "m-poll-2",
                        "uidFrom": "300",
                        "grid": "888111",
                        "msgType": "group.poll",
                        "ts": 1_760_000_002_000_i64,
                        "content": {
                            "poll_id": 555001_i64,
                            "title": "An đã bình chọn",
                            "options": [
                                { "option_id": 1, "content": "Phở", "votes": 2, "voted": false },
                                { "option_id": 2, "content": "Bún", "votes": 1, "voted": false }
                            ]
                        }
                    },
                    {
                        "msgId": "m-poll-1",
                        "uidFrom": "100",
                        "grid": "888111",
                        "msgType": "group.poll",
                        "ts": 1_760_000_001_000_i64,
                        "content": {
                            "poll_id": 555001_i64,
                            "question": "Trưa nay ăn gì?",
                            "allow_multi_choices": true,
                            "allow_add_new_option": true,
                            "options": [
                                { "option_id": 1, "content": "Phở", "votes": 0, "voted": false },
                                { "option_id": 2, "content": "Bún", "votes": 0, "voted": false }
                            ]
                        }
                    },
                    {
                        "msgId": "m-text-1",
                        "uidFrom": "200",
                        "grid": "888111",
                        "msgType": "chat.text",
                        "ts": 1_760_000_005_000_i64,
                        "content": "OK chốt nhé"
                    }
                ]
            }
        });

        let page = parse_remote_history_page(&resp, "888111", "100", "", true, None).unwrap();
        assert_eq!(page.messages.len(), 2);
        let poll_msg = &page.messages[0];
        assert_eq!(poll_msg.msg_id, "m-poll-1");
        assert_eq!(poll_msg.ts, 1_760_000_001_000);
        assert_eq!(poll_msg.text, "Bình chọn: Trưa nay ăn gì?");
        let dto = extract_message_poll_dto(poll_msg).unwrap();
        assert_eq!(dto.poll_id, 555001);
        assert_eq!(dto.question, "Trưa nay ăn gì?");
        assert!(dto.allow_multi);
        assert!(dto.allow_add_option);
        assert_eq!(dto.options[0].votes, 3);
        assert!(dto.options[0].voted);
        assert!(dto.closed);

        assert_eq!(page.messages[1].msg_id, "m-text-1");

        // `merge_poll_dto` must never overwrite a real question with a vote-activity string
        let bad_incoming = PollDto {
            poll_id: 555001,
            question: "An đã tham gia bình chọn".into(),
            options: dto.options.clone(),
            allow_multi: false,
            allow_add_option: false,
            is_anonymous: false,
            expired_time: 0,
            closed: false,
        };
        let merged = merge_poll_dto(&dto, &bad_incoming);
        assert_eq!(merged.question, "Trưa nay ăn gì?");
        assert!(merged.allow_multi);
        assert!(merged.closed);
    }

    #[test]
    fn last_msgs_unwraps_nested_data_and_stranger_buckets_and_normalizes_uid_suffixes() {
        let mut threads: Vec<ThreadDto> = Vec::new();
        let last_msgs = json!({
            "error_code": 0,
            "data": {
                "data": {
                    "strangerMsgs": "[{\"uidFrom\":\"777001_0\",\"idTo\":\"100_0\",\"dName\":\"Khách lạ A\",\"content\":\"Xin chào shop\",\"ts\":1760000010000}]",
                    "otherMsgs": [
                        {
                            "uidFrom": "100_0",
                            "idTo": "777002_0",
                            "content": "Mình đã gửi báo giá",
                            "ts": 1_760_000_020_000_i64
                        }
                    ],
                    "conversations": [
                        {
                            "threadId": "777003_0",
                            "unread": 2,
                            "lastMsg": {
                                "uidFrom": "777003_0",
                                "idTo": "100_0",
                                "dName": "Khách lạ C",
                                "content": "Còn hàng không bạn?",
                                "ts": 1_760_000_030_000_i64
                            }
                        }
                    ]
                }
            }
        });

        let mut names = HashMap::new();
        names.insert("777002".to_string(), "Khách lạ B".to_string());
        let read_known = apply_last_msgs_to_threads_with_read_state(
            &mut threads,
            &last_msgs,
            "100",
            "cloud_100",
            &names,
        );

        let ids: Vec<&str> = threads.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["777003", "777002", "777001"]);
        assert_eq!(threads[0].title, "Khách lạ C");
        assert_eq!(threads[0].unread_count, 2);
        assert!(read_known.contains("777003"));
        assert_eq!(threads[1].title, "Khách lạ B");
        assert_eq!(threads[1].last_preview, "Bạn: Mình đã gửi báo giá");
        assert_eq!(threads[2].title, "Khách lạ A");
        assert!(!threads.iter().any(|t| t.id == "100"));
    }

    #[test]
    fn non_friend_discovery_materializes_unread_pinned_alias_label_archived_and_hidden_threads() {
        let mut threads = vec![
            ThreadDto {
                id: "100001".into(),
                title: "Bạn Thân".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
            ThreadDto {
                id: "888001".into(),
                title: "Nhóm A".into(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            },
        ];

        let unread_resp = json!({
            "error_code": 0,
            "data": { "convsUser": ["200001", "100001"], "convsGroup": ["g888999"] }
        });
        let (unread_users, unread_groups) = parse_unread_marks_split(&unread_resp).unwrap();
        assert!(unread_users.contains("200001"));
        assert!(unread_groups.contains("888999"));

        let pinned_resp = json!({
            "error_code": 0,
            "data": { "conversations": ["200002", "g888001", { "id": "888002", "isGroup": 1 }] }
        });
        let (all_pinned, direct_pinned) = parse_pinned_thread_ids_split(&pinned_resp);
        assert!(all_pinned.contains("888001"));
        assert!(all_pinned.contains("888002"));
        assert!(direct_pinned.contains("200002"));
        assert!(!direct_pinned.contains("888001"));
        assert!(!direct_pinned.contains("888002"));

        let label_resp = json!({
            "error_code": 0,
            "data": {
                "labelData": "[{\"id\":1,\"text\":\"VIP\",\"conversations\":[\"200003\",\"g888777\"]}]"
            }
        });
        let label_direct = parse_remote_label_direct_uids(&label_resp);
        assert_eq!(label_direct, vec!["200003"]);

        let archived_resp = json!({
            "error_code": 0,
            "data": {
                "items": [
                    { "id": "200004_0", "type": 0 },
                    { "id": "888333", "type": 1 }
                ]
            }
        });
        let archived_direct = parse_direct_thread_ids_from_conv_list(&archived_resp);
        assert_eq!(archived_direct, vec!["200004"]);

        let hidden_resp = json!({
            "error_code": 0,
            "data": {
                "threads": [
                    { "thread_id": "200005", "is_group": 0 },
                    { "thread_id": "888444", "is_group": 1 }
                ]
            }
        });
        let hidden_direct = parse_direct_thread_ids_from_conv_list(&hidden_resp);
        assert_eq!(hidden_direct, vec!["200005"]);

        let mut aliases = HashMap::new();
        aliases.insert("200006".to_string(), "Anh Shipper".to_string());
        aliases.insert("200004".to_string(), "Khách Lưu Trữ".to_string());

        let created = materialize_discovered_direct_threads(
            &mut threads,
            "999000",
            "cloud_999000",
            &unread_users,
            &direct_pinned,
            &aliases,
            &label_direct,
            &archived_direct,
            &hidden_direct,
        );

        assert_eq!(
            created,
            vec!["200001", "200002", "200004", "200005", "200003", "200006"]
        );
        let t_unread = threads.iter().find(|t| t.id == "200001").unwrap();
        assert_eq!(t_unread.unread_count, 1);
        assert_eq!(t_unread.kind, ThreadKind::Direct);
        let t_pinned = threads.iter().find(|t| t.id == "200002").unwrap();
        assert!(t_pinned.is_pinned);
        let t_archived = threads.iter().find(|t| t.id == "200004").unwrap();
        assert_eq!(t_archived.title, "Khách Lưu Trữ");
        assert!(!t_archived.is_archived);
        let t_alias = threads.iter().find(|t| t.id == "200006").unwrap();
        assert_eq!(t_alias.title, "Anh Shipper");
        // No group IDs leaked as direct threads
        assert!(!threads.iter().any(|t| t.id == "888999" || t.id == "888333" || t.id == "888444"));
    }

    #[test]
    fn mini_profiles_partial_miss_computes_missing_and_merges_v2_fallback() {
        let requested = vec![
            "1001".to_string(),
            "1002_0".to_string(),
            "1003".to_string(),
        ];
        // Primary `/api/social/group/members` returned 1001, an empty stub for 1002, and missed 1003
        let mut merged = Map::new();
        merged.insert(
            "1001".into(),
            json!({ "displayName": "Member One", "avatar": "https://s160-ava-talk.zadn.vn/1.jpg" }),
        );
        merged.insert("1002".into(), json!({}));

        let still_missing = compute_missing_profile_uids(&requested, &merged);
        assert_eq!(still_missing, vec!["1002", "1003"]);

        // Fallback `/api/social/friend/getprofiles/v2` resolves 1002 and 1003
        let mut v2_result = Map::new();
        v2_result.insert(
            "1002_0".into(),
            json!({ "displayName": "Stranger Two", "avatar": "https://s160-ava-talk.zadn.vn/2.jpg" }),
        );
        v2_result.insert(
            "1003".into(),
            json!({ "displayName": "Stranger Three", "avatar": "" }),
        );
        merge_mini_profile_maps(&mut merged, v2_result);

        assert_eq!(merged.len(), 3);
        assert_eq!(merged["1001"]["displayName"], "Member One");
        assert_eq!(merged["1002"]["displayName"], "Stranger Two");
        assert_eq!(merged["1003"]["displayName"], "Stranger Three");
        assert!(compute_missing_profile_uids(&requested, &merged).is_empty());
    }

    #[test]
    fn last_msgs_ecard_reminder_preserves_structured_preview_and_collects_message() {
        let mut threads = vec![ThreadDto {
            id: "7450114729552287023".into(),
            title: "Mẹ BIN".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: String::new(),
            last_ts: 1_796_035_176_958,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
        }];
        let last_msgs = json!({
            "msgs": [
                {
                    "msgId": "8548200001030",
                    "uidFrom": "0",
                    "idTo": "7450114729552287023",
                    "msgType": "chat.ecard",
                    "ts": 1_796_095_807_287_i64,
                    "content": {
                        "title": "⏰ 10% của cuộc sống được hình thành từ...",
                        "description": "Thứ Ba, 1 tháng 12 lúc 10:30",
                        "thumb": "https://res-zalo.zadn.vn/upload/media/2018/8/3/reminder_2_1533262255293_116971.png",
                        "href": "https://chat.zalo.me"
                    }
                }
            ]
        });

        let (_read_known, collected) = apply_last_msgs_to_threads_collecting(
            &mut threads,
            &last_msgs,
            "1943001684283423421",
            "",
            &HashMap::new(),
        );

        let t = &threads[0];
        assert_eq!(t.last_ts, 1_796_095_807_287);
        assert!(
            t.last_preview.contains("Nhắc hẹn: 10% của cuộc sống"),
            "preview must use structured reminder title, got {:?}",
            t.last_preview
        );
        assert!(
            !t.last_preview.contains("Thứ Ba, 1 tháng 12 lúc 10:30"),
            "preview must not fall back to raw description date: {:?}",
            t.last_preview
        );

        assert_eq!(collected.len(), 1);
        let msg = &collected[0];
        assert_eq!(msg.thread_id, "7450114729552287023");
        assert_eq!(msg.msg_id, "8548200001030");
        assert_eq!(msg.msg_type, "chat.reminder");
        assert!(msg.attachment_url.is_none());
        assert!(msg
            .attachment_name
            .as_deref()
            .is_some_and(|s| s.starts_with("teza-reminder:") && s.contains("Thứ Ba, 1 tháng 12 lúc 10:30")));
    }

    #[test]
    fn add_group_members_uses_invite_v2_and_member_types_key() {
        assert_eq!(ADD_GROUP_MEMBERS_ENDPOINT, "api/group/invite/v2");
        let body = build_add_group_members_body(
            "888111",
            &["101".to_string(), "202".to_string()],
            "imei-inv",
        );
        assert_eq!(body["grid"], "888111");
        assert_eq!(body["members"], json!(["101", "202"]));
        assert_eq!(body["memberTypes"], json!([-1, -1]));
        assert!(body.get("membersTypes").is_none());
        assert_eq!(body["imei"], "imei-inv");
        assert_eq!(body["clientLang"], "vi");
    }

    #[test]
    fn oneone_reminder_uses_board_oneone_create_and_group_board_hosts() {
        assert_eq!(ONEONE_REMINDER_CREATE_ENDPOINT, "api/board/oneone/create");
        let body = build_oneone_reminder_body(
            "555666",
            "900001",
            "Họp 1-1",
            1_800_000_000_000,
            0,
            "imei-rem",
        );
        assert_eq!(body["imei"], "imei-rem");
        let obj_data: Value = serde_json::from_str(body["objectData"].as_str().unwrap()).unwrap();
        assert_eq!(obj_data["toUid"], "555666");
        assert_eq!(obj_data["creatorUid"], "900001");
        assert_eq!(obj_data["type"], 0);
        assert_eq!(obj_data["color"], REMINDER_DEFAULT_COLOR);
        assert_eq!(obj_data["emoji"], "⏰");
        assert_eq!(obj_data["duration"], -1);
        assert_eq!(obj_data["params"]["title"], "Họp 1-1");
        assert_eq!(obj_data["needPin"], false);
        assert_eq!(obj_data["startTime"], 1_800_000_000_000_i64);
        assert_eq!(obj_data["repeat"], 0);
        assert_eq!(obj_data["repeatRule"], "");
        assert_eq!(obj_data["onlyMe"], 0);
        assert_eq!(obj_data["src"], 100);
        assert!(obj_data.get("reminderType").is_none());

        let daily_body = build_oneone_reminder_body(
            "555666",
            "900001",
            "Uống thuốc",
            1_800_000_000_000,
            1,
            "imei-rem",
        );
        let daily_obj: Value =
            serde_json::from_str(daily_body["objectData"].as_str().unwrap()).unwrap();
        assert_eq!(daily_obj["repeat"], 1);
        assert_eq!(
            daily_obj["repeatRule"],
            r#"["RRULE:FREQ=DAILY;INTERVAL=1;"]"#
        );

        let mut session = Session::new().unwrap();
        session.domains.apply_service_map(&json!({
            "group_board": ["https://custom-gb-wpa.chat.zalo.me"]
        }));
        let hosts = group_board_service_hosts(&session);
        assert_eq!(hosts[0], "https://custom-gb-wpa.chat.zalo.me");
        assert!(hosts.iter().any(|h| h == crate::endpoints::GROUP_BOARD));
        assert!(hosts.iter().any(|h| h == crate::endpoints::BOARD));
        assert!(!hosts.iter().any(|h| h == crate::endpoints::REMINDER));
        assert!(!hosts.iter().any(|h| h == crate::endpoints::FRIEND_BOARD));
    }

    #[test]
    fn group_reminder_uses_topic_createv2_with_pin_act_and_repeat_rule() {
        assert_eq!(GROUP_REMINDER_CREATE_ENDPOINT, "api/board/topic/createv2");
        let body = build_group_reminder_body(
            "888111",
            "Họp nhóm tuần",
            1_800_000_000_000,
            2,
            "imei-grp",
        );
        assert_eq!(body["grid"], "888111");
        assert_eq!(body["type"], 0);
        assert_eq!(body["color"], REMINDER_DEFAULT_COLOR);
        assert_eq!(body["emoji"], "⏰");
        assert_eq!(body["startTime"], 1_800_000_000_000_i64);
        assert_eq!(body["duration"], -1);
        assert_eq!(body["pinAct"], 0);
        assert!(body.get("needPin").is_none());
        assert_eq!(body["repeat"], 2);
        assert_eq!(
            body["repeatRule"],
            r#"["RRULE:FREQ=WEEKLY;INTERVAL=1;"]"#
        );
        assert_eq!(body["onlyMe"], 0);
        assert_eq!(body["src"], 1);
        assert_eq!(body["imei"], "imei-grp");
        let parsed_params: Value = serde_json::from_str(body["params"].as_str().unwrap()).unwrap();
        assert_eq!(parsed_params["title"], "Họp nhóm tuần");
    }

    #[test]
    fn reminder_target_resolution_and_board_error_mapping() {
        let mut session = Session::new().unwrap();
        session.profile.uid = "900001".into();
        session.profile.send2me_id = "777888999".into();

        assert_eq!(
            resolve_oneone_reminder_to_uid(&session, "555666_0", ThreadKind::Direct).unwrap(),
            "555666"
        );
        assert_eq!(
            resolve_oneone_reminder_to_uid(&session, "u555666", ThreadKind::Direct).unwrap(),
            "555666"
        );
        assert_eq!(
            resolve_oneone_reminder_to_uid(&session, "cloud", ThreadKind::Cloud).unwrap(),
            "777888999"
        );
        assert_eq!(
            resolve_oneone_reminder_to_uid(&session, "777888999", ThreadKind::Cloud).unwrap(),
            "777888999"
        );

        assert!(is_group_reminder_target("888111", ThreadKind::Group));
        assert!(is_group_reminder_target("g888111", ThreadKind::Direct));
        assert!(is_group_reminder_target("group_888111", ThreadKind::Direct));
        assert!(!is_group_reminder_target("555666", ThreadKind::Direct));

        assert!(format_reminder_board_error(-20013, None).contains("-20013"));
        assert!(format_reminder_board_error(-20017, None).contains("kết bạn"));
        assert!(format_reminder_board_error(-20018, None).contains("bị chặn"));
        assert!(format_reminder_board_error(-20022, None).contains("-20022"));
        assert!(format_reminder_board_error(166, None).contains("trưởng nhóm"));
        assert!(format_reminder_board_error(161, None).contains("không còn tồn tại"));
        assert!(format_reminder_board_error(164, None).contains("thành viên"));
        assert!(format_reminder_board_error(258, None).contains("quá dài"));
    }

    #[test]
    fn get_poll_detail_uses_get_with_http_405_only_post_fallback() {
        assert_eq!(POLL_DETAIL_ENDPOINT, "api/poll/detail");
        assert_eq!(POLL_DETAIL_PRIMARY_METHOD, PollDetailAttempt::Get);
        assert_eq!(
            build_poll_detail_body(98765, "imei-p"),
            json!({ "poll_id": 98765, "imei": "imei-p" })
        );

        let err_405: anyhow::Error = SessionError::Http {
            status: 405,
            body: "Method Not Allowed".into(),
        }
        .into();
        assert!(should_fallback_poll_detail_to_post(&err_405));

        let err_404: anyhow::Error = SessionError::Http {
            status: 404,
            body: String::new(),
        }
        .into();
        assert!(!should_fallback_poll_detail_to_post(&err_404));

        let err_500: anyhow::Error = SessionError::Http {
            status: 500,
            body: String::new(),
        }
        .into();
        assert!(!should_fallback_poll_detail_to_post(&err_500));

        let err_proto: anyhow::Error = SessionError::Protocol {
            code: 100,
            message: "bad request".into(),
        }
        .into();
        assert!(!should_fallback_poll_detail_to_post(&err_proto));

        let err_expired: anyhow::Error = SessionError::Expired { code: 600 }.into();
        assert!(!should_fallback_poll_detail_to_post(&err_expired));

        let err_net: anyhow::Error = SessionError::Network("reset".into()).into();
        assert!(!should_fallback_poll_detail_to_post(&err_net));
    }

    #[test]
    fn sync_pin_thread_prefixes_direct_and_cloud_with_u_includes_tab_and_omits_imei() {
        let pin_dm = build_sync_pin_thread_body("123456", ThreadKind::Direct, true);
        assert_eq!(pin_dm["actionType"], 1);
        assert_eq!(pin_dm["conversations"], json!(["u123456"]));
        assert_eq!(pin_dm["tab"], 0);
        assert!(pin_dm.get("imei").is_none());

        let unpin_dm_ver = build_sync_pin_thread_body("123456_0", ThreadKind::Direct, false);
        assert_eq!(unpin_dm_ver["actionType"], 2);
        assert_eq!(unpin_dm_ver["conversations"], json!(["u123456"]));
        assert_eq!(unpin_dm_ver["tab"], 0);
        assert!(unpin_dm_ver.get("imei").is_none());

        let pin_prefixed_u = build_sync_pin_thread_body("u123456", ThreadKind::Direct, true);
        assert_eq!(pin_prefixed_u["conversations"], json!(["u123456"]));

        let pin_prefixed_g = build_sync_pin_thread_body("g999888", ThreadKind::Direct, true);
        assert_eq!(pin_prefixed_g["conversations"], json!(["g999888"]));

        let pin_cloud = build_sync_pin_thread_body("777888", ThreadKind::Cloud, true);
        assert_eq!(pin_cloud["conversations"], json!(["u777888"]));
        assert_eq!(pin_cloud["tab"], 0);
        assert!(pin_cloud.get("imei").is_none());

        let pin_grp = build_sync_pin_thread_body("888111", ThreadKind::Group, true);
        assert_eq!(pin_grp["actionType"], 1);
        assert_eq!(pin_grp["conversations"], json!(["g888111"]));
        assert_eq!(pin_grp["tab"], 0);
        assert!(pin_grp.get("imei").is_none());

        let unpin_grp = build_sync_pin_thread_body("g888111", ThreadKind::Group, false);
        assert_eq!(unpin_grp["actionType"], 2);
        assert_eq!(unpin_grp["conversations"], json!(["g888111"]));

        let list_resp = json!({
            "error_code": 0,
            "data": { "conversations": ["u200002", "g888001"] }
        });
        let (all_pinned, direct_pinned) = parse_pinned_thread_ids_split(&list_resp);
        assert!(all_pinned.contains("200002"));
        assert!(direct_pinned.contains("200002"));
        assert!(all_pinned.contains("888001"));
        assert!(!direct_pinned.contains("888001"));
    }

    #[test]
    fn fetch_pinned_messages_board_list_uses_last_type_instead_of_status() {
        let body = build_board_list_body("888111", "imei-board");
        assert_eq!(body["group_id"], "888111");
        assert_eq!(body["board_type"], 0);
        assert_eq!(body["page"], 1);
        assert_eq!(body["count"], 20);
        assert_eq!(body["last_id"], 0);
        assert_eq!(body["last_type"], 0);
        assert!(body.get("status").is_none());
        assert_eq!(body["imei"], "imei-board");
    }

    #[test]
    fn last_msgs_and_history_collect_page_msgs_for_official_accounts() {
        assert!(LAST_MSG_BUCKETS
            .iter()
            .any(|&(bucket, in_group)| bucket == "pageMsgs" && !in_group));

        let mut threads: Vec<ThreadDto> = Vec::new();
        let last_msgs = json!({
            "error_code": 0,
            "data": {
                "pageMsgs": [
                    {
                        "msgId": "oa-msg-1",
                        "uidFrom": "4000012345",
                        "idTo": "100",
                        "dName": "Zalo Official",
                        "msgType": "chat.text",
                        "content": "Thông báo mới từ OA",
                        "ts": 1_760_000_050_000_i64
                    }
                ]
            }
        });
        let (_known, collected) = apply_last_msgs_to_threads_collecting(
            &mut threads,
            &last_msgs,
            "100",
            "cloud_100",
            &HashMap::new(),
        );
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].id, "4000012345");
        assert_eq!(threads[0].title, "Zalo Official");
        assert_eq!(threads[0].kind, ThreadKind::Direct);
        assert_eq!(threads[0].last_preview, "Thông báo mới từ OA");
        assert_eq!(threads[0].last_ts, 1_760_000_050_000);
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0].msg_id, "oa-msg-1");
        assert_eq!(collected[0].thread_id, "4000012345");

        let history_items = extract_history_items(&last_msgs).unwrap();
        assert_eq!(history_items.len(), 1);
        assert_eq!(history_items[0]["msgId"], "oa-msg-1");
    }

    #[test]
    fn parse_all_thread_ids_from_archived_list_strict_errors_on_failure_and_preserves_direct_and_group()
    {
        // Non-zero error_code must return Err (never empty Vec)
        assert!(parse_all_thread_ids_from_archived_list_strict(&json!({
            "error_code": -1,
            "error_message": "rate_limited",
            "data": {}
        }))
        .is_err());

        // Missing expected list container must return Err
        assert!(parse_all_thread_ids_from_archived_list_strict(&json!({
            "error_code": 0,
            "data": { "version": 5 }
        }))
        .is_err());

        // Explicit empty items array is an authoritative empty archived list
        let empty = parse_all_thread_ids_from_archived_list_strict(&json!({
            "error_code": 0,
            "data": { "version": 6, "items": [] }
        }))
        .unwrap();
        assert!(empty.is_empty());

        // Parses both direct (type 0) and group (type 1 -> g{id}) items cleanly
        let parsed = parse_all_thread_ids_from_archived_list_strict(&json!({
            "error_code": 0,
            "data": {
                "version": 7,
                "items": [
                    { "id": "1001", "type": 0 },
                    { "id": "2002", "type": 1 },
                    { "id": "u3003", "type": 0 }
                ]
            }
        }))
        .unwrap();
        assert_eq!(parsed, vec!["1001", "g2002", "3003"]);
    }

    #[test]
    fn parse_hidden_chats_full_and_media_store_response_and_logout_url() {
        let hidden = parse_hidden_chats_full(&json!({
            "error_code": 0,
            "data": {
                "pin": "81dc9bdb52d04dc20036dbd8313ed055",
                "threads": [
                    { "thread_id": "1001", "is_group": 0 },
                    { "thread_id": "2002", "is_group": 1 }
                ]
            }
        }))
        .unwrap();
        assert_eq!(
            hidden.pin_md5.as_deref(),
            Some("81dc9bdb52d04dc20036dbd8313ed055")
        );
        assert!(hidden.all_ids.contains("1001"));
        assert!(hidden.all_ids.contains("g2002"));

        let page = parse_media_store_response(
            &json!({
                "error_code": 0,
                "data": {
                    "hasMore": 1,
                    "lastId": "cursor-42",
                    "items": [
                        {
                            "id": "ms-1",
                            "globalMsgId": "gm-1",
                            "clientMsgId": "cm-1",
                            "ownerId": "u1",
                            "type": "video",
                            "src": "https://v.zdn.vn/1.mp4",
                            "thumb": "https://t.zdn.vn/1.jpg",
                            "title": "clip.mp4",
                            "duration": 9500,
                            "createdTime": 1770000100000i64
                        },
                        {
                            "id": "ms-2",
                            "globalMsgId": "gm-2",
                            "ownerId": "u2",
                            "type": "photo",
                            "src": "https://p.zdn.vn/2.jpg",
                            "createdTime": 1770000200000i64
                        }
                    ]
                }
            }),
            "g2002",
            "media",
        );
        assert!(page.has_more);
        assert_eq!(page.last_id.as_deref(), Some("cursor-42"));
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.items[0].media_type, "video");
        assert_eq!(page.items[0].duration_ms, Some(9500));
        assert_eq!(page.items[0].thumb_url, "https://t.zdn.vn/1.jpg");
        assert_eq!(page.items[1].global_msg_id, "gm-2");
    }

    #[test]
    fn label_requests_stringify_payloads_preserve_group_prefix_and_check_errors_p0_4() {
        let folder = ChatFolderDto {
            id: "label-1".into(),
            name: "Khách VIP".into(),
            icon: "tag".into(),
            color: "#FF5733".into(),
            thread_ids: vec!["1001".into(), "g9001".into()],
            excluded_thread_ids: vec![],
            include_kinds: vec![],
            only_unread: false,
            exclude_muted: false,
            position: 0,
            remote_label_id: Some("1".into()),
        };
        let upd_body = build_update_labels_body(&[folder], 7, "imei-l");
        let label_data_str = upd_body["labelData"].as_str().expect("labelData string");
        let parsed: Value = serde_json::from_str(label_data_str).unwrap();
        assert_eq!(parsed[0]["conversations"], json!(["1001", "g9001"]));

        let (add_ep, add_body) = build_manage_label_request(
            &LabelManageAction::Add {
                text: "Work".into(),
                color: "#0068FF".into(),
                emoji: Some("🔥".into()),
                add_conversations: vec!["1001".into(), "g9001".into()],
            },
            "imei-l",
        );
        assert_eq!(add_ep, "/api/convlabel/manage/add");
        assert!(add_body["labelInfo"].is_string());
        let add_info: Value = serde_json::from_str(add_body["labelInfo"].as_str().unwrap()).unwrap();
        assert_eq!(add_info["text"], "Work");
        assert_eq!(add_body["add"], json!(["1001", "g9001"]));

        let (edit_ep, edit_body) = build_manage_label_request(
            &LabelManageAction::Update {
                id: "5".into(),
                text: "Work 2".into(),
                color: "#0068FF".into(),
                offset: 1,
                add_conversations: vec!["g9002".into()],
                remove_conversations: vec!["g9001".into()],
            },
            "imei-l",
        );
        assert_eq!(edit_ep, "/api/convlabel/manage/update");
        assert!(edit_body["labelInfo"].is_string());
        assert_eq!(edit_body["add"], json!(["g9002"]));
        assert_eq!(edit_body["remove"], json!(["g9001"]));

        let (reorder_ep, reorder_body) = build_manage_label_request(
            &LabelManageAction::Reorder {
                ordered: vec![("5".into(), 0), ("1".into(), 1)],
            },
            "imei-l",
        );
        assert_eq!(reorder_ep, "/api/convlabel/manage/reorder");
        assert!(reorder_body["lsLabelInfo"].is_string());
        let ls_val: Value =
            serde_json::from_str(reorder_body["lsLabelInfo"].as_str().unwrap()).unwrap();
        assert_eq!(ls_val[0]["id"], 5);
        assert_eq!(ls_val[0]["offset"], 0);

        // Non-zero error_code (e.g. version conflict 230) must return Err
        assert!(ensure_error_code_zero(
            &json!({ "error_code": 230, "error_message": "version mismatch" }),
            "label sync"
        )
        .is_err());
        assert!(ensure_error_code_zero(&json!({ "error_code": 0, "data": {} }), "label sync").is_ok());

        // format_label_conversation_id preserves existing `g` and adds `g` for groups
        assert_eq!(format_label_conversation_id("g9001", true), "g9001");
        assert_eq!(format_label_conversation_id("9001", true), "g9001");
        assert_eq!(format_label_conversation_id("1001", false), "1001");
    }

    #[test]
    fn pin_topic_uses_int_msg_type_and_deleteconver_uses_string_cli_msg_id_p1_7_10() {
        let msg = MessageDto {
            msg_id: "5550001".into(),
            cli_msg_id: Some("177000555".into()),
            thread_id: "g9001".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Important".into(),
            msg_type: "chat.text".into(),
            ts: 1_770_005_550_000,
            is_outgoing: true,
            ..Default::default()
        };
        let pin_params: Value = serde_json::from_str(&build_pin_message_topic_params(&msg)).unwrap();
        assert_eq!(pin_params["msg_type"], 1);
        assert!(pin_params["msg_type"].is_i64());

        let (_, ep, del_body) = build_delete_conversation_body(
            "g9001",
            ThreadKind::Group,
            Some(&msg),
            "u1",
            "s2m",
            "imei-d",
            1770009999,
        );
        assert_eq!(ep, "/api/group/deleteconver");
        assert_eq!(del_body["cliMsgId"], "1770009999");
        assert!(del_body["cliMsgId"].is_string());
    }

    #[test]
    fn parse_muted_conversations_uses_system_time_remainder_when_start_time_zero_p1_9() {
        let now_sec = chrono::Utc::now().timestamp();
        let resp = json!({
            "error_code": 0,
            "data": {
                "chatEntries": [
                    {
                        "id": "1001",
                        "duration": 3600,
                        "startTime": 0,
                        "systemTime": now_sec - 600,
                        "currentTime": now_sec
                    },
                    {
                        "id": "1002",
                        "duration": 3600,
                        "startTime": 0,
                        "systemTime": now_sec - 4000,
                        "currentTime": now_sec
                    }
                ],
                "groupChatEntries": []
            }
        });
        let map = parse_muted_conversations_response(&resp, now_sec * 1000).unwrap();
        let until_ms = *map.get("1001").expect("active timed mute should be kept");
        let expected_ms = (now_sec + 3000) * 1000;
        assert!(
            (until_ms - expected_ms).abs() < 5_000,
            "expected ~3000s remaining (not full 3600s), got delta {}ms",
            until_ms - expected_ms
        );
        // Expired mute (elapsed 4000s > duration 3600s) must be omitted
        assert!(!map.contains_key("1002"));
    }

    #[test]
    fn last_msg_wrapper_with_outer_id_zero_ts_and_zero_msg_id_collects_message_without_divergence() {
        let mut threads: Vec<ThreadDto> = Vec::new();
        let last_msgs = json!({
            "error_code": 0,
            "data": {
                "conversations": [
                    {
                        "id": "88001122",
                        "ts": 0,
                        "msgId": "0",
                        "unread": 3,
                        "lastMsg": {
                            "msgId": "99001122",
                            "cliMsgId": "1765000010001",
                            "ts": 1_765_000_010_000_i64,
                            "content": "Chiều nay họp lúc 3h nhé",
                            "msgType": "webchat",
                            "uidFrom": "88001122",
                            "dName": "Minh Anh"
                        }
                    },
                    {
                        "uid": "88003344_0",
                        "ts": 0,
                        "isUnread": true,
                        "lastMsg": {
                            "cliMsgId": "1765000020002",
                            "sendTime": 1_765_000_020_000_i64,
                            "content": "Đã chuyển khoản rồi bạn",
                            "msgType": "webchat",
                            "isSelf": 0,
                            "dName": "Khách Hàng"
                        }
                    },
                    {
                        "id": "g555001",
                        "groupName": "Dự án Teza",
                        "ts": 0,
                        "msgId": "0",
                        "unreadCount": 1,
                        "lastMsg": {
                            "globalMsgId": "99005551",
                            "ts": 1_765_000_030_000_i64,
                            "msgType": "chat.miniapp",
                            "uidFrom": "88001122",
                            "dName": "Minh Anh",
                            "content": { "appId": "vn.teza.checkin", "payload": { "ok": true } }
                        }
                    }
                ]
            }
        });

        let (read_known, collected, last_msg_ids) = apply_last_msgs_to_threads_with_ids(
            &mut threads,
            &last_msgs,
            "100000",
            "cloud_100000",
            &HashMap::new(),
        );

        // 1. Direct wrapper with outer `id`, `ts: 0`, `msgId: "0"` keeps outer unread & id while
        //    inner `lastMsg` provides real `msgId`, `ts`, and `content`.
        let t1 = threads.iter().find(|t| t.id == "88001122").expect("t1 present");
        assert_eq!(t1.last_ts, 1_765_000_010_000);
        assert_eq!(t1.unread_count, 3);
        assert!(read_known.contains("88001122"));
        assert_eq!(last_msg_ids.get("88001122").map(String::as_str), Some("99001122"));
        let m1 = collected
            .iter()
            .find(|m| m.thread_id == "88001122")
            .expect("m1 must be collected");
        assert_eq!(m1.msg_id, "99001122");
        assert_eq!(m1.ts, 1_765_000_010_000);
        assert_eq!(m1.text, "Chiều nay họp lúc 3h nhé");

        // 2. Wrapper keyed only by outer `uid` + inner `cliMsgId` + `sendTime` uses `cliMsgId`
        //    (never mistaking outer `uid` or `id` for `msg_id`).
        let t2 = threads.iter().find(|t| t.id == "88003344").expect("t2 present");
        assert_eq!(t2.last_ts, 1_765_000_020_000);
        assert_eq!(t2.unread_count, 1);
        let m2 = collected
            .iter()
            .find(|m| m.thread_id == "88003344")
            .expect("m2 must be collected");
        assert_eq!(m2.msg_id, "1765000020002");
        assert_eq!(m2.ts, 1_765_000_020_000);
        assert_eq!(m2.text, "Đã chuyển khoản rồi bạn");

        // 3. Group wrapper with unfamiliar `chat.miniapp` non-empty content is collected & matched
        //    by `extract_last_messages_for_thread` (including `g`-prefixed target IDs).
        let t3 = threads.iter().find(|t| t.id == "555001").expect("t3 present");
        assert_eq!(t3.kind, ThreadKind::Group);
        assert_eq!(t3.title, "Dự án Teza");
        assert_eq!(t3.last_ts, 1_765_000_030_000);
        let recovered_direct = extract_last_messages_for_thread(
            &last_msgs,
            "88001122",
            false,
            "100000",
            "cloud_100000",
            &HashMap::new(),
        );
        assert_eq!(recovered_direct.len(), 1);
        assert_eq!(recovered_direct[0].msg_id, "99001122");

        let recovered_group = extract_last_messages_for_thread(
            &last_msgs,
            "g555001",
            true,
            "100000",
            "cloud_100000",
            &HashMap::new(),
        );
        assert_eq!(recovered_group.len(), 1);
        assert_eq!(recovered_group[0].thread_id, "g555001");
        assert_eq!(recovered_group[0].msg_id, "99005551");
        assert_eq!(recovered_group[0].text, "[Tin nhắn]");
    }

    #[test]
    fn alias_v2_pagination_and_apply_preserves_original_name() {
        let body = build_alias_list_v2_body(2, 200, "imei-alias");
        assert_eq!(
            body,
            json!({ "page": 2, "count": 200, "src": 0, "imei": "imei-alias" })
        );

        let page1 = json!({
            "error_code": 0,
            "data": {
                "hasMore": true,
                "items": [
                    { "userId": "1001_0", "alias": "Sếp An" },
                    { "userId": "1002", "alias": "Anh Bình" }
                ]
            }
        });
        let (entries1, has_more1) = parse_alias_list_page(&page1, 200).unwrap();
        assert!(has_more1);
        assert_eq!(
            entries1,
            vec![
                ("1001".to_string(), "Sếp An".to_string()),
                ("1002".to_string(), "Anh Bình".to_string()),
            ]
        );

        let page2 = json!({
            "error_code": 0,
            "data": {
                "hasMore": false,
                "items": [
                    { "userId": "1003", "alias": "Chị Chi" }
                ]
            }
        });
        let (entries2, has_more2) = parse_alias_list_page(&page2, 200).unwrap();
        assert!(!has_more2);
        assert_eq!(entries2, vec![("1003".to_string(), "Chị Chi".to_string())]);

        let mut threads = vec![
            ThreadDto {
                id: "1001".into(),
                title: "Nguyễn Văn An".into(),
                original_name: String::new(),
                alias: String::new(),
                kind: ThreadKind::Direct,
                ..Default::default()
            },
            ThreadDto {
                id: "1002".into(),
                title: "1002".into(),
                original_name: String::new(),
                alias: String::new(),
                kind: ThreadKind::Direct,
                ..Default::default()
            },
        ];
        let mut aliases = HashMap::new();
        aliases.insert("1001".into(), "Sếp An".into());
        aliases.insert("1002".into(), "Anh Bình".into());
        apply_alias_map_to_threads(&mut threads, &aliases);

        assert_eq!(threads[0].title, "Sếp An");
        assert_eq!(threads[0].alias, "Sếp An");
        assert_eq!(threads[0].original_name, "Nguyễn Văn An");

        assert_eq!(threads[1].title, "Anh Bình");
        assert_eq!(threads[1].alias, "Anh Bình");
        // Numeric fallback ID must NOT pollute `original_name`.
        assert_eq!(threads[1].original_name, "");
    }

    #[test]
    fn extract_group_member_uids_from_getmg_v2_strips_versions_and_skips_removed() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "gridInfoMap": {
                    "g55001": {
                        "name": "Nhóm Dev",
                        "creatorId": "1001_0",
                        "adminIds": ["1002_3"],
                        "memVerList": ["1001_9", "1002_3", "1003_1", "1003_2", "0"]
                    },
                    "55002": {
                        "name": "Nhóm Đã Rời",
                        "memVerList": ["1001_0", "1004_0"]
                    }
                },
                "removedsGroup": ["g55002"]
            }
        });
        let map = extract_group_member_uids_from_getmg_v2(&resp);
        assert_eq!(map.len(), 1);
        assert_eq!(
            map.get("55001"),
            Some(&vec!["1001".to_string(), "1002".to_string(), "1003".to_string()])
        );
        assert!(!map.contains_key("55002"));
    }

    #[test]
    fn parse_contacts_friends_onlines_and_blocked_users() {
        let friends_body = build_all_friends_body("imei-f");
        assert_eq!(
            friends_body,
            json!({
                "incInvalid": 1,
                "page": 1,
                "count": 20000,
                "avatar_size": 160,
                "actiontime": 0,
                "imei": "imei-f"
            })
        );

        let close_resp = json!({
            "error_code": 0,
            "data": ["1001_0", 1009]
        });
        let close_ids = parse_close_friends_response(&close_resp);
        assert!(close_ids.contains("1001"));
        assert!(close_ids.contains("1009"));

        let mut aliases = HashMap::new();
        aliases.insert("1001".to_string(), "Bạn Thân An".to_string());

        let friends_resp = json!({
            "error_code": 0,
            "data": [
                {
                    "userId": "1001",
                    "displayName": "Nguyễn An",
                    "zaloName": "an_ng",
                    "avatar": "//s160-ava-talk.zadn.vn/an.jpg",
                    "phoneNumber": "0901234567",
                    "isBlocked": 0,
                    "lastActionTime": 1_765_000_010_i64,
                    "lastOnlineTime": 1_765_000_020_i64
                },
                {
                    "userId": "9999",
                    "displayName": "Me Self"
                },
                {
                    "userId": "cloud_9999",
                    "displayName": "Cloud"
                },
                {
                    "userId": "1002",
                    "displayName": "Trần Bình",
                    "zaloName": "binh_tr",
                    "isBlocked": 1,
                    "isOnline": true
                }
            ]
        });
        let friends = parse_contact_friends_response(
            &friends_resp,
            &close_ids,
            &aliases,
            "9999",
            "cloud_9999",
        )
        .unwrap();
        assert_eq!(friends.len(), 2);
        assert_eq!(friends[0].uid, "1001");
        assert_eq!(friends[0].display_name, "Nguyễn An");
        assert_eq!(friends[0].zalo_name, "an_ng");
        assert_eq!(friends[0].alias, "Bạn Thân An");
        assert_eq!(friends[0].phone, "0901234567");
        assert!(friends[0].is_close_friend);
        assert!(!friends[0].is_blocked);
        assert_eq!(friends[0].last_action_ts, 1_765_000_010_000);
        assert_eq!(friends[0].last_online_ts, 1_765_000_020_000);
        assert_eq!(friends[1].uid, "1002");
        assert!(!friends[1].is_close_friend);
        assert!(friends[1].is_blocked);
        assert!(friends[1].is_online);

        assert_eq!(build_friend_onlines_body("imei-onl"), json!({ "imei": "imei-onl" }));
        let onlines_resp = json!({
            "error_code": 0,
            "data": {
                "onlines": [
                    { "userId": "1001_0", "status": "online", "lastOnline": 1_765_000_500_i64 },
                    { "userId": "1002", "status": "{\"status\":\"offline\"}", "lastOnline": 1_765_000_100_i64 }
                ]
            }
        });
        let onlines = parse_friend_onlines_response(&onlines_resp).unwrap();
        assert_eq!(onlines.len(), 2);
        assert_eq!(onlines[0].uid, "1001");
        assert!(onlines[0].is_online);
        assert_eq!(onlines[0].status, "online");
        assert_eq!(onlines[0].last_online_ts, 1_765_000_500_000);
        assert_eq!(onlines[1].uid, "1002");
        assert!(!onlines[1].is_online);
        assert_eq!(onlines[1].status, "offline");

        assert_eq!(
            build_blocked_users_body(2),
            json!({ "page": 2, "count": 50, "avatar": 75 })
        );
        let blocked_resp = json!({
            "error_code": 0,
            "data": {
                "has_more": 1,
                "profiles": [
                    {
                        "userId": "3001_0",
                        "displayName": "Spam Account",
                        "avatar": "https://s75-ava-talk.zadn.vn/spam.jpg"
                    },
                    {
                        "userId": "3002",
                        "zaloName": "anon_user",
                        "avatar": "//s75-ava-talk.zadn.vn/default"
                    }
                ]
            }
        });
        let (blocked, has_more) = parse_blocked_users_page(&blocked_resp).unwrap();
        assert!(has_more);
        assert_eq!(blocked.len(), 2);
        assert_eq!(blocked[0].uid, "3001");
        assert_eq!(blocked[0].display_name, "Spam Account");
        assert_eq!(blocked[0].avatar, "https://s75-ava-talk.zadn.vn/spam.jpg");
        assert_eq!(blocked[1].uid, "3002");
        assert_eq!(blocked[1].display_name, "anon_user");
        assert_eq!(blocked[1].avatar, "");
    }

    #[test]
    fn parse_contact_friends_online_fallback_and_threshold() {
        let now_ms: i64 = 1_765_000_500_000;
        let resp = json!({
            "error_code": 0,
            "data": [
                {
                    // Recent lastActionTime within FRIEND_ACTIVE_THRESHOLD_MS (180_000 ms), no lastOnlineTime -> online
                    "userId": "2001",
                    "displayName": "Active Friend",
                    "lastActionTime": now_ms - (FRIEND_ACTIVE_THRESHOLD_MS - 1_000),
                    "lastOnlineTime": 0
                },
                {
                    // Exact boundary == FRIEND_ACTIVE_THRESHOLD_MS -> online
                    "userId": "2002",
                    "displayName": "Boundary Friend",
                    "lastActionTime": now_ms - FRIEND_ACTIVE_THRESHOLD_MS
                },
                {
                    // Stale lastActionTime (> 180_000 ms) -> offline, still retains last_online_ts fallback
                    "userId": "2003",
                    "displayName": "Offline Friend",
                    "lastActionTime": now_ms - (FRIEND_ACTIVE_THRESHOLD_MS + 1_000)
                },
                {
                    // Explicit isOnline: false stays authoritative even when lastActionTime is recent
                    "userId": "2004",
                    "displayName": "Explicit Offline",
                    "lastActionTime": now_ms - 5_000,
                    "isOnline": false
                },
                {
                    // Explicit isOnline: true stays authoritative even when timestamps are 0
                    "userId": "2005",
                    "displayName": "Explicit Online",
                    "isOnline": true
                },
                {
                    // No timestamps and no explicit flag -> offline and omitted from derived online statuses
                    "userId": "2006",
                    "displayName": "No Presence"
                }
            ]
        });

        let friends = parse_contact_friends_response_at(
            &resp,
            &HashSet::new(),
            &HashMap::new(),
            "9999",
            "cloud_9999",
            now_ms,
        )
        .unwrap();
        assert_eq!(friends.len(), 6);

        assert_eq!(friends[0].uid, "2001");
        assert!(friends[0].is_online);
        assert_eq!(friends[0].last_online_ts, now_ms - (FRIEND_ACTIVE_THRESHOLD_MS - 1_000));
        assert_eq!(friends[0].last_action_ts, now_ms - (FRIEND_ACTIVE_THRESHOLD_MS - 1_000));

        assert_eq!(friends[1].uid, "2002");
        assert!(friends[1].is_online);
        assert_eq!(friends[1].last_online_ts, now_ms - FRIEND_ACTIVE_THRESHOLD_MS);

        assert_eq!(friends[2].uid, "2003");
        assert!(!friends[2].is_online);
        assert_eq!(friends[2].last_online_ts, now_ms - (FRIEND_ACTIVE_THRESHOLD_MS + 1_000));

        assert_eq!(friends[3].uid, "2004");
        assert!(!friends[3].is_online);
        assert_eq!(friends[3].last_online_ts, now_ms - 5_000);

        assert_eq!(friends[4].uid, "2005");
        assert!(friends[4].is_online);
        assert_eq!(friends[4].last_online_ts, 0);

        assert_eq!(friends[5].uid, "2006");
        assert!(!friends[5].is_online);
        assert_eq!(friends[5].last_online_ts, 0);

        let derived = friend_onlines_from_contact_friends(&friends);
        assert_eq!(derived.len(), 5);
        assert!(derived.iter().all(|s| s.uid != "2006"));
        assert_eq!(derived[0].uid, "2001");
        assert!(derived[0].is_online);
        assert_eq!(derived[0].status, "online");
        assert_eq!(derived[1].uid, "2002");
        assert!(derived[1].is_online);
        assert_eq!(derived[1].status, "online");
        assert_eq!(derived[2].uid, "2003");
        assert!(!derived[2].is_online);
        assert_eq!(derived[2].status, "offline");
        assert_eq!(derived[3].uid, "2004");
        assert!(!derived[3].is_online);
        assert_eq!(derived[3].status, "offline");
        assert_eq!(derived[4].uid, "2005");
        assert!(derived[4].is_online);
        assert_eq!(derived[4].status, "online");
    }

    #[test]
    fn friends_raw_cache_hit_expiry_invalidation_and_generation_guard() {
        let uid1 = "990001";
        let uid2 = "990002";
        invalidate_friends_cache(uid1);
        invalidate_friends_cache(uid2);

        let t0 = Instant::now();
        let payload1 = json!({ "error_code": 0, "data": [{ "userId": "101" }] });
        let payload2 = json!({ "error_code": 0, "data": [{ "userId": "202" }] });

        // Store and hit within 45s TTL
        let gen1 = current_friends_cache_gen(uid1);
        assert!(store_cached_friends_raw_at(uid1, gen1, payload1.clone(), t0));
        let gen2 = current_friends_cache_gen(uid2);
        assert!(store_cached_friends_raw_at(uid2, gen2, payload2.clone(), t0));

        assert_eq!(
            get_cached_friends_raw_at(uid1, t0 + Duration::from_secs(44)),
            Some(payload1.clone())
        );
        // Expired at exact TTL boundary (45s)
        assert_eq!(
            get_cached_friends_raw_at(uid1, t0 + FRIENDS_RAW_CACHE_TTL),
            None
        );

        // Re-populate uid1, then capture in-flight generation before mutation invalidation
        let gen_inflight = current_friends_cache_gen(uid1);
        assert!(store_cached_friends_raw_at(uid1, gen_inflight, payload1.clone(), t0));
        invalidate_friends_cache(uid1);

        // uid1 is evicted immediately while uid2 remains cached
        assert_eq!(get_cached_friends_raw_at(uid1, t0 + Duration::from_secs(1)), None);
        assert_eq!(
            get_cached_friends_raw_at(uid2, t0 + Duration::from_secs(1)),
            Some(payload2.clone())
        );
        // Stale in-flight fetch using pre-invalidation generation must NOT poison the cache
        assert!(!store_cached_friends_raw_at(
            uid1,
            gen_inflight,
            payload1.clone(),
            t0 + Duration::from_secs(2)
        ));
        assert_eq!(get_cached_friends_raw_at(uid1, t0 + Duration::from_secs(2)), None);

        // Fresh generation after invalidation stores cleanly
        let gen_fresh = current_friends_cache_gen(uid1);
        assert!(store_cached_friends_raw_at(
            uid1,
            gen_fresh,
            payload1.clone(),
            t0 + Duration::from_secs(3)
        ));
        assert_eq!(
            get_cached_friends_raw_at(uid1, t0 + Duration::from_secs(4)),
            Some(payload1)
        );

        // Global invalidation clears all accounts and rejects stale in-flight writes
        let gen_before_global = current_friends_cache_gen(uid2);
        invalidate_friends_cache("");
        assert_eq!(get_cached_friends_raw_at(uid1, t0 + Duration::from_secs(5)), None);
        assert_eq!(get_cached_friends_raw_at(uid2, t0 + Duration::from_secs(5)), None);
        assert!(!store_cached_friends_raw_at(
            uid2,
            gen_before_global,
            payload2,
            t0 + Duration::from_secs(6)
        ));
    }

    #[test]
    fn friend_onlines_404_cooldown_hit_expiry_and_err_detection() {
        let uid = "990099";
        let t0 = Instant::now();
        assert!(!is_friend_onlines_404_cooled_down_at(uid, t0));

        let err_404: anyhow::Error = SessionError::Http {
            status: 404,
            body: "Not Found".into(),
        }
        .into();
        let err_429: anyhow::Error = SessionError::Http {
            status: 429,
            body: "Too Many Requests".into(),
        }
        .into();
        let err_expired: anyhow::Error = SessionError::Expired { code: -108 }.into();
        assert!(is_http_404_err(&err_404));
        assert!(!is_http_404_err(&err_429));
        assert!(!is_http_404_err(&err_expired));

        mark_friend_onlines_404_at(uid, t0);
        assert!(is_friend_onlines_404_cooled_down_at(
            uid,
            t0 + Duration::from_secs(599)
        ));
        assert!(!is_friend_onlines_404_cooled_down_at(
            uid,
            t0 + FRIEND_ONLINES_404_COOLDOWN
        ));
    }

    #[test]
    fn build_user_profile_dto_falls_back_to_dob_timestamp_when_sdob_missing_or_masked() {
        let known = HashMap::new();

        // 1995-08-15 00:00:00 +07:00 == 1995-08-14 17:00:00 UTC == 808419600
        let masked_self = json!({
            "displayName": "Tester",
            "sdob": "**/**/****",
            "dob": 808_419_600_i64,
        });
        let dto_masked =
            build_user_profile_dto("1001", Some(&masked_self), "1001", "", "", &known);
        assert_eq!(dto_masked.sdob, "15/08/1995");

        // Bullet-masked sdob with string dob
        let bullet_masked = json!({
            "displayName": "Tester",
            "sdob": "••/••/••••",
            "dob": "808419600",
        });
        let dto_bullet =
            build_user_profile_dto("1001", Some(&bullet_masked), "1001", "", "", &known);
        assert_eq!(dto_bullet.sdob, "15/08/1995");

        // Pre-1970 negative Unix timestamp: 1960-05-20 00:00:00 +07:00 == -303548400
        let pre_1970 = json!({
            "displayName": "Senior",
            "sdob": "",
            "dob": -303_548_400_i64,
        });
        let dto_pre_1970 =
            build_user_profile_dto("1002", Some(&pre_1970), "1002", "", "", &known);
        assert_eq!(dto_pre_1970.sdob, "20/05/1960");

        // Zero dob preserves partial/masked sdob without fabricating 1970-01-01
        let hidden_peer = json!({
            "displayName": "Peer",
            "sdob": "15/08",
            "dob": 0,
        });
        let dto_hidden =
            build_user_profile_dto("2001", Some(&hidden_peer), "1001", "", "", &known);
        assert_eq!(dto_hidden.sdob, "15/08");

        // Valid full calendar sdob is preserved directly
        let explicit_sdob = json!({
            "displayName": "Explicit",
            "sdob": "12/03/1998",
            "dob": 808_419_600_i64,
        });
        let dto_explicit =
            build_user_profile_dto("2002", Some(&explicit_sdob), "1001", "", "", &known);
        assert_eq!(dto_explicit.sdob, "12/03/1998");

        assert_eq!(
            format_iso_dob_to_sdob("1995-08-15").as_deref(),
            Some("15/08/1995")
        );
        assert!(format_iso_dob_to_sdob("not-a-date").is_none());
    }

    #[test]
    fn preloadconvers_get_last_msgs_request_builder_matches_zalo_pc_bundle_schema() {
        let inputs = vec![
            ("10001".to_string(), ThreadKind::Direct, Some("555001".to_string())),
            ("10002".to_string(), ThreadKind::Direct, None),
            ("10003".to_string(), ThreadKind::Direct, Some("local-temp-1".to_string())),
            ("888111".to_string(), ThreadKind::Group, Some("777001".to_string())),
            ("g888222".to_string(), ThreadKind::Group, None),
            ("cloud-me".to_string(), ThreadKind::Cloud, Some("999".to_string())),
            ("".to_string(), ThreadKind::Direct, Some("123".to_string())),
        ];
        let map = build_preload_last_msgs_map(&inputs);
        assert_eq!(map.len(), 5);
        assert_eq!(map.get("10001_0").and_then(Value::as_str), Some("555001"));
        assert_eq!(map.get("10002_0").and_then(Value::as_str), Some("0"));
        assert_eq!(map.get("10003_0").and_then(Value::as_str), Some("0"));
        assert_eq!(map.get("888111_1").and_then(Value::as_str), Some("777001"));
        assert_eq!(map.get("888222_1").and_then(Value::as_str), Some("0"));
        assert!(!map.contains_key("cloud-me_0"));

        let body = build_preload_last_msgs_body(&map, "imei-pc-261112");
        assert_eq!(body["imei"], "imei-pc-261112");
        let parsed_inner: Value =
            serde_json::from_str(body["threadIdLocalMsgId"].as_str().unwrap()).unwrap();
        assert_eq!(parsed_inner["10001_0"], "555001");
        assert_eq!(parsed_inner["888222_1"], "0");
    }

    #[test]
    fn preloadconvers_get_last_msgs_response_parser_handles_rich_types_seens_empty_error_and_expiry()
    {
        let mut names = HashMap::new();
        names.insert("20001".to_string(), "Minh".to_string());
        let resp = json!({
            "error_code": 0,
            "data": {
                "msgs": [
                    {
                        "msgId": "900101",
                        "cliMsgId": "1735100001000",
                        "uidFrom": "20001",
                        "idTo": "0",
                        "msgType": "webchat",
                        "content": "Chào buổi sáng",
                        "ts": "1735100001000",
                        "dName": "Minh",
                        "ttl": 86400000
                    }
                ],
                "groupMsgs": [
                    {
                        "msgId": "900202",
                        "cliMsgId": "1735100002000",
                        "uidFrom": "20001",
                        "idTo": "888111",
                        "msgType": "chat.photo",
                        "content": {
                            "href": "https://f10-zpg-r.zdn.vn/photo.jpg",
                            "thumb": "https://f10-zpg-r.zdn.vn/thumb.jpg",
                            "title": "Ảnh hiện trường"
                        },
                        "ts": "1735100002000",
                        "dName": "Minh"
                    }
                ],
                "clearUnreads": [
                    {
                        "idTo": "20001",
                        "lastMsgId": "900101",
                        "lastCliMsgId": "1735100001000",
                        "isGroup": 0
                    }
                ],
                "seens": [
                    {
                        "idTo": "888111",
                        "msgId": "900202",
                        "ts": 1735100005000_i64,
                        "isGroup": 1
                    }
                ]
            }
        });

        let parsed =
            parse_preload_last_msgs_response(&resp, "10000", "cloud-me", &names).unwrap();
        assert_eq!(parsed.messages.len(), 2);
        let direct_msg = parsed
            .messages
            .iter()
            .find(|m| m.msg_id == "900101")
            .unwrap();
        assert_eq!(direct_msg.thread_id, "20001");
        assert_eq!(direct_msg.text, "Chào buổi sáng");
        assert_eq!(direct_msg.ttl_ms, 86_400_000);

        let group_msg = parsed
            .messages
            .iter()
            .find(|m| m.msg_id == "900202")
            .unwrap();
        assert_eq!(group_msg.thread_id, "888111");
        assert!(group_msg
            .attachment_url
            .as_deref()
            .is_some_and(|u| u.contains("photo.jpg")));

        assert_eq!(parsed.seen_entries.len(), 2);
        let direct_seen = parsed
            .seen_entries
            .iter()
            .find(|s| s.thread_id == "20001")
            .unwrap();
        assert_eq!(direct_seen.last_read_in_ts, 1_735_100_001_000);
        let group_seen = parsed
            .seen_entries
            .iter()
            .find(|s| s.thread_id == "888111")
            .unwrap();
        assert!(group_seen.is_group);
        assert_eq!(group_seen.peer_read_ts, 1_735_100_005_000);

        // Empty response is valid and returns empty vectors.
        let empty = parse_preload_last_msgs_response(
            &json!({ "error_code": 0, "data": {} }),
            "10000",
            "cloud-me",
            &names,
        )
        .unwrap();
        assert!(empty.messages.is_empty());
        assert!(empty.seen_entries.is_empty());

        // Non-zero error code fails cleanly.
        assert!(parse_preload_last_msgs_response(
            &json!({ "error_code": 500, "error_message": "server busy" }),
            "10000",
            "cloud-me",
            &names,
        )
        .is_err());

        // Session expired code propagates SessionError::Expired.
        let exp_err = parse_preload_last_msgs_response(
            &json!({ "error_code": -102, "error_message": "session expired" }),
            "10000",
            "cloud-me",
            &names,
        )
        .unwrap_err();
        assert!(is_expired_err(&exp_err));
    }

    #[test]
    fn preloadconvers_get_last_seen_request_builder_chunks_and_parser_handles_schemas_and_expiry() {
        let mut threads_in: Vec<(String, ThreadKind)> = Vec::new();
        for i in 1..=120 {
            threads_in.push((format!("g{}", 500_000 + i), ThreadKind::Group));
        }
        // Duplicate bare group id should be deduplicated cleanly.
        threads_in.push(("500001".to_string(), ThreadKind::Group));
        for i in 1..=65 {
            threads_in.push((format!("{}", 100_000 + i), ThreadKind::Direct));
        }
        threads_in.push(("cloud-me".to_string(), ThreadKind::Cloud));

        let chunks = build_preload_last_seen_chunks(&threads_in, PRELOAD_LAST_SEEN_BATCH_SIZE);
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0].0.len(), 50);
        assert_eq!(chunks[0].1.len(), 50);
        assert_eq!(chunks[0].0[0], "500001"); // bare group id, no `g` prefix!
        assert_eq!(chunks[1].0.len(), 50);
        assert_eq!(chunks[1].1.len(), 15);
        assert_eq!(chunks[2].0.len(), 20);
        assert!(chunks[2].1.is_empty());

        let body = build_preload_last_seen_body(&chunks[0].0[..2], &chunks[0].1[..2]);
        let inner: Value = serde_json::from_str(body["param"].as_str().unwrap()).unwrap();
        assert_eq!(inner["group"], json!(["500001", "500002"]));
        assert_eq!(inner["oneone"], json!(["100001", "100002"]));

        // Nested stringified JSON response matching Zalo PC `_fetchLastSeenFromServer`
        let nested_resp = json!({
            "error_code": 0,
            "data": "{\"clearUnreadInfo\":[{\"idTo\":\"100001\",\"lastMsgId\":\"7771\",\"lastCliMsgId\":\"1735200001000\",\"isGroup\":0},{\"idTo\":\"500001\",\"lastMsgId\":\"8881\",\"ts\":1735200002000,\"isGroup\":1}],\"seens\":[{\"idTo\":\"100001\",\"msgId\":\"7770\",\"ts\":1735200000500,\"isGroup\":0}]}"
        });
        let entries = parse_preload_last_seen_response(&nested_resp).unwrap();
        assert_eq!(entries.len(), 2);
        let u1 = entries.iter().find(|e| e.thread_id == "100001").unwrap();
        assert!(!u1.is_group);
        assert_eq!(u1.last_msg_id.as_deref(), Some("7771"));
        assert_eq!(u1.last_read_in_ts, 1_735_200_001_000);
        assert_eq!(u1.peer_read_ts, 1_735_200_000_500);

        let g1 = entries.iter().find(|e| e.thread_id == "500001").unwrap();
        assert!(g1.is_group);
        assert_eq!(g1.last_msg_id.as_deref(), Some("8881"));
        assert_eq!(g1.last_read_in_ts, 1_735_200_002_000);

        // Empty / error / expired handling
        assert!(parse_preload_last_seen_response(&json!({ "error_code": 0, "data": {} }))
            .unwrap()
            .is_empty());
        assert!(
            parse_preload_last_seen_response(&json!({ "error_code": 112, "error_message": "err" }))
                .is_err()
        );
        let exp = parse_preload_last_seen_response(&json!({ "error_code": 600 })).unwrap_err();
        assert!(is_expired_err(&exp));
    }

    #[test]
    fn preload_last_msgs_local_map_caps_at_40_and_skips_uninitialized_threads() {
        let mut inputs: Vec<(String, ThreadKind, Option<String>)> = Vec::new();
        inputs.push(("cloud-me".into(), ThreadKind::Cloud, Some("999".into())));
        inputs.push(("no-local-1".into(), ThreadKind::Direct, None));
        inputs.push(("local-only".into(), ThreadKind::Direct, Some("local-123".into())));
        for i in 1..=60 {
            let kind = if i % 2 == 0 {
                ThreadKind::Group
            } else {
                ThreadKind::Direct
            };
            inputs.push((format!("{}", 10_000 + i), kind, Some(format!("{}", 700_000 + i))));
        }

        let map = build_preload_last_msgs_local_map(&inputs, PRELOAD_LAST_MSGS_BATCH_SIZE);
        assert_eq!(PRELOAD_LAST_MSGS_BATCH_SIZE, 40);
        assert_eq!(map.len(), 40);
        assert!(!map.contains_key("no-local-1_0"));
        assert!(!map.contains_key("local-only_0"));
        assert!(!map.contains_key("cloud-me_0"));
        assert_eq!(map.get("10001_0").and_then(Value::as_str), Some("700001"));
        assert_eq!(map.get("10002_1").and_then(Value::as_str), Some("700002"));
        assert!(!map.contains_key("10041_0"));

        // When no thread has a local server msgId yet, returns empty `{}` (matching Zalo PC).
        let empty = build_preload_last_msgs_local_map(
            &[("10001".into(), ThreadKind::Direct, None)],
            PRELOAD_LAST_MSGS_BATCH_SIZE,
        );
        assert!(empty.is_empty());
    }

    #[test]
    fn extract_history_items_unwraps_double_nested_and_top_level_group_msgs() {
        let double_nested = json!({
            "error_code": 0,
            "data": {
                "data": "{\"groupMsgs\":[{\"msgId\":\"501\",\"content\":\"Hi\"}],\"hasMore\":1}"
            }
        });
        let items = extract_history_items(&double_nested).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["msgId"], "501");
        assert!(extract_history_has_more(&double_nested, items.len()));

        let top_level = json!({
            "groupMsgs": [{ "msgId": "502", "content": "Top" }],
            "hasMore": 0
        });
        let top_items = extract_history_items(&top_level).unwrap();
        assert_eq!(top_items.len(), 1);
        assert_eq!(top_items[0]["msgId"], "502");
        assert!(!extract_history_has_more(&top_level, top_items.len()));

        let no_data = json!({ "error_code": 0 });
        assert!(extract_history_items(&no_data).unwrap().is_empty());
        assert!(!extract_history_has_more(&no_data, 0));
    }

    #[test]
    fn close_friends_404_cooldown_hit_and_expiry() {
        let uid = "880088";
        let t0 = Instant::now();
        assert!(!is_close_friends_404_cooled_down_at(uid, t0));
        mark_close_friends_404_at(uid, t0);
        assert!(is_close_friends_404_cooled_down_at(
            uid,
            t0 + Duration::from_secs(599)
        ));
        assert!(!is_close_friends_404_cooled_down_at(
            uid,
            t0 + FRIEND_ONLINES_404_COOLDOWN
        ));
    }

    #[test]
    fn cloud_history_url_includes_required_nretry_param() {
        let recent = build_cloud_history_url(
            "https://tt-group-cm.api.zaloapp.com/",
            "getrecentv2",
            "zpw_ver=697&zpw_type=30",
            "ENC_PAYLOAD",
        );
        assert_eq!(
            recent,
            "https://tt-group-cm.api.zaloapp.com/api/cm/getrecentv2?zpw_ver=697&zpw_type=30&params=ENC_PAYLOAD&nretry=0"
        );

        let old = build_cloud_history_url(
            "https://tt-group-cm.api.zaloapp.com",
            "getoldv2",
            "zpw_ver=697&zpw_type=30",
            "ENC_PAYLOAD",
        );
        assert_eq!(
            old,
            "https://tt-group-cm.api.zaloapp.com/api/cm/getoldv2?zpw_ver=697&zpw_type=30&params=ENC_PAYLOAD&nretry=0"
        );
    }

    #[test]
    fn pinned_fallback_label_handles_numeric_photo_type_32() {
        assert_eq!(pinned_fallback_label_for_msg_type("32"), Some("[Hình ảnh]"));
        assert_eq!(pinned_fallback_label_for_msg_type("49"), Some("[GIF]"));
    }
}
