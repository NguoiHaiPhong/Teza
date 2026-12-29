use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use tinyasr::{Event, Models, Options, Session, Transcription, Word, DEFAULT_BEAM, SAMPLE_RATE};

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum WorkerCmd {
    Ping,
    Load {
        asr_path: String,
        vad_path: String,
        #[serde(default)]
        par_path: Option<String>,
        #[serde(default)]
        threads: Option<usize>,
    },
    Unload,
    StreamStart {
        id: String,
        lang: String,
        #[serde(default)]
        beam: Option<usize>,
        #[serde(default)]
        low_cpu: bool,
    },
    StreamPush {
        id: String,
        pcm_i16_b64: String,
        #[serde(default)]
        sample_rate: Option<u32>,
    },
    StreamFinish {
        id: String,
    },
    StreamCancel {
        id: String,
    },
    TranscribePcm {
        id: String,
        #[serde(default)]
        pcm_i16_b64: Option<String>,
        #[serde(default)]
        pcm_path: Option<String>,
        #[serde(default)]
        sample_rate: Option<u32>,
        lang: String,
        #[serde(default)]
        beam: Option<usize>,
    },
    TranscribeWav {
        id: String,
        wav_path: String,
        lang: String,
        #[serde(default)]
        beam: Option<usize>,
        #[serde(default)]
        diarize_stereo: bool,
        #[serde(default)]
        left_label: Option<String>,
        #[serde(default)]
        right_label: Option<String>,
    },
    Quit,
}

#[derive(Debug, Clone, Serialize)]
struct WordOut {
    text: String,
    start: f32,
    end: f32,
    join: bool,
}

impl From<&Word> for WordOut {
    fn from(w: &Word) -> Self {
        Self {
            text: w.text.clone(),
            start: w.start,
            end: w.end,
            join: w.join,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct SegmentOut {
    #[serde(skip_serializing_if = "Option::is_none")]
    speaker: Option<String>,
    start: f32,
    end: f32,
    text: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum WorkerEvent {
    Pong {
        version: u32,
    },
    Loaded {
        langs: Vec<String>,
        chunk_ms: u32,
        has_para: bool,
    },
    Unloaded,
    StreamReady {
        id: String,
        lang: String,
        chunk_ms: u32,
    },
    StreamUpdate {
        id: String,
        committed: String,
        partial: String,
        full_text: String,
        changed: bool,
    },
    StreamDone {
        id: String,
        text: String,
        words: Vec<WordOut>,
    },
    StreamCancelled {
        id: String,
    },
    TranscribeDone {
        id: String,
        text: String,
        duration_secs: f32,
        segments: Vec<SegmentOut>,
    },
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        message: String,
    },
}

fn emit(ev: &WorkerEvent) {
    let mut stdout = io::stdout().lock();
    if let Ok(line) = serde_json::to_string(ev) {
        let _ = writeln!(stdout, "{line}");
        let _ = stdout.flush();
    }
}

fn join_words(words: &[Word]) -> String {
    let mut out = String::new();
    for w in words {
        let t = w.text.as_str();
        if t.is_empty() {
            continue;
        }
        if !out.is_empty() && !w.join && !out.ends_with('\n') && !t.starts_with('\n') {
            out.push(' ');
        }
        out.push_str(t);
    }
    out.trim().to_string()
}

fn combine_committed_and_partial(committed: &str, partial: &str) -> String {
    let c = committed.trim();
    let p = partial.trim();
    if c.is_empty() {
        p.to_string()
    } else if p.is_empty() {
        c.to_string()
    } else if c.ends_with('\n') {
        format!("{c}{p}")
    } else {
        format!("{c} {p}")
    }
}

fn ensure_uncompressed(path: &Path) -> Result<PathBuf, String> {
    let is_gz = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("gz"));
    if !is_gz {
        return Ok(path.to_path_buf());
    }
    let target = path.with_extension("");
    if target.is_file()
        && let (Ok(src_m), Ok(dst_m)) = (std::fs::metadata(path), std::fs::metadata(&target))
        && dst_m.len() > 0
    {
        let fresh = match (src_m.modified(), dst_m.modified()) {
            (Ok(s), Ok(d)) => d >= s,
            _ => true,
        };
        if fresh {
            return Ok(target);
        }
    }
    let tmp = target.with_extension(format!(
        "{}.tmp.{}",
        target
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("bin"),
        std::process::id()
    ));
    let src_file = File::open(path)
        .map_err(|e| format!("Không mở được file model {}: {e}", path.display()))?;
    let mut dec = GzDecoder::new(BufReader::new(src_file));
    let mut out = File::create(&tmp)
        .map_err(|e| format!("Không tạo được file giải nén {}: {e}", tmp.display()))?;
    io::copy(&mut dec, &mut out)
        .map_err(|e| format!("Giải nén gzip thất bại ({}): {e}", path.display()))?;
    out.flush()
        .map_err(|e| format!("Ghi file giải nén thất bại: {e}"))?;
    drop(out);
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Không hoàn tất giải nén {}: {e}", target.display())
    })?;
    Ok(target)
}

fn decode_pcm_i16_le(bytes: &[u8]) -> Vec<f32> {
    let n = bytes.len() / 2;
    let mut out = Vec::with_capacity(n);
    for chunk in bytes.as_chunks::<2>().0 {
        let s = i16::from_le_bytes(*chunk);
        out.push((s as f32) / 32768.0);
    }
    out
}

fn resample_linear(input: &[f32], in_rate: u32, out_rate: u32) -> Vec<f32> {
    if input.is_empty() || in_rate == 0 || out_rate == 0 || in_rate == out_rate {
        return input.to_vec();
    }
    let ratio = (in_rate as f64) / (out_rate as f64);
    let out_len = ((input.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = (i as f64) * ratio;
        let idx = (pos as usize).min(input.len() - 1);
        let next = (idx + 1).min(input.len() - 1);
        let frac = (pos - (idx as f64)) as f32;
        out.push(input[idx] + (input[next] - input[idx]) * frac);
    }
    out
}

struct DecodedWav {
    sample_rate: u32,
    channels: Vec<Vec<f32>>,
}

fn read_wav_file(path: &Path) -> Result<DecodedWav, String> {
    let mut file = File::open(path)
        .map_err(|e| format!("Không mở được file WAV {}: {e}", path.display()))?;
    let mut data = Vec::new();
    file.read_to_end(&mut data)
        .map_err(|e| format!("Không đọc được file WAV {}: {e}", path.display()))?;
    if data.len() < 44 || &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" {
        return Err("File không phải định dạng WAV hợp lệ.".to_string());
    }
    let mut pos = 12usize;
    let mut audio_format: u16 = 0;
    let mut num_channels: u16 = 0;
    let mut sample_rate: u32 = 0;
    let mut bits_per_sample: u16 = 0;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]) as usize;
        pos += 8;
        let available = data.len().saturating_sub(pos);
        let effective_size = if id == b"data" && (chunk_size == 0 || chunk_size > available) {
            available
        } else {
            chunk_size.min(available)
        };
        if id == b"fmt " && effective_size >= 16 {
            audio_format = u16::from_le_bytes([data[pos], data[pos + 1]]);
            num_channels = u16::from_le_bytes([data[pos + 2], data[pos + 3]]);
            sample_rate = u32::from_le_bytes([
                data[pos + 4],
                data[pos + 5],
                data[pos + 6],
                data[pos + 7],
            ]);
            bits_per_sample = u16::from_le_bytes([data[pos + 14], data[pos + 15]]);
        } else if id == b"data" {
            data_slice = Some(&data[pos..pos + effective_size]);
        }
        let step = chunk_size + (chunk_size & 1);
        pos = pos.saturating_add(step);
        if id == b"data" && chunk_size == 0 {
            break;
        }
    }

    let raw = data_slice.ok_or_else(|| "File WAV thiếu dữ liệu âm thanh (chunk data).".to_string())?;
    if num_channels == 0 || sample_rate == 0 {
        return Err("Header WAV thiếu thông tin kênh hoặc tần số lấy mẫu.".to_string());
    }
    let ch_count = num_channels as usize;
    let mut channels: Vec<Vec<f32>> = (0..ch_count).map(|_| Vec::new()).collect();

    match (audio_format, bits_per_sample) {
        (1, 16) => {
            let frame_bytes = ch_count * 2;
            let frames = raw.len() / frame_bytes;
            for ch in &mut channels {
                ch.reserve(frames);
            }
            for frame in raw.chunks_exact(frame_bytes) {
                for c in 0..ch_count {
                    let s = i16::from_le_bytes([frame[c * 2], frame[c * 2 + 1]]);
                    channels[c].push((s as f32) / 32768.0);
                }
            }
        }
        (1, 24) => {
            let frame_bytes = ch_count * 3;
            let frames = raw.len() / frame_bytes;
            for ch in &mut channels {
                ch.reserve(frames);
            }
            for frame in raw.chunks_exact(frame_bytes) {
                for c in 0..ch_count {
                    let b0 = frame[c * 3] as i32;
                    let b1 = (frame[c * 3 + 1] as i32) << 8;
                    let b2 = ((frame[c * 3 + 2] as i8) as i32) << 16;
                    let s = b0 | b1 | b2;
                    channels[c].push((s as f32) / 8_388_608.0);
                }
            }
        }
        (3, 32) => {
            let frame_bytes = ch_count * 4;
            let frames = raw.len() / frame_bytes;
            for ch in &mut channels {
                ch.reserve(frames);
            }
            for frame in raw.chunks_exact(frame_bytes) {
                for c in 0..ch_count {
                    let s = f32::from_le_bytes([
                        frame[c * 4],
                        frame[c * 4 + 1],
                        frame[c * 4 + 2],
                        frame[c * 4 + 3],
                    ]);
                    channels[c].push(s.clamp(-1.0, 1.0));
                }
            }
        }
        (1, 32) => {
            let frame_bytes = ch_count * 4;
            let frames = raw.len() / frame_bytes;
            for ch in &mut channels {
                ch.reserve(frames);
            }
            for frame in raw.chunks_exact(frame_bytes) {
                for c in 0..ch_count {
                    let s = i32::from_le_bytes([
                        frame[c * 4],
                        frame[c * 4 + 1],
                        frame[c * 4 + 2],
                        frame[c * 4 + 3],
                    ]);
                    channels[c].push((s as f32) / 2_147_483_648.0);
                }
            }
        }
        _ => {
            return Err(format!(
                "Chưa hỗ trợ định dạng WAV (format={audio_format}, bits={bits_per_sample})."
            ));
        }
    }

    Ok(DecodedWav {
        sample_rate,
        channels,
    })
}

fn transcribe_mono_16k(
    models: &Models,
    pcm_16k: &[f32],
    lang: &str,
    beam: usize,
) -> Result<Vec<Word>, String> {
    let mut tr = Transcription::new(models, lang, beam)?;
    let mut all_words = Vec::new();
    for chunk in pcm_16k.chunks(SAMPLE_RATE as usize * 5) {
        tr.push(chunk);
        for piece in &mut tr {
            all_words.extend(piece);
        }
    }
    tr.finish();
    for piece in tr {
        all_words.extend(piece);
    }
    Ok(all_words)
}

fn group_words_into_segments(
    words: &[Word],
    speaker: Option<&str>,
    pause_gap_secs: f32,
) -> Vec<SegmentOut> {
    if words.is_empty() {
        return Vec::new();
    }
    let mut segments = Vec::new();
    let mut current: Vec<Word> = Vec::new();
    for w in words {
        if let Some(prev) = current.last() {
            let gap = w.start - prev.end;
            let prev_ended = prev.text.ends_with(['.', '?', '!']);
            if gap > pause_gap_secs || (gap > 0.45 && prev_ended && current.len() >= 8) {
                let start = current.first().map(|x| x.start).unwrap_or(0.0);
                let end = current.last().map(|x| x.end).unwrap_or(start);
                let text = join_words(&current);
                if !text.is_empty() {
                    segments.push(SegmentOut {
                        speaker: speaker.map(str::to_string),
                        start,
                        end,
                        text,
                    });
                }
                current.clear();
            }
        }
        current.push(w.clone());
    }
    if !current.is_empty() {
        let start = current.first().map(|x| x.start).unwrap_or(0.0);
        let end = current.last().map(|x| x.end).unwrap_or(start);
        let text = join_words(&current);
        if !text.is_empty() {
            segments.push(SegmentOut {
                speaker: speaker.map(str::to_string),
                start,
                end,
                text,
            });
        }
    }
    segments
}

fn format_timestamp(secs: f32) -> String {
    let total = secs.max(0.0).floor() as u64;
    let m = total / 60;
    let s = total % 60;
    format!("{m:02}:{s:02}")
}

fn format_diarized_transcript(segments: &[SegmentOut]) -> String {
    let mut lines = Vec::with_capacity(segments.len());
    for seg in segments {
        let ts = format_timestamp(seg.start);
        if let Some(ref spk) = seg.speaker {
            lines.push(format!("[{ts}] {spk}: {}", seg.text));
        } else {
            lines.push(format!("[{ts}] {}", seg.text));
        }
    }
    lines.join("\n")
}

struct ActiveStream<'m> {
    session: Session<'m>,
    committed: Vec<Word>,
    partial_open: Vec<Word>,
    partial_tail: Vec<Word>,
}

impl<'m> ActiveStream<'m> {
    fn apply_events(&mut self, events: Vec<Event>) -> bool {
        let mut changed = false;
        for ev in events {
            match ev {
                Event::Commit(words) => {
                    if !words.is_empty() {
                        self.committed.extend(words);
                        self.partial_open.clear();
                        self.partial_tail.clear();
                        changed = true;
                    }
                }
                Event::Replace(words) => {
                    self.committed = words;
                    self.partial_open.clear();
                    self.partial_tail.clear();
                    changed = true;
                }
                Event::Partial { open, tail } => {
                    self.partial_open = open;
                    self.partial_tail = tail;
                    changed = true;
                }
                Event::Eou { .. } => {}
            }
        }
        changed
    }

    fn texts(&self) -> (String, String, String) {
        let committed_text = join_words(&self.committed);
        let mut partial_words = Vec::with_capacity(self.partial_open.len() + self.partial_tail.len());
        partial_words.extend_from_slice(&self.partial_open);
        partial_words.extend_from_slice(&self.partial_tail);
        let partial_text = join_words(&partial_words);
        let full_text = combine_committed_and_partial(&committed_text, &partial_text);
        (committed_text, partial_text, full_text)
    }
}

const MAX_ACTIVE_STREAMS: usize = 6;

fn run_session_loop(models: &Models, stdin_lines: &mut io::Lines<io::StdinLock<'_>>) -> Option<WorkerCmd> {
    let mut active_streams: HashMap<String, ActiveStream<'_>> = HashMap::new();

    for line_res in stdin_lines.by_ref() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => return None,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cmd: WorkerCmd = match serde_json::from_str(trimmed) {
            Ok(c) => c,
            Err(e) => {
                emit(&WorkerEvent::Error {
                    id: None,
                    message: format!("Lệnh JSON không hợp lệ: {e}"),
                });
                continue;
            }
        };

        match cmd {
            WorkerCmd::Ping => {
                emit(&WorkerEvent::Pong {
                    version: tinyasr::version(),
                });
            }
            WorkerCmd::Load { .. } | WorkerCmd::Unload | WorkerCmd::Quit => {
                return Some(cmd);
            }
            WorkerCmd::StreamStart {
                id,
                lang,
                beam,
                low_cpu,
            } => {
                if active_streams.len() >= MAX_ACTIVE_STREAMS
                    && !active_streams.contains_key(&id)
                    && let Some(evict_key) = active_streams.keys().next().cloned()
                {
                    active_streams.remove(&evict_key);
                }
                let opts = Options {
                    beam: beam.unwrap_or(DEFAULT_BEAM).max(1),
                    low_cpu,
                    ..Options::default()
                };
                match Session::new(models, &lang, opts) {
                    Ok(session) => {
                        active_streams.insert(
                            id.clone(),
                            ActiveStream {
                                session,
                                committed: Vec::new(),
                                partial_open: Vec::new(),
                                partial_tail: Vec::new(),
                            },
                        );
                        emit(&WorkerEvent::StreamReady {
                            id,
                            lang,
                            chunk_ms: models.chunk_ms(),
                        });
                    }
                    Err(e) => {
                        emit(&WorkerEvent::Error {
                            id: Some(id),
                            message: e,
                        });
                    }
                }
            }
            WorkerCmd::StreamPush {
                id,
                pcm_i16_b64,
                sample_rate,
            } => {
                let Some(stream) = active_streams.get_mut(&id) else {
                    emit(&WorkerEvent::Error {
                        id: Some(id),
                        message: "Chưa khởi tạo phiên nhận dạng trực tiếp.".to_string(),
                    });
                    continue;
                };
                let raw = match B64.decode(pcm_i16_b64.as_bytes()) {
                    Ok(b) => b,
                    Err(e) => {
                        emit(&WorkerEvent::Error {
                            id: Some(id),
                            message: format!("Giải mã PCM base64 thất bại: {e}"),
                        });
                        continue;
                    }
                };
                let samples = decode_pcm_i16_le(&raw);
                let pcm_16k = match sample_rate {
                    Some(sr) if sr > 0 && sr != SAMPLE_RATE => resample_linear(&samples, sr, SAMPLE_RATE),
                    _ => samples,
                };
                let events = stream.session.push(&pcm_16k);
                let changed = stream.apply_events(events);
                let (committed, partial, full_text) = stream.texts();
                emit(&WorkerEvent::StreamUpdate {
                    id,
                    committed,
                    partial,
                    full_text,
                    changed,
                });
            }
            WorkerCmd::StreamFinish { id } => {
                let Some(mut stream) = active_streams.remove(&id) else {
                    emit(&WorkerEvent::Error {
                        id: Some(id),
                        message: "Không có phiên nhận dạng đang chạy.".to_string(),
                    });
                    continue;
                };
                let events = stream.session.finish();
                stream.apply_events(events);
                let text = join_words(&stream.committed);
                let words = stream.committed.iter().map(WordOut::from).collect();
                emit(&WorkerEvent::StreamDone { id, text, words });
            }
            WorkerCmd::StreamCancel { id } => {
                active_streams.remove(&id);
                emit(&WorkerEvent::StreamCancelled { id });
            }
            WorkerCmd::TranscribePcm {
                id,
                pcm_i16_b64,
                pcm_path,
                sample_rate,
                lang,
                beam,
            } => {
                let raw_res: Result<Vec<u8>, String> = if let Some(path) = pcm_path {
                    std::fs::read(&path)
                        .map_err(|e| format!("Không đọc được file PCM tạm {path}: {e}"))
                } else if let Some(b64) = pcm_i16_b64 {
                    B64.decode(b64.as_bytes())
                        .map_err(|e| format!("Giải mã PCM base64 thất bại: {e}"))
                } else {
                    Err("Thiếu dữ liệu PCM (pcm_i16_b64 hoặc pcm_path).".to_string())
                };
                let raw = match raw_res {
                    Ok(r) => r,
                    Err(e) => {
                        emit(&WorkerEvent::Error {
                            id: Some(id),
                            message: e,
                        });
                        continue;
                    }
                };
                let samples = decode_pcm_i16_le(&raw);
                let pcm_16k = match sample_rate {
                    Some(sr) if sr > 0 && sr != SAMPLE_RATE => resample_linear(&samples, sr, SAMPLE_RATE),
                    _ => samples,
                };
                let duration_secs = (pcm_16k.len() as f32) / (SAMPLE_RATE as f32);
                match transcribe_mono_16k(models, &pcm_16k, &lang, beam.unwrap_or(DEFAULT_BEAM).max(1))
                {
                    Ok(words) => {
                        let text = join_words(&words);
                        let segments = group_words_into_segments(&words, None, 1.2);
                        emit(&WorkerEvent::TranscribeDone {
                            id,
                            text,
                            duration_secs,
                            segments,
                        });
                    }
                    Err(e) => {
                        emit(&WorkerEvent::Error {
                            id: Some(id),
                            message: e,
                        });
                    }
                }
            }
            WorkerCmd::TranscribeWav {
                id,
                wav_path,
                lang,
                beam,
                diarize_stereo,
                left_label,
                right_label,
            } => {
                let wav = match read_wav_file(Path::new(&wav_path)) {
                    Ok(w) => w,
                    Err(e) => {
                        emit(&WorkerEvent::Error {
                            id: Some(id),
                            message: e,
                        });
                        continue;
                    }
                };
                let b = beam.unwrap_or(DEFAULT_BEAM).max(1);
                let sample_count = wav.channels.first().map(|c| c.len()).unwrap_or(0);
                let duration_secs = (sample_count as f32) / (wav.sample_rate.max(1) as f32);

                if diarize_stereo && wav.channels.len() >= 2 {
                    let left_16k = resample_linear(&wav.channels[0], wav.sample_rate, SAMPLE_RATE);
                    let right_16k = resample_linear(&wav.channels[1], wav.sample_rate, SAMPLE_RATE);
                    let l_label = left_label.as_deref().unwrap_or("Bạn");
                    let r_label = right_label.as_deref().unwrap_or("Đối phương");

                    let left_words = match transcribe_mono_16k(models, &left_16k, &lang, b) {
                        Ok(w) => w,
                        Err(e) => {
                            emit(&WorkerEvent::Error {
                                id: Some(id),
                                message: e,
                            });
                            continue;
                        }
                    };
                    let right_words = match transcribe_mono_16k(models, &right_16k, &lang, b) {
                        Ok(w) => w,
                        Err(e) => {
                            emit(&WorkerEvent::Error {
                                id: Some(id),
                                message: e,
                            });
                            continue;
                        }
                    };
                    let mut segments = group_words_into_segments(&left_words, Some(l_label), 0.9);
                    segments.extend(group_words_into_segments(&right_words, Some(r_label), 0.9));
                    segments.sort_by(|a, b| {
                        a.start
                            .partial_cmp(&b.start)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    });
                    let text = format_diarized_transcript(&segments);
                    emit(&WorkerEvent::TranscribeDone {
                        id,
                        text,
                        duration_secs,
                        segments,
                    });
                } else {
                    let mono: Vec<f32> = if wav.channels.len() == 1 {
                        wav.channels[0].clone()
                    } else {
                        let ch_n = wav.channels.len() as f32;
                        (0..sample_count)
                            .map(|i| {
                                wav.channels
                                    .iter()
                                    .map(|c| c.get(i).copied().unwrap_or(0.0))
                                    .sum::<f32>()
                                    / ch_n
                            })
                            .collect()
                    };
                    let pcm_16k = resample_linear(&mono, wav.sample_rate, SAMPLE_RATE);
                    match transcribe_mono_16k(models, &pcm_16k, &lang, b) {
                        Ok(words) => {
                            let text = join_words(&words);
                            let segments = group_words_into_segments(&words, None, 1.2);
                            emit(&WorkerEvent::TranscribeDone {
                                id,
                                text,
                                duration_secs,
                                segments,
                            });
                        }
                        Err(e) => {
                            emit(&WorkerEvent::Error {
                                id: Some(id),
                                message: e,
                            });
                        }
                    }
                }
            }
        }
    }

    None
}

fn load_models_from_cmd(
    asr_path: &str,
    vad_path: &str,
    par_path: Option<&str>,
    threads: Option<usize>,
) -> Result<(Models, bool), String> {
    let asr_file = ensure_uncompressed(Path::new(asr_path))?;
    let vad_file = ensure_uncompressed(Path::new(vad_path))?;
    let mut models = Models::load_file(&asr_file, &vad_file)
        .map_err(|e| format!("Không nạp được model tinyasr: {e}"))?;
    let mut has_para = false;
    if let Some(p) = par_path.filter(|s| !s.trim().is_empty()) {
        let p_path = Path::new(p);
        if p_path.is_file() {
            let par_file = ensure_uncompressed(p_path)?;
            if models.set_para_file(Some(&par_file)).is_ok() {
                has_para = true;
            }
        }
    }
    let default_threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, 4))
        .unwrap_or(2);
    models.set_threads(threads.unwrap_or(default_threads).clamp(1, 8));
    Ok((models, has_para))
}

fn main() {
    let stdin = io::stdin();
    let mut lines = stdin.lock().lines();
    let mut pending_cmd: Option<WorkerCmd> = None;

    loop {
        let cmd = match pending_cmd.take() {
            Some(c) => c,
            None => match lines.next() {
                Some(Ok(line)) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<WorkerCmd>(trimmed) {
                        Ok(c) => c,
                        Err(e) => {
                            emit(&WorkerEvent::Error {
                                id: None,
                                message: format!("Lệnh JSON không hợp lệ: {e}"),
                            });
                            continue;
                        }
                    }
                }
                _ => break,
            },
        };

        match cmd {
            WorkerCmd::Ping => {
                emit(&WorkerEvent::Pong {
                    version: tinyasr::version(),
                });
            }
            WorkerCmd::Unload => {
                emit(&WorkerEvent::Unloaded);
            }
            WorkerCmd::Quit => break,
            WorkerCmd::Load {
                asr_path,
                vad_path,
                par_path,
                threads,
            } => match load_models_from_cmd(&asr_path, &vad_path, par_path.as_deref(), threads) {
                Ok((models, has_para)) => {
                    let langs = models.langs().into_iter().map(str::to_string).collect();
                    let chunk_ms = models.chunk_ms();
                    emit(&WorkerEvent::Loaded {
                        langs,
                        chunk_ms,
                        has_para,
                    });
                    pending_cmd = run_session_loop(&models, &mut lines);
                }
                Err(e) => {
                    emit(&WorkerEvent::Error {
                        id: None,
                        message: e,
                    });
                }
            },
            _ => {
                emit(&WorkerEvent::Error {
                    id: None,
                    message: "Chưa nạp model tinyasr (cần gọi lệnh `load` trước).".to_string(),
                });
            }
        }
    }
}
