import type { ContactBirthdayNoteDto, ThreadDto } from "../types.ts";

export interface ParsedBirthday {
  month: number;
  day: number;
  year: number | null;
}

export interface BirthdayReminderItem {
  thread: ThreadDto;
  month: number;
  day: number;
  year: number | null;
  daysUntil: number;
  nextDate: Date;
  note: string;
  isCustom: boolean;
}

export interface BirthdaySummary {
  today: BirthdayReminderItem[];
  upcoming: BirthdayReminderItem[];
  birthdayTodayIds: Set<string>;
}

const DISMISS_KEY_PREFIX = "teza.birthdayBanner.dismissed.";

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isValidDayForMonth(month: number, day: number, year: number | null): boolean {
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const refYear = year ?? 2000;
  const maxDay =
    month === 2
      ? isLeapYear(refYear)
        ? 29
        : 28
      : [4, 6, 9, 11].includes(month)
        ? 30
        : 31;
  return day <= maxDay;
}

export function formatBirthdayDayMonth(parsed: ParsedBirthday): string {
  return `${String(parsed.day).padStart(2, "0")}/${String(parsed.month).padStart(2, "0")}`;
}

export function parseBirthdayMonthDay(raw: string | null | undefined): ParsedBirthday | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("*") || trimmed.includes("•")) return null;

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isValidDayForMonth(month, day, year)) {
      return { month, day, year };
    }
    return null;
  }

  const slashParts = trimmed.split("/");
  if (slashParts.length === 3) {
    const day = Number(slashParts[0]);
    const month = Number(slashParts[1]);
    const year = Number(slashParts[2]);
    const validYear = Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null;
    if (isValidDayForMonth(month, day, validYear)) {
      return {
        month,
        day,
        year: validYear,
      };
    }
    return null;
  }
  if (slashParts.length === 2) {
    const day = Number(slashParts[0]);
    const month = Number(slashParts[1]);
    if (isValidDayForMonth(month, day, null)) {
      return { month, day, year: null };
    }
    return null;
  }

  const dashMd = /^(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (dashMd) {
    const first = Number(dashMd[1]);
    const second = Number(dashMd[2]);
    const isMmDdFallback = first >= 1 && first <= 12 && second > 12 && second <= 31;
    const day = isMmDdFallback ? second : first;
    const month = isMmDdFallback ? first : second;
    if (isValidDayForMonth(month, day, null)) {
      return { month, day, year: null };
    }
  }
  return null;
}

function nextOccurrenceDate(month: number, day: number, todayStart: Date): Date {
  const curYear = todayStart.getFullYear();
  const build = (yr: number) => {
    const safeDay = month === 2 && day === 29 && !isLeapYear(yr) ? 28 : day;
    return new Date(yr, month - 1, safeDay, 0, 0, 0, 0);
  };
  let cand = build(curYear);
  if (cand.getTime() < todayStart.getTime()) {
    cand = build(curYear + 1);
  }
  return cand;
}

export function computeUpcomingBirthdays(
  threads: readonly ThreadDto[],
  customNotes: readonly ContactBirthdayNoteDto[],
  nowDate: Date = new Date(),
  lookaheadDays = 7,
): BirthdaySummary {
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0);
  const noteMap = new Map<string, ContactBirthdayNoteDto>();
  for (const n of customNotes) {
    if (n.thread_id && n.birthday_md) {
      noteMap.set(n.thread_id.trim(), n);
    }
  }

  const today: BirthdayReminderItem[] = [];
  const upcoming: BirthdayReminderItem[] = [];
  const birthdayTodayIds = new Set<string>();

  for (const th of threads) {
    if (th.kind !== "direct" || th.is_hidden || th.is_archived) continue;
    const custom = noteMap.get(th.id);
    const parsed = custom
      ? parseBirthdayMonthDay(custom.birthday_md)
      : parseBirthdayMonthDay(th.birthday_sdob);
    if (!parsed) continue;

    const nextDate = nextOccurrenceDate(parsed.month, parsed.day, todayStart);
    const daysUntil = Math.round((nextDate.getTime() - todayStart.getTime()) / 86_400_000);
    if (daysUntil < 0 || daysUntil > lookaheadDays) continue;

    const item: BirthdayReminderItem = {
      thread: th,
      month: parsed.month,
      day: parsed.day,
      year: parsed.year,
      daysUntil,
      nextDate,
      note: custom?.note ?? "",
      isCustom: Boolean(custom),
    };
    if (daysUntil === 0) {
      today.push(item);
      birthdayTodayIds.add(th.id);
    } else {
      upcoming.push(item);
    }
  }

  today.sort((a, b) => a.thread.title.localeCompare(b.thread.title));
  upcoming.sort((a, b) => a.daysUntil - b.daysUntil || a.thread.title.localeCompare(b.thread.title));
  return { today, upcoming, birthdayTodayIds };
}

export function getBirthdayScheduleTimestamp(nextDate: Date, hour = 8, minute = 0): number {
  const dt = new Date(
    nextDate.getFullYear(),
    nextDate.getMonth(),
    nextDate.getDate(),
    hour,
    minute,
    0,
    0,
  );
  return dt.getTime();
}

function todayStorageKey(nowDate: Date = new Date()): string {
  const y = nowDate.getFullYear();
  const m = String(nowDate.getMonth() + 1).padStart(2, "0");
  const d = String(nowDate.getDate()).padStart(2, "0");
  return `${DISMISS_KEY_PREFIX}${y}-${m}-${d}`;
}

export function isBirthdayBannerDismissedToday(nowDate: Date = new Date()): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(todayStorageKey(nowDate)) === "1";
  } catch {
    return false;
  }
}

export function dismissBirthdayBannerForToday(nowDate: Date = new Date()): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(todayStorageKey(nowDate), "1");
    }
  } catch {
  }
}
