import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import {
  formatLocationCoords,
  isDoodleMessageType,
  isSpecialCardAttachmentName,
  parseLocationCardPayload,
  parseOaListActionPayload,
  parseZInstantPayload,
  sanitizeSafeExternalHttpUrl,
} from "../src/utils/specialCards.ts";
import {
  clampStickerKeyframe,
  computeSpriteFrameStyle,
  extractStickerIdsFromMessage,
  resolveStickerAnimMode,
} from "../src/utils/stickerAnim.ts";
import {
  createStickerDetailCache,
  hasStickerAnimMeta,
} from "../src/utils/stickerCacheCore.ts";
import {
  classifyNotifyPopupKey,
  isNotifyQuickReplyTarget,
  shouldBlurOnNotifyWindowFocus,
} from "../src/components/notifyPopupInteraction.ts";
import { collectDownloadableBatchItems } from "../src/utils/batchSelect.ts";
import { translateKey } from "../src/i18n/core.ts";

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    msg_id: "m-1",
    thread_id: "t-1",
    sender_id: "u-1",
    sender_name: "Alice",
    text: "",
    msg_type: "webchat",
    ts: 1_700_000_000_000,
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    ...overrides,
  };
}

// ==================== B8: Special Message Cards ====================

test("parseOaListActionPayload parses valid OA cards, strips unsafe hrefs, and rejects malformed inputs", () => {
  const validPayload = {
    items: [
      {
        item_type: "l.a.header.full",
        title: "Bản tin công nghệ",
        description: "Cập nhật hôm nay",
        thumb: "https://cdn.example.com/banner.jpg",
        href: "https://news.example.com/top",
        action: "oa.open.url",
      },
      {
        item_type: "l.a.item",
        title: "Bài viết nguy hiểm",
        description: "Link XSS phải bị loại bỏ",
        thumb: "javascript:alert(1)",
        href: "javascript:alert('xss')",
        action: "oa.open.url",
      },
      {
        item_type: "l.a.item",
        title: "Mục hợp lệ HTTP",
        description: "",
        thumb: "//cdn.example.com/thumb.png",
        href: "http://example.com/article?id=42",
        action: "",
      },
    ],
  };

  const parsed = parseOaListActionPayload(`teza-oa:${JSON.stringify(validPayload)}`);
  assert.ok(parsed);
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].item_type, "l.a.header.full");
  assert.equal(parsed.items[0].href, "https://news.example.com/top");
  assert.equal(parsed.items[0].thumb, "https://cdn.example.com/banner.jpg");
  // javascript: URLs MUST be stripped to empty string
  assert.equal(parsed.items[1].href, "");
  assert.equal(parsed.items[1].thumb, "");
  // protocol-relative thumb expands to https://
  assert.equal(parsed.items[2].thumb, "https://cdn.example.com/thumb.png");
  assert.equal(parsed.items[2].href, "http://example.com/article?id=42");

  // Malformed / wrong prefix / empty items
  assert.equal(parseOaListActionPayload(null), null);
  assert.equal(parseOaListActionPayload("not-teza-oa:{}"), null);
  assert.equal(parseOaListActionPayload("teza-oa:{broken json"), null);
  assert.equal(parseOaListActionPayload('teza-oa:{"items":[]}'), null);
  assert.equal(parseOaListActionPayload('teza-oa:{"items":"bad"}'), null);
});

test("parseZInstantPayload parses valid ZInstant cards, strips unsafe hrefs, and rejects malformed inputs", () => {
  const validPayload = {
    title: "Xác nhận đơn hàng #1234",
    message: "Đơn hàng của bạn đang được giao.",
    cta: "Theo dõi đơn",
    href: "https://shop.example.com/order/1234",
    icon: "https://shop.example.com/icon.png",
    thumb: "data:text/html,<script>alert(1)</script>",
    buttons: [
      { title: "Xem chi tiết", href: "https://shop.example.com/detail", action: "open" },
      { title: "Nút độc hại", href: "javascript:void(0)" },
      { title: "File cục bộ", href: "file:///C:/Windows/win.ini" },
      { title: "   ", href: "https://ignored.example.com" },
    ],
  };

  const parsed = parseZInstantPayload(`teza-zinstant:${JSON.stringify(validPayload)}`);
  assert.ok(parsed);
  assert.equal(parsed.title, "Xác nhận đơn hàng #1234");
  assert.equal(parsed.message, "Đơn hàng của bạn đang được giao.");
  assert.equal(parsed.cta, "Theo dõi đơn");
  assert.equal(parsed.href, "https://shop.example.com/order/1234");
  assert.equal(parsed.icon, "https://shop.example.com/icon.png");
  assert.equal(parsed.thumb, "");
  assert.equal(parsed.buttons.length, 3);
  assert.equal(parsed.buttons[0].href, "https://shop.example.com/detail");
  assert.equal(parsed.buttons[1].href, "");
  assert.equal(parsed.buttons[2].href, "");

  // Unsafe top-level href is also stripped
  const xssCard = parseZInstantPayload(
    `teza-zinstant:${JSON.stringify({
      title: "Alert",
      message: "Body",
      cta: "Click",
      href: "vbscript:msgbox(1)",
      icon: "",
      thumb: "",
      buttons: [],
    })}`,
  );
  assert.ok(xssCard);
  assert.equal(xssCard.href, "");

  // Malformed / empty
  assert.equal(parseZInstantPayload(null), null);
  assert.equal(parseZInstantPayload("teza-oa:{}"), null);
  assert.equal(parseZInstantPayload("teza-zinstant:not-json"), null);
  assert.equal(parseZInstantPayload("teza-zinstant:{}"), null);
  assert.equal(parseZInstantPayload("teza-zinstant:[]"), null);
});

test("parseLocationCardPayload validates coordinates, strips unsafe maps_url, and generates Google Maps fallback", () => {
  const valid = parseLocationCardPayload(
    `teza-location:${JSON.stringify({
      latitude: 10.776889,
      longitude: 106.700806,
      place_id: "ChIJ-test",
      title: "Nhà thờ Đức Bà",
      description: "01 Công xã Paris, Bến Nghé, Quận 1, TP.HCM",
      thumb: "https://maps.example.com/static.png",
      maps_url: "https://maps.google.com/?q=10.776889,106.700806",
    })}`,
  );
  assert.ok(valid);
  assert.equal(valid.latitude, 10.776889);
  assert.equal(valid.longitude, 106.700806);
  assert.equal(valid.title, "Nhà thờ Đức Bà");
  assert.equal(valid.maps_url, "https://maps.google.com/?q=10.776889,106.700806");
  assert.equal(formatLocationCoords(valid.latitude, valid.longitude), "10.776889, 106.700806");

  // Unsafe javascript: maps_url is stripped and replaced with safe Google Maps URL
  const unsafeUrlLoc = parseLocationCardPayload(
    `teza-location:${JSON.stringify({
      latitude: 21.028511,
      longitude: 105.804817,
      place_id: "",
      title: "Hà Nội",
      description: "",
      thumb: "javascript:alert(1)",
      maps_url: "javascript:alert(1)",
    })}`,
  );
  assert.ok(unsafeUrlLoc);
  assert.equal(unsafeUrlLoc.thumb, "");
  assert.ok(unsafeUrlLoc.maps_url.startsWith("https://www.google.com/maps/search/?api=1&query="));

  // Out-of-bounds / NaN / malformed
  assert.equal(
    parseLocationCardPayload(
      `teza-location:${JSON.stringify({ latitude: 95, longitude: 106 })}`,
    ),
    null,
  );
  assert.equal(
    parseLocationCardPayload(
      `teza-location:${JSON.stringify({ latitude: 10, longitude: -181 })}`,
    ),
    null,
  );
  assert.equal(
    parseLocationCardPayload(
      `teza-location:${JSON.stringify({ latitude: "abc", longitude: 106 })}`,
    ),
    null,
  );
  assert.equal(parseLocationCardPayload("teza-location:{bad"), null);
  assert.equal(parseLocationCardPayload(null), null);

  // Helper checks
  assert.equal(sanitizeSafeExternalHttpUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeSafeExternalHttpUrl("https://zalo.me"), "https://zalo.me/");
  assert.equal(isSpecialCardAttachmentName("teza-oa:{}"), true);
  assert.equal(isSpecialCardAttachmentName("teza-zinstant:{}"), true);
  assert.equal(isSpecialCardAttachmentName("teza-location:{}"), true);
  assert.equal(isSpecialCardAttachmentName("photo.png"), false);
  assert.equal(isDoodleMessageType("chat.doodle"), true);
  assert.equal(isDoodleMessageType("5"), true);
  assert.equal(isDoodleMessageType("37"), true);
  assert.equal(isDoodleMessageType("chat.photo"), false);
});

// ==================== B10: Animated Stickers ====================

test("computeSpriteFrameStyle and clampStickerKeyframe calculate exact horizontal strip offsets", () => {
  assert.deepEqual(computeSpriteFrameStyle(8, 0, 128), {
    backgroundSize: "1024px 128px",
    backgroundPosition: "0px 0px",
  });
  assert.deepEqual(computeSpriteFrameStyle(8, 3, 128), {
    backgroundSize: "1024px 128px",
    backgroundPosition: "-384px 0px",
  });
  // Clamps out-of-range frame indices safely
  assert.deepEqual(computeSpriteFrameStyle(4, -5, 64), {
    backgroundSize: "256px 64px",
    backgroundPosition: "0px 0px",
  });
  assert.deepEqual(computeSpriteFrameStyle(4, 99, 64), {
    backgroundSize: "256px 64px",
    backgroundPosition: "-192px 0px",
  });
  // Handles degenerate totalFrames <= 0
  assert.deepEqual(computeSpriteFrameStyle(0, 2, 100), {
    backgroundSize: "100px 100px",
    backgroundPosition: "0px 0px",
  });

  // Keyframe clamping
  assert.equal(clampStickerKeyframe(6, 0), 0);
  assert.equal(clampStickerKeyframe(6, 4), 4);
  assert.equal(clampStickerKeyframe(6, 20), 5);
  assert.equal(clampStickerKeyframe(6, -3), 0);
  assert.equal(clampStickerKeyframe(undefined, undefined), 0);
});

test("resolveStickerAnimMode distinguishes webp, sprite, and static stickers", () => {
  // Animated WebP (ext === 2 with sprite or webp URL)
  assert.equal(
    resolveStickerAnimMode({
      ext: 2,
      sticker_sprite_url: "https://cdn.zdn.vn/anim.webp",
      sticker_webp_url: "https://cdn.zdn.vn/static.webp",
      total_frames: 1,
    }),
    "webp",
  );
  assert.equal(
    resolveStickerAnimMode({
      ext: 2,
      sticker_webp_url: "https://cdn.zdn.vn/only-webp.webp",
    }),
    "webp",
  );

  // Horizontal sprite sheet (total_frames >= 2 + sticker_sprite_url)
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      sticker_sprite_url: "https://cdn.zdn.vn/sprite.png",
      total_frames: 12,
    }),
    "sprite",
  );

  // Static fallbacks
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      sticker_sprite_url: "https://cdn.zdn.vn/single.png",
      total_frames: 1,
    }),
    "static",
  );
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      sticker_sprite_url: "",
      total_frames: 8,
    }),
    "static",
  );
  assert.equal(
    resolveStickerAnimMode({
      ext: 2,
      sticker_sprite_url: "",
      sticker_webp_url: "",
    }),
    "static",
  );
  assert.equal(resolveStickerAnimMode(null), "static");
});

test("extractStickerIdsFromMessage resolves stickerId and cateId from filename and URL formats", () => {
  assert.deepEqual(
    extractStickerIdsFromMessage(
      makeMsg({
        msg_type: "chat.sticker",
        attachment_name: "sticker_10502_98765.png",
        attachment_url: "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=98765&size=130",
      }),
    ),
    { stickerId: 98765, cateId: 10502 },
  );

  assert.deepEqual(
    extractStickerIdsFromMessage(
      makeMsg({
        msg_type: "chat.sticker",
        attachment_name: "sticker_0_44321.webp",
        attachment_url: "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=44321&catId=2020",
      }),
    ),
    { stickerId: 44321, cateId: 2020 },
  );

  assert.deepEqual(
    extractStickerIdsFromMessage(
      makeMsg({
        msg_type: "chat.photo",
        attachment_name: "sticker_10502_98765.png",
        attachment_url: "https://cdn.example.com/photo.jpg",
      }),
    ),
    { stickerId: null, cateId: null },
  );
});

test("stickerCacheCore does not treat zeroed stubs as hydrated and avoids re-fetching explicitly hydrated static stickers", async () => {
  const zeroStub = {
    id: 5001,
    cate_id: 101,
    sticker_type: 1,
    url: "https://cdn.zdn.vn/5001.png",
    sticker_sprite_url: "",
    sticker_webp_url: "",
    total_frames: 0,
    duration: 0,
    fkey: 0,
    ext: 0,
  };
  const hydratedAnimated = {
    ...zeroStub,
    sticker_sprite_url: "https://cdn.zdn.vn/5001_sprite.png",
    total_frames: 8,
    duration: 240,
    fkey: 0,
    ext: 0,
  };
  const hydratedStatic = {
    id: 5002,
    cate_id: 101,
    sticker_type: 1,
    url: "https://cdn.zdn.vn/5002.png",
    sticker_sprite_url: "",
    sticker_webp_url: "",
    total_frames: 0,
    duration: 0,
    fkey: 0,
    ext: 0,
  };
  const enrichedFromList = {
    id: 5003,
    cate_id: 102,
    sticker_type: 7,
    url: "https://cdn.zdn.vn/5003.webp",
    sticker_sprite_url: "https://cdn.zdn.vn/5003_anim.webp",
    sticker_webp_url: "https://cdn.zdn.vn/5003.webp",
    total_frames: 1,
    duration: 200,
    fkey: 0,
    ext: 2,
  };

  assert.equal(hasStickerAnimMeta(zeroStub), false);
  assert.equal(hasStickerAnimMeta(hydratedAnimated), true);
  assert.equal(hasStickerAnimMeta(enrichedFromList), true);

  const fetchedIds: number[] = [];
  const cache = createStickerDetailCache(async (id) => {
    fetchedIds.push(id);
    if (id === 5001) return hydratedAnimated;
    return null;
  });

  // Seeding zeroed stubs from listStickers() (hydrated=false) must NOT mark hydrated or block fetch
  cache.seedStickerDetailCache([zeroStub, enrichedFromList]);
  assert.equal(cache.isStickerDetailHydrated(5001), false);
  assert.equal(cache.getCachedStickerDetail(5001), null);
  // Item from listStickers() WITH real anim metadata IS cached & marked hydrated
  assert.equal(cache.isStickerDetailHydrated(5003), true);
  assert.equal(cache.getCachedStickerDetail(5003)?.ext, 2);

  // fetchStickerDetailCached MUST hit fetcher for zeroed stub #5001
  const fetched5001 = await cache.fetchStickerDetailCached(5001);
  assert.equal(fetched5001?.total_frames, 8);
  assert.equal(fetched5001?.sticker_sprite_url, "https://cdn.zdn.vn/5001_sprite.png");
  assert.deepEqual(fetchedIds, [5001]);
  assert.equal(cache.isStickerDetailHydrated(5001), true);

  // Subsequent seed of zeroed stub MUST NOT overwrite already-hydrated animated entry
  cache.seedStickerDetailCache([zeroStub]);
  assert.equal(cache.getCachedStickerDetail(5001)?.total_frames, 8);
  assert.equal(cache.isStickerDetailHydrated(5001), true);

  // Second fetch of #5001 hits cache without IPC
  const cachedAgain = await cache.fetchStickerDetailCached(5001);
  assert.equal(cachedAgain?.total_frames, 8);
  assert.deepEqual(fetchedIds, [5001]);

  // Explicitly hydrated static sticker (e.g. from stickerCategoryDetail / stickerPersonalizedList)
  // IS cached and does NOT trigger extra IPC even though total_frames === 0 & ext === 0
  cache.seedStickerDetailCache([hydratedStatic], { hydrated: true });
  assert.equal(cache.isStickerDetailHydrated(5002), true);
  const fetched5002 = await cache.fetchStickerDetailCached(5002);
  assert.equal(fetched5002?.id, 5002);
  assert.deepEqual(fetchedIds, [5001]);
});

// ==================== B11: Notify Popup Quick Reply & Batch Select ====================

test("notifyPopupInteraction preserves non-focus-stealing defaults outside quick reply and allows typing inside [data-notify-reply]", () => {
  // Default toast mode (outside [data-notify-reply])
  assert.equal(shouldBlurOnNotifyWindowFocus(false), true);
  assert.equal(shouldBlurOnNotifyWindowFocus(), true);
  assert.equal(classifyNotifyPopupKey({ key: "Enter" }, false), "block");
  assert.equal(classifyNotifyPopupKey({ key: " " }, false), "block");
  assert.equal(classifyNotifyPopupKey({ key: "Spacebar" }, false), "block");
  assert.equal(classifyNotifyPopupKey({ key: "Escape" }, false), "dismiss");
  assert.equal(classifyNotifyPopupKey({ key: "a" }, false), "ignore");

  // Quick reply mode (inside [data-notify-reply])
  assert.equal(shouldBlurOnNotifyWindowFocus(true), false);
  assert.equal(classifyNotifyPopupKey({ key: "Enter" }, true), "ignore");
  assert.equal(classifyNotifyPopupKey({ key: " " }, true), "ignore");
  assert.equal(classifyNotifyPopupKey({ key: "Spacebar" }, true), "ignore");
  assert.equal(classifyNotifyPopupKey({ key: "a" }, true), "ignore");
  assert.equal(classifyNotifyPopupKey({ key: "Escape" }, true), "dismiss");
  // IME composition active on Escape inside quick reply should NOT close quick reply prematurely
  assert.equal(classifyNotifyPopupKey({ key: "Escape", isComposing: true }, true), "ignore");

  // DOM target detection helper
  const replyNode = {
    closest: (selector: string) => (selector === "[data-notify-reply]" ? {} : null),
  };
  const outsideNode = {
    closest: () => null,
  };
  assert.equal(isNotifyQuickReplyTarget(replyNode), true);
  assert.equal(isNotifyQuickReplyTarget(outsideNode), false);
  assert.equal(isNotifyQuickReplyTarget(null), false);
  assert.equal(isNotifyQuickReplyTarget(undefined), false);
});

test("collectDownloadableBatchItems selects photos, videos, files, voice, and doodles while skipping text/stickers/cards/recalled", () => {
  const selected: MessageDto[] = [
    makeMsg({
      msg_id: "m-photo",
      msg_type: "chat.photo",
      attachment_url: "https://cdn.zdn.vn/photo.jpg",
      attachment_name: "vacation.jpg",
    }),
    makeMsg({
      msg_id: "m-video",
      msg_type: "chat.video.msg",
      attachment_url: "https://cdn.zdn.vn/clip.mp4",
      attachment_name: "clip.mp4",
    }),
    makeMsg({
      msg_id: "m-file",
      msg_type: "share.file",
      attachment_url: "https://cdn.zdn.vn/report.pdf",
      attachment_name: "Q4 Report.pdf",
    }),
    makeMsg({
      msg_id: "m-voice",
      msg_type: "chat.voice",
      attachment_url: "https://cdn.zdn.vn/voice.aac",
      attachment_name: null,
    }),
    makeMsg({
      msg_id: "m-doodle",
      msg_type: "chat.doodle",
      attachment_url: "https://cdn.zdn.vn/sketch.png",
      attachment_name: null,
    }),
    // Excluded items:
    makeMsg({
      msg_id: "m-text",
      msg_type: "webchat",
      text: "Hello",
    }),
    makeMsg({
      msg_id: "m-sticker",
      msg_type: "chat.sticker",
      attachment_url: "https://zalo-api.zadn.vn/sticker.png",
      attachment_name: "sticker_10_20.png",
    }),
    makeMsg({
      msg_id: "m-recalled",
      msg_type: "chat.photo",
      is_recalled: true,
      attachment_url: "https://cdn.zdn.vn/recalled.jpg",
    }),
    makeMsg({
      msg_id: "m-oa",
      msg_type: "oa.list.action",
      attachment_url: "https://cdn.example.com/banner.jpg",
      attachment_name: 'teza-oa:{"items":[]}',
    }),
    makeMsg({
      msg_id: "m-link",
      msg_type: "chat.link",
      attachment_url: "https://example.com/news",
    }),
    makeMsg({
      msg_id: "m-blob-photo",
      msg_type: "chat.photo",
      attachment_url: "blob:http://localhost:1420/temp-upload-preview",
      attachment_name: "local.png",
    }),
  ];

  const items = collectDownloadableBatchItems(selected);
  assert.deepEqual(
    items.map((x) => x.msg_id),
    ["m-photo", "m-video", "m-file", "m-voice", "m-doodle"],
  );
  assert.equal(items[0].file_name, "vacation.jpg");
  assert.equal(items[2].file_name, "Q4 Report.pdf");
  assert.ok(items[3].file_name.endsWith(".aac"));
  assert.ok(items[4].file_name.endsWith(".png"));
});

test("Phase 4 i18n keys interpolate cleanly across vi, en, and ko", () => {
  for (const lang of ["vi", "en", "ko"] as const) {
    assert.ok(translateKey(lang, "batchDownloadSelectedBtn", { count: 5 }).includes("5"));
    const prog = translateKey(lang, "batchDownloadingProgress", { done: 2, total: 5 });
    assert.ok(prog.includes("2") && prog.includes("5"));
    assert.ok(translateKey(lang, "batchDownloadSuccessToast", { saved: 3 }).includes("3"));
    const partial = translateKey(lang, "batchDownloadPartialToast", { saved: 2, failed: 1 });
    assert.ok(partial.includes("2") && partial.includes("1"));
    assert.ok(translateKey(lang, "saveToCloudSuccessToast", { count: 4 }).includes("4"));
    assert.ok(translateKey(lang, "stickerStorePackCount", { count: 16 }).includes("16"));
    assert.ok(translateKey(lang, "stickerStoreInstalledToast", { name: "Cats" }).includes("Cats"));
    assert.ok(translateKey(lang, "locationOpenMapsBtn").length > 3);
    assert.ok(translateKey(lang, "notifyQuickReplyBtn").length > 1);
  }
});
