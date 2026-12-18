import test from "node:test";
import assert from "node:assert/strict";
import { typingEnabled, setTypingEnabled } from "../src/utils/typingPrefs.ts";
import { createTimelineMeasurements, layoutFingerprint, recordHeight } from "../src/utils/timelineMeasurements.ts";
import { createThreadTitleScorer, scoreSearchMatch } from "../src/utils/searchNormalize.ts";
import { startOutgoingRingback, startIncomingRingtone } from "../src/utils/callRingtone.ts";

test("typing preferences default on and persist all four independent combinations", () => {
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    assert.equal(typingEnabled("show"), true);
    assert.equal(typingEnabled("send"), true);
    for (const send of [false, true]) {
      for (const show of [true, false]) {
        setTypingEnabled("send", send);
        setTypingEnabled("show", show);
        assert.equal(typingEnabled("send"), send);
        assert.equal(typingEnabled("show"), show);
      }
    }
    assert.equal(values.size, 2);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("measurements are isolated by chat and layout, with bounded retention", () => {
  const cache = createTimelineMeasurements();
  const first = cache.open("one:640:regular");
  for (let i = 0; i < 300; i++) recordHeight(first, "m" + i, i + 100);
  assert.equal(first.size, 256);
  assert.equal(cache.open("one:640:regular").get("m299"), 399);
  assert.equal(cache.open("one:480:regular").size, 0);
  assert.equal(cache.open("two:640:regular").size, 0);
  assert.notEqual(layoutFingerprint("AAAA"), layoutFingerprint("iiii"));
  recordHeight(cache.open(null), "hidden", 80);
  assert.equal(cache.open(null).size, 0);
  for (let i = 0; i < 10; i++) cache.open("other" + i);
  assert.equal(cache.open("one:640:regular").size, 0);
});

test("reusing normalized titles preserves direct, compact, initials and Korean matching", () => {
  let computed = 0;
  const thread = { title: "Đặng Thị Hoa", alias: "H.A 45", original_name: "김민수" };
  const names = Object.values(thread);
  const combined = names.join("\n");
  for (const query of ["đặng", "dang THI", "dth", "ha45", "ㄱㅁㅅ", "민수", "xyz"]) {
    const score = createThreadTitleScorer(query, () => { computed++; return combined; });
    assert.equal(score(thread), Math.max(...[...names, combined].map((name) => scoreSearchMatch(name, query))));
  }
  assert.equal(computed, 1);
});

test("ringback honors muted sound, loops separately from incoming and stops on cleanup", () => {
  const calls: number[] = [];
  const intervals = new Map<number, () => void>();
  let closed = 0;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class FakeAudio {
    currentTime = 0;
    state = "running";
    createOscillator() {
      return { frequency: { setValueAtTime: (n: number) => calls.push(n) }, connect() {}, start() {}, stop() {} };
    }
    createGain() { return { gain: param, connect() {} }; }
    async close() { closed++; }
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    AudioContext: FakeAudio,
    setInterval: (fn: () => void, ms: number) => { intervals.set(ms, fn); return ms; },
    clearInterval: (id: number) => intervals.delete(id),
  } });
  try {
    startOutgoingRingback(false)();
    assert.equal(intervals.size, 0);
    const stop = startOutgoingRingback(true);
    const tick = intervals.get(4000)!;
    tick();
    assert.deepEqual(calls, [425, 425]);
    stop();
    stop();
    tick();
    assert.equal(closed, 1);
    assert.equal(intervals.size, 0);
    assert.equal(calls.length, 2);
    const stopIncoming = startIncomingRingtone(true);
    assert.equal(intervals.has(2600), true);
    assert.equal(calls.length, 6);
    stopIncoming();
    assert.equal(closed, 2);
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});
