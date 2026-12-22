use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::net::UdpSocket;
use tokio::sync::{mpsc, Mutex};
use zalo_core::chat::messaging::set_teza_client_id_watermark_enabled;
use zalo_core::session::Session;

pub const LAN_PRESENCE_PORT: u16 = 45791;
pub const LAN_PRESENCE_MULTICAST_V4: Ipv4Addr = Ipv4Addr::new(239, 255, 77, 73);
pub const MAX_BEACON_BYTES: usize = 512;
pub const HEARTBEAT_INTERVAL_SECS: u64 = 20;
pub const PEER_TTL_MS: i64 = 75_000;
pub const MAX_LAN_PEERS: usize = 512;
pub const EVENT_LAN_PEERS_UPDATED: &str = "core://teza-lan-peers";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanTezaPeerDto {
    pub uid: String,
    pub app_version: String,
    pub last_seen_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanPresenceBeacon {
    pub v: u8,
    pub app: String,
    pub uid: String,
    pub ver: String,
    pub status: String,
    pub ts: i64,
}

#[derive(Debug, Clone, Copy)]
enum LanPresenceControl {
    RefreshSharing(bool),
    AnnounceNow,
    AnnounceOfflineNow,
    Shutdown,
}

#[derive(Clone)]
pub struct LanPresenceManager {
    share_enabled: Arc<AtomicBool>,
    peers: Arc<Mutex<HashMap<String, LanTezaPeerDto>>>,
    control_tx: Arc<Mutex<Option<mpsc::UnboundedSender<LanPresenceControl>>>>,
    app_version: String,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_uid(uid: &str) -> bool {
    let len = uid.len();
    (4..=24).contains(&len) && uid.bytes().all(|b| b.is_ascii_digit())
}

fn is_valid_version(ver: &str) -> bool {
    let len = ver.len();
    (1..=20).contains(&len)
        && ver
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
}

pub fn build_lan_beacon_bytes(uid: &str, app_version: &str, online: bool, ts: i64) -> Option<Vec<u8>> {
    let clean_uid = uid.trim();
    let clean_ver = app_version.trim();
    if !is_valid_uid(clean_uid) || !is_valid_version(clean_ver) {
        return None;
    }
    let beacon = LanPresenceBeacon {
        v: 1,
        app: "teza".to_string(),
        uid: clean_uid.to_string(),
        ver: clean_ver.to_string(),
        status: if online { "online" } else { "offline" }.to_string(),
        ts,
    };
    let bytes = serde_json::to_vec(&beacon).ok()?;
    if bytes.len() > MAX_BEACON_BYTES {
        return None;
    }
    Some(bytes)
}

pub fn parse_lan_beacon(bytes: &[u8]) -> Option<LanPresenceBeacon> {
    if bytes.is_empty() || bytes.len() > MAX_BEACON_BYTES {
        return None;
    }
    let parsed: LanPresenceBeacon = serde_json::from_slice(bytes).ok()?;
    if parsed.v != 1 || parsed.app != "teza" {
        return None;
    }
    if !is_valid_uid(&parsed.uid) || !is_valid_version(&parsed.ver) {
        return None;
    }
    if parsed.status != "online" && parsed.status != "offline" {
        return None;
    }
    Some(parsed)
}

pub fn apply_lan_beacon(
    peers: &mut HashMap<String, LanTezaPeerDto>,
    own_uid: &str,
    beacon: &LanPresenceBeacon,
    now_ms: i64,
) -> bool {
    if !own_uid.is_empty() && beacon.uid == own_uid {
        return false;
    }
    if beacon.status == "offline" {
        return peers.remove(&beacon.uid).is_some();
    }

    if let Some(existing) = peers.get_mut(&beacon.uid) {
        let ver_changed = existing.app_version != beacon.ver;
        existing.app_version = beacon.ver.clone();
        existing.last_seen_ts = now_ms;
        return ver_changed;
    }

    if peers.len() >= MAX_LAN_PEERS {
        if let Some(oldest_uid) = peers
            .values()
            .min_by_key(|p| p.last_seen_ts)
            .map(|p| p.uid.clone())
        {
            peers.remove(&oldest_uid);
        }
    }

    peers.insert(
        beacon.uid.clone(),
        LanTezaPeerDto {
            uid: beacon.uid.clone(),
            app_version: beacon.ver.clone(),
            last_seen_ts: now_ms,
        },
    );
    true
}

pub fn prune_expired_peers(peers: &mut HashMap<String, LanTezaPeerDto>, now_ms: i64) -> bool {
    let before = peers.len();
    peers.retain(|_, p| now_ms.saturating_sub(p.last_seen_ts) <= PEER_TTL_MS);
    peers.len() != before
}

pub fn sorted_peers_snapshot(peers: &HashMap<String, LanTezaPeerDto>) -> Vec<LanTezaPeerDto> {
    let mut out: Vec<LanTezaPeerDto> = peers.values().cloned().collect();
    out.sort_by(|a, b| a.uid.cmp(&b.uid));
    out
}

async fn send_beacon(sock: &UdpSocket, uid: &str, ver: &str, online: bool) {
    let Some(payload) = build_lan_beacon_bytes(uid, ver, online, now_epoch_ms()) else {
        return;
    };
    let multicast_dest = SocketAddrV4::new(LAN_PRESENCE_MULTICAST_V4, LAN_PRESENCE_PORT);
    let broadcast_dest = SocketAddrV4::new(Ipv4Addr::BROADCAST, LAN_PRESENCE_PORT);
    let _ = sock.send_to(&payload, multicast_dest).await;
    let _ = sock.send_to(&payload, broadcast_dest).await;
}

async fn resolve_own_uid(session: &Arc<Mutex<Session>>) -> Option<String> {
    let guard = session.lock().await;
    if !guard.is_authenticated() {
        return None;
    }
    let uid = guard.profile.uid.trim();
    if is_valid_uid(uid) {
        Some(uid.to_string())
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
async fn bind_reusable_udp_v4(port: u16) -> std::io::Result<UdpSocket> {
    use std::os::windows::io::{FromRawSocket, RawSocket};

    type WinSocket = usize;

    const AF_INET: i32 = 2;
    const SOCK_DGRAM: i32 = 2;
    const IPPROTO_UDP: i32 = 17;
    const SOL_SOCKET: i32 = 0xffff;
    const SO_REUSEADDR: i32 = 0x0004;
    const INVALID_SOCKET: WinSocket = usize::MAX;
    const SOCKET_ERROR: i32 = -1;

    #[repr(C)]
    struct SockAddrIn {
        sin_family: u16,
        sin_port: u16,
        sin_addr: u32,
        sin_zero: [u8; 8],
    }

    #[link(name = "ws2_32")]
    extern "system" {
        fn socket(af: i32, kind: i32, protocol: i32) -> WinSocket;
        fn setsockopt(
            s: WinSocket,
            level: i32,
            optname: i32,
            optval: *const u8,
            optlen: i32,
        ) -> i32;
        fn bind(s: WinSocket, name: *const SockAddrIn, namelen: i32) -> i32;
        fn closesocket(s: WinSocket) -> i32;
    }

    let _ = std::net::UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0));

    let raw = unsafe { socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP) };
    if raw == INVALID_SOCKET {
        return Err(std::io::Error::last_os_error());
    }

    let reuse: i32 = 1;
    let opt_rc = unsafe {
        setsockopt(
            raw,
            SOL_SOCKET,
            SO_REUSEADDR,
            std::ptr::from_ref(&reuse).cast::<u8>(),
            std::mem::size_of::<i32>() as i32,
        )
    };
    if opt_rc == SOCKET_ERROR {
        let err = std::io::Error::last_os_error();
        unsafe {
            closesocket(raw);
        }
        return Err(err);
    }

    let addr = SockAddrIn {
        sin_family: AF_INET as u16,
        sin_port: port.to_be(),
        sin_addr: u32::from(Ipv4Addr::UNSPECIFIED).to_be(),
        sin_zero: [0u8; 8],
    };
    let bind_rc = unsafe {
        bind(
            raw,
            std::ptr::from_ref(&addr),
            std::mem::size_of::<SockAddrIn>() as i32,
        )
    };
    if bind_rc == SOCKET_ERROR {
        let err = std::io::Error::last_os_error();
        unsafe {
            closesocket(raw);
        }
        return Err(err);
    }

    let std_sock = unsafe { std::net::UdpSocket::from_raw_socket(raw as RawSocket) };
    std_sock.set_nonblocking(true)?;
    UdpSocket::from_std(std_sock)
}

#[cfg(not(target_os = "windows"))]
async fn bind_reusable_udp_v4(port: u16) -> std::io::Result<UdpSocket> {
    UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port)).await
}

impl LanPresenceManager {
    pub fn new() -> Self {
        Self {
            share_enabled: Arc::new(AtomicBool::new(true)),
            peers: Arc::new(Mutex::new(HashMap::new())),
            control_tx: Arc::new(Mutex::new(None)),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
        }
    }

    pub async fn start(&self, app: AppHandle, session: Arc<Mutex<Session>>) {
        let mut tx_guard = self.control_tx.lock().await;
        if tx_guard.is_some() {
            return;
        }
        let (tx, mut rx) = mpsc::unbounded_channel::<LanPresenceControl>();
        *tx_guard = Some(tx);
        drop(tx_guard);

        let share_enabled = self.share_enabled.clone();
        let peers_arc = self.peers.clone();
        let app_version = self.app_version.clone();

        tauri::async_runtime::spawn(async move {
            let sock = match bind_reusable_udp_v4(LAN_PRESENCE_PORT).await {
                Ok(s) => s,
                Err(_) => match UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)).await {
                    Ok(s) => s,
                    Err(err) => {
                        eprintln!("[teza][lan-presence] UDP bind unavailable: {err}");
                        return;
                    }
                },
            };
            let _ = sock.set_broadcast(true);
            let _ = sock.join_multicast_v4(LAN_PRESENCE_MULTICAST_V4, Ipv4Addr::UNSPECIFIED);
            let _ = sock.set_multicast_loop_v4(false);
            let _ = sock.set_multicast_ttl_v4(2);

            let mut recv_buf = [0u8; MAX_BEACON_BYTES + 64];
            let mut ticker = tokio::time::interval(Duration::from_secs(HEARTBEAT_INTERVAL_SECS));
            let mut last_announced_uid: Option<String> = None;

            loop {
                tokio::select! {
                    recv_res = sock.recv_from(&mut recv_buf) => {
                        if let Ok((len, _addr)) = recv_res {
                            if let Some(beacon) = parse_lan_beacon(&recv_buf[..len]) {
                                let own_uid = resolve_own_uid(&session).await.unwrap_or_default();
                                let snapshot = {
                                    let mut map = peers_arc.lock().await;
                                    let now = now_epoch_ms();
                                    let pruned = prune_expired_peers(&mut map, now);
                                    let changed = apply_lan_beacon(&mut map, &own_uid, &beacon, now);
                                    if changed || pruned {
                                        Some(sorted_peers_snapshot(&map))
                                    } else {
                                        None
                                    }
                                };
                                if let Some(list) = snapshot {
                                    let _ = app.emit(EVENT_LAN_PEERS_UPDATED, list);
                                }
                            }
                        }
                    }
                    _ = ticker.tick() => {
                        let now = now_epoch_ms();
                        let pruned_snapshot = {
                            let mut map = peers_arc.lock().await;
                            if prune_expired_peers(&mut map, now) {
                                Some(sorted_peers_snapshot(&map))
                            } else {
                                None
                            }
                        };
                        if let Some(list) = pruned_snapshot {
                            let _ = app.emit(EVENT_LAN_PEERS_UPDATED, list);
                        }

                        let sharing = share_enabled.load(Ordering::Relaxed);
                        let own_uid = resolve_own_uid(&session).await;
                        match (sharing, own_uid) {
                            (true, Some(uid)) => {
                                if let Some(prev) = last_announced_uid.as_deref() {
                                    if prev != uid {
                                        send_beacon(&sock, prev, &app_version, false).await;
                                    }
                                }
                                send_beacon(&sock, &uid, &app_version, true).await;
                                last_announced_uid = Some(uid);
                            }
                            _ => {
                                if let Some(prev) = last_announced_uid.take() {
                                    send_beacon(&sock, &prev, &app_version, false).await;
                                }
                            }
                        }
                    }
                    cmd = rx.recv() => {
                        match cmd {
                            Some(LanPresenceControl::RefreshSharing(enabled)) => {
                                if enabled {
                                    if let Some(uid) = resolve_own_uid(&session).await {
                                        send_beacon(&sock, &uid, &app_version, true).await;
                                        last_announced_uid = Some(uid);
                                    }
                                } else if let Some(prev) = last_announced_uid.take() {
                                    send_beacon(&sock, &prev, &app_version, false).await;
                                }
                            }
                            Some(LanPresenceControl::AnnounceNow) => {
                                if share_enabled.load(Ordering::Relaxed) {
                                    if let Some(uid) = resolve_own_uid(&session).await {
                                        send_beacon(&sock, &uid, &app_version, true).await;
                                        last_announced_uid = Some(uid);
                                    }
                                }
                            }
                            Some(LanPresenceControl::AnnounceOfflineNow) => {
                                if let Some(prev) = last_announced_uid.take() {
                                    send_beacon(&sock, &prev, &app_version, false).await;
                                }
                                let cleared = {
                                    let mut map = peers_arc.lock().await;
                                    let had = !map.is_empty();
                                    map.clear();
                                    had
                                };
                                if cleared {
                                    let _ = app.emit(EVENT_LAN_PEERS_UPDATED, Vec::<LanTezaPeerDto>::new());
                                }
                            }
                            Some(LanPresenceControl::Shutdown) | None => {
                                if let Some(prev) = last_announced_uid.take() {
                                    send_beacon(&sock, &prev, &app_version, false).await;
                                }
                                break;
                            }
                        }
                    }
                }
            }
        });
    }

    pub async fn set_sharing(&self, enabled: bool) {
        self.share_enabled.store(enabled, Ordering::Relaxed);
        set_teza_client_id_watermark_enabled(enabled);
        if let Some(tx) = self.control_tx.lock().await.as_ref() {
            let _ = tx.send(LanPresenceControl::RefreshSharing(enabled));
        }
    }

    pub async fn announce_now(&self) {
        if let Some(tx) = self.control_tx.lock().await.as_ref() {
            let _ = tx.send(LanPresenceControl::AnnounceNow);
        }
    }

    pub async fn announce_offline_now(&self) {
        if let Some(tx) = self.control_tx.lock().await.as_ref() {
            let _ = tx.send(LanPresenceControl::AnnounceOfflineNow);
        }
    }

    pub async fn get_peers(&self) -> Vec<LanTezaPeerDto> {
        let mut map = self.peers.lock().await;
        prune_expired_peers(&mut map, now_epoch_ms());
        sorted_peers_snapshot(&map)
    }

    pub async fn shutdown(&self) {
        if let Some(tx) = self.control_tx.lock().await.take() {
            let _ = tx.send(LanPresenceControl::Shutdown);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beacon_roundtrip_and_validation() {
        let bytes = build_lan_beacon_bytes("1943001684283423421", "0.14.12", true, 1_796_870_000_000)
            .expect("valid beacon");
        let parsed = parse_lan_beacon(&bytes).expect("parses cleanly");
        assert_eq!(parsed.v, 1);
        assert_eq!(parsed.app, "teza");
        assert_eq!(parsed.uid, "1943001684283423421");
        assert_eq!(parsed.ver, "0.14.12");
        assert_eq!(parsed.status, "online");

        assert!(build_lan_beacon_bytes("abc", "0.14.12", true, 1).is_none());
        assert!(parse_lan_beacon(br#"{"v":1,"app":"other","uid":"12345","ver":"1.0","status":"online","ts":1}"#).is_none());
        assert!(parse_lan_beacon(br#"{"v":1,"app":"teza","uid":"12345","ver":"1.0;rm","status":"online","ts":1}"#).is_none());
        assert!(parse_lan_beacon(&vec![b' '; MAX_BEACON_BYTES + 1]).is_none());
    }

    #[test]
    fn apply_and_prune_peers_ignores_self_handles_offline_and_ttl() {
        let mut map = HashMap::new();
        let own = "11111111";

        let self_b = LanPresenceBeacon {
            v: 1,
            app: "teza".into(),
            uid: own.into(),
            ver: "0.14.12".into(),
            status: "online".into(),
            ts: 1000,
        };
        assert!(!apply_lan_beacon(&mut map, own, &self_b, 1000));
        assert!(map.is_empty());

        let peer_b = LanPresenceBeacon {
            v: 1,
            app: "teza".into(),
            uid: "22222222".into(),
            ver: "0.14.11".into(),
            status: "online".into(),
            ts: 1000,
        };
        assert!(apply_lan_beacon(&mut map, own, &peer_b, 1000));
        assert!(!apply_lan_beacon(&mut map, own, &peer_b, 20_000));
        assert_eq!(map.get("22222222").unwrap().last_seen_ts, 20_000);

        let mut peer_upgraded = peer_b.clone();
        peer_upgraded.ver = "0.14.12".into();
        assert!(apply_lan_beacon(&mut map, own, &peer_upgraded, 30_000));
        assert_eq!(map.get("22222222").unwrap().app_version, "0.14.12");

        assert!(!prune_expired_peers(&mut map, 30_000 + PEER_TTL_MS));
        assert!(prune_expired_peers(&mut map, 30_000 + PEER_TTL_MS + 1));
        assert!(map.is_empty());

        assert!(apply_lan_beacon(&mut map, own, &peer_upgraded, 50_000));
        let mut peer_off = peer_upgraded;
        peer_off.status = "offline".into();
        assert!(apply_lan_beacon(&mut map, own, &peer_off, 51_000));
        assert!(map.is_empty());
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn bind_reusable_udp_v4_allows_shared_port_binding_on_windows() {
        let first = bind_reusable_udp_v4(0)
            .await
            .expect("bind first reusable UDP socket");
        let port = first.local_addr().expect("first local_addr").port();
        let second = bind_reusable_udp_v4(port)
            .await
            .expect("second reusable UDP socket must share the same port");
        assert_eq!(second.local_addr().expect("second local_addr").port(), port);
    }
}
