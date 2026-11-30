import test from "node:test";
import assert from "node:assert/strict";
import type { MessageDto } from "../src/types.ts";
import {
  extractAvailableMessageDays,
  findMessageForLocalDate,
  findUnreadMentionMessageIds,
  formatCornerBadgeCount,
  formatLocalInputDate,
  messageMentionsCurrentUser,
  parseLocalDateToStartMs,
} from "../src/utils/chatNavigation.ts";

function mkMsg(partial: Partial<MessageDto> & { msg_id: string; ts: number }): MessageDto {
  return {
    thread_id: "g-1",
    sender_id: "u-other",
    sender_name: "An",
    text: "hello",
    msg_type: "chat.text",
    is_outgoing: false,
    is_recalled: false,
    is_pinned: false,
    quote: null,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    ...partial,
  };
}

test("extractAvailableMessageDays groups messages chronologically by local calendar day", () => {
  const d1a = new Date(2026, 4, 10, 9, 0, 0).getTime();
  const d1b = new Date(2026, 4, 10, 18, 30, 0).getTime();
  const d2a = new Date(2026, 4, 12, 8, 15, 0).getTime();
  const days = extractAvailableMessageDays([
    mkMsg({ msg_id: "m1", ts: d1a }),
    mkMsg({ msg_id: "m2", ts: d1b }),
    mkMsg({ msg_id: "m3", ts: d2a }),
  ]);
  assert.equal(days.length, 2);
  assert.equal(days[0].firstMsgId, "m1");
  assert.equal(days[0].count, 2);
  assert.equal(days[1].firstMsgId, "m3");
  assert.equal(days[1].count, 1);
  assert.equal(formatLocalInputDate(d1a), "2026-05-10");
  assert.equal(formatLocalInputDate(d2a), "2026-05-12");
});

test("parseLocalDateToStartMs validates dates and findMessageForLocalDate matches exact and nearest", () => {
  assert.equal(parseLocalDateToStartMs("invalid"), null);
  assert.equal(parseLocalDateToStartMs("2026-02-31"), null);
  const start = parseLocalDateToStartMs("2026-05-11");
  assert.ok(start !== null && start > 0);

  const m1 = mkMsg({ msg_id: "m1", ts: new Date(2026, 4, 10, 12, 0).getTime() });
  const m2 = mkMsg({ msg_id: "m2", ts: new Date(2026, 4, 12, 12, 0).getTime() });
  assert.equal(findMessageForLocalDate([m1, m2], "2026-05-10")?.msg_id, "m1");
  assert.equal(findMessageForLocalDate([m1, m2], "2026-05-11", false), null);
  assert.equal(findMessageForLocalDate([m1, m2], "2026-05-11", true)?.msg_id, "m2");
  assert.equal(findMessageForLocalDate([m1, m2], "2026-05-20", true)?.msg_id, "m2");
});

test("messageMentionsCurrentUser detects accented/unaccented user names and @all while ignoring emails and outgoing", () => {
  assert.equal(
    messageMentionsCurrentUser(
      mkMsg({ msg_id: "1", ts: 1, text: "Nhờ @Nguyễn Văn Bình xem giúp PR này" }),
      { myUid: "u-me", myName: "Nguyễn Văn Bình" },
    ),
    true,
  );
  assert.equal(
    messageMentionsCurrentUser(
      mkMsg({ msg_id: "2", ts: 2, text: "Hi @nguyen van binh check this" }),
      { myUid: "u-me", myName: "Nguyễn Văn Bình" },
    ),
    true,
  );
  assert.equal(
    messageMentionsCurrentUser(
      mkMsg({ msg_id: "3", ts: 3, text: "@Tất cả họp lúc 14h nhé!" }),
      { myUid: "u-me", myName: "Bình" },
    ),
    true,
  );
  // Email address must NOT false-positive as @all or @name
  assert.equal(
    messageMentionsCurrentUser(
      mkMsg({ msg_id: "4", ts: 4, text: "contact sales@all.com or test@binh.vn" }),
      { myUid: "u-me", myName: "Bình" },
    ),
    false,
  );
  // Outgoing or recalled messages never trigger unread mention badge
  assert.equal(
    messageMentionsCurrentUser(
      mkMsg({ msg_id: "5", ts: 5, text: "@all", is_outgoing: true }),
      { myUid: "u-me", myName: "Bình" },
    ),
    false,
  );
  assert.equal(
    messageMentionsCurrentUser(
      mkMsg({ msg_id: "6", ts: 6, text: "@all", is_recalled: true }),
      { myUid: "u-me", myName: "Bình" },
    ),
    false,
  );
});

test("findUnreadMentionMessageIds respects watermark, live extra unread IDs, and visited exclusions", () => {
  const msgs = [
    mkMsg({ msg_id: "old", ts: 1000, text: "@Bình tin cũ đã đọc" }),
    mkMsg({ msg_id: "u1", ts: 2000, text: "chào @Bình nhé" }),
    mkMsg({ msg_id: "u2", ts: 3000, text: "tin thường" }),
    mkMsg({ msg_id: "u3", ts: 4000, text: "@all kiểm tra server" }),
  ];

  const found = findUnreadMentionMessageIds(msgs, {
    myUid: "u-me",
    myName: "Bình",
    unreadWatermarkTs: 1500,
    unreadCount: 3,
    visitedIds: new Set(["u1"]),
  });
  assert.deepEqual(found, ["u3"]);

  const liveOnly = findUnreadMentionMessageIds(msgs, {
    myUid: "u-me",
    myName: "Bình",
    unreadWatermarkTs: 5000,
    unreadCount: 0,
    extraUnreadIds: new Set(["u3"]),
  });
  assert.deepEqual(liveOnly, ["u3"]);

  assert.equal(formatCornerBadgeCount(0), "");
  assert.equal(formatCornerBadgeCount(7), "7");
  assert.equal(formatCornerBadgeCount(120), "99+");
});
