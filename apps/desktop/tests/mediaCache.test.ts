import test from "node:test";
import assert from "node:assert/strict";
import { bridge } from "../src/bridge.ts";
import {
  buildMediaAttemptKey,
  buildTezaMediaUrl,
  classifyDrawerFileAction,
  classifyNonMediaAttachment,
  extractLinkHost,
  getMediaProtocolToken,
  isBlobUrl,
  isDataImageUrl,
  isDataMediaUrl,
  isDataUrl,
  isExplicitFileMessageType,
  isExternalLinkMessage,
  isExternalLinkMessageType,
  isExternalWebPageUrl,
  isRemoteMediaUrl,
  isTezaMediaUrl,
  normalizeMediaRequestUrl,
  parseFolderTooLargeError,
  resolveMediaAttemptState,
  sanitizeUrlForLog,
} from "../src/utils/mediaCache.ts";

test("normalizeMediaRequestUrl trims, unescapes slashes, expands //, and preserves data/blob", () => {
  assert.equal(normalizeMediaRequestUrl(null), "");
  assert.equal(normalizeMediaRequestUrl("   "), "");
  assert.equal(
    normalizeMediaRequestUrl("  https:\\/\\/f10-zpc.zdn.vn\\/a\\/b.jpg?k=1  "),
    "https://f10-zpc.zdn.vn/a/b.jpg?k=1",
  );
  assert.equal(
    normalizeMediaRequestUrl("\\/\\/s120-ava-talk.zadn.vn\\/avatar.png"),
    "https://s120-ava-talk.zadn.vn/avatar.png",
  );
  assert.equal(
    normalizeMediaRequestUrl("//f10-zpc.zdn.vn/photo.jpg"),
    "https://f10-zpc.zdn.vn/photo.jpg",
  );
  assert.equal(
    normalizeMediaRequestUrl("HTTP://f10-zpc.zdn.vn/legacy.jpg"),
    "http://f10-zpc.zdn.vn/legacy.jpg",
  );
  assert.equal(
    normalizeMediaRequestUrl("HTTPS://f10-zpc.zdn.vn/photo.jpg"),
    "https://f10-zpc.zdn.vn/photo.jpg",
  );

  const dataUrl = "DATA:IMAGE/PNG;base64,a\\/b+c==";
  assert.equal(normalizeMediaRequestUrl(` ${dataUrl} `), dataUrl);

  const blobUrl = "BLOB:http://localhost:1420/550e8400-e29b-41d4-a716-446655440000";
  assert.equal(normalizeMediaRequestUrl(blobUrl), blobUrl);
});

test("URL scheme predicates handle case-insensitive data/blob/http/https/protocol-relative safely", () => {
  assert.equal(isRemoteMediaUrl("https://f10-zpc.zdn.vn/a.jpg"), true);
  assert.equal(isRemoteMediaUrl("http://f10-zpc.zdn.vn/a.jpg"), true);
  assert.equal(isRemoteMediaUrl("//f10-zpc.zdn.vn/a.jpg"), true);
  assert.equal(isRemoteMediaUrl("https:\\/\\/f10-zpc.zdn.vn\\/a.jpg"), true);
  assert.equal(isRemoteMediaUrl("data:image/png;base64,AA=="), false);
  assert.equal(isRemoteMediaUrl("blob:https://app.local/123"), false);
  assert.equal(isRemoteMediaUrl("javascript:alert(1)"), false);
  assert.equal(isRemoteMediaUrl("file:///C:/secret.txt"), false);

  assert.equal(isDataUrl("DATA:application/pdf;base64,AA=="), true);
  assert.equal(isDataMediaUrl("DATA:IMAGE/WEBP;base64,AA=="), true);
  assert.equal(isDataMediaUrl("Data:Audio/aac;base64,AA=="), true);
  assert.equal(isDataMediaUrl("data:video/mp4;base64,AA=="), true);
  assert.equal(isDataMediaUrl("data:text/plain;base64,AA=="), false);
  assert.equal(isDataImageUrl("DATA:image/jpeg;base64,AA=="), true);
  assert.equal(isDataImageUrl("data:audio/mpeg;base64,AA=="), false);
  assert.equal(isBlobUrl("BLOB:tauri://localhost/abc"), true);
  assert.equal(isBlobUrl("https://example.com/blob"), false);
});

test("sanitizeUrlForLog strips paths, queries, fragments, and credentials", () => {
  assert.equal(
    sanitizeUrlForLog("https://user:secret@f10-zpc.zdn.vn/private/doc.pdf?sig=abc123#page=2"),
    "https://f10-zpc.zdn.vn",
  );
  assert.equal(
    sanitizeUrlForLog("http://cdn.example.org:8080/x?token=topsecret"),
    "http://cdn.example.org:8080",
  );
  assert.equal(sanitizeUrlForLog("DATA:image/png;base64,secretpayload"), "data:...");
  assert.equal(sanitizeUrlForLog("blob:http://localhost/uuid-123"), "blob:...");
  assert.equal(sanitizeUrlForLog(""), "(empty)");
  assert.equal(sanitizeUrlForLog("not a url"), "(invalid-url)");

  assert.equal(extractLinkHost("https://docs.example.com/a/b?x=1"), "docs.example.com");
  assert.equal(extractLinkHost("//news.example.vn/post"), "news.example.vn");
  assert.equal(extractLinkHost("data:image/png;base64,AA=="), "");
});

test("classifyNonMediaAttachment routes links/ecards/non-file URLs to open_external and keeps explicit files downloadable", () => {
  assert.equal(isExplicitFileMessageType("chat.file"), true);
  assert.equal(isExplicitFileMessageType("share.file"), true);
  assert.equal(isExplicitFileMessageType("19"), true);
  assert.equal(isExplicitFileMessageType("chat.link"), false);

  assert.equal(isExternalLinkMessageType("chat.link"), true);
  assert.equal(isExternalLinkMessageType("link"), true);
  assert.equal(isExternalLinkMessageType("38"), true);
  assert.equal(isExternalLinkMessageType("share.link"), true);
  assert.equal(isExternalLinkMessageType("chat.location"), true);
  assert.equal(isExternalLinkMessageType("chat.location.new"), true);
  assert.equal(isExternalLinkMessageType("43"), true);
  assert.equal(isExternalLinkMessageType("chat.recommended"), true);
  assert.equal(isExternalLinkMessageType("chat.ecard"), true);
  assert.equal(isExternalLinkMessageType("chat.file"), false);

  for (const msg_type of [
    "chat.link",
    "link",
    "chat.location",
    "chat.location.new",
    "chat.recommended",
    "chat.ecard",
  ]) {
    assert.equal(
      classifyNonMediaAttachment({ msg_type, attachment_url: "https://example.com/article" }),
      "open_external",
      `${msg_type} should open externally`,
    );
    assert.equal(
      classifyNonMediaAttachment({ msg_type, attachment_url: null }),
      "none",
      `${msg_type} without URL should render nothing`,
    );
  }

  assert.equal(
    classifyNonMediaAttachment({
      msg_type: "chat.text",
      attachment_url: "https://news.example.org/story",
    }),
    "open_external",
  );

  assert.equal(
    classifyNonMediaAttachment({
      msg_type: "chat.file",
      attachment_url: "https://f10-zpc.zdn.vn/spec.pdf",
    }),
    "save_file",
  );
  assert.equal(
    classifyNonMediaAttachment({
      msg_type: "share.file",
      attachment_url: "http://f10-zpc.zdn.vn/legacy.zip",
    }),
    "save_file",
  );
  assert.equal(
    classifyNonMediaAttachment({
      msg_type: "19",
      attachment_url: "//f10-zpc.zdn.vn/archive.7z",
    }),
    "save_file",
  );
  assert.equal(
    classifyNonMediaAttachment({
      msg_type: "chat.file",
      attachment_url: null,
    }),
    "file_no_url",
  );
});

test("classifyDrawerFileAction separates external links from downloadable files and voices", () => {
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.link",
      attachment_url: "https://example.com/page",
    }),
    "open_external",
  );
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.location",
      attachment_url: "https://maps.example.com/?q=1,2",
    }),
    "open_external",
  );
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.location.new",
      attachment_url: "https://maps.example.com/?q=3,4",
    }),
    "open_external",
  );
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.text",
      attachment_url: "http://example.com/legacy-link",
    }),
    "open_external",
  );
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.file",
      attachment_url: "https://f10-zpc.zdn.vn/report.docx",
    }),
    "save_file",
  );
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.voice",
      attachment_url: "https://f10-zpc.zdn.vn/voice.aac",
    }),
    "save_file",
  );
  assert.equal(
    classifyDrawerFileAction({
      msg_type: "chat.file",
      attachment_url: "",
    }),
    "jump",
  );
});

test("buildTezaMediaUrl formats Windows vs macOS/Linux hosts and encodes url/kind/t/tid/mid", () => {
  const raw = "https://cdn.example.com/path/video.mp4?sig=a+b&exp=123#t=5";

  for (const winPlatform of ["win32", "Win32", "windows", "Windows"]) {
    const built = buildTezaMediaUrl(raw, "video", "tok-abc-123", {
      threadId: "grp/100 200+x",
      msgId: "msg:42&v=1",
      platform: winPlatform,
    });
    assert.ok(
      built.startsWith("http://teza-media.localhost/resolve?"),
      `expected Windows host for platform=${winPlatform}, got ${built}`,
    );
    assert.equal(isTezaMediaUrl(built), true);
    const parsed = new URL(built);
    assert.equal(parsed.pathname, "/resolve");
    assert.equal(parsed.searchParams.get("url"), raw);
    assert.equal(parsed.searchParams.get("kind"), "video");
    assert.equal(parsed.searchParams.get("t"), "tok-abc-123");
    assert.equal(parsed.searchParams.get("tid"), "grp/100 200+x");
    assert.equal(parsed.searchParams.get("mid"), "msg:42&v=1");
  }

  for (const unixPlatform of ["darwin", "macos", "MacIntel", "linux", "Linux x86_64"]) {
    const built = buildTezaMediaUrl(raw, "audio", "tok-unix", {
      threadId: "dm-7",
      msgId: "m-9",
      platform: unixPlatform,
    });
    assert.ok(
      built.startsWith("teza-media://localhost/resolve?"),
      `expected custom scheme host for platform=${unixPlatform}, got ${built}`,
    );
    assert.equal(isTezaMediaUrl(built), true);
    const parsed = new URL(built);
    assert.equal(parsed.searchParams.get("url"), raw);
    assert.equal(parsed.searchParams.get("kind"), "audio");
    assert.equal(parsed.searchParams.get("t"), "tok-unix");
    assert.equal(parsed.searchParams.get("tid"), "dm-7");
    assert.equal(parsed.searchParams.get("mid"), "m-9");
  }

  const fromRelative = buildTezaMediaUrl("//f10-zpc.zdn.vn/photo.jpg", "image", "t1", {
    platform: "win32",
  });
  assert.equal(
    new URL(fromRelative).searchParams.get("url"),
    "https://f10-zpc.zdn.vn/photo.jpg",
  );
  assert.equal(new URL(fromRelative).searchParams.has("tid"), false);
  assert.equal(new URL(fromRelative).searchParams.has("mid"), false);

  const fromEscapedHttp = buildTezaMediaUrl("HTTP:\\/\\/media.example.org\\/doc.pdf", "file", "t2", {
    threadId: "   ",
    msgId: "",
    platform: "linux",
  });
  assert.equal(
    new URL(fromEscapedHttp).searchParams.get("url"),
    "http://media.example.org/doc.pdf",
  );
  assert.equal(new URL(fromEscapedHttp).searchParams.get("kind"), "file");
  assert.equal(new URL(fromEscapedHttp).searchParams.has("tid"), false);
  assert.equal(new URL(fromEscapedHttp).searchParams.has("mid"), false);
});

test("buildTezaMediaUrl passes data:/blob:/existing teza-media unchanged and blocks non-http schemes", () => {
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(buildTezaMediaUrl(dataUrl, "image", "tok", { platform: "win32" }), dataUrl);

  const blobUrl = "blob:http://localhost:1420/550e8400-e29b-41d4-a716-446655440000";
  assert.equal(buildTezaMediaUrl(blobUrl, "video", "tok", { platform: "darwin" }), blobUrl);

  const existingWin = "http://teza-media.localhost/resolve?url=https%3A%2F%2Fcdn.example.com%2Fa.jpg&kind=image&t=tok";
  assert.equal(buildTezaMediaUrl(existingWin, "image", "tok", { platform: "win32" }), existingWin);

  const existingUnix = "teza-media://localhost/resolve?url=https%3A%2F%2Fcdn.example.com%2Fa.jpg&kind=image&t=tok";
  assert.equal(buildTezaMediaUrl(existingUnix, "image", "tok", { platform: "linux" }), existingUnix);

  for (const unsafe of [
    "",
    "   ",
    "file:///C:/Users/secret.txt",
    "C:\\Windows\\win.ini",
    "\\\\server\\share\\secret.docx",
    "javascript:alert(1)",
    "ftp://files.example.com/archive.zip",
    "http://",
    "https://",
    "/etc/passwd",
  ]) {
    const out = buildTezaMediaUrl(unsafe, "file", "tok", { platform: "win32" });
    assert.equal(out, "", `expected unsafe non-http input ${JSON.stringify(unsafe)} to be rejected`);
    assert.equal(out.includes("teza-media"), false);
  }

  assert.equal(
    buildTezaMediaUrl("https://cdn.example.com/a.jpg", "image", "  ", { platform: "win32" }),
    "https://cdn.example.com/a.jpg",
  );
});

test("getMediaProtocolToken returns null outside Tauri runtime", async () => {
  const token = await getMediaProtocolToken();
  assert.equal(token, null);
});

test("isExternalWebPageUrl and isExternalLinkMessage prevent Zalo links from rendering as images", () => {
  assert.equal(isExternalWebPageUrl("https://openrouter.ai/workspaces/default/activity"), true);
  assert.equal(isExternalWebPageUrl("https://caffeine.ai/"), true);
  assert.equal(
    isExternalWebPageUrl("https://photo-stal-19.zdn.vn/no/abc/2HGb6FObx.jpg"),
    false,
  );
  assert.equal(isExternalWebPageUrl("https://example.com/photo.jpg"), false);
  assert.equal(isExternalWebPageUrl("image.jpg"), false);

  assert.equal(
    isExternalLinkMessage({
      msg_type: "webchat",
      attachment_url: "https://photo-stal-19.zdn.vn/no/abc/2HGb6FOpenRouter.jpg",
      attachment_name: "https://openrouter.ai/workspaces/default/activity",
    }),
    true,
  );
  assert.equal(
    isExternalLinkMessage({
      msg_type: "chat.photo",
      attachment_url: "https://openrouter.ai/workspaces/default/activity",
      attachment_name: "image.jpg",
    }),
    true,
  );
  assert.equal(
    isExternalLinkMessage({
      msg_type: "chat.url",
      attachment_url: "https://photo-stal-19.zdn.vn/no/abc/thumb.jpg",
      attachment_name: "OpenRouter",
    }),
    true,
  );
  assert.equal(
    isExternalLinkMessage({
      msg_type: "chat.photo",
      attachment_url: "https://photo-stal-17.zdn.vn/no/jpg/5c88eb5a/2aOboREX.jpg",
      attachment_name: "image.jpg",
    }),
    false,
  );
  assert.equal(
    classifyNonMediaAttachment({
      msg_type: "chat.recommended",
      attachment_url: null,
      attachment_name: "https://caffeine.ai/",
    }),
    "open_external",
  );
  assert.equal(
    isExternalWebPageUrl(
      "https://res-zalo.zadn.vn/upload/media/2020/2/7/2x_ecardsn_1581058405234_716426.png",
    ),
    false,
  );
  // Trusted GIF CDNs (Tenor / GIPHY / Guggy / KLIPY) must never be misclassified as web links,
  // even when the asset URL has no `.gif` suffix in its pathname.
  for (const gifUrl of [
    "https://media.tenor.com/images/abc123/tenor",
    "https://media0.giphy.com/media/xyz/200w",
    "https://media.giphyusercontent.com/media/xyz/giphy",
    "https://cdn.guggy.com/media/abc/animated",
    "https://static.klipy.com/gifs/abc123",
  ]) {
    assert.equal(isExternalWebPageUrl(gifUrl), false, `expected GIF CDN allowed: ${gifUrl}`);
    assert.equal(
      isExternalLinkMessage({
        msg_type: "chat.gif",
        attachment_url: gifUrl,
        attachment_name: "teza-gif.gif",
      }),
      false,
    );
  }
});

test("buildTezaMediaUrl supports thumb kind and retryKey cache-buster without clobbering primary video", () => {
  const thumbUrl = "https://f61-zpg-r.zdn.vn/thumb/video_poster.jpg";
  const builtWin = buildTezaMediaUrl(thumbUrl, "thumb", "tok-thumb", {
    threadId: "t-123",
    msgId: "m-456",
    retryKey: 1,
    platform: "win32",
  });
  const parsedWin = new URL(builtWin);
  assert.equal(parsedWin.origin, "http://teza-media.localhost");
  assert.equal(parsedWin.searchParams.get("url"), thumbUrl);
  assert.equal(parsedWin.searchParams.get("kind"), "thumb");
  assert.equal(parsedWin.searchParams.get("tid"), "t-123");
  assert.equal(parsedWin.searchParams.get("mid"), "m-456");
  assert.equal(parsedWin.searchParams.get("r"), "1");

  const builtMac = buildTezaMediaUrl(thumbUrl, "thumb", "tok-thumb", {
    threadId: "t-123",
    msgId: "m-456",
    retryKey: 0,
    platform: "darwin",
  });
  const parsedMac = new URL(builtMac);
  assert.equal(parsedMac.protocol, "teza-media:");
  assert.equal(parsedMac.searchParams.get("kind"), "thumb");
  assert.equal(parsedMac.searchParams.has("r"), false);
});

test("resolveMediaAttemptState clears failed and fallbackTried synchronously when retryKey increments", () => {
  const cleanUrl = "https://f10-zpc.zdn.vn/photo.jpg";
  const attempt0 = buildMediaAttemptKey(cleanUrl, 0);
  assert.equal(attempt0, `${cleanUrl}|0`);

  const failedAttempt0 = resolveMediaAttemptState({
    cleanUrl,
    kind: "image",
    retryKey: 0,
    isRemoteHttp: true,
    isPlainHttp: false,
    relayActive: false,
    forceFetch: false,
    protocolToken: "tok-1",
    protocolTokenReady: true,
    fallbackKey: attempt0,
    failedKey: attempt0,
    cachedDataUrl: "",
    platform: "win32",
  });
  assert.equal(failedAttempt0.fallbackTried, true);
  assert.equal(failedAttempt0.useProtocol, false);
  assert.equal(failedAttempt0.shouldFetchViaRust, true);
  assert.equal(failedAttempt0.failed, true);
  assert.equal(failedAttempt0.loading, false);
  assert.equal(failedAttempt0.canRequestFallback, false);

  const retryAttempt1 = resolveMediaAttemptState({
    cleanUrl,
    kind: "image",
    retryKey: 1,
    isRemoteHttp: true,
    isPlainHttp: false,
    relayActive: false,
    forceFetch: false,
    protocolToken: "tok-1",
    protocolTokenReady: true,
    fallbackKey: attempt0,
    failedKey: attempt0,
    cachedDataUrl: "",
    platform: "win32",
  });
  assert.equal(retryAttempt1.attemptKey, `${cleanUrl}|1`);
  assert.equal(retryAttempt1.fallbackTried, false);
  assert.equal(retryAttempt1.useProtocol, true);
  assert.equal(retryAttempt1.failed, false);
  assert.equal(retryAttempt1.loading, false);
  assert.equal(retryAttempt1.canRequestFallback, true);
  assert.equal(new URL(retryAttempt1.src).searchParams.get("r"), "1");

  const rustOnlyRetry1 = resolveMediaAttemptState({
    cleanUrl,
    kind: "image",
    retryKey: 1,
    isRemoteHttp: true,
    isPlainHttp: false,
    relayActive: true,
    forceFetch: true,
    protocolToken: null,
    protocolTokenReady: true,
    fallbackKey: attempt0,
    failedKey: attempt0,
    cachedDataUrl: "",
    platform: "win32",
  });
  assert.equal(rustOnlyRetry1.shouldFetchViaRust, true);
  assert.equal(rustOnlyRetry1.failed, false);
  assert.equal(rustOnlyRetry1.loading, true);
});

test("resolveMediaAttemptState allows protocol fallback for thumb and image, blocks it for video/audio/file", () => {
  const base = {
    cleanUrl: "https://cdn.example.com/media.bin",
    retryKey: 0,
    isRemoteHttp: true,
    isPlainHttp: false,
    relayActive: false,
    forceFetch: false,
    protocolToken: "tok-1",
    protocolTokenReady: true,
    fallbackKey: null,
    failedKey: null,
    cachedDataUrl: "",
    platform: "win32",
  };
  assert.equal(resolveMediaAttemptState({ ...base, kind: "image" }).canRequestFallback, true);
  assert.equal(resolveMediaAttemptState({ ...base, kind: "thumb" }).canRequestFallback, true);
  assert.equal(resolveMediaAttemptState({ ...base, kind: "video" }).canRequestFallback, false);
  assert.equal(resolveMediaAttemptState({ ...base, kind: "audio" }).canRequestFallback, false);
  assert.equal(resolveMediaAttemptState({ ...base, kind: "file" }).canRequestFallback, false);
});

test("bridge.buildMediaLibraryUrl omits broken URLs when token is missing and embeds tokenOverride", () => {
  const id = "a".repeat(64);
  assert.equal(bridge.buildMediaLibraryUrl(id), "");
  assert.equal(bridge.buildMediaLibraryUrl(id, "   "), "");
  const built = bridge.buildMediaLibraryUrl(id, "tok123");
  assert.match(built, /\/library\?id=[a]{64}&t=tok123$/);
  assert.equal(isTezaMediaUrl(built), true);
});

test("parseFolderTooLargeError extracts folder path, name, actual bytes, and limit bytes", () => {
  assert.equal(parseFolderTooLargeError(new Error("generic error")), null);
  assert.equal(parseFolderTooLargeError("FOLDER_TOO_LARGE|incomplete"), null);

  const parsed = parseFolderTooLargeError(
    "FOLDER_TOO_LARGE|D:\\Projects\\BaoCao|BaoCao|1500000000|1073741824",
  );
  assert.deepEqual(parsed, {
    folderPath: "D:\\Projects\\BaoCao",
    folderName: "BaoCao",
    actualBytes: 1500000000,
    limitBytes: 1073741824,
  });
});
