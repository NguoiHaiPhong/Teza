import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import {
  enrichContactCardFromCandidates,
  formatReminderCountdown,
  isCallMessage,
  isContactCardMessage,
  isPollMessage,
  isReminderMessage,
  parseCallPayload,
  parseContactCardPayload,
  parsePollPayload,
  parseReminderPayload,
} from "../src/utils/richMessage.ts";

function makeMsg(overrides: Partial<MessageDto>): MessageDto {
  return {
    msg_id: "m1",
    thread_id: "t1",
    sender_id: "u1",
    sender_name: "An",
    text: "",
    msg_type: "chat.text",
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

test("parseReminderPayload parses metadata and rescues legacy reminder cached as image", () => {
  const modern = makeMsg({
    msg_type: "chat.reminder",
    text: "Nhắc hẹn: Nộp báo cáo",
    attachment_url: null,
    attachment_name:
      'teza-reminder:{"title":"Nộp báo cáo","startTime":1700003600000,"repeat":2,"reminderId":"r1"}',
  });
  assert.equal(isReminderMessage(modern), true);
  assert.equal(isPollMessage(modern), false);
  const parsed = parseReminderPayload(modern);
  assert.deepEqual(parsed, {
    title: "Nộp báo cáo",
    startTime: 1700003600000,
    repeat: 2,
    reminderId: "r1",
  });

  const legacy = makeMsg({
    msg_type: "chat.reminder",
    text: "[Nhắc hẹn]",
    attachment_url: "https://stc-chat.zdn.vn/images/calendar_thumb.png",
    attachment_name: null,
    ts: 1_700_000_000_000,
  });
  assert.equal(isReminderMessage(legacy), true);
  assert.equal(parseReminderPayload(legacy)?.title, "Nhắc hẹn");

  const ecardLegacy = makeMsg({
    msg_type: "chat.ecard",
    text: "Thứ Bảy, 21 tháng 11 lúc 15:00",
    attachment_url: "https://cdn.example/upload/media/2018/8/3/reminder_2_1533262255293_116971.png",
    attachment_name: "⏰ uống nước để lấy năng lượng...",
    ts: new Date(2026, 10, 21, 14, 0, 0).getTime(),
  });
  assert.equal(isReminderMessage(ecardLegacy), true);
  const parsedEcard = parseReminderPayload(ecardLegacy);
  assert.ok(parsedEcard);
  if (!parsedEcard) {
    throw new Error("Expected parsedEcard reminder payload");
  }
  assert.equal(parsedEcard.title, "uống nước để lấy năng lượng...");
  assert.equal(parsedEcard.scheduleText, "Thứ Bảy, 21 tháng 11 lúc 15:00");
  assert.equal(new Date(parsedEcard.startTime).getDate(), 21);
  assert.equal(new Date(parsedEcard.startTime).getMonth(), 10);
  assert.equal(new Date(parsedEcard.startTime).getHours(), 15);
  assert.equal(new Date(parsedEcard.startTime).getMinutes(), 0);
});

test("parsePollPayload parses structured poll metadata cleanly", () => {
  const pollMsg = makeMsg({
    msg_id: "99",
    msg_type: "chat.poll",
    text: "Bình chọn: Địa điểm họp",
    attachment_name:
      'teza-poll:{"poll_id":42,"question":"Địa điểm họp","options":[{"id":1,"content":"Phòng A","votes":3,"voted":true}],"allow_multi":true,"allow_add_option":false,"is_anonymous":false,"expired_time":0,"closed":false}',
  });
  assert.equal(isPollMessage(pollMsg), true);
  const poll = parsePollPayload(pollMsg);
  assert.ok(poll);
  if (!poll) {
    throw new Error("Expected parsed poll payload");
  }
  assert.equal(poll.poll_id, 42);
  assert.equal(poll.allow_multi, true);
  assert.equal(poll.options.length, 1);
  assert.equal(poll.options[0].votes, 3);
});

test("formatReminderCountdown formats relative time accurately across locales", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatReminderCountdown(now + 45 * 60_000, now, "vi"), "Còn 45 phút");
  assert.equal(formatReminderCountdown(now + 90 * 60_000, now, "en"), "In 1h 30m");
  assert.equal(formatReminderCountdown(now - 120_000, now, "ko"), "지남");
});

test("parseCallPayload parses structured teza-call metadata and legacy text fallbacks", () => {
  const voiceCompleted = makeMsg({
    msg_id: "c1",
    msg_type: "chat.call",
    text: "Cuộc gọi thoại (02:05)",
    attachment_name: 'teza-call:{"callType":"voice","outcome":"completed","durationSecs":125}',
  });
  assert.equal(isCallMessage(voiceCompleted), true);
  assert.deepEqual(parseCallPayload(voiceCompleted), {
    callType: "voice",
    outcome: "completed",
    durationSecs: 125,
  });

  const videoMissed = makeMsg({
    msg_id: "c2",
    msg_type: "chat.call",
    text: "Cuộc gọi video nhỡ",
    attachment_name: 'teza-call:{"callType":"video","outcome":"missed","durationSecs":0}',
  });
  assert.deepEqual(parseCallPayload(videoMissed), {
    callType: "video",
    outcome: "missed",
    durationSecs: 0,
  });

  const legacyCancelled = makeMsg({
    msg_id: "c3",
    msg_type: "call.voice",
    text: "Đã hủy cuộc gọi thoại",
    is_outgoing: true,
    attachment_name: null,
  });
  assert.equal(isCallMessage(legacyCancelled), true);
  assert.deepEqual(parseCallPayload(legacyCancelled), {
    callType: "voice",
    outcome: "cancelled",
    durationSecs: 0,
  });

  const normalText = makeMsg({ msg_id: "t1", msg_type: "chat.text", text: "Xin chào" });
  assert.equal(isCallMessage(normalText), false);
  assert.equal(parseCallPayload(normalText), null);
});

test("parseContactCardPayload parses structured teza-card, rescues legacy Zalo cards, and never hijacks web links", () => {
  const structured = makeMsg({
    msg_id: "cc1",
    msg_type: "chat.card",
    text: "Danh thiếp: Nguyễn Văn A",
    attachment_url: null,
    attachment_name:
      'teza-card:{"userId":"4291827364512345678","displayName":"Nguyễn Văn A","avatar":"https://ava.zdn.vn/a.jpg","phone":"0901234567","qrCodeUrl":"https://qr-talk.zdn.vn/qr.png"}',
  });
  assert.equal(isContactCardMessage(structured), true);
  assert.deepEqual(parseContactCardPayload(structured), {
    userId: "4291827364512345678",
    displayName: "Nguyễn Văn A",
    avatar: "https://ava.zdn.vn/a.jpg",
    phone: "0901234567",
    qrCodeUrl: "https://qr-talk.zdn.vn/qr.png",
  });

  // Legacy already-cached SQLite `chat.recommended` contact card with QR URL
  const legacyQr = makeMsg({
    msg_id: "cc2",
    msg_type: "chat.recommended",
    text: "Trần Minh\n4291827364512345678\nhttps://qr-talk.zdn.vn/1/2/qr.png",
    attachment_url: null,
    attachment_name: null,
  });
  assert.equal(isContactCardMessage(legacyQr), true);
  assert.deepEqual(parseContactCardPayload(legacyQr), {
    userId: "4291827364512345678",
    displayName: "Trần Minh",
    avatar: "",
    phone: "",
    qrCodeUrl: "https://qr-talk.zdn.vn/1/2/qr.png",
  });

  // Legacy `chat.recommended` with zalo.me phone link rescues phone without opening web
  const legacyZaloMe = makeMsg({
    msg_id: "cc3",
    msg_type: "chat.recommended",
    text: "Lê Hoa\nhttps://zalo.me/0912345678",
    attachment_url: null,
    attachment_name: null,
  });
  assert.equal(isContactCardMessage(legacyZaloMe), true);
  assert.deepEqual(parseContactCardPayload(legacyZaloMe), {
    userId: "",
    displayName: "Lê Hoa",
    avatar: "",
    phone: "0912345678",
    qrCodeUrl: "",
  });

  // Forwarded external web link sent via `chat.recommended` must NOT be treated as contact card
  const forwardedLink = makeMsg({
    msg_id: "lnk1",
    msg_type: "chat.recommended",
    text: "Teza Desktop\nhttps://github.com/NguoiHaiPhong/Teza",
    attachment_url: "https://photo-stal-6.zdn.vn/og_thumb.jpg",
    attachment_name: "Teza Desktop",
  });
  assert.equal(isContactCardMessage(forwardedLink), false);
  assert.equal(parseContactCardPayload(forwardedLink), null);

  // Legacy cached SQLite `chat.recommended` with `zaloapp.com/qr/p/...`, numeric UID in text,
  // avatar thumb on `zadn.vn`, and displayName in `attachment_name`
  const legacyZaloAppQr = makeMsg({
    msg_id: "cc4",
    msg_type: "chat.recommended",
    text: "4291827364512345678\nhttps://zaloapp.com/qr/p/1a2b3c4d5e",
    attachment_url: "https://s120-ava-talk.zadn.vn/1/2/ava.jpg",
    attachment_name: "Lê Thị B",
  });
  assert.equal(isContactCardMessage(legacyZaloAppQr), true);
  assert.deepEqual(parseContactCardPayload(legacyZaloAppQr), {
    userId: "4291827364512345678",
    displayName: "Lê Thị B",
    avatar: "https://s120-ava-talk.zadn.vn/1/2/ava.jpg",
    phone: "",
    qrCodeUrl: "",
  });

  // Legacy cached `chat.recommended` with real `mget-qr` CDN image (`f*-zpg-r.zdn.vn`)
  const legacyZpgQr = makeMsg({
    msg_id: "cc5",
    msg_type: "chat.recommended",
    text: "Phạm C\nhttps://f48-zpg-r.zdn.vn/999/qr.jpg",
    attachment_url: "https://s240-ava-talk.zadn.vn/c.jpg",
    attachment_name: "Phạm C",
  });
  assert.equal(isContactCardMessage(legacyZpgQr), true);
  assert.deepEqual(parseContactCardPayload(legacyZpgQr), {
    userId: "",
    displayName: "Phạm C",
    avatar: "https://s240-ava-talk.zadn.vn/c.jpg",
    phone: "",
    qrCodeUrl: "https://f48-zpg-r.zdn.vn/999/qr.jpg",
  });

  // Shared QR card delivered as `chat.link` with `zaloapp.com/qr/p/...`
  const linkQrCard = makeMsg({
    msg_id: "cc6",
    msg_type: "chat.link",
    text: "Hoàng D\nhttps://zaloapp.com/qr/p/xyz987",
    attachment_url: "https://s120-ava-talk.zadn.vn/d.jpg",
    attachment_name: "Hoàng D",
  });
  assert.equal(isContactCardMessage(linkQrCard), true);
  assert.deepEqual(parseContactCardPayload(linkQrCard), {
    userId: "",
    displayName: "Hoàng D",
    avatar: "https://s120-ava-talk.zadn.vn/d.jpg",
    phone: "",
    qrCodeUrl: "",
  });

  // Regular external `chat.link` must NEVER be hijacked
  const normalWebLink = makeMsg({
    msg_id: "lnk2",
    msg_type: "chat.link",
    text: "VnExpress\nhttps://vnexpress.net/tin-tuc.html",
    attachment_url: "https://photo-stal-6.zdn.vn/og.jpg",
    attachment_name: "VnExpress",
  });
  assert.equal(isContactCardMessage(normalWebLink), false);

  // Real-world legacy cached `chat.recommended` from Zalo `recommened.user` with bare
  // `https://zaloapp.com` and dot-form `s120.avatar.talk.zdn.vn` avatar thumb
  const legacyBareZaloApp = makeMsg({
    msg_id: "8544827769418",
    msg_type: "chat.recommended",
    text: "Tinh Thần Thép\nhttps://zaloapp.com",
    attachment_url:
      "https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg",
    attachment_name: "Tinh Thần Thép",
  });
  assert.equal(isContactCardMessage(legacyBareZaloApp), true);
  assert.deepEqual(parseContactCardPayload(legacyBareZaloApp), {
    userId: "",
    displayName: "Tinh Thần Thép",
    avatar:
      "https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg",
    phone: "",
    qrCodeUrl: "",
  });
});

test("enrichContactCardFromCandidates rescues missing userId via avatar hash or unique displayName", () => {
  const candidates = [
    {
      userId: "842918273645123456",
      displayName: "Tinh Thần Thép",
      avatar:
        "https://s240-ava-talk.zadn.vn/d/6/8/c/16/240/e211c8cd2dde36db9f6e2dca4388f448.jpg",
    },
    {
      userId: "111222333444",
      displayName: "Trùng Tên",
      avatar: "https://s120-ava-talk.zadn.vn/a/1/11111111111111111111111111111111.jpg",
    },
    {
      userId: "555666777888",
      displayName: "Trùng Tên",
      avatar: "https://s120-ava-talk.zadn.vn/a/2/22222222222222222222222222222222.jpg",
    },
    {
      userId: "999888777666",
      displayName: "Nguyễn Độc Nhất",
      avatar: "https://s120-ava-talk.zadn.vn/a/3/33333333333333333333333333333333.jpg",
    },
  ];

  // 1. Matches across different Zalo CDN avatar sizes (s120.avatar.talk.zdn.vn vs s240-ava-talk.zadn.vn)
  const sparseByAvatar = enrichContactCardFromCandidates(
    {
      userId: "",
      displayName: "Tinh Thần Thép",
      avatar:
        "https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg",
      phone: "",
      qrCodeUrl: "",
    },
    candidates,
  );
  assert.equal(sparseByAvatar.userId, "842918273645123456");

  // 2. Falls back to unique normalized displayName when avatar is missing
  const sparseByName = enrichContactCardFromCandidates(
    {
      userId: "",
      displayName: "  nguyễn độc nhất ",
      avatar: "",
      phone: "",
      qrCodeUrl: "",
    },
    candidates,
  );
  assert.equal(sparseByName.userId, "999888777666");
  assert.equal(
    sparseByName.avatar,
    "https://s120-ava-talk.zadn.vn/a/3/33333333333333333333333333333333.jpg",
  );

  // 3. Refuses ambiguous duplicate displayName without a distinguishing avatar hash
  const ambiguous = enrichContactCardFromCandidates(
    {
      userId: "",
      displayName: "Trùng Tên",
      avatar: "",
      phone: "",
      qrCodeUrl: "",
    },
    candidates,
  );
  assert.equal(ambiguous.userId, "");

  // 4. Existing userId is preserved and backfills missing avatar
  const alreadyHasUid = enrichContactCardFromCandidates(
    {
      userId: "999888777666",
      displayName: "Danh thiếp",
      avatar: "",
      phone: "",
      qrCodeUrl: "",
    },
    candidates,
  );
  assert.equal(alreadyHasUid.userId, "999888777666");
  assert.equal(alreadyHasUid.displayName, "Nguyễn Độc Nhất");
  assert.equal(
    alreadyHasUid.avatar,
    "https://s120-ava-talk.zadn.vn/a/3/33333333333333333333333333333333.jpg",
  );
});

test("chat.recommended web link with URL in attachment_name is never misclassified as contact card", () => {
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Chat to create apps, services, and websites with powerful AI inside",
      attachment_url: null,
      attachment_name: "https://caffeine.ai/",
    }),
    false,
  );
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Workspace Activity",
      attachment_url: "https://photo-stal-19.zdn.vn/no/abc/2HGb6FOpenRouter.jpg",
      attachment_name: "https://openrouter.ai/workspaces/default/activity",
    }),
    false,
  );
});
