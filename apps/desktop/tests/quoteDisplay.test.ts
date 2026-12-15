import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto, QuoteRef } from "../src/types.ts";
import {
  buildOptimisticQuoteRef,
  describeReplyPreview,
  isGenericAttachmentPlaceholder,
  resolveQuoteDisplay,
  sanitizeQuoteAttachmentName,
} from "../src/utils/quoteDisplay.ts";

function makeMsg(overrides: Partial<MessageDto>): MessageDto {
  return {
    msg_id: "m-1",
    thread_id: "t-1",
    sender_id: "u-1",
    sender_name: "Nguyễn An",
    text: "",
    msg_type: "chat.text",
    ts: 1_796_000_000_000,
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

test("describeReplyPreview shows real filename even when file msg.text is a generic placeholder", () => {
  for (const placeholder of [
    "",
    "[Tệp đính kèm]",
    "[Tin nhắn đính kèm]",
    "[Tập tin]",
    "[Hình ảnh / Tệp đính kèm]",
  ]) {
    const fileMsg = makeMsg({
      msg_type: "share.file",
      text: placeholder,
      attachment_name: "BaoCao_Thang12.xlsx",
      attachment_url: "https://f10-zpc.zdn.vn/BaoCao_Thang12.xlsx",
    });
    const preview = describeReplyPreview(fileMsg, "vi");
    assert.equal(preview.kind, "file");
    assert.equal(preview.fileName, "BaoCao_Thang12.xlsx");
    assert.equal(preview.text, "BaoCao_Thang12.xlsx");
    assert.equal(preview.thumbUrl, null);
  }
});

test("describeReplyPreview combines filename with real caption without duplicating prefix", () => {
  const fileWithCaption = makeMsg({
    msg_type: "share.file",
    text: "Chốt số liệu ca sáng",
    attachment_name: "Manpower_Q4.xlsx",
    attachment_url: "https://f10-zpc.zdn.vn/Manpower_Q4.xlsx",
  });
  const preview = describeReplyPreview(fileWithCaption, "vi");
  assert.equal(preview.kind, "file");
  assert.equal(preview.fileName, "Manpower_Q4.xlsx");
  assert.equal(preview.caption, "Chốt số liệu ca sáng");
  assert.equal(preview.text, "Manpower_Q4.xlsx · Chốt số liệu ca sáng");

  const fileWithPrefixedText = makeMsg({
    msg_type: "chat.file",
    text: "[Tập tin] Manpower_Q4.xlsx",
    attachment_name: "Manpower_Q4.xlsx",
  });
  const preview2 = describeReplyPreview(fileWithPrefixedText, "vi");
  assert.equal(preview2.text, "Manpower_Q4.xlsx");
  assert.equal(preview2.caption, null);
});

test("describeReplyPreview extracts photo/video thumbnails and rejects internal teza-* / sticker names", () => {
  const photo = makeMsg({
    msg_type: "chat.photo",
    text: "[Hình ảnh]",
    attachment_url: "https://f5-zpg-r.zdn.vn/photo.jpg",
    thumb_url: "https://f5-zpg-r.zdn.vn/thumb.jpg",
  });
  const p = describeReplyPreview(photo, "vi");
  assert.equal(p.kind, "photo");
  assert.equal(p.text, "[Hình ảnh]");
  assert.equal(p.thumbUrl, "https://f5-zpg-r.zdn.vn/thumb.jpg");

  const video = makeMsg({
    msg_type: "chat.video.msg",
    text: "",
    attachment_url: "https://f5-zpg-r.zdn.vn/clip.mp4",
    thumb_url: "https://f5-zpg-r.zdn.vn/clip_thumb.jpg",
  });
  const v = describeReplyPreview(video, "en");
  assert.equal(v.kind, "video");
  assert.equal(v.text, "[Video]");
  assert.equal(v.thumbUrl, "https://f5-zpg-r.zdn.vn/clip_thumb.jpg");

  const poll = makeMsg({
    msg_type: "chat.poll",
    text: "Bình chọn: Ăn trưa gì?",
    attachment_name: 'teza-poll:{"poll_id":123}',
  });
  const pollPreview = describeReplyPreview(poll, "vi");
  assert.equal(pollPreview.kind, "text");
  assert.equal(pollPreview.fileName, null);
  assert.equal(pollPreview.text, "Bình chọn: Ăn trưa gì?");

  assert.equal(sanitizeQuoteAttachmentName("sticker_42_999_t1.webp", false), null);
  assert.equal(sanitizeQuoteAttachmentName("teza-reminder:abc", false), null);
  assert.equal(sanitizeQuoteAttachmentName("HopDong.pdf", false), "HopDong.pdf");
  assert.equal(isGenericAttachmentPlaceholder("[Tin nhắn đính kèm]"), true);
});

test("buildOptimisticQuoteRef preserves filename, media type, and thumbnail", () => {
  const fileMsg = makeMsg({
    msg_id: "f-99",
    sender_name: "Phong",
    msg_type: "share.file",
    text: "[Tệp đính kèm]",
    attachment_name: "BangLuong.pdf",
  });
  const q = buildOptimisticQuoteRef(fileMsg, "vi");
  assert.equal(q.msg_id, "f-99");
  assert.equal(q.sender_name, "Phong");
  assert.equal(q.msg_type, "share.file");
  assert.equal(q.attachment_name, "BangLuong.pdf");
  assert.equal(q.snippet, "[Tập tin] BangLuong.pdf");
});

test("resolveQuoteDisplay strips redundant prefix, recovers legacy placeholders, and respects recall", () => {
  // 1. Enriched backend quote strips `[Tập tin] ` so icon + filename renders cleanly
  const enrichedQuote: QuoteRef = {
    msg_id: "f-1",
    sender_name: "An",
    snippet: "[Tập tin] BaoCao_T12.xlsx",
    msg_type: "share.file",
    attachment_name: "BaoCao_T12.xlsx",
  };
  const d1 = resolveQuoteDisplay(enrichedQuote, null, "vi");
  assert.equal(d1.kind, "file");
  assert.equal(d1.primaryText, "BaoCao_T12.xlsx");
  assert.equal(d1.thumbUrl, null);

  // 2. Legacy quote with generic placeholder recovers filename from loaded originalMsg
  const legacyQuote: QuoteRef = {
    msg_id: "f-2",
    sender_name: "An",
    snippet: "[Tin nhắn đính kèm]",
  };
  const origFile = makeMsg({
    msg_id: "f-2",
    msg_type: "share.file",
    text: "[Tập tin]",
    attachment_name: "KeHoach_2026.docx",
  });
  const d2 = resolveQuoteDisplay(legacyQuote, origFile, "vi");
  assert.equal(d2.kind, "file");
  assert.equal(d2.primaryText, "KeHoach_2026.docx");

  // 3. Recalled original must NEVER leak filename back into quote
  const recalledOrig = makeMsg({
    msg_id: "f-2",
    msg_type: "share.file",
    is_recalled: true,
    attachment_name: "BiMat.pdf",
  });
  const d3 = resolveQuoteDisplay(legacyQuote, recalledOrig, "vi");
  assert.notEqual(d3.primaryText, "BiMat.pdf");

  // 4. Photo quote shows thumbnail + caption
  const photoQuote: QuoteRef = {
    msg_id: "p-1",
    sender_name: "An",
    snippet: "Ảnh mẫu sản phẩm",
    msg_type: "chat.photo",
    thumb_url: "https://f5-zpg-r.zdn.vn/p1_thumb.jpg",
  };
  const d4 = resolveQuoteDisplay(photoQuote, null, "vi");
  assert.equal(d4.kind, "photo");
  assert.equal(d4.primaryText, "Ảnh mẫu sản phẩm");
  assert.equal(d4.thumbUrl, "https://f5-zpg-r.zdn.vn/p1_thumb.jpg");
});
