import type { MessageDto } from "../types.ts";

export const BUZZ_TEXT = "⚡ BUZZ!";
export const BUZZ_COOLDOWN_MS = 5_000;
export const BUZZ_STREAK_WINDOW_MS = 120_000;
export const BUZZ_FULL_SCREEN_THRESHOLD = 3;

/**
 * Compute remaining BUZZ cooldown seconds using the freshest timestamp between React state
 * (`stateNowMs`) and current wall-clock time (`wallNowMs`), preventing a stale `buzzNow` state
 * from freezing the badge at `1s` after thread switches or throttled ticks.
 */
export function computeBuzzCooldownSec(
  untilMs: number,
  stateNowMs: number,
  wallNowMs = Date.now(),
): number {
  if (!Number.isFinite(untilMs) || untilMs <= 0) return 0;
  const effectiveNow = Math.max(
    Number.isFinite(stateNowMs) ? stateNowMs : 0,
    Number.isFinite(wallNowMs) ? wallNowMs : 0,
  );
  return untilMs > effectiveNow ? Math.ceil((untilMs - effectiveNow) / 1000) : 0;
}

/**
 * Remove expired per-thread cooldown timestamps so expired entries never linger or re-activate
 * stale UI state when revisiting a conversation. Returns the original object if nothing expired.
 */
export function pruneExpiredBuzzCooldowns(
  map: Record<string, number>,
  nowMs = Date.now(),
): Record<string, number> {
  let changed = false;
  for (const until of Object.values(map)) {
    if (!Number.isFinite(until) || until <= nowMs) {
      changed = true;
      break;
    }
  }
  if (!changed) return map;
  const next: Record<string, number> = {};
  for (const [tid, until] of Object.entries(map)) {
    if (Number.isFinite(until) && until > nowMs) {
      next[tid] = until;
    }
  }
  return next;
}

export interface BuzzStreakEntry {
  count: number;
  lastAt: number;
  seenMsgIds: string[];
}

export type BuzzStreakMap = Map<string, BuzzStreakEntry>;

export function recordIncomingBuzz(
  map: BuzzStreakMap,
  threadId: string,
  msgId: string,
  nowMs = Date.now(),
): { count: number; isDuplicate: boolean; shouldShakeScreen: boolean } {
  const prev = map.get(threadId);
  if (msgId && prev?.seenMsgIds.includes(msgId)) {
    return {
      count: prev.count,
      isDuplicate: true,
      shouldShakeScreen: false,
    };
  }

  const withinWindow = prev !== undefined && nowMs - prev.lastAt <= BUZZ_STREAK_WINDOW_MS;
  const count = withinWindow ? prev.count + 1 : 1;
  const seenBase = withinWindow ? prev.seenMsgIds : [];
  const seenMsgIds = msgId ? [...seenBase.slice(-9), msgId] : seenBase;
  map.set(threadId, { count, lastAt: nowMs, seenMsgIds });

  return {
    count,
    isDuplicate: false,
    shouldShakeScreen: count >= BUZZ_FULL_SCREEN_THRESHOLD,
  };
}

export function resetBuzzStreak(map: BuzzStreakMap, threadId: string): void {
  map.delete(threadId);
}

export function isBuzzMessage(msg: Pick<MessageDto, "is_recalled" | "text">): boolean {
  if (msg.is_recalled) return false;
  const trimmed = msg.text.trim();
  return trimmed === BUZZ_TEXT || /^⚡\s*BUZZ!?$/i.test(trimmed);
}

export interface BuzzEffectDecision {
  shouldTrigger: boolean;
  shouldShakeFullScreen: boolean;
  shouldShakeWindow: boolean;
  shouldShowPopup: boolean;
  shouldShowInAppToast: boolean;
  shouldPlaySound: boolean;
  intenseSound: boolean;
  anonymizePopup: boolean;
}

const NO_BUZZ_EFFECT: BuzzEffectDecision = {
  shouldTrigger: false,
  shouldShakeFullScreen: false,
  shouldShakeWindow: false,
  shouldShowPopup: false,
  shouldShowInAppToast: false,
  shouldPlaySound: false,
  intenseSound: false,
  anonymizePopup: false,
};

/**
 * Decide how an incoming BUZZ alert should be presented.
 *
 * BUZZ is an urgent override: it intentionally bypasses per-thread/group mute,
 * global notification toggles (`enabled`, `sound`, `notifyDirect`, `notifyGroup`,
 * `useCustomPopup`), and the Teza lock screen. Only the dedicated `buzzEnabled`
 * toggle and PIN-hidden chats suppress it.
 *
 * When Teza is locked or not the active foreground window (unfocused, minimized,
 * or hidden to tray), BUZZ immediately escalates to a full-screen shake on the
 * very first alert instead of waiting for a 3-buzz streak.
 */
export function evaluateIncomingBuzzEffect(params: {
  msg: Pick<MessageDto, "is_outgoing" | "is_recalled" | "text">;
  isRecent: boolean;
  buzzEnabled: boolean;
  isHiddenThread: boolean;
  isLocked: boolean;
  isWindowActive: boolean;
  streakShouldShakeScreen: boolean;
  isDesktopTauri: boolean;
}): BuzzEffectDecision {
  if (
    params.msg.is_outgoing ||
    !isBuzzMessage(params.msg) ||
    !params.isRecent ||
    !params.buzzEnabled ||
    params.isHiddenThread
  ) {
    return NO_BUZZ_EFFECT;
  }

  const escalateToFullScreen =
    params.isLocked || !params.isWindowActive || params.streakShouldShakeScreen;
  const shouldShakeFullScreen = escalateToFullScreen && params.isDesktopTauri;

  return {
    shouldTrigger: true,
    shouldShakeFullScreen,
    shouldShakeWindow: !shouldShakeFullScreen && !params.isLocked,
    shouldShowPopup: true,
    shouldShowInAppToast: !params.isLocked,
    shouldPlaySound: true,
    intenseSound: escalateToFullScreen,
    anonymizePopup: params.isLocked,
  };
}

/** Synthesize a punchy Yahoo-classic style BUZZ alert using Web Audio API (no external audio assets). */
export function playBuzzSound(intense = false): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    const now = ctx.currentTime;

    const bursts: [number, number, number][] = intense
      ? [
          [0, 0.14, 215],
          [0.16, 0.14, 200],
          [0.32, 0.16, 185],
          [0.52, 0.34, 155],
        ]
      : [
          [0, 0.16, 190],
          [0.2, 0.16, 175],
          [0.4, 0.3, 150],
        ];
    const peakGain = intense ? 0.22 : 0.18;

    for (const [offset, dur, freq] of bursts) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(freq, now + offset);
      osc.frequency.linearRampToValueAtTime(freq * 1.18, now + offset + dur * 0.45);
      osc.frequency.linearRampToValueAtTime(freq * 0.88, now + offset + dur);

      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.01);
    }

    setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 1100);
  } catch {
    // Ignore autoplay or WebAudio restrictions gracefully
  }
}
