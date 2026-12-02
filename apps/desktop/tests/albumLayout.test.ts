import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import {
  ALBUM_GROUP_WINDOW_MS,
  MAX_ALBUM_SIZE,
  buildAlbumTileBorderRadius,
  computeAlbumMosaicLayout,
  groupTimelineEntries,
  isAlbumPhotoCandidate,
} from "../src/utils/albumLayout.ts";

function mkPhoto(overrides: Partial<MessageDto> & { msg_id: string; ts: number }): MessageDto {
  return {
    thread_id: "t1",
    sender_id: "u1",
    sender_name: "An",
    text: "[Hình ảnh]",
    msg_type: "chat.photo",
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: `https://f10-zpc.zdn.vn/${overrides.msg_id}.jpg`,
    attachment_name: `${overrides.msg_id}.jpg`,
    ...overrides,
  };
}

test("isAlbumPhotoCandidate accepts captionless finalized photos and rejects captions, GIFs, quotes, recalls, and pending uploads", () => {
  const baseTs = 1_700_000_000_000;
  assert.equal(isAlbumPhotoCandidate(mkPhoto({ msg_id: "p1", ts: baseTs })), true);
  assert.equal(isAlbumPhotoCandidate(mkPhoto({ msg_id: "p2", ts: baseTs, text: "" })), true);

  // Real caption disqualifies
  assert.equal(
    isAlbumPhotoCandidate(mkPhoto({ msg_id: "p3", ts: baseTs, text: "Check this out" })),
    false,
  );
  // GIFs stay standalone
  assert.equal(
    isAlbumPhotoCandidate(
      mkPhoto({
        msg_id: "g1",
        ts: baseTs,
        msg_type: "chat.gif",
        attachment_url: "https://f10-zpc.zdn.vn/a.gif",
      }),
    ),
    false,
  );
  // Quotes, recalls, pins, pending send status, and thread roots stay standalone
  assert.equal(
    isAlbumPhotoCandidate(
      mkPhoto({
        msg_id: "q1",
        ts: baseTs,
        quote: { msg_id: "x", sender_name: "An", snippet: "hi" },
      }),
    ),
    false,
  );
  assert.equal(isAlbumPhotoCandidate(mkPhoto({ msg_id: "r1", ts: baseTs, is_recalled: true })), false);
  assert.equal(isAlbumPhotoCandidate(mkPhoto({ msg_id: "pin1", ts: baseTs, is_pinned: true })), false);
  assert.equal(isAlbumPhotoCandidate(mkPhoto({ msg_id: "s1", ts: baseTs, send_status: "sending" })), false);
  assert.equal(isAlbumPhotoCandidate(mkPhoto({ msg_id: "t1", ts: baseTs }), 2), false);
});

test("groupTimelineEntries groups consecutive 2..10 photos and respects sender, time gap, unread divider, and max size", () => {
  const t0 = new Date(2026, 4, 10, 10, 0, 0).getTime();
  const msgs: MessageDto[] = [
    mkPhoto({ msg_id: "a1", ts: t0 }),
    mkPhoto({ msg_id: "a2", ts: t0 + 2_000 }),
    mkPhoto({ msg_id: "a3", ts: t0 + 5_000 }),
    // Sender changes -> new standalone photo
    mkPhoto({ msg_id: "b1", ts: t0 + 6_000, sender_id: "u2", is_outgoing: true }),
    // Time gap > 90s -> splits
    mkPhoto({ msg_id: "b2", ts: t0 + 6_000 + ALBUM_GROUP_WINDOW_MS + 1000, sender_id: "u2", is_outgoing: true }),
    mkPhoto({ msg_id: "b3", ts: t0 + 6_000 + ALBUM_GROUP_WINDOW_MS + 3000, sender_id: "u2", is_outgoing: true }),
  ];

  const entries = groupTimelineEntries(msgs);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, "album");
  if (entries[0].kind === "album") {
    assert.deepEqual(
      entries[0].messages.map((m) => m.msg_id),
      ["a1", "a2", "a3"],
    );
  }
  assert.equal(entries[1].kind, "message");
  assert.equal(entries[2].kind, "album");
  if (entries[2].kind === "album") {
    assert.deepEqual(
      entries[2].messages.map((m) => m.msg_id),
      ["b2", "b3"],
    );
  }

  // Unread divider splits an otherwise contiguous run
  const splitEntries = groupTimelineEntries(msgs.slice(0, 3), {
    firstUnreadMsgId: "a3",
    unreadDividerCount: 1,
  });
  assert.equal(splitEntries.length, 2);
  assert.equal(splitEntries[0].kind, "album");
  assert.equal(splitEntries[1].kind, "message");

  // 12 consecutive photos split into 10 + 2
  const twelve = Array.from({ length: 12 }, (_, idx) =>
    mkPhoto({ msg_id: `p${idx}`, ts: t0 + idx * 1_000 }),
  );
  const splitTwelve = groupTimelineEntries(twelve);
  assert.equal(splitTwelve.length, 2);
  assert.equal(splitTwelve[0].kind, "album");
  assert.equal(splitTwelve[1].kind, "album");
  if (splitTwelve[0].kind === "album" && splitTwelve[1].kind === "album") {
    assert.equal(splitTwelve[0].messages.length, MAX_ALBUM_SIZE);
    assert.equal(splitTwelve[1].messages.length, 2);
  }
});

test("computeAlbumMosaicLayout produces balanced grids with exact outer-edge corner rounding for counts 2..10", () => {
  for (let n = 2; n <= MAX_ALBUM_SIZE; n++) {
    const layout = computeAlbumMosaicLayout(n);
    assert.equal(layout.tiles.length, n, `tile count mismatch for n=${n}`);
    assert.ok(layout.columns >= 2);
    assert.ok(layout.rows >= 1);

    // Every layout has exactly 1 outer corner per corner direction
    assert.equal(layout.tiles.filter((t) => t.corners.tl).length, 1, `tl corner for n=${n}`);
    assert.equal(layout.tiles.filter((t) => t.corners.tr).length, 1, `tr corner for n=${n}`);
    assert.equal(layout.tiles.filter((t) => t.corners.br).length, 1, `br corner for n=${n}`);
    assert.equal(layout.tiles.filter((t) => t.corners.bl).length, 1, `bl corner for n=${n}`);
  }

  // Specific check for iconic 3-photo Telegram mosaic (1 big left spanning 2 rows + 2 small right)
  const three = computeAlbumMosaicLayout(3);
  assert.equal(three.tiles[0].rowSpan, 2);
  assert.equal(three.tiles[0].colSpan, 2);
  assert.deepEqual(three.tiles[0].corners, { tl: true, tr: false, br: false, bl: true });
  assert.equal(buildAlbumTileBorderRadius(three.tiles[0].corners), "12px 3px 3px 12px");
  assert.deepEqual(three.tiles[1].corners, { tl: false, tr: true, br: false, bl: false });
  assert.deepEqual(three.tiles[2].corners, { tl: false, tr: false, br: true, bl: false });
});

test("groupTimelineEntries groups photos sharing group_layout_id even across >90s gaps or captions, and never merges different group_layout_ids", () => {
  const t0 = new Date(2026, 4, 10, 12, 0, 0).getTime();
  const msgs: MessageDto[] = [
    mkPhoto({
      msg_id: "gl1",
      ts: t0,
      text: "Bộ ảnh sự kiện",
      group_layout_id: "1770000123456",
    }),
    mkPhoto({
      msg_id: "gl2",
      ts: t0 + ALBUM_GROUP_WINDOW_MS + 60_000, // >90s later, same album id
      text: "[Hình ảnh]",
      group_layout_id: "1770000123456",
    }),
    mkPhoto({
      msg_id: "gl3",
      ts: t0 + ALBUM_GROUP_WINDOW_MS + 61_000, // 1s later, DIFFERENT album id
      text: "[Hình ảnh]",
      group_layout_id: "1770000999999",
    }),
    mkPhoto({
      msg_id: "gl4",
      ts: t0 + ALBUM_GROUP_WINDOW_MS + 62_000,
      text: "[Hình ảnh]",
      group_layout_id: "1770000999999",
    }),
  ];

  const entries = groupTimelineEntries(msgs);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].kind, "album");
  assert.equal(entries[1].kind, "album");
  if (entries[0].kind === "album" && entries[1].kind === "album") {
    assert.deepEqual(
      entries[0].messages.map((m) => m.msg_id),
      ["gl1", "gl2"],
    );
    assert.deepEqual(
      entries[1].messages.map((m) => m.msg_id),
      ["gl3", "gl4"],
    );
  }
});
