import assert from "node:assert/strict";
import test from "node:test";
import { checkMemeImage, readMemeImage } from "../src/utils/memeImage.ts";
import { generateMemeImage, memeImageIssue, type MemeImageCommand } from "../src/utils/memeStudio.ts";

const config = { enabled: true, backend: "antigravity", model: "", has_api_key: false, api_base_url: "https://unused.example" } as const;
const request = {
  aiConfig: config, demo: false, relayEnabled: false, cancelRequest: async (_id: string) => {},
  mode: "create", instruction: "  Mèo ngủ gục  ", history: ["private"], tone: "funny", lang: "vi", photo: "not-approved",
} as const;
const photo = { width: 1, height: 1, consent: true, rgbaBase64: "AQID/w==" } as const;
const output = new ArrayBuffer(10);

function png(width = 320, height = 180, chunk = "IDAT") {
  const bytes = new Uint8Array(58);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  view.setUint32(8, 13);
  tag(12, "IHDR");
  view.setUint32(16, width);
  view.setUint32(20, height);
  view.setUint32(33, 1);
  tag(37, chunk);
  tag(50, "IEND");
  return bytes;
}

function jpeg(width = 320, height = 180) {
  return new Uint8Array([255,216,255,192,0,11,8,height >> 8,height,width >> 8,width,1,1,17,0,255,217]);
}

test("create and edit send only the entered brief and explicit single preview, not captions, history, source name or provider secrets", async () => {
  const ids = new Set<string>();
  const calls: unknown[] = [];
  const generate = async ({ memeRequestId, ...input }: MemeImageCommand) => {
    assert.match(memeRequestId, /^[\da-f-]{36}$/);
    ids.add(memeRequestId);
    calls.push(input);
    return output;
  };
  const signal = new AbortController().signal;
  assert.equal(await generateMemeImage(request, signal, generate), output);
  const edit = { ...request, mode: "edit" as const, aiConfig: { ...config, model: "selected" } };
  const approved = { ...photo, url: "private", path: "private", exif: "private" };
  await generateMemeImage(edit, signal, generate, approved);
  await generateMemeImage(request, signal, generate);
  const create = { instruction: "Mèo ngủ gục", mode: "create", expectedBackend: "antigravity", expectedModel: "" };
  assert.equal(ids.size, 3);
  assert.deepEqual(calls, [create, { ...create, mode: "edit", memePhoto: photo, expectedModel: "selected" }, create]);
});

test("images fail closed on wrong provider, profile, missing consent, wrong mode, hidden or oversized brief", async () => {
  let calls = 0;
  const generate = async () => { calls++; return output; };
  const signal = new AbortController().signal;
  for (const patch of [{ relayEnabled: true }, { demo: true }, { aiConfig: null }, { aiConfig: { ...config, enabled: false } },
    { aiConfig: { ...config, backend: "cloud_api" as const, has_api_key: true, model: "test" } },
    { instruction: "office\u202ehidden" }, { instruction: "x".repeat(601) }, { instruction: " " }, { mode: "edit" as const }]) {
    await assert.rejects(generateMemeImage({ ...request, ...patch }, signal, generate));
  }
  await assert.rejects(generateMemeImage(request, signal, generate, photo));
  for (const patch of [{ width: 0 }, { height: 513 }, { width: 1.5 }, { rgbaBase64: "" }, { consent: false }]) {
    await assert.rejects(generateMemeImage({ ...request, mode: "edit" }, signal, generate, { ...photo, ...patch } as typeof photo));
  }
  assert.equal(calls, 0);
});

test("image-only preflight accepts natural VI/EN/KO labels, prose slashes and prices while refusing paths, shell markers and URLs", async () => {
  let calls = 0;
  for (const instruction of [
    "Nền: bãi biển hoàng hôn",
    "Nhân vật: chú mèo ngủ gật 24/7",
    "Màu: xanh, phong cách ngày/đêm, giá $100",
    "A: cat, B: dog",
    "타입A: 고양이",
  ]) {
    await generateMemeImage({ ...request, instruction }, new AbortController().signal,
      async () => { calls++; return output; });
  }
  assert.equal(calls, 5);
  calls = 0;
  for (const instruction of ["@img", "C:users", "C:\\image", "FILE:test", "data:text", "https:example", "www.example",
    "/etc/passwd", "../a", "./a", "~/a", "a/b/c", "`echo`", "$HOME", "$(cmd)", "${VAR}",
    "abc.JPEG", "test.JPG", "local.png", "photo.WEBP"]) {
    await assert.rejects(generateMemeImage({ ...request, instruction }, new AbortController().signal,
      async () => { calls++; return output; }), /MEME_IMAGE_INPUT/, instruction);
  }
  assert.equal(calls, 0);
});

test("only explicit picker status is recognized; no retries or stale result after abort", async () => {
  let calls = 0;
  const cancelled: string[] = [];
  const controller = new AbortController();
  let active = "";
  await assert.rejects(generateMemeImage({ ...request, cancelRequest: async id => { cancelled.push(id); } }, controller.signal,
    async ({ memeRequestId }) => {
      active = memeRequestId;
      calls++;
      controller.abort();
      controller.abort();
      return output;
    }), { name: "AbortError" });
  assert.deepEqual(cancelled, [active]);
  await assert.rejects(generateMemeImage(request, new AbortController().signal, async () => {
    calls++;
    throw "MEME_IMAGE_PICK_REQUIRED";
  }), error => memeImageIssue(error) === "MEME_IMAGE_PICK_REQUIRED");
  assert.equal(calls, 2);
  for (const e of ["MEME_IMAGE_PICK_REQUIRED extra", "file:///unsafe/filename.png", new Error("internal details"), {}]) {
    assert.equal(memeImageIssue(e), "MEME_IMAGE_OUTPUT");
  }
  assert.equal(memeImageIssue("MEME_CLI_PERMISSION"), "MEME_CLI_PERMISSION");
});

test("only bounded static PNG or JPEG headers pass to the decoder, never filenames, URLs or animated chunks", async () => {
  for (const bytes of [png(), jpeg()]) {
    const { width, height } = checkMemeImage(bytes);
    assert.equal(width, 320);
    assert.equal(height, 180);
  }
  assert.equal(checkMemeImage(png(), "my.PNG").format, "png");
  assert.equal(checkMemeImage(jpeg(), "test.JpG").format, "jpeg");
  for (const bytes of [png(0), png(4097), jpeg(0), jpeg(4000, 4097), png().slice(0, -1), jpeg().slice(0, -1),
    new Uint8Array([...png(), 0]), ...["acTL", "fcTL", "fdAT", "IHDR"].map(tag => png(20, 10, tag)),
    new TextEncoder().encode("<svg onload='x()'>"), new TextEncoder().encode("https://example.org/image.png"),
    new Uint8Array(8 * 1024 * 1024 + 1)]) assert.throws(() => checkMemeImage(bytes));
  assert.throws(() => checkMemeImage(png(), "picture.jpg"));
  assert.throws(() => checkMemeImage(jpeg(), "picture.jpg.zip"));
  for (const invalid of ["file:///image.png", new File([jpeg()], "img.png"), new File([png()], "img.svg")]) {
    await assert.rejects(readMemeImage(invalid as File, new AbortController().signal), /MEME_IMAGE_OUTPUT/);
  }
});

test("native and manually selected images are re-rasterized to clean bounded PNG before preview and export", async () => {
  for (const input of [jpeg(4096, 2048).buffer, new File([png(4096, 2048)], "private-name.png")]) {
    let closed = 0;
    const source = { width: 4096, height: 2048, close: () => { closed++; } } as ImageBitmap;
    const clean = { width: 2048, height: 1024 } as ImageBitmap;
    const encoded = new Blob([png(2048, 1024)], { type: "image/png" });
    const draws: unknown[][] = [];
    const canvas = {
      width: 0, height: 0, getContext: () => ({ drawImage: (...args: unknown[]) => draws.push(args) }),
      toBlob: (resolve: BlobCallback) => resolve(encoded),
    } as unknown as HTMLCanvasElement;
    const result = await readMemeImage(input, new AbortController().signal, async blob => blob === encoded ? clean : source, () => canvas);
    assert.deepEqual(draws, [[source, 0, 0, 2048, 1024]]);
    assert.equal(result.png, encoded);
    assert.equal(result.bitmap, clean);
    assert.equal(closed, 1);
    assert.equal(canvas.width, 0);
  }
});

test("manual portrait JPEG with EXIF-swapped bitmap dimensions is accepted and re-rasterized", async () => {
  const source = { width: 180, height: 320, close: () => {} } as ImageBitmap;
  const clean = { width: 180, height: 320 } as ImageBitmap;
  const encoded = new Blob([png(180, 320)], { type: "image/png" });
  const canvas = {
    width: 0, height: 0, getContext: () => ({ drawImage: () => {} }),
    toBlob: (resolve: BlobCallback) => resolve(encoded),
  } as unknown as HTMLCanvasElement;
  const result = await readMemeImage(new File([jpeg(320, 180)], "portrait.jpg"), new AbortController().signal,
    async blob => blob === encoded ? clean : source, () => canvas);
  assert.equal(result.bitmap, clean);
  assert.equal(result.png, encoded);
});

test("image decode failures and aborts close local bitmaps before they can become candidates", async () => {
  let closed = 0;
  const source = { width: 320, height: 180, close: () => { closed++; } } as ImageBitmap;
  const controller = new AbortController();
  await assert.rejects(readMemeImage(png(1, 1).buffer, controller.signal, async () => source), /MEME_IMAGE_OUTPUT/);
  await assert.rejects(readMemeImage(png().buffer, controller.signal, async () => {
    controller.abort();
    return source;
  }), { name: "AbortError" });
  assert.equal(closed, 2);
});
