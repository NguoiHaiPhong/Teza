use std::collections::HashSet;
use std::time::{Duration, Instant};

use futures_util::{stream, StreamExt};
use tauri::{AppHandle, Emitter};
use zalo_core::chat::messaging::{self, StickerItem};
use zalo_core::chat::StickerPackDetailDto;
use zalo_core::session::{normalize_allowed_media_url, Session};

use super::{
    check_sticker_epoch, chrono_now_ms, handle_sticker_session_expired, load_pack_detail_inner,
    load_personalized_ids_cached, local_sticker_items, persist_sticker_suggest_entries, AppState,
    STICKER_CACHE_TTL,
};
use crate::commands::media::validate_teza_media_remote_url;

const REFRESH_COOLDOWN: Duration = Duration::from_secs(5 * 60);
const CONTENT_TTL_MS: i64 = 24 * 60 * 60 * 1000;
const THUMB_LIMIT: usize = 48;
const THUMB_BYTES: u64 = 384 * 1024;

struct Exclusions {
    stickers: HashSet<String>,
    packs: HashSet<i64>,
}

impl Exclusions {
    fn allows(&self, item: &StickerItem) -> bool {
        !self.packs.contains(&(item.cate_id as i64))
            && !self.stickers.contains(&item.id.to_string())
            && !self.stickers.contains(&item.url)
            && item.url != item.sticker_sprite_url
    }
}

fn thumbnail_urls(
    items: &[StickerItem],
    packs: &[StickerPackDetailDto],
    blocked: &Exclusions,
) -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |raw: &str| {
        if result.len() >= THUMB_LIMIT || raw.is_empty() || raw.len() > 2048 {
            return;
        }
        let Ok(url) = normalize_allowed_media_url(raw) else { return };
        let path = url.path().to_ascii_lowercase();
        if url.scheme() != "https" || path.contains("sprite") || path.ends_with(".gif") {
            return;
        }
        if let Ok(url) = validate_teza_media_remote_url(url.as_str()) {
            if !blocked.stickers.contains(&url) && seen.insert(url.clone()) {
                result.push(url);
            }
        }
    };
    for item in items.iter().filter(|it| blocked.allows(it)).take(12) {
        push(&item.url);
    }
    for item in items.iter().filter(|it| it.category == "Mặc định" && blocked.allows(it)).take(12) {
        push(&item.url);
    }
    let eligible: Vec<_> = packs.iter().filter(|p| !blocked.packs.contains(&p.category.id)).take(10).collect();
    for pack in &eligible {
        let icon = if pack.category.icon_url.is_empty() { &pack.category.icon_preview } else { &pack.category.icon_url };
        if !pack.stickers.iter().any(|it| it.url == *icon && !blocked.allows(it)) {
            push(icon);
        }
    }
    for item in items.iter().filter(|it| it.category == "Gợi ý" && blocked.allows(it)).take(4) {
        push(&item.url);
    }
    for pack in eligible.iter().take(4) {
        for item in pack.stickers.iter().filter(|it| blocked.allows(it)).take(4) {
            push(&item.url);
        }
    }
    for item in items.iter().filter(|it| blocked.allows(it)).take(48) {
        push(&item.url);
    }
    result
}

async fn preload(
    state: &AppState,
    epoch: u64,
    session: &Session,
    urls: Vec<String>,
) {
    let mut cancel = state.account.sticker_library.cancel.subscribe();
    let _guard = state.account.sticker_library.thumbnails.lock().await;
    if state.account.current_epoch() != epoch || state.account.sticker_cache.lock().await.library_cleared {
        return;
    }
    let vault = state.media_vault.read().await.clone();
    if !vault.config().auto_cache_images {
        return;
    }
    let work = stream::iter(urls).for_each_concurrent(2, |url| {
        let vault = &vault;
        async move {
            if state.account.current_epoch() != epoch || !vault.config().auto_cache_images {
                return;
            }
            let _ = vault.ensure_cached_url_with_max_bytes(
                session, &state.store, &url, "image", None, Some(THUMB_BYTES), |_, _| {},
            ).await;
        }
    });
    tokio::select! {
        biased;
        _ = cancel.changed() => {},
        _ = tokio::time::timeout(Duration::from_secs(30), work) => {},
    }
}

fn updated(app: &AppHandle, state: &AppState, epoch: u64) {
    if state.account.current_epoch() == epoch {
        let _ = app.emit("core://sticker-library-updated", ());
    }
}

async fn refresh_metadata(
    app: &AppHandle,
    state: &AppState,
    epoch: u64,
    session: &Session,
    snapshot: (i64, Vec<i64>, i64),
    blocked: &Exclusions,
) -> Result<(), String> {
    let (version, ids, fetched) = snapshot;
    let now = chrono_now_ms();
    let (next_version, next_ids) = if !(0..STICKER_CACHE_TTL.as_millis() as i64).contains(&(now.saturating_sub(fetched))) {
        load_personalized_ids_cached(app, state, session, epoch, false).await?
    } else {
        (version, ids.clone())
    };
    check_sticker_epoch(state, epoch)?;
    if next_version != version || next_ids != ids {
        let mut cache = state.account.sticker_cache.lock().await;
        if cache.epoch == epoch && cache.library_attempt.is_some_and(|(_, v)| v == version) {
            cache.library_attempt = Some((Instant::now(), next_version));
        }
        drop(cache);
        updated(app, state, epoch);
    }
    let (stale, keywords) = {
        let store = state.store.lock().await;
        check_sticker_epoch(state, epoch)?;
        let cutoff = now.saturating_sub(CONTENT_TTL_MS);
        let (_, stale) = store.local_sticker_packs(&next_ids, cutoff).map_err(|e| e.to_string())?;
        let (_, keywords) = store.sticker_picker_suggestions(cutoff).map_err(|e| e.to_string())?;
        (stale, keywords)
    };
    let installed: HashSet<_> = next_ids.into_iter().collect();
    let mut packs = stream::iter(stale.into_iter().filter(|id| !blocked.packs.contains(id)).take(12))
        .map(|id| load_pack_detail_inner(app, state, session, epoch, id, &installed))
        .buffer_unordered(2);
    let mut hydrated = 0;
    while let Some(result) = packs.next().await {
        check_sticker_epoch(state, epoch)?;
        if result.is_ok_and(|pack| !pack.stickers.is_empty()) {
            hydrated += 1;
            if hydrated == 1 {
                updated(app, state, epoch);
            }
        }
    }
    if hydrated > 1 {
        updated(app, state, epoch);
    }
    let keys: Vec<String> = keywords.into_iter().take(3).map(str::to_owned).collect();
    let mut requests = stream::iter(keys)
        .map(|key: String| async move {
            let result = messaging::refresh_picker_suggestion(session, &key).await;
            (key, result)
        })
        .buffer_unordered(2);
    let mut entries = Vec::new();
    while let Some((key, result)) = requests.next().await {
        check_sticker_epoch(state, epoch)?;
        match result {
            Ok(items) if !items.is_empty() => entries.push((key, items)),
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(app, state, epoch, &err).await {
                    return Err(reason);
                }
            }
            _ => {}
        }
    }
    if !entries.is_empty() {
        persist_sticker_suggest_entries(state, epoch, &entries).await;
        updated(app, state, epoch);
    }
    Ok(())
}

pub(super) async fn refresh(
    app: &AppHandle,
    state: &AppState,
    account_uid: String,
    blocked_stickers: Vec<String>,
    blocked_packs: Vec<i64>,
    picker_opened: bool,
) -> Result<(), String> {
    let epoch = state.account.current_epoch();
    let started = state.account.sticker_library.cancel.subscribe();
    let _guard = match state.account.sticker_library.refresh.try_lock() {
        Ok(guard) => guard,
        Err(_) => {
            let cache = state.account.sticker_cache.lock().await;
            if cache.epoch == epoch && cache.library_attempt.is_some() && !cache.library_cleared {
                return Ok(());
            }
            drop(cache);
            state.account.sticker_library.refresh.lock().await
        }
    };
    if started.has_changed().unwrap_or(true) {
        return Ok(());
    }
    let session = state.session.lock().await.clone_shallow();
    check_sticker_epoch(state, epoch)?;
    if !session.is_authenticated() || account_uid.is_empty() || account_uid != session.profile.uid {
        return Ok(());
    }
    let snapshot = state.store.lock().await.sticker_personalized_snapshot().map_err(|e| e.to_string())?;
    {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(state, epoch)?;
        cache.ensure_epoch(epoch);
        if started.has_changed().unwrap_or(true) {
            return Ok(());
        }
        if cache.library_cleared && picker_opened {
            cache.library_cleared = false;
            cache.library_attempt = None;
        }
        if cache.library_attempt.is_some_and(|(at, v)| at.elapsed() < REFRESH_COOLDOWN && v == snapshot.0) {
            return Ok(());
        }
        cache.library_attempt = Some((Instant::now(), snapshot.0));
    }
    let blocked = Exclusions {
        stickers: blocked_stickers.into_iter().take(500).collect(),
        packs: blocked_packs.into_iter().take(500).collect(),
    };
    let items = {
        let store = state.store.lock().await;
        check_sticker_epoch(state, epoch)?;
        local_sticker_items(&store)
    };
    let first = thumbnail_urls(&items, &[], &blocked);
    let initially_warmed: HashSet<_> = first.iter().take(12).cloned().collect();
    let (_, result) = tokio::join!(
        preload(state, epoch, &session, first.into_iter().take(12).collect()),
        refresh_metadata(app, state, epoch, &session, snapshot, &blocked),
    );
    result?;
    let (items, packs) = {
        let store = state.store.lock().await;
        check_sticker_epoch(state, epoch)?;
        let (_, ids) = store.get_sticker_personalized_meta().map_err(|e| e.to_string())?;
        let packs = store.local_sticker_packs(&ids, 0).map_err(|e| e.to_string())?.0;
        (local_sticker_items(&store), packs)
    };
    let urls = thumbnail_urls(&items, &packs, &blocked).into_iter()
        .filter(|url| !initially_warmed.contains(url))
        .take(THUMB_LIMIT.saturating_sub(initially_warmed.len())).collect();
    preload(state, epoch, &session, urls).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sticker_library_respects_thumbnail_budget_and_exclusions() {
        let mut items = messaging::default_stickers();
        items[2].sticker_sprite_url = items[2].url.clone();
        items[3].url = "https://api.zaloapp.com/sticker/test.gif".into();
        items[4].url = "https://example.org/untrusted.png".into();
        items[5].cate_id = 99;
        let blocked = Exclusions {
            stickers: HashSet::from(["1".to_owned(), items[1].url.clone()]),
            packs: HashSet::from([99]),
        };
        let urls = thumbnail_urls(&items, &[], &blocked);
        assert_eq!(urls[0], items[6].url);
        assert_eq!(urls.len(), items.len() - 6);
        assert_eq!(urls.iter().collect::<HashSet<_>>().len(), urls.len());
        assert!(urls.len() <= THUMB_LIMIT);
    }
}
