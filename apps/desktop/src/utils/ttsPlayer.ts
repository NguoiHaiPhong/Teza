import { useSyncExternalStore } from "react";
import { bridge, isTauri } from "../bridge";
import type { TtsConfigDto, TtsStreamEventDto } from "../types";

export interface TtsSpeechItem {
  id: string;
  text: string;
  label?: string;
  voice?: string;
  speed?: number;
  priority?: "normal" | "high";
  /** Optional item tag so callers (like a message bubble or AI reply) know if their item is active */
  sourceKey?: string;
}

export interface TtsPlayerSnapshot {
  speaking: boolean;
  loading: boolean;
  currentId: string | null;
  currentSourceKey: string | null;
  currentLabel: string;
  currentEngine: string;
  queueLength: number;
  lastError: string | null;
}

const DEFAULT_SNAPSHOT: TtsPlayerSnapshot = {
  speaking: false,
  loading: false,
  currentId: null,
  currentSourceKey: null,
  currentLabel: "",
  currentEngine: "",
  queueLength: 0,
  lastError: null,
};

function decodePcm16Base64ToFloat32(b64: string): Float32Array<ArrayBuffer> {
  const bin = atob(b64);
  const sampleCount = Math.floor(bin.length / 2);
  const out = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    const lo = bin.charCodeAt(i * 2);
    const hi = bin.charCodeAt(i * 2 + 1);
    let val = (hi << 8) | lo;
    if (val >= 0x8000) val -= 0x10000;
    out[i] = val / 32768;
  }
  return out;
}

class TezaTtsPlayer {
  private snapshot: TtsPlayerSnapshot = { ...DEFAULT_SNAPSHOT };
  private listeners = new Set<() => void>();
  private queue: TtsSpeechItem[] = [];
  private running = false;
  private seq = 1;
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private currentReqId: string | null = null;
  private currentFinishResolve: (() => void) | null = null;
  private currentStreamDone = false;
  private streamUnlisten: (() => void) | null = null;
  private cachedConfig: TtsConfigDto | null = null;
  private inActiveCall = false;

  getSnapshot = (): TtsPlayerSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setCachedConfig(cfg: TtsConfigDto) {
    this.cachedConfig = cfg;
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setValueAtTime(
        Math.max(0.1, Math.min(1.0, cfg.volume || 0.95)),
        this.audioCtx.currentTime,
      );
    }
  }

  setInActiveCall(active: boolean) {
    this.inActiveCall = active;
    if (active && (this.snapshot.speaking || this.snapshot.loading || this.queue.length > 0)) {
      this.stopAll();
    }
  }

  private emit(patch: Partial<TtsPlayerSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch, queueLength: this.queue.length };
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
      }
    }
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume().catch(() => undefined);
      }
      return this.audioCtx;
    }
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0.1, Math.min(1.0, this.cachedConfig?.volume ?? 0.95));
    gain.connect(ctx.destination);
    this.audioCtx = ctx;
    this.gainNode = gain;
    this.nextStartTime = ctx.currentTime;
    return ctx;
  }

  private stopWebAudioSources() {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      this.nextStartTime = this.audioCtx.currentTime;
    }
  }

  private stopWebSpeech() {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
      }
    }
  }

  private async ensureStreamListener() {
    if (this.streamUnlisten || !isTauri()) return;
    this.streamUnlisten = await bridge.onTtsStream((ev) => this.handleStreamEvent(ev));
  }

  private handleStreamEvent(ev: TtsStreamEventDto) {
    if (!this.currentReqId || ev.request_id !== this.currentReqId) return;

    if (ev.kind === "loading") {
      this.emit({ loading: true, currentEngine: ev.engine || this.snapshot.currentEngine });
      return;
    }

    if (ev.kind === "audio" && ev.pcm_b64) {
      const ctx = this.ensureAudioContext();
      if (!ctx || !this.gainNode) return;
      const samples = decodePcm16Base64ToFloat32(ev.pcm_b64);
      if (samples.length === 0) return;

      const sr = Math.max(8000, Math.min(96000, ev.sample_rate || 48000));
      const buffer = ctx.createBuffer(1, samples.length, sr);
      buffer.copyToChannel(samples, 0);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.gainNode);

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.015, this.nextStartTime);
      this.nextStartTime = startAt + buffer.duration;
      this.activeSources.add(src);
      this.emit({
        loading: false,
        speaking: true,
        currentEngine: ev.engine || this.snapshot.currentEngine,
      });

      src.onended = () => {
        this.activeSources.delete(src);
        try {
          src.disconnect();
        } catch {
        }
        if (this.currentStreamDone && this.activeSources.size === 0) {
          this.resolveCurrent();
        }
      };

      try {
        src.start(startAt);
      } catch {
        this.activeSources.delete(src);
      }
      return;
    }

    if (ev.kind === "done") {
      this.currentStreamDone = true;
      if (this.activeSources.size === 0) {
        this.resolveCurrent();
      }
      return;
    }

    if (ev.kind === "error") {
      this.currentStreamDone = true;
      this.emit({ lastError: ev.error || "Lỗi phát giọng nói." });
      if (this.activeSources.size === 0) {
        this.resolveCurrent();
      }
    }
  }

  private resolveCurrent() {
    const fn = this.currentFinishResolve;
    this.currentFinishResolve = null;
    if (fn) fn();
  }

  enqueue(input: Omit<TtsSpeechItem, "id">): string {
    const cleanText = input.text.trim();
    if (!cleanText || this.inActiveCall) return "";
    const id = `tts-${Date.now()}-${this.seq++}`;
    const item: TtsSpeechItem = { ...input, id, text: cleanText };

    if (input.priority === "high") {
      // User explicitly clicked "Read aloud" — interrupt current speech immediately
      this.stopCurrentOnly();
      this.queue.unshift(item);
    } else {
      // Cap queued background notifications to avoid stale backlog
      if (this.queue.length >= 6) {
        this.queue.shift();
      }
      this.queue.push(item);
    }

    this.emit({ lastError: null });
    if (!this.running) {
      void this.drainQueue();
    }
    return id;
  }

  toggleSource(sourceKey: string, input: Omit<TtsSpeechItem, "id" | "sourceKey">) {
    if (
      (this.snapshot.speaking || this.snapshot.loading) &&
      this.snapshot.currentSourceKey === sourceKey
    ) {
      this.stopAll();
      return;
    }
    this.enqueue({ ...input, sourceKey, priority: "high" });
  }

  skipCurrent() {
    this.stopCurrentOnly();
  }

  stopAll() {
    this.queue = [];
    this.stopCurrentOnly();
    this.emit({
      speaking: false,
      loading: false,
      currentId: null,
      currentSourceKey: null,
      currentLabel: "",
      queueLength: 0,
    });
  }

  private stopCurrentOnly() {
    const reqId = this.currentReqId;
    this.currentReqId = null;
    this.currentStreamDone = true;
    this.stopWebAudioSources();
    this.stopWebSpeech();
    if (reqId && isTauri()) {
      void bridge.ttsCancelSpeak(reqId).catch(() => undefined);
    }
    this.resolveCurrent();
  }

  private async drainQueue() {
    if (this.running) return;
    this.running = true;
    try {
      await this.ensureStreamListener();
      while (this.queue.length > 0 && !this.inActiveCall) {
        const item = this.queue.shift()!;
        await this.playOne(item);
      }
    } finally {
      this.running = false;
      this.currentReqId = null;
      this.emit({
        speaking: false,
        loading: false,
        currentId: null,
        currentSourceKey: null,
        currentLabel: "",
        currentEngine: "",
        queueLength: this.queue.length,
      });
    }
  }

  private async playOne(item: TtsSpeechItem): Promise<void> {
    if (!this.cachedConfig) {
      try {
        this.cachedConfig = await bridge.ttsGetConfig();
      } catch {
      }
    }
    const cfg = this.cachedConfig;
    const label = item.label || item.text.slice(0, 64);

    this.currentReqId = item.id;
    this.currentStreamDone = false;
    this.stopWebAudioSources();
    this.emit({
      loading: true,
      speaking: false,
      currentId: item.id,
      currentSourceKey: item.sourceKey ?? null,
      currentLabel: label,
      currentEngine: cfg?.source ?? "vieneu_auto",
      lastError: null,
    });

    const useSystemOnly = !isTauri() || cfg?.source === "system";
    if (useSystemOnly) {
      await this.speakWithWebSpeech(item.text, item.speed ?? cfg?.speed ?? 1.0, cfg?.volume ?? 0.95);
      return;
    }

    const donePromise = new Promise<void>((resolve) => {
      this.currentFinishResolve = resolve;
    });

    try {
      await bridge.ttsSpeakStream({
        requestId: item.id,
        text: item.text,
        voice: item.voice ?? cfg?.voice,
        speed: item.speed ?? cfg?.speed,
      });
      // Wait for all scheduled PCM AudioBuffers to finish playing
      if (this.currentReqId === item.id) {
        this.currentStreamDone = true;
        if (this.activeSources.size === 0) {
          this.resolveCurrent();
        }
        await donePromise;
      }
    } catch (err) {
      const msg = String(err);
      const isNotInstalled = msg.includes("VIENEU_NOT_INSTALLED");
      const isSystemMarker = msg.includes("USE_SYSTEM_TTS");

      if (isNotInstalled) {
        // Boost background prefetch to priority speed if user manually triggered speech
        if (item.priority === "high" && cfg?.source === "vieneu_auto" && !cfg.prefetch_opted_out) {
          void bridge.ttsDownloadRuntime(true).catch(() => undefined);
        }
      }

      if (isSystemMarker || ((isNotInstalled || cfg?.fallback_to_system) && cfg?.fallback_to_system !== false)) {
        if (this.currentReqId === item.id) {
          this.resolveCurrent();
          await this.speakWithWebSpeech(
            item.text,
            item.speed ?? cfg?.speed ?? 1.0,
            cfg?.volume ?? 0.95,
          );
        }
      } else {
        this.emit({ lastError: msg });
        this.resolveCurrent();
      }
    }
  }

  private speakWithWebSpeech(text: string, speed: number, volume: number): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        resolve();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "vi-VN";
        utter.rate = Math.max(0.6, Math.min(1.8, speed || 1.0));
        utter.volume = Math.max(0.1, Math.min(1.0, volume || 0.95));
        const voices = window.speechSynthesis.getVoices();
        const viVoice = voices.find((v) => v.lang.toLowerCase().startsWith("vi"));
        if (viVoice) utter.voice = viVoice;

        this.currentFinishResolve = resolve;
        this.emit({ loading: false, speaking: true, currentEngine: "system" });

        utter.onend = () => {
          this.resolveCurrent();
        };
        utter.onerror = () => {
          this.resolveCurrent();
        };
        window.speechSynthesis.speak(utter);
      } catch {
        resolve();
      }
    });
  }
}

export const ttsPlayer = new TezaTtsPlayer();

export function useTtsPlayer(): TtsPlayerSnapshot {
  return useSyncExternalStore(ttsPlayer.subscribe, ttsPlayer.getSnapshot, ttsPlayer.getSnapshot);
}
