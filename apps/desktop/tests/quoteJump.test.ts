import test from "node:test";
import assert from "node:assert/strict";
import { resolveLocalQuoteTarget } from "../src/utils/quoteJump.ts";
import type { MessageDto } from "../src/types.ts";

function makeMsg(overrides: Partial<MessageDto> & Pick<MessageDto, "msg_id" | "ts">): MessageDto {
  return {
    thread_id: "g123",
    sender_id: "u1",
    sender_name: "An",
    text: "[Hình ảnh]",
    msg_type: "chat.photo",
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    cli_msg_id: null,
    thumb_url: null,
    ...overrides,
  };
}

test("resolveLocalQuoteTarget resolves by msg_id, cli_msg_id, and hint.cliMsgId", () => {
  const photo = makeMsg({
    msg_id: "790011223344",
    cli_msg_id: "1782286269667",
    ts: 1_782_286_269_667,
  });
  const list = [photo];

  assert.equal(resolveLocalQuoteTarget(list, "790011223344")?.msg_id, "790011223344");
  assert.equal(resolveLocalQuoteTarget(list, "1782286269667")?.msg_id, "790011223344");
  assert.equal(
    resolveLocalQuoteTarget(list, "999999999", { cliMsgId: "1782286269667" })?.msg_id,
    "790011223344",
  );
});

test("resolveLocalQuoteTarget falls back to Zalo thumb/attachment hash stem when ids differ or are zero", () => {
  const older = makeMsg({
    msg_id: "photo-old",
    ts: 1_780_000_001_000,
    attachment_url: "https://f48-zpg-r.zdn.vn/abc/123/6e9b4f1a2c3d4e5f6a7b8c9d.jpg",
    thumb_url: "https://t-f48-zpg-r.zdn.vn/abc/123/6e9b4f1a2c3d4e5f6a7b8c9d.jpg",
  });
  const generic = makeMsg({
    msg_id: "photo-generic",
    ts: 1_780_000_002_000,
    attachment_url: "https://cdn.example.invalid/uploads/photo.jpg",
    thumb_url: "https://cdn.example.invalid/thumbs/photo.jpg",
  });
  const list = [older, generic];

  assert.equal(
    resolveLocalQuoteTarget(list, "0", {
      thumbUrl: "http://t-f99-zpg-r.zdn.vn/xyz/999/6e9b4f1a2c3d4e5f6a7b8c9d.jpg?sig=1",
      replyTs: 1_780_000_010_000,
    })?.msg_id,
    "photo-old",
  );
  assert.equal(
    resolveLocalQuoteTarget(list, "0", {
      thumbUrl: "https://other.invalid/different/photo.jpg",
      replyTs: 1_780_000_010_000,
    }),
    null,
  );
});
