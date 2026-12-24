import assert from "node:assert/strict";
import test from "node:test";
import { decodeMemePhoto } from "../src/utils/memePhoto.ts";
import { MEME_CAPTION_LIMIT, MEME_PHOTO_MAX_BYTES, MEME_PHOTO_MAX_SIDE } from "../src/utils/memeRenderer.ts";
import {
  MEME_PROMPT_LIMIT, MEME_TONES, approveMemePhoto, memeCaptionSamples, memeCliIssue, memeProvider,
  paintMemePreview, parseMemeSuggestions, seedMemeStudio, suggestMemeCaptions, visibleMemeText,
} from "../src/utils/memeStudio.ts";

const aiConfig = { enabled: true, has_api_key: true, backend: "cloud_api", api_base_url: "https://provider.example/v1", model: "example-model" } as const;
const cliConfig = { ...aiConfig, backend: "antigravity", has_api_key: false, api_base_url: "", model: "" } as const;
const request = {
  instruction: "  Trưa nay ăn gì?  ", tone: "dry", lang: "vi", demo: false, aiConfig, relayEnabled: false,
  cancelRequest: async (_id: string) => {},
} as const;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const pairs = [
  { top: "Có thực", bottom: "Mới vực được deadline 🔥" },
  { top: "Today's menu", bottom: "Surprise leftovers" },
  { top: "점심은?", bottom: "내일 생각하자" },
];
const response = { text: pairs.flatMap(pair => [pair.top, pair.bottom]).join("\n"), text_styles: [] };

test("seeding captions shows a visible excerpt, keeps the reviewed prompt separate and never splits a grapheme", () => {
  const short = seedMemeStudio("Trên\r\nDưới 🦦");
  assert.equal(short.top, "Trên");
  assert.equal(short.bottom, "Dưới 🦦");
  assert.equal(short.instruction, "Trên\nDưới 🦦");
  assert.equal(short.shortened, false);
  const original = "A".repeat(MEME_CAPTION_LIMIT - 2) + "👩‍🚀" + "👩‍👩‍👧‍👦".repeat(100);
  const long = seedMemeStudio(original);
  assert.equal(long.top, "A".repeat(MEME_CAPTION_LIMIT - 2) + "…");
  assert.ok(long.shortened && long.promptShortened);
  assert.ok(long.instruction.length <= MEME_PROMPT_LIMIT);
  assert.ok(long.instruction.endsWith("👩‍👩‍👧‍👦…"));
  assert.equal(seedMemeStudio("").instruction, "");
  assert.ok(visibleMemeText("👩‍🚀"));
  assert.ok(!visibleMemeText(" \u200d\ufe0f\u200d"));
});

test("one request forwards only reviewed text, preset, tone and language; manual selection is independent", async () => {
  const calls: unknown[] = [];
  const extra = { ...request, photo: new Blob(["private"]), destination: "Someone", history: ["secret"], account: "a" };
  const result = await suggestMemeCaptions(extra, new AbortController().signal, async input => {
    const { memeRequestId, ...payload } = input;
    assert.match(memeRequestId, uuid);
    calls.push(payload);
    return response;
  });
  assert.deepEqual(calls, [{
    preset: "meme", lang: "vi", tone: "dry", instruction: "Trưa nay ăn gì?",
    expectedBackend: "cloud_api", expectedApiBaseUrl: aiConfig.api_base_url, expectedModel: aiConfig.model,
  }]);
  assert.deepEqual(result, pairs);
});

test("no request for relay, disabled AI, invisible, controlled, oversized or cancelled input; demo stays local", async () => {
  let calls = 0;
  const compose = async () => { calls++; return response; };
  const controller = new AbortController();
  for (const patch of [{ relayEnabled: true }, { aiConfig: { ...aiConfig, enabled: false } }, { instruction: "   " }, { instruction: "hi\u202eevil" },
    { instruction: "\u200d" }, { instruction: "🦦".repeat(MEME_PROMPT_LIMIT / 2 + 1) }]) {
    await assert.rejects(suggestMemeCaptions({ ...request, ...patch }, controller.signal, compose));
  }
  for (const lang of ["vi", "en", "ko"] as const) {
    for (const tone of MEME_TONES) {
      const generated = await suggestMemeCaptions({ ...request, tone, lang, demo: true, aiConfig: null }, controller.signal, compose);
      assert.equal(new Set(generated.map(pair => pair.bottom)).size, 3);
      assert.ok(generated.every(pair => pair.top === request.instruction.trim()));
    }
  }
  controller.abort();
  await assert.rejects(suggestMemeCaptions(request, controller.signal, compose), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("four tones each have three independent editable local examples in every locale", () => {
  assert.deepEqual([...MEME_TONES], ["funny", "dry", "cute", "office"]);
  for (const lang of ["vi", "en", "ko"] as const) {
    for (const tone of MEME_TONES) {
      const options = memeCaptionSamples(lang, tone);
      assert.equal(options.length, 3);
      assert.equal(new Set(options.map(pair => pair.top)).size, 3);
      assert.deepEqual(parseMemeSuggestions({ text: options.flatMap(p => [p.top, p.bottom]).join("\n"), text_styles: [] }), options);
      options[0].top = "edited";
      assert.notEqual(memeCaptionSamples(lang, tone)[0].top, "edited");
    }
  }
  assert.match(memeCaptionSamples("vi", "office")[0].top, /17:59/);
});

test("provider gating does not implicitly switch to Cloud, CLI or demo", async () => {
  const configs = [
    [null, "disabled"], [{ ...aiConfig, enabled: false }, "disabled"],
    [{ ...cliConfig, enabled: false }, "disabled"], [{ ...aiConfig, backend: "zeroclaw" }, "unsupported"],
    [{ ...aiConfig, has_api_key: false }, "incomplete"], [{ ...aiConfig, model: " " }, "incomplete"],
    [{ ...aiConfig, api_base_url: "https://user:password@provider.example" }, "incomplete"],
    [{ ...aiConfig, api_base_url: "https://provider.example?secret=key" }, "incomplete"],
    [{ ...aiConfig, api_base_url: "http://provider.example" }, "incomplete"],
  ] as const;
  let calls = 0;
  for (const [config, state] of configs) {
    const input = { ...request, aiConfig: config };
    assert.equal(memeProvider(input), state);
    await assert.rejects(suggestMemeCaptions(input, new AbortController().signal, async () => { calls++; return response; }));
    assert.equal(memeProvider({ ...input, relayEnabled: true }), "relay");
    assert.equal(memeProvider({ ...input, demo: true }), "demo");
  }
  assert.equal(memeProvider(request), "cloud");
  assert.equal(calls, 0);
});

test("Antigravity uses the installed CLI with no key, including default model, without Cloud fields or chat context", async () => {
  for (const config of [cliConfig, { ...aiConfig, backend: "antigravity" as const }]) {
    const input = { ...request, aiConfig: config, destination: "private", history: ["private"], photo: "secret-url" };
    assert.equal(memeProvider(input), "antigravity");
    const calls: unknown[] = [];
    const result = await suggestMemeCaptions(input, new AbortController().signal, async ({ memeRequestId, ...payload }) => {
      assert.match(memeRequestId, uuid);
      calls.push(payload);
      return response;
    });
    assert.deepEqual(calls, [{ instruction: "Trưa nay ăn gì?", tone: "dry", lang: "vi", preset: "meme",
      expectedBackend: "antigravity", expectedModel: config.model }]);
    assert.deepEqual(result, pairs);
  }
});

test("CLI request sends the reviewed photo only once, does not retry, never switches to Cloud or sends images via demo", async () => {
  const photo = { width: 1, height: 1, consent: true as const, rgbaBase64: "AQID/w==", exif: "secret" };
  const cli = { ...request, aiConfig: cliConfig };
  const signal = new AbortController().signal;
  const calls: unknown[] = [];
  const compose = async (input: unknown) => { calls.push(input); throw new Error("MEME_CLI_IMAGE"); };
  await assert.rejects(suggestMemeCaptions({ ...cli, instruction: "" }, signal, compose, photo), /MEME_CLI_IMAGE/);
  assert.equal(calls.length, 1);
  const { memeRequestId, ...payload } = calls[0] as Record<string, unknown>;
  assert.match(String(memeRequestId), uuid);
  assert.deepEqual(payload, {
    instruction: "", tone: "dry", lang: "vi", preset: "meme", expectedBackend: "antigravity", expectedModel: "",
    memePhoto: { width: 1, height: 1, consent: true, rgbaBase64: "AQID/w==" },
  });
  await assert.rejects(suggestMemeCaptions(cli, signal, compose), /MEME_CLI_IMAGE/);
  assert.equal("memePhoto" in (calls[1] as object), false);
  for (const patch of [{ relayEnabled: true }, { demo: true }, { instruction: "a\u200bb" }, { instruction: " ".repeat(MEME_PROMPT_LIMIT + 1) }]) {
    await assert.rejects(suggestMemeCaptions({ ...cli, ...patch }, signal, compose, photo));
  }
  await assert.rejects(suggestMemeCaptions({ ...cli, instruction: "" }, signal, compose));
  const demo = await suggestMemeCaptions({ ...cli, demo: true }, signal, compose);
  assert.equal(demo.length, 3);
  assert.equal(calls.length, 2);
});

test("cancel signals target only the active request and stale responses are ignored", async () => {
  const cancelled: string[] = [];
  const invoked: string[] = [];
  const cancelRequest = async (id: string) => { cancelled.push(id); };
  for (const config of [aiConfig, cliConfig]) {
    const controller = new AbortController();
    await assert.rejects(suggestMemeCaptions({ ...request, aiConfig: config, cancelRequest }, controller.signal, async ({ memeRequestId }) => {
      invoked.push(memeRequestId);
      controller.abort();
      controller.abort();
      return response;
    }), { name: "AbortError" });
    const done = new AbortController();
    await suggestMemeCaptions({ ...request, aiConfig: config, cancelRequest }, done.signal, async () => response);
    done.abort();
  }
  assert.equal(new Set(invoked).size, 2);
  assert.deepEqual(cancelled, invoked);
});

test("only allowlisted CLI codes can be shown and malformed responses never get clipped", () => {
  for (const code of ["MISSING", "LOGIN", "IMAGE", "MODEL", "PERMISSION", "TIMEOUT", "CANCELLED"]) {
    assert.equal(memeCliIssue(new Error(`MEME_CLI_${code}`)), `MEME_CLI_${code}`);
  }
  assert.equal(memeCliIssue(new Error("private terminal output")), "MEME_CLI_REPLY");
  const limit = Array.from({ length: 6 }, (_, i) => String(i).repeat(MEME_CAPTION_LIMIT)).join("\n");
  assert.equal(parseMemeSuggestions({ ...response, text: limit }).length, 3);
  for (const text of [limit + "x", limit + "\nextra", "a\nb\nc\nd\ne\n<tool>", "a\nb\nc\nd\ne\nhttps://example.com"]) {
    assert.throws(() => parseMemeSuggestions({ ...response, text }));
  }
});

test("the share preview is the exact opaque approved bitmap, reduced without enlarging or leaking unrelated data", async () => {
  const draws: unknown[][] = [];
  let pixels = new Uint8ClampedArray([1, 2, 3, 255]);
  const ctx = {
    fillStyle: "", fillRect: (...params: unknown[]) => draws.push(["fill", ...params]),
    drawImage: (...params: unknown[]) => draws.push(["image", ...params]),
    getImageData: () => ({ data: pixels }),
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
  const photo = { width: 2048, height: 1024 } as ImageBitmap;
  paintMemePreview(canvas, photo);
  assert.equal(ctx.fillStyle, "#ffffff");
  assert.deepEqual(draws, [["fill", 0, 0, 512, 256], ["image", photo, 0, 0, 512, 256]]);
  paintMemePreview(canvas, { width: 1, height: 1 } as ImageBitmap);
  const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const approved = approveMemePhoto(canvas, encode);
  assert.deepEqual(approved, { width: 1, height: 1, consent: true, rgbaBase64: "AQID/w==" });
  pixels = new Uint8ClampedArray([1, 2, 3, 253]);
  assert.throws(() => approveMemePhoto(canvas, encode));
  canvas.width = 513;
  assert.throws(() => approveMemePhoto(canvas, encode));
  const calls: unknown[] = [];
  const invoke = async ({ memeRequestId, ...input }: { memeRequestId: string }) => {
    assert.match(memeRequestId, uuid);
    calls.push(input);
    return response;
  };
  const signal = new AbortController().signal;
  const withExtras = { ...approved, url: "https://example.com/original", exif: "private" };
  await suggestMemeCaptions({ ...request, instruction: "", tone: "office" }, signal, invoke, withExtras);
  assert.deepEqual(calls[0], {
    instruction: "", tone: "office", lang: "vi", preset: "meme", expectedBackend: "cloud_api",
    expectedApiBaseUrl: aiConfig.api_base_url, expectedModel: aiConfig.model, memePhoto: approved,
  });
  await suggestMemeCaptions(request, signal, invoke);
  assert.equal("memePhoto" in (calls[1] as object), false);
  for (const access of [{ ...request, relayEnabled: true }, { ...request, demo: true }, { ...request, aiConfig: null }]) {
    await assert.rejects(suggestMemeCaptions(access, signal, invoke, approved));
  }
  await assert.rejects(suggestMemeCaptions({ ...request, instruction: "" }, signal, invoke));
  assert.equal(calls.length, 2);
});

test("mixed invisible tags cannot ride along with reviewed text or enter returned captions", async () => {
  for (const control of ["\u00ad", "\u061c", "\u{e0000}", "\u{e0020}", "\u{e007f}"]) {
    const instruction = "Visible" + control;
    assert.ok(!visibleMemeText(instruction));
    await assert.rejects(suggestMemeCaptions({ ...request, instruction }, new AbortController().signal,
      async () => response), /meme-unavailable/);
    assert.throws(() => parseMemeSuggestions({ ...response, text: response.text + control }));
  }
  assert.ok(visibleMemeText("❤️‍🔥"));
  assert.ok(!visibleMemeText("\u2800\u3164"));
});

test("late, malformed and failed AI replies never cause an automatic retry or caption replacement", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(suggestMemeCaptions(request, controller.signal, async () => {
    calls++;
    controller.abort();
    return response;
  }), { name: "AbortError" });
  await assert.rejects(suggestMemeCaptions(request, new AbortController().signal, async () => {
    calls++;
    throw new Error("unavailable");
  }));
  assert.equal(calls, 2);
  for (const text of ["a\nb\nc", "a\nb\nc\nd\n\ne", "a\nb\nA\nB\nc\nd", "a\nb\nc\nd\ne\nf\ng", "a\nb\nc\nd\ne\n\u200b",
    `${"😂".repeat(MEME_CAPTION_LIMIT / 2 + 1)}\nb\nc\nd\ne\nf`]) {
    assert.throws(() => parseMemeSuggestions({ ...response, text }));
  }
  assert.throws(() => parseMemeSuggestions({ ...response, text_styles: [{ start: 0, len: 1, st: "b" }] }));
});

function pngHeader(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Blob([bytes], { type: "application/octet-stream" });
}

test("image header validation rejects SVG, large dimensions, bytes and malformed input before decoding", async () => {
  let calls = 0;
  const decode = async () => { calls++; throw new Error("unexpected"); };
  const signal = new AbortController().signal;
  for (const blob of [new Blob(), new Blob(["<svg/>"], { type: "image/png" }), pngHeader(1, MEME_PHOTO_MAX_SIDE + 1),
    pngHeader(6000, 5000), { size: MEME_PHOTO_MAX_BYTES + 1 } as Blob]) {
    await assert.rejects(decodeMemePhoto(blob, signal, decode));
  }
  assert.equal(calls, 0);
});

test("GIF, BMP and WebP source headers are bounded before bitmap decoding", async () => {
  const signal = new AbortController().signal;
  const makeHeader = (tag: string, side: number) => {
    const bytes = new Uint8Array(32);
    const view = new DataView(bytes.buffer);
    const encoder = new TextEncoder();
    if (tag === "GIF89a") {
      bytes.set(encoder.encode(tag));
      view.setUint16(6, side, true);
      view.setUint16(8, 50, true);
    } else if (tag === "BM") {
      bytes.set(encoder.encode(tag));
      view.setUint32(14, 40, true);
      view.setInt32(18, side, true);
      view.setInt32(22, -50, true);
    } else {
      bytes.set(encoder.encode("RIFF"));
      bytes.set(encoder.encode("WEBP" + tag), 8);
      if (tag === "VP8X") view.setUint16(24, side - 1, true);
      if (tag === "VP8L") {
        bytes[20] = 0x2f;
        view.setUint16(21, side - 1, true);
      }
      if (tag === "VP8 ") {
        view.setUint16(26, side, true);
        view.setUint16(28, 50, true);
      }
    }
    return new Blob([bytes]);
  };
  for (const tag of ["GIF89a", "BM", "VP8X", "VP8L", "VP8 "]) {
    let calls = 0;
    const decode = async () => { calls++; return { width: 80, height: 50 } as ImageBitmap; };
    await decodeMemePhoto(makeHeader(tag, 80), signal, decode);
    await assert.rejects(decodeMemePhoto(makeHeader(tag, MEME_PHOTO_MAX_SIDE + 1), signal, decode), /meme-photo-size/);
    assert.equal(calls, 1);
  }
});

test("bitmap size is rechecked, and resources produced after cancellation are closed", async () => {
  const controller = new AbortController();
  const header = pngHeader(640, 480);
  let closed = 0;
  const bitmap = { width: 640, height: 480, close: () => { closed++; } } as ImageBitmap;
  const valid = await decodeMemePhoto(header, controller.signal, async source => {
    assert.equal((source as Blob).type, "image/png");
    return bitmap;
  });
  assert.equal(valid, bitmap);
  assert.equal(closed, 0);
  await assert.rejects(decodeMemePhoto(header, controller.signal, async () => ({ ...bitmap, width: MEME_PHOTO_MAX_SIDE + 1 })));
  await assert.rejects(decodeMemePhoto(header, controller.signal, async () => {
    controller.abort();
    return bitmap;
  }), { name: "AbortError" });
  assert.equal(closed, 2);
});
