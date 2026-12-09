import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import {
  PHONE_NUMBER_REGEX,
  enrichContactCardFromCandidates,
  findCopyableNumbersInText,
  findPhoneNumbersInText,
  formatReminderCountdown,
  isCallMessage,
  isContactCardMessage,
  isPollMessage,
  isReminderMessage,
  normalizePhoneNumber,
  parseCallPayload,
  parseContactCardPayload,
  parsePollPayload,
  parseReminderPayload,
  splitTextPhoneNumbers,
  splitTextPhonesAndCopyableNumbers,
  splitTextWithLinksAndPhones,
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

test("parsePollPayload never fabricates poll_id from real Zalo msg_id on unstructured Sync V2 poll rows or plain text", () => {
  // Real Sync V2 row stored without `teza-poll:` payload (13-digit globalMsgId != poll_id)
  const sync2VoteNotice = makeMsg({
    msg_id: "8494552441377",
    msg_type: "chat.poll",
    text: "Lưu Văn Tài tham gia cuộc bình chọn: Đăng ký tham dự khóa học",
    attachment_name: null,
  });
  assert.equal(isPollMessage(sync2VoteNotice), false);
  assert.equal(parsePollPayload(sync2VoteNotice), null);

  // Plain text message starting with "Bình chọn:" must NOT be mistaken for an interactive poll
  const plainText = makeMsg({
    msg_id: "8580142450742",
    msg_type: "webchat",
    text: "Bình chọn: tối nay ăn gì?",
    attachment_name: null,
  });
  assert.equal(isPollMessage(plainText), false);
  assert.equal(parsePollPayload(plainText), null);

  // Synthetic optimistic poll IDs (`poll-<id>`) still parse cleanly
  const syntheticPoll = makeMsg({
    msg_id: "poll-1201542488",
    msg_type: "chat.poll",
    text: "Bình chọn: Ăn gì trưa nay?",
    attachment_name: null,
  });
  assert.equal(isPollMessage(syntheticPoll), true);
  const parsedSyn = parsePollPayload(syntheticPoll);
  assert.ok(parsedSyn);
  assert.equal(parsedSyn?.poll_id, 1201542488);
  assert.equal(parsedSyn?.question, "Ăn gì trưa nay?");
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

test("isContactCardMessage never blindly classifies plain chat.recommended, call, or stickerset rows as contact cards", () => {
  // Plain text `chat.recommended` with no contact hints must return false
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Chào bạn, xem bài này nhé",
      attachment_url: null,
      attachment_name: null,
    }),
    false,
  );

  // `chat.recommended` with generic non-avatar Zalo OG thumbnail must return false
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Tin tức công nghệ hôm nay",
      attachment_url: "https://photo-stal-6.zdn.vn/og_thumb.jpg",
      attachment_name: "Tin tức công nghệ",
    }),
    false,
  );

  // `chat.recommended` call / receivecall / stickerset variants must return false
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Cuộc gọi đến",
      attachment_url: "https://s120-ava-talk.zadn.vn/a.jpg",
      attachment_name: "recommened.calling",
    }),
    false,
  );
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Cuộc gọi thoại",
      attachment_url: null,
      attachment_name: "recommened.receivecall",
    }),
    false,
  );
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Bộ nhãn dán mới",
      attachment_url: "https://zaloapp.com/stickerset/999",
      attachment_name: "recommened.stickerset",
    }),
    false,
  );

  // Valid legacy `chat.recommended` with Zalo avatar OR [Danh thiếp] prefix IS still recognized
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Nguyễn Minh",
      attachment_url: "https://s120-ava-talk.zadn.vn/1/2/minh.jpg",
      attachment_name: null,
    }),
    true,
  );
  assert.equal(
    isContactCardMessage({
      msg_type: "chat.recommended",
      text: "Danh thiếp: Trần Văn B (0912345678)",
      attachment_url: null,
      attachment_name: null,
    }),
    true,
  );
});

test("parseContactCardPayload extracts phone cleanly from teza-card JSON and legacy formats while keeping displayName distinct", () => {
  // Structured teza-card with phone missing from JSON rescued from text
  const jsonTextRescue = makeMsg({
    msg_id: "cc-json-1",
    msg_type: "chat.card",
    text: "Danh thiếp: Nguyễn Văn A (0912 345 678)",
    attachment_name:
      'teza-card:{"userId":"1234567890123","displayName":"Nguyễn Văn A","avatar":"https://s120-ava-talk.zadn.vn/a.jpg","phone":"","qrCodeUrl":"https://qr-talk.zdn.vn/qr.png"}',
  });
  assert.deepEqual(parseContactCardPayload(jsonTextRescue), {
    userId: "1234567890123",
    displayName: "Nguyễn Văn A",
    avatar: "https://s120-ava-talk.zadn.vn/a.jpg",
    phone: "0912345678",
    qrCodeUrl: "https://qr-talk.zdn.vn/qr.png",
  });

  // Legacy text: "Danh thiếp: Name (0912345678)"
  const legacyParen = makeMsg({
    msg_id: "cc-leg-1",
    msg_type: "chat.recommended",
    text: "Danh thiếp: Trần Văn B (0912345678)",
  });
  assert.deepEqual(parseContactCardPayload(legacyParen), {
    userId: "",
    displayName: "Trần Văn B",
    avatar: "",
    phone: "0912345678",
    qrCodeUrl: "",
  });

  // Legacy text: "SĐT: +84 912-345-678"
  const legacyLabeled = makeMsg({
    msg_id: "cc-leg-2",
    msg_type: "chat.recommended",
    text: "[Danh thiếp]\nLê Thị C\nSĐT: +84 912-345-678",
  });
  assert.deepEqual(parseContactCardPayload(legacyLabeled), {
    userId: "",
    displayName: "Lê Thị C",
    avatar: "",
    phone: "+84912345678",
    qrCodeUrl: "",
  });

  // Legacy text: standalone dotted Vietnamese phone line
  const legacyStandalone = makeMsg({
    msg_id: "cc-leg-3",
    msg_type: "chat.recommended",
    text: "[Danh thiếp]\nPhạm Văn D\n0987.654.321",
  });
  assert.deepEqual(parseContactCardPayload(legacyStandalone), {
    userId: "",
    displayName: "Phạm Văn D",
    avatar: "",
    phone: "0987654321",
    qrCodeUrl: "",
  });
});

test("phone number detection matches VN & international formats and rejects URLs, dates, timestamps, and long IDs", () => {
  assert.ok(PHONE_NUMBER_REGEX instanceof RegExp);
  assert.equal(normalizePhoneNumber("(+84) 912-345.678"), "+84912345678");
  assert.equal(normalizePhoneNumber("0912 345 678"), "0912345678");

  const positives: Array<[string, string[]]> = [
    ["Gọi 0912345678 nhé", ["0912345678"]],
    ["SĐT: 0912 345 678", ["0912345678"]],
    ["Liên hệ 0912.345.678.", ["0912345678"]],
    ["Số 0912-345-678", ["0912345678"]],
    ["Máy bàn (028) 3822 1234", ["02838221234"]],
    ["Quốc tế +84912345678 và +84 987 654 321", ["+84912345678", "+84987654321"]],
    ["(+84) 912-345-678", ["+84912345678"]],
    ["84912345678 hoặc 84 912 345 678", ["84912345678", "84912345678"]],
    ["Tổng đài 1900 1234 hoặc 1800-1090 (hoặc 1900123456)", ["19001234", "18001090", "1900123456"]],
    ["Hàn Quốc: +82 10-1234-5678", ["+821012345678"]],
    ["0912 345 678 - 0987 654 321", ["0912345678", "0987654321"]],
    ["Gọi 0912 345 678 15:00 nhé", ["0912345678"]],
    ["Tên (0912345678)", ["0912345678"]],
  ];
  for (const [sample, expected] of positives) {
    assert.deepEqual(
      findPhoneNumbersInText(sample).map((m) => m.normalized),
      expected,
      `Expected phone matches for: ${sample}`,
    );
  }

  const negatives = [
    "https://zalo.me/0912345678",
    "http://example.com/order?phone=0912345678",
    "Giờ họp 12:34:56 và 09:12:34",
    "Ngày 2026-12-01 hoặc 01-12-2026 hoặc 01.12.2026 hoặc 01/12/2026",
    "UID 4291827364512345678",
    "Mã đơn 012345678901",
    "ID dài 841234567890",
    "Mã dài 190012345678",
    "IP 192.168.1.1 và 0.123.456.789",
    "Email 0912345678@gmail.com và file 0912345678.jpg",
    "Mã 2026-0912345678",
  ];
  for (const sample of negatives) {
    assert.deepEqual(
      findPhoneNumbersInText(sample),
      [],
      `Expected NO phone matches for: ${sample}`,
    );
  }

  const mixed = splitTextWithLinksAndPhones(
    "Xem https://zalo.me/0912345678 hoặc gọi 0912 345 678 lúc 12:34:56",
  );
  assert.deepEqual(mixed, [
    { text: "Xem " },
    { text: "https://zalo.me/0912345678", url: "https://zalo.me/0912345678" },
    { text: " hoặc gọi " },
    { text: "0912 345 678", phone: "0912345678" },
    { text: " lúc 12:34:56" },
  ]);

  assert.deepEqual(splitTextPhoneNumbers("Call 1900 1234 now"), [
    { text: "Call " },
    { text: "1900 1234", phone: "19001234" },
    { text: " now" },
  ]);
});

test("phone detection handles spaced hyphens (0931 - 567 - 555) and strict VN prefixes, while copyable numbers cover >=4 digits", () => {
  const spacedSamples: Array<[string, string[]]> = [
    [
      "Có phải cứ số liền nhau thì 1-click 0967651823 to copy có phải đẹp ko",
      ["0967651823"],
    ],
    [
      "Ví dụ 0931 567 555, 0931-567-555 hay 0931 - 567 - 555 đều nhận diện được",
      ["0931567555", "0931567555", "0931567555"],
    ],
    ["Số (+84) 931 - 567 - 555 hoặc 84 931 - 567 - 555", ["+84931567555", "84931567555"]],
    ["0931 - 567 - 555 - 0987 - 654 - 321", ["0931567555", "0987654321"]],
    ["Tổng đài 1800 - 1090 và máy bàn (024) 3822 - 1234", ["18001090", "02438221234"]],
  ];
  for (const [sample, expected] of spacedSamples) {
    assert.deepEqual(
      findPhoneNumbersInText(sample).map((m) => m.normalized),
      expected,
      `Expected phone matches for: ${sample}`,
    );
  }

  // Non-VN invalid 01/04/06 prefixes must NOT be highlighted as phones,
  // but ARE still copyable numeric sequences (>= 4 digits).
  assert.deepEqual(findPhoneNumbersInText("Mã nội bộ 0112233445 và 0412345678"), []);
  assert.deepEqual(
    findCopyableNumbersInText("Mã nội bộ 0112233445 và 0412345678").map((m) => m.normalized),
    ["0112233445", "0412345678"],
  );

  // Copyable numbers >= 4 digits preserve raw (for Ctrl+Right-click) & normalized (for Right-click menu).
  const copyHits = findCopyableNumbersInText(
    "OTP 4829, STK 1903 4567 8901 23, mã 1234 - 5678, tiền 1.500.000, ít 123",
  );
  assert.deepEqual(
    copyHits.map((m) => ({ raw: m.raw, normalized: m.normalized })),
    [
      { raw: "4829", normalized: "4829" },
      { raw: "1903 4567 8901 23", normalized: "19034567890123" },
      { raw: "1234 - 5678", normalized: "12345678" },
      { raw: "1.500.000", normalized: "1500000" },
    ],
  );

  // Dates, times, IPv4, URLs, and word-glued numbers are excluded from copyable numbers.
  const excluded = [
    "Ngày 2026-12-04 hoặc 04/12/2026 hoặc 04.12.2026",
    "Lúc 14:12 và 09:30:45",
    "IP 192.168.1.1",
    "https://example.com/12345678",
    "order_123456 và abc9876",
  ];
  for (const sample of excluded) {
    assert.deepEqual(
      findCopyableNumbersInText(sample),
      [],
      `Expected NO copyable number matches for: ${sample}`,
    );
  }

  // Combined splitter marks valid phones with both `phone` and `copyableNumber`,
  // and non-phone >=4 digit numbers with `copyableNumber` only.
  const combined = splitTextPhonesAndCopyableNumbers(
    "Gọi 0931 - 567 - 555 gửi OTP 4829 lúc 15:00",
  );
  assert.deepEqual(combined, [
    { text: "Gọi " },
    {
      text: "0931 - 567 - 555",
      phone: "0931567555",
      copyableNumber: { raw: "0931 - 567 - 555", normalized: "0931567555" },
    },
    { text: " gửi OTP " },
    {
      text: "4829",
      copyableNumber: { raw: "4829", normalized: "4829" },
    },
    { text: " lúc 15:00" },
  ]);
});
