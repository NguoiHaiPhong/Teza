use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{CallError, CallResult};
use crate::rtp::AUDIO_SAMPLE_RATE;

/// 16 kHz, 16-bit PCM, 2 channels (Left = local mic TX, Right = remote speaker RX).
pub const RECORDING_SAMPLE_RATE: u32 = AUDIO_SAMPLE_RATE;
pub const RECORDING_CHANNELS: u16 = 2;
pub const RECORDING_BITS_PER_SAMPLE: u16 = 16;

const RECORDER_QUEUE_CAP: usize = 512;
const MAX_CHANNEL_LEAD_SAMPLES: usize = (RECORDING_SAMPLE_RATE as usize) * 2 / 5; // 400 ms
const FLUSH_INTERVAL_FRAMES: u64 = (RECORDING_SAMPLE_RATE as u64) * 2; // every ~2 seconds
const WAV_HEADER_BYTES: u64 = 44;

enum RecorderMsg {
    Tx(Vec<f32>),
    Rx(Vec<f32>),
    Stop,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallRecordingFinished {
    pub path: PathBuf,
    pub duration_ms: u64,
    pub size_bytes: u64,
    pub sample_rate: u32,
    pub channels: u16,
    pub dropped_frames: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallRecordingSnapshot {
    pub active: bool,
    pub call_id: Option<i64>,
    pub started_at_ms: u64,
    pub elapsed_ms: u64,
    pub path: Option<PathBuf>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallAudioChannel {
    Tx,
    Rx,
}

#[derive(Debug, Clone)]
pub struct CallAudioChunk {
    pub channel: CallAudioChannel,
    pub pcm_16k: Vec<f32>,
}

/// Independent non-blocking audio tap used for live captions / speech-to-text during calls.
#[derive(Clone)]
pub struct CallAudioTap {
    tx: SyncSender<CallAudioChunk>,
    active: Arc<AtomicBool>,
    dropped_frames: Arc<AtomicU64>,
}

impl std::fmt::Debug for CallAudioTap {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CallAudioTap")
            .field("active", &self.active.load(Ordering::Relaxed))
            .field("dropped_frames", &self.dropped_frames.load(Ordering::Relaxed))
            .finish()
    }
}

impl CallAudioTap {
    pub fn channel(capacity: usize) -> (Self, mpsc::Receiver<CallAudioChunk>) {
        let (tx, rx) = mpsc::sync_channel(capacity.max(32));
        let tap = Self {
            tx,
            active: Arc::new(AtomicBool::new(true)),
            dropped_frames: Arc::new(AtomicU64::new(0)),
        };
        (tap, rx)
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn stop(&self) {
        self.active.store(false, Ordering::Release);
    }

    pub fn push_tx(&self, pcm_16k: &[f32]) {
        if !self.is_active() || pcm_16k.is_empty() {
            return;
        }
        if let Err(TrySendError::Full(_)) = self.tx.try_send(CallAudioChunk {
            channel: CallAudioChannel::Tx,
            pcm_16k: pcm_16k.to_vec(),
        }) {
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn push_rx(&self, pcm_16k: &[f32]) {
        if !self.is_active() || pcm_16k.is_empty() {
            return;
        }
        if let Err(TrySendError::Full(_)) = self.tx.try_send(CallAudioChunk {
            channel: CallAudioChannel::Rx,
            pcm_16k: pcm_16k.to_vec(),
        }) {
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
        }
    }
}

/// Non-blocking audio tap installed on `AudioControls` during active call recording.
#[derive(Clone)]
pub struct CallRecorderTap {
    tx: SyncSender<RecorderMsg>,
    active: Arc<AtomicBool>,
    dropped_frames: Arc<AtomicU64>,
}

impl std::fmt::Debug for CallRecorderTap {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CallRecorderTap")
            .field("active", &self.active.load(Ordering::Relaxed))
            .field("dropped_frames", &self.dropped_frames.load(Ordering::Relaxed))
            .finish()
    }
}

impl CallRecorderTap {
    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn push_tx(&self, pcm_16k: &[f32]) {
        if !self.is_active() || pcm_16k.is_empty() {
            return;
        }
        if let Err(TrySendError::Full(_)) = self.tx.try_send(RecorderMsg::Tx(pcm_16k.to_vec())) {
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn push_rx(&self, pcm_16k: &[f32]) {
        if !self.is_active() || pcm_16k.is_empty() {
            return;
        }
        if let Err(TrySendError::Full(_)) = self.tx.try_send(RecorderMsg::Rx(pcm_16k.to_vec())) {
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
        }
    }
}

pub struct CallRecorder {
    path: PathBuf,
    started_at_ms: u64,
    started_instant: Instant,
    tap: CallRecorderTap,
    frames_written: Arc<AtomicU64>,
    thread: Option<JoinHandle<CallResult<CallRecordingFinished>>>,
}

impl CallRecorder {
    pub fn start(path: impl AsRef<Path>) -> CallResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                CallError::Audio(format!(
                    "Không tạo được thư mục ghi âm {}: {e}",
                    parent.display()
                ))
            })?;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&path)
            .map_err(|e| {
                CallError::Audio(format!(
                    "Không tạo được file ghi âm {}: {e}",
                    path.display()
                ))
            })?;
        write_wav_header(&mut file, 0)?;
        file.flush().map_err(|e| {
            CallError::Audio(format!("Không ghi được header WAV ban đầu: {e}"))
        })?;

        let (tx, rx) = mpsc::sync_channel::<RecorderMsg>(RECORDER_QUEUE_CAP);
        let active = Arc::new(AtomicBool::new(true));
        let dropped_frames = Arc::new(AtomicU64::new(0));
        let frames_written = Arc::new(AtomicU64::new(0));

        let tap = CallRecorderTap {
            tx,
            active: active.clone(),
            dropped_frames: dropped_frames.clone(),
        };

        let path_t = path.clone();
        let active_t = active.clone();
        let dropped_t = dropped_frames.clone();
        let frames_t = frames_written.clone();

        let thread = thread::Builder::new()
            .name("teza-call-recorder".to_string())
            .spawn(move || {
                run_recorder_writer(file, path_t, rx, active_t, dropped_t, frames_t)
            })
            .map_err(|e| CallError::Audio(format!("Không khởi tạo được luồng ghi âm: {e}")))?;

        let started_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        Ok(Self {
            path,
            started_at_ms,
            started_instant: Instant::now(),
            tap,
            frames_written,
            thread: Some(thread),
        })
    }

    pub fn tap(&self) -> CallRecorderTap {
        self.tap.clone()
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn started_at_ms(&self) -> u64 {
        self.started_at_ms
    }

    pub fn elapsed_ms(&self) -> u64 {
        let written_ms = self
            .frames_written
            .load(Ordering::Relaxed)
            .saturating_mul(1000)
            / u64::from(RECORDING_SAMPLE_RATE);
        let wall_ms = self.started_instant.elapsed().as_millis() as u64;
        written_ms.max(wall_ms)
    }

    pub fn stop(mut self) -> CallResult<CallRecordingFinished> {
        self.finish_inner()
    }

    fn finish_inner(&mut self) -> CallResult<CallRecordingFinished> {
        self.tap.active.store(false, Ordering::Release);
        let _ = self.tap.tx.send(RecorderMsg::Stop);
        if let Some(handle) = self.thread.take() {
            match handle.join() {
                Ok(res) => res,
                Err(_) => Err(CallError::Audio(
                    "Luồng ghi âm cuộc gọi dừng bất thường".to_string(),
                )),
            }
        } else {
            let frames = self.frames_written.load(Ordering::Relaxed);
            let data_bytes = frames.saturating_mul(u64::from(RECORDING_CHANNELS) * 2);
            Ok(CallRecordingFinished {
                path: self.path.clone(),
                duration_ms: frames.saturating_mul(1000) / u64::from(RECORDING_SAMPLE_RATE),
                size_bytes: WAV_HEADER_BYTES + data_bytes,
                sample_rate: RECORDING_SAMPLE_RATE,
                channels: RECORDING_CHANNELS,
                dropped_frames: self.tap.dropped_frames.load(Ordering::Relaxed),
            })
        }
    }
}

impl Drop for CallRecorder {
    fn drop(&mut self) {
        if self.thread.is_some() {
            let _ = self.finish_inner();
        }
    }
}

#[inline]
fn f32_to_i16(sample: f32) -> i16 {
    if !sample.is_finite() {
        return 0;
    }
    let clamped = sample.clamp(-1.0, 1.0);
    (clamped * 32767.0).round() as i16
}

fn write_wav_header<W: Write + Seek>(writer: &mut W, data_bytes: u32) -> CallResult<()> {
    let byte_rate = RECORDING_SAMPLE_RATE
        .saturating_mul(u32::from(RECORDING_CHANNELS))
        .saturating_mul(u32::from(RECORDING_BITS_PER_SAMPLE) / 8);
    let block_align = RECORDING_CHANNELS * (RECORDING_BITS_PER_SAMPLE / 8);
    let riff_size = 36u32.saturating_add(data_bytes);

    let mut header = [0u8; 44];
    header[0..4].copy_from_slice(b"RIFF");
    header[4..8].copy_from_slice(&riff_size.to_le_bytes());
    header[8..12].copy_from_slice(b"WAVE");
    header[12..16].copy_from_slice(b"fmt ");
    header[16..20].copy_from_slice(&16u32.to_le_bytes());
    header[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
    header[22..24].copy_from_slice(&RECORDING_CHANNELS.to_le_bytes());
    header[24..28].copy_from_slice(&RECORDING_SAMPLE_RATE.to_le_bytes());
    header[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    header[32..34].copy_from_slice(&block_align.to_le_bytes());
    header[34..36].copy_from_slice(&RECORDING_BITS_PER_SAMPLE.to_le_bytes());
    header[36..40].copy_from_slice(b"data");
    header[40..44].copy_from_slice(&data_bytes.to_le_bytes());

    writer
        .seek(SeekFrom::Start(0))
        .map_err(|e| CallError::Audio(format!("Không seek đầu file WAV: {e}")))?;
    writer
        .write_all(&header)
        .map_err(|e| CallError::Audio(format!("Không ghi được header WAV: {e}")))?;
    Ok(())
}

fn flush_wav_header_checkpoint(
    writer: &mut BufWriter<File>,
    total_frames: u64,
) -> CallResult<()> {
    writer
        .flush()
        .map_err(|e| CallError::Audio(format!("Không flush dữ liệu WAV: {e}")))?;
    let data_bytes = total_frames
        .saturating_mul(u64::from(RECORDING_CHANNELS) * 2)
        .min(u64::from(u32::MAX - 44)) as u32;
    let file = writer.get_mut();
    write_wav_header(file, data_bytes)?;
    file.seek(SeekFrom::End(0))
        .map_err(|e| CallError::Audio(format!("Không seek cuối file WAV: {e}")))?;
    Ok(())
}

fn drain_aligned_stereo(
    tx_buf: &mut VecDeque<i16>,
    rx_buf: &mut VecDeque<i16>,
    writer: &mut BufWriter<File>,
    scratch: &mut Vec<u8>,
    flush_all: bool,
) -> CallResult<u64> {
    let mut frames_to_write = tx_buf.len().min(rx_buf.len());
    if !flush_all && frames_to_write == 0 {
        if tx_buf.len() > MAX_CHANNEL_LEAD_SAMPLES {
            frames_to_write = tx_buf.len() - MAX_CHANNEL_LEAD_SAMPLES / 2;
        } else if rx_buf.len() > MAX_CHANNEL_LEAD_SAMPLES {
            frames_to_write = rx_buf.len() - MAX_CHANNEL_LEAD_SAMPLES / 2;
        }
    }
    if flush_all {
        frames_to_write = tx_buf.len().max(rx_buf.len());
    }
    if frames_to_write == 0 {
        return Ok(0);
    }

    scratch.clear();
    scratch.reserve(frames_to_write * 4);
    for _ in 0..frames_to_write {
        let l = tx_buf.pop_front().unwrap_or(0);
        let r = rx_buf.pop_front().unwrap_or(0);
        scratch.extend_from_slice(&l.to_le_bytes());
        scratch.extend_from_slice(&r.to_le_bytes());
    }
    writer
        .write_all(scratch)
        .map_err(|e| CallError::Audio(format!("Không ghi được âm thanh WAV: {e}")))?;
    Ok(frames_to_write as u64)
}

fn run_recorder_writer(
    file: File,
    path: PathBuf,
    rx: mpsc::Receiver<RecorderMsg>,
    active: Arc<AtomicBool>,
    dropped_frames: Arc<AtomicU64>,
    frames_written: Arc<AtomicU64>,
) -> CallResult<CallRecordingFinished> {
    let mut writer = BufWriter::with_capacity(64 * 1024, file);
    let mut tx_buf: VecDeque<i16> = VecDeque::with_capacity(4096);
    let mut rx_buf: VecDeque<i16> = VecDeque::with_capacity(4096);
    let mut scratch: Vec<u8> = Vec::with_capacity(16 * 1024);
    let mut total_frames: u64 = 0;
    let mut frames_since_flush: u64 = 0;

    while let Ok(msg) = rx.recv() {
        match msg {
            RecorderMsg::Tx(samples) => {
                tx_buf.extend(samples.into_iter().map(f32_to_i16));
            }
            RecorderMsg::Rx(samples) => {
                rx_buf.extend(samples.into_iter().map(f32_to_i16));
            }
            RecorderMsg::Stop => break,
        }
        let written = drain_aligned_stereo(&mut tx_buf, &mut rx_buf, &mut writer, &mut scratch, false)?;
        if written > 0 {
            total_frames = total_frames.saturating_add(written);
            frames_since_flush = frames_since_flush.saturating_add(written);
            frames_written.store(total_frames, Ordering::Relaxed);
            if frames_since_flush >= FLUSH_INTERVAL_FRAMES {
                let _ = flush_wav_header_checkpoint(&mut writer, total_frames);
                frames_since_flush = 0;
            }
        }
    }

    active.store(false, Ordering::Release);
    let tail = drain_aligned_stereo(&mut tx_buf, &mut rx_buf, &mut writer, &mut scratch, true)?;
    total_frames = total_frames.saturating_add(tail);
    frames_written.store(total_frames, Ordering::Relaxed);
    flush_wav_header_checkpoint(&mut writer, total_frames)?;

    let data_bytes = total_frames
        .saturating_mul(u64::from(RECORDING_CHANNELS) * 2)
        .min(u64::from(u32::MAX - 44));
    let duration_ms = total_frames.saturating_mul(1000) / u64::from(RECORDING_SAMPLE_RATE);

    Ok(CallRecordingFinished {
        path,
        duration_ms,
        size_bytes: WAV_HEADER_BYTES + data_bytes,
        sample_rate: RECORDING_SAMPLE_RATE,
        channels: RECORDING_CHANNELS,
        dropped_frames: dropped_frames.load(Ordering::Relaxed),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_call_recorder_writes_valid_interleaved_wav_and_handles_one_sided_audio() {
        let dir = std::env::temp_dir().join(format!(
            "teza_call_rec_test_{}",
            std::process::id()
        ));
        let path = dir.join("sample_call.wav");
        let rec = CallRecorder::start(&path).expect("start recorder");
        let tap = rec.tap();

        // Push 10 frames (200 ms) of +0.5 on TX (Left) and -0.25 on RX (Right)
        for _ in 0..10 {
            tap.push_tx(&vec![0.5_f32; 320]);
            tap.push_rx(&vec![-0.25_f32; 320]);
        }
        // Push 2 extra frames on RX only to test trailing zero-pad alignment
        for _ in 0..2 {
            tap.push_rx(&vec![0.25_f32; 320]);
        }

        let summary = rec.stop().expect("stop recorder");
        assert_eq!(summary.sample_rate, 16_000);
        assert_eq!(summary.channels, 2);
        assert_eq!(summary.duration_ms, 240);
        assert_eq!(summary.size_bytes, 44 + 12 * 320 * 4);
        assert_eq!(summary.dropped_frames, 0);

        let bytes = std::fs::read(&path).expect("read wav");
        assert_eq!(bytes.len() as u64, summary.size_bytes);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
        let sr = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let data_size = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]);
        assert_eq!(channels, 2);
        assert_eq!(sr, 16_000);
        assert_eq!(data_size, 12 * 320 * 4);

        // First frame: L ≈ +16384, R ≈ -8192
        let l0 = i16::from_le_bytes([bytes[44], bytes[45]]);
        let r0 = i16::from_le_bytes([bytes[46], bytes[47]]);
        assert!((l0 - 16384).abs() <= 2, "l0={l0}");
        assert!((r0 - (-8192)).abs() <= 2, "r0={r0}");

        // Last frame (frame 11*320): L == 0 (padded), R ≈ +8192
        let tail_off = 44 + (11 * 320) * 4;
        let l_tail = i16::from_le_bytes([bytes[tail_off], bytes[tail_off + 1]]);
        let r_tail = i16::from_le_bytes([bytes[tail_off + 2], bytes[tail_off + 3]]);
        assert_eq!(l_tail, 0);
        assert!((r_tail - 8192).abs() <= 2, "r_tail={r_tail}");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
