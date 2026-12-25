import assert from "node:assert/strict";
import test from "node:test";
import { computeUpcomingBirthdays, formatBirthdayDayMonth, parseBirthdayMonthDay } from "../src/utils/birthdays.ts";
import type { ThreadDto } from "../src/types.ts";

function makeDirect(id: string, title: string, birthday_sdob = ""): ThreadDto {
  return {
    id,
    title,
    avatar: "",
    kind: "direct",
    last_preview: "",
    last_ts: 1,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    birthday_sdob,
  };
}

test("parseBirthdayMonthDay parses full, short, DD-MM, and ISO dates while rejecting masked and invalid dates", () => {
  assert.deepEqual(parseBirthdayMonthDay("24/12/1995"), { month: 12, day: 24, year: 1995 });
  assert.deepEqual(parseBirthdayMonthDay("05/01"), { month: 1, day: 5, year: null });
  assert.deepEqual(parseBirthdayMonthDay("15-05"), { month: 5, day: 15, year: null });
  assert.deepEqual(parseBirthdayMonthDay("05-08"), { month: 8, day: 5, year: null });
  assert.deepEqual(parseBirthdayMonthDay("05-24"), { month: 5, day: 24, year: null });
  assert.deepEqual(parseBirthdayMonthDay("1992-02-29"), { month: 2, day: 29, year: 1992 });
  assert.equal(parseBirthdayMonthDay("31/02"), null);
  assert.equal(parseBirthdayMonthDay("29/02/2025"), null);
  assert.equal(parseBirthdayMonthDay("**/**/****"), null);
  assert.equal(parseBirthdayMonthDay("••/••/••••"), null);
  assert.equal(formatBirthdayDayMonth({ month: 5, day: 8, year: null }), "08/05");
});

test("computeUpcomingBirthdays handles today, year boundary, leap day, and custom note override", () => {
  const now = new Date(2026, 11, 28, 9, 0, 0);
  const threads: ThreadDto[] = [
    makeDirect("u1", "Anh Tú", "28/12/1990"),
    makeDirect("u2", "Chị Lan", "02/01"),
    makeDirect("u3", "Minh", "**/**/****"),
    makeDirect("u4", "Xa", "20/05/1995"),
  ];
  const notes = [{ thread_id: "u3", birthday_md: "30/12", note: "Tặng quà", updated_ts: 1 }];
  const res = computeUpcomingBirthdays(threads, notes, now, 7);
  assert.equal(res.today.length, 1);
  assert.equal(res.today[0].thread.id, "u1");
  assert.ok(res.birthdayTodayIds.has("u1"));
  assert.equal(res.upcoming.length, 2);
  assert.equal(res.upcoming[0].thread.id, "u3");
  assert.equal(res.upcoming[0].daysUntil, 2);
  assert.equal(res.upcoming[1].thread.id, "u2");
  assert.equal(res.upcoming[1].daysUntil, 5);

  const febNow = new Date(2026, 1, 27, 9, 0, 0);
  const leapRes = computeUpcomingBirthdays([makeDirect("u5", "Leap", "29/02/2000")], [], febNow, 5);
  assert.equal(leapRes.upcoming.length, 1);
  assert.equal(leapRes.upcoming[0].daysUntil, 1);
});
