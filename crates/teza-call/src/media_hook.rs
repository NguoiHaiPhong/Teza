use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use crate::signaling::CallType;

pub struct MediaTransportContext {
    pub call_id: i64,
    pub call_type: CallType,
    pub is_caller: bool,
    pub from_uid_u32: u32,
    pub partner_uid_u32: u32,
    pub ssrc: u32,
    pub rtp_target: SocketAddr,
    pub rtcp_target: Option<SocketAddr>,
    pub relay_token: u32,
    pub live_relay_token: Option<Arc<AtomicU32>>,
    pub live_rtcp_relay_token: Option<Arc<AtomicU32>>,
    pub udp_rtp_sock: Arc<UdpSocket>,
    pub udp_rtcp_sock: Option<Arc<UdpSocket>>,
    pub initial_cam_enabled: bool,
}

impl MediaTransportContext {
    pub fn active_relay_token(&self) -> u32 {
        self.live_relay_token
            .as_ref()
            .map(|a| a.load(Ordering::Relaxed))
            .filter(|&t| t != 0)
            .unwrap_or(self.relay_token)
    }

    pub fn resolve_rtcp_send_route(&self) -> (u32, SocketAddr, bool) {
        let target = self.rtcp_target.unwrap_or(self.rtp_target);
        let distinct_rtcp = target != self.rtp_target;
        if distinct_rtcp {
            if let Some(tok) = self
                .live_rtcp_relay_token
                .as_ref()
                .map(|a| a.load(Ordering::Relaxed))
                .filter(|&t| t != 0)
            {
                if self.udp_rtcp_sock.is_some() {
                    return (tok, target, true);
                }
            }
        }
        (self.active_relay_token(), target, false)
    }
}

pub trait AuxiliaryMediaSession: Send + Sync {
    fn on_incoming_rtp(&self, outer_byte: u8, inner_rtp: &[u8]);
    fn on_incoming_rtcp(&self, outer_byte: u8, inner_rtcp: &[u8]);
    fn set_cam_enabled(&self, enabled: bool);
    fn request_remote_keyframe(&self) {}
    fn stop(&self);
}

pub trait AuxiliaryMediaHook: Send + Sync {
    fn on_media_start(&self, ctx: MediaTransportContext) -> Option<Arc<dyn AuxiliaryMediaSession>>;
}
