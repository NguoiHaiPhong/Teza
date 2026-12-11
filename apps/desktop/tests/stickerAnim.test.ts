import test from "node:test";
import assert from "node:assert/strict";
import {
  clampStickerKeyframe,
  classifySpriteSheetDimensions,
  computeSpriteFrameStyle,
  isNonSpriteAnimatedStickerUrl,
  resolveStickerAnimMode,
} from "../src/utils/stickerAnim.ts";

test("resolveStickerAnimMode classifies webp, gif, horizontal sprite, and static stickers", () => {
  assert.equal(resolveStickerAnimMode(null), "static");
  assert.equal(resolveStickerAnimMode(undefined), "static");

  // Animated WebP (`ext === 2`) always renders in native webp mode, even if total_frames >= 2
  assert.equal(
    resolveStickerAnimMode({
      ext: 2,
      total_frames: 16,
      sticker_sprite_url: "https://zalo-api.zadn.vn/s/55001_sprite.webp",
      sticker_webp_url: "https://zalo-api.zadn.vn/s/55001.webp",
    }),
    "webp",
  );

  // GIF stickers render natively in webp/animated-img mode, never stretched as a sprite strip
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      total_frames: 12,
      sticker_sprite_url: "https://zalo-api.zadn.vn/s/101.gif?version=2",
      sticker_webp_url: "",
    }),
    "webp",
  );
  assert.equal(isNonSpriteAnimatedStickerUrl("https://stk.zdn.vn/anim.GIF?checksum=abc"), true);
  assert.equal(isNonSpriteAnimatedStickerUrl("https://zalo-api.zadn.vn/api/emoticon/sprite?eid=12"), false);

  // PNG/JPG multi-frame sprite sheet
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      total_frames: 20,
      sticker_sprite_url: "https://zalo-api.zadn.vn/api/emoticon/sprite?eid=999",
      sticker_webp_url: "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=999&size=130",
    }),
    "sprite",
  );

  // Single-frame or missing sprite URL stays static
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      total_frames: 1,
      sticker_sprite_url: "https://zalo-api.zadn.vn/api/emoticon/sprite?eid=999",
      sticker_webp_url: "",
    }),
    "static",
  );
  assert.equal(
    resolveStickerAnimMode({
      ext: 0,
      total_frames: 12,
      sticker_sprite_url: "",
      sticker_webp_url: "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=999&size=130",
    }),
    "static",
  );
});

test("classifySpriteSheetDimensions accepts valid 1xN horizontal strips and rejects single-frame images", () => {
  // Valid 20-frame square-frame strip (2600x130)
  assert.equal(classifySpriteSheetDimensions(2600, 130, 20), "strip");
  // Valid 4-frame demo strip (480x120)
  assert.equal(classifySpriteSheetDimensions(480, 120, 4), "strip");
  // Valid 2-frame strip (260x130)
  assert.equal(classifySpriteSheetDimensions(260, 130, 2), "strip");
  // Valid slightly wide/tall rectangular frames in a 10-frame strip
  assert.equal(classifySpriteSheetDimensions(1600, 100, 10), "strip");
  assert.equal(classifySpriteSheetDimensions(800, 130, 10), "strip");

  // Square 130x130 static thumbnail mistakenly served for a 20-frame sprite -> MUST NOT stretch!
  assert.equal(classifySpriteSheetDimensions(130, 130, 20), "single");
  // Square 130x130 static thumbnail for a 2-frame sprite -> MUST NOT stretch!
  assert.equal(classifySpriteSheetDimensions(130, 130, 2), "single");
  // 16:9 single-frame GIF/Tenor image (320x180) with mismatched totalFrames=20 -> MUST NOT stretch!
  assert.equal(classifySpriteSheetDimensions(320, 180, 20), "single");
  // Single frame count -> always single
  assert.equal(classifySpriteSheetDimensions(260, 130, 1), "single");
  // Zero / invalid dimensions stay pending
  assert.equal(classifySpriteSheetDimensions(0, 0, 10), "pending");
  assert.equal(classifySpriteSheetDimensions(Number.NaN, 130, 10), "pending");
});

test("computeSpriteFrameStyle and clampStickerKeyframe clamp frame bounds cleanly", () => {
  assert.equal(clampStickerKeyframe(10, -3), 0);
  assert.equal(clampStickerKeyframe(10, 4), 4);
  assert.equal(clampStickerKeyframe(10, 99), 9);
  assert.equal(clampStickerKeyframe(0, 5), 0);

  assert.deepEqual(computeSpriteFrameStyle(10, 0, 128), {
    backgroundSize: "1280px 128px",
    backgroundPosition: "0px 0px",
  });
  assert.deepEqual(computeSpriteFrameStyle(10, 3, 128), {
    backgroundSize: "1280px 128px",
    backgroundPosition: "-384px 0px",
  });
  assert.deepEqual(computeSpriteFrameStyle(10, 99, 128), {
    backgroundSize: "1280px 128px",
    backgroundPosition: "-1152px 0px",
  });
});
