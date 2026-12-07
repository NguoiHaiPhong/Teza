import test from "node:test";
import assert from "node:assert/strict";
import {
  BULLETIN_BOARD_APP_ID,
  extractBulletinCardView,
  formatTezaAppPreview,
  parseTezaAppMessage,
} from "../src/utils/tezaAppMessage.ts";

function toBase64Url(obj: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

test("parseTezaAppMessage decodes ZaloNativeDriver bulletin put events with Vietnamese UTF-8 payload", () => {
  const payload = {
    id: "bb_1733500000_1",
    title: "Lịch họp giao ban tuần 12",
    content: "Thứ 2 lúc 8h30 tại phòng A — mang đầy đủ báo cáo tiến độ.",
    category: "important",
    pinnedTop: true,
    archived: false,
    dueDate: "2026-12-10",
    note: "Bắt buộc có mặt đúng giờ",
    sourceSender: "Nguyễn Văn A",
    sourceMsgId: "msg_99",
  };
  const raw =
    `📌 [Bảng tin · Quan trọng] Lịch họp giao ban tuần 12\n` +
    `[TezaApp|v1|${BULLETIN_BOARD_APP_ID}|put|bulletins|bb_1733500000_1|ev_1|1733500000000|${toBase64Url(payload)}]`;

  const parsed = parseTezaAppMessage(raw);
  assert.ok(parsed);
  assert.equal(parsed.kind, "event");
  if (parsed.kind !== "event") return;
  assert.equal(parsed.appId, BULLETIN_BOARD_APP_ID);
  assert.equal(parsed.op, "put");
  assert.equal(parsed.collection, "bulletins");
  assert.equal(parsed.recordId, "bb_1733500000_1");
  assert.ok(parsed.readableLine.includes("Lịch họp giao ban tuần 12"));

  const card = extractBulletinCardView(parsed);
  assert.ok(card);
  assert.equal(card.variant, "bulletin");
  if (card.variant !== "bulletin") return;
  assert.equal(card.title, "Lịch họp giao ban tuần 12");
  assert.equal(card.category, "important");
  assert.equal(card.categoryLabel, "Quan trọng");
  assert.equal(card.pinnedTop, true);
  assert.equal(card.dueDate, "2026-12-10");
  assert.equal(card.note, "Bắt buộc có mặt đúng giờ");

  const preview = formatTezaAppPreview(`Bạn: ${raw}`);
  assert.ok(preview.includes("Bạn: 📌 Lịch họp giao ban tuần 12"));
  assert.ok(!preview.includes("[TezaApp|"));
});

test("parseTezaAppMessage decodes bulletin comment events and formats clean comment preview", () => {
  const payload = {
    id: "cm_1",
    bulletinId: "bb_1",
    bulletinTitle: "Lịch họp giao ban",
    text: "Mình đã chuẩn bị xong slide báo cáo rồi nhé!",
    authorName: "Trần B",
  };
  const raw =
    `💬 [Bảng tin] Bình luận về Lịch họp giao ban: Mình đã chuẩn bị xong slide\n` +
    `[TezaApp|v1|${BULLETIN_BOARD_APP_ID}|put|bulletin_comments|cm_1|ev_2|1733500005000|${toBase64Url(payload)}]`;

  const parsed = parseTezaAppMessage(raw);
  assert.ok(parsed);
  assert.equal(parsed.kind, "event");
  const card = extractBulletinCardView(parsed);
  assert.ok(card);
  assert.equal(card.variant, "comment");
  if (card.variant !== "comment") return;
  assert.equal(card.bulletinId, "bb_1");
  assert.equal(card.bulletinTitle, "Lịch họp giao ban");
  assert.equal(card.text, "Mình đã chuẩn bị xong slide báo cáo rồi nhé!");

  const preview = formatTezaAppPreview(raw);
  assert.equal(preview, "💬 [Lịch họp giao ban] Mình đã chuẩn bị xong slide báo cáo rồi nhé!");
  assert.ok(!preview.includes("[TezaApp|"));
});

test("parseTezaAppMessage handles board_settings, delete events, approval tags, and truncated previews", () => {
  const settingsRaw =
    `🔒 [Bảng tin] Đã bật chế độ chỉ Admin\n` +
    `[TezaApp|v1|${BULLETIN_BOARD_APP_ID}|put|board_settings|config|ev_3|1733500010000|${toBase64Url({ adminOnlyPost: true })}]`;
  const parsedCfg = parseTezaAppMessage(settingsRaw);
  assert.ok(parsedCfg);
  const cfgCard = extractBulletinCardView(parsedCfg);
  assert.equal(cfgCard?.variant, "settings");
  if (cfgCard?.variant === "settings") {
    assert.equal(cfgCard.adminOnlyPost, true);
  }

  const delRaw =
    `📌 [Bảng tin] Đã xóa tin: Lịch họp tuần 12\n` +
    `[TezaApp|v1|${BULLETIN_BOARD_APP_ID}|delete|bulletins|bb_1|ev_4|1733500020000|]`;
  const parsedDel = parseTezaAppMessage(delRaw);
  assert.ok(parsedDel);
  const delCard = extractBulletinCardView(parsedDel);
  assert.equal(delCard?.variant, "delete");

  const sha = "a".repeat(64);
  const approveRaw = `Đã duyệt Mini App nhóm: Bảng tin Ghim (v1.1.0)\n[TezaApp-Approve|${BULLETIN_BOARD_APP_ID}|1.1.0|${sha}]`;
  const parsedApprove = parseTezaAppMessage(approveRaw);
  assert.equal(parsedApprove?.kind, "approve");
  assert.equal(formatTezaAppPreview(approveRaw), "Đã duyệt Mini App nhóm: Bảng tin Ghim (v1.1.0)");

  const truncated =
    "Bạn: 📌 [Bảng tin] Thông báo nghỉ lễ\n[TezaApp|v1|vn.teza.bulletin-board|put|bulletins|bb_1|ev_1|17335|eyJ0aXRsZSI6";
  const preview = formatTezaAppPreview(truncated);
  assert.equal(preview, "Bạn: 📌 [Bảng tin] Thông báo nghỉ lễ");
  assert.ok(!preview.includes("[TezaApp|"));
});

test("parseTezaAppMessage leaves normal chat text untouched", () => {
  assert.equal(parseTezaAppMessage("Chào mọi người, chiều nay 3h họp nhé"), null);
  assert.equal(formatTezaAppPreview("Chào mọi người"), "Chào mọi người");
});
