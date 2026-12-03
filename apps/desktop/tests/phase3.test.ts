import test from "node:test";
import assert from "node:assert/strict";
import type { QuickMessageItemDto, ThreadDto } from "../src/types.ts";
import {
  applyQuickMessageSelection,
  detectSlashQuery,
  filterQuickMessages,
  getQuickMessageImageUrl,
  MAX_QUICK_MESSAGE_KEYWORD_LEN,
  MAX_QUICK_MESSAGE_TITLE_LEN,
  normalizeQuickMessageKeyword,
  validateQuickMessageInput,
} from "../src/utils/quickMessages.ts";
import { formatTtlLabel, formatTtlRemaining, TTL_PRESETS } from "../src/utils/ttl.ts";
import {
  formatIsoDateToSdob,
  isValidIsoDate,
  parseSdobToIsoDate,
} from "../src/utils/profileDate.ts";
import { createChatStore } from "../src/stores/chatStore.ts";
import { searchSettingsEntries } from "../src/utils/settingsSearch.ts";
import { vi } from "../src/i18n/vi.ts";
import { en } from "../src/i18n/en.ts";
import { ko } from "../src/i18n/ko.ts";
import type { TranslationKey } from "../src/i18n/vi.ts";

function makeQuickMsg(
  id: number,
  keyword: string,
  title: string,
  mediaUrls?: Partial<{
    hd_url: string;
    normal_url: string;
    raw_url: string;
    thumb_url: string;
    preview_thumb: string;
  }>,
): QuickMessageItemDto {
  return {
    id,
    keyword,
    title,
    msg_type: mediaUrls ? 1 : 0,
    created_time: 1_700_000_000_000,
    last_modified: 1_700_000_000_000,
    media_items: mediaUrls ? [{ type: 1, ...mediaUrls }] : [],
  };
}

test("detectSlashQuery triggers at start of draft or start of line and ignores mid-text/spaces/paths", () => {
  // Start of draft
  assert.deepEqual(detectSlashQuery("/", 1), {
    active: true,
    query: "",
    startIndex: 0,
    endIndex: 1,
  });
  assert.deepEqual(detectSlashQuery("/chao", 5), {
    active: true,
    query: "chao",
    startIndex: 0,
    endIndex: 5,
  });

  // Caret in the middle of the /token extends endIndex over token
  assert.deepEqual(detectSlashQuery("/chao ban", 3), {
    active: true,
    query: "ch",
    startIndex: 0,
    endIndex: 5,
  });
  assert.deepEqual(detectSlashQuery("/chao ban", 5), {
    active: true,
    query: "chao",
    startIndex: 0,
    endIndex: 5,
  });

  // Start of a second line
  const multiLine = "Xin chào\n/diachi";
  assert.deepEqual(detectSlashQuery(multiLine, multiLine.length), {
    active: true,
    query: "diachi",
    startIndex: 9,
    endIndex: multiLine.length,
  });

  // Vietnamese Unicode characters (NFC and NFD)
  assert.deepEqual(detectSlashQuery("/địa", 4), {
    active: true,
    query: "địa",
    startIndex: 0,
    endIndex: 4,
  });
  const nfdSlash = "/cha\u0300o";
  assert.deepEqual(detectSlashQuery(nfdSlash, nfdSlash.length), {
    active: true,
    query: "cha\u0300o",
    startIndex: 0,
    endIndex: nfdSlash.length,
  });

  // Non-trigger cases: empty, caret at 0, spaces after slash, mid-text, URLs, double slash / paths
  assert.equal(detectSlashQuery("", 0), null);
  assert.equal(detectSlashQuery("/chao", 0), null);
  assert.equal(detectSlashQuery("/chao ban", 6), null);
  assert.equal(detectSlashQuery("/ chao", 6), null);
  assert.equal(detectSlashQuery("hello /chao", 11), null);
  assert.equal(detectSlashQuery("https://zalo.me/abc", 19), null);
  assert.equal(detectSlashQuery("//comment", 9), null);
  assert.equal(detectSlashQuery("/usr/bin", 8), null);
});

test("applyQuickMessageSelection replaces matched /query token cleanly", () => {
  const match = detectSlashQuery("Dòng 1\n/stk nhé", 11);
  assert.ok(match);
  const res = applyQuickMessageSelection("Dòng 1\n/stk nhé", match, "VCB 0123456789");
  assert.equal(res.text, "Dòng 1\nVCB 0123456789 nhé");
  assert.equal(res.caretPos, "Dòng 1\nVCB 0123456789".length);
});

test("filterQuickMessages performs accent-insensitive %% search and ranks exact > prefix > substring > title", () => {
  const items: QuickMessageItemDto[] = [
    makeQuickMsg(1, "other", "Xin chào bạn, chúc ngày mới vui vẻ"),
    makeQuickMsg(2, "xinchao", "Lời chào đầy đủ"),
    makeQuickMsg(3, "chaoban", "Chào bạn thân mến"),
    makeQuickMsg(4, "chào", "Chào ngắn gọn"),
    makeQuickMsg(5, "địa_chỉ", "123 Nguyễn Huệ, Quận 1, TP.HCM"),
  ];

  // Empty or slash-only returns original list
  assert.deepEqual(
    filterQuickMessages(items, "").map((x) => x.id),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    filterQuickMessages(items, "/").map((x) => x.id),
    [1, 2, 3, 4, 5],
  );

  // Ranking for "chao": exact ("chào") > prefix ("chaoban") > substring ("xinchao") > title ("other")
  assert.deepEqual(
    filterQuickMessages(items, "chao").map((x) => x.id),
    [4, 3, 2, 1],
  );
  // Leading slash in query is stripped
  assert.deepEqual(
    filterQuickMessages(items, "/chao").map((x) => x.id),
    [4, 3, 2, 1],
  );

  // Accent-insensitive Vietnamese %% search on keyword (`đ`/`Đ` + diacritics) & body
  assert.deepEqual(
    filterQuickMessages(items, "diachi").map((x) => x.id),
    [5],
  );
  assert.deepEqual(
    filterQuickMessages(items, "nguyen hue").map((x) => x.id),
    [5],
  );
  assert.deepEqual(filterQuickMessages(items, "khongtontai"), []);
});

test("quick message input validation and media URL selection enforce limits", () => {
  assert.equal(normalizeQuickMessageKeyword("  ///chao "), "chao");

  assert.deepEqual(validateQuickMessageInput("  /chao ", "Xin chào", false), {
    ok: true,
    keyword: "chao",
    title: "Xin chào",
  });
  assert.deepEqual(validateQuickMessageInput("   ", "Hi", false), {
    ok: false,
    reason: "empty_keyword",
  });
  assert.deepEqual(validateQuickMessageInput("xin chao", "Hi", false), {
    ok: false,
    reason: "keyword_has_space",
  });
  assert.deepEqual(
    validateQuickMessageInput("a".repeat(MAX_QUICK_MESSAGE_KEYWORD_LEN + 1), "Hi", false),
    { ok: false, reason: "keyword_too_long" },
  );
  assert.deepEqual(validateQuickMessageInput("anh", "   ", false), {
    ok: false,
    reason: "empty_body",
  });
  // Empty body IS allowed when a photo is attached
  assert.deepEqual(validateQuickMessageInput("anh", "   ", true), {
    ok: true,
    keyword: "anh",
    title: "",
  });
  assert.deepEqual(
    validateQuickMessageInput("long", "x".repeat(MAX_QUICK_MESSAGE_TITLE_LEN + 1), false),
    { ok: false, reason: "body_too_long" },
  );

  const imgItem = makeQuickMsg(10, "menu", "Menu hôm nay", {
    thumb_url: "https://cdn.example/thumb.jpg",
    normal_url: "https://cdn.example/normal.jpg",
    hd_url: "https://cdn.example/hd.jpg",
  });
  assert.equal(getQuickMessageImageUrl(imgItem), "https://cdn.example/hd.jpg");
  assert.equal(getQuickMessageImageUrl(makeQuickMsg(11, "txt", "Only text")), null);
});

test("TTL_PRESETS, formatTtlLabel, and formatTtlRemaining format durations cleanly across vi/en/ko", () => {
  assert.deepEqual(
    [...TTL_PRESETS],
    [0, 3_600_000, 86_400_000, 604_800_000, 1_209_600_000, 2_592_000_000],
  );

  assert.equal(formatTtlLabel(0, "vi"), "Tắt");
  assert.equal(formatTtlLabel(0, "en"), "Off");
  assert.equal(formatTtlLabel(0, "ko"), "꺼짐");

  assert.equal(formatTtlLabel(3_600_000, "vi"), "1 giờ");
  assert.equal(formatTtlLabel(3_600_000, "en", false), "1 hour");
  assert.equal(formatTtlLabel(3_600_000, "en", true), "1h");
  assert.equal(formatTtlLabel(86_400_000, "vi"), "1 ngày");
  assert.equal(formatTtlLabel(86_400_000, "en", true), "1d");
  assert.equal(formatTtlLabel(604_800_000, "en", false), "7 days");
  assert.equal(formatTtlLabel(604_800_000, "en", true), "7d");
  assert.equal(formatTtlLabel(1_209_600_000, "vi"), "14 ngày");
  assert.equal(formatTtlLabel(2_592_000_000, "ko"), "30일");

  const baseTs = 1_700_000_000_000;
  // Expired
  assert.equal(formatTtlRemaining(baseTs, 3_600_000, baseTs + 3_600_000, "vi"), "Đã hết hạn");
  assert.equal(formatTtlRemaining(baseTs, 3_600_000, baseTs + 4_000_000, "en"), "Expired");
  // Under 1 minute
  assert.equal(formatTtlRemaining(baseTs, 3_600_000, baseTs + 3_570_000, "en"), "< 1m");
  assert.equal(formatTtlRemaining(baseTs, 3_600_000, baseTs + 3_570_000, "vi"), "Dưới 1 phút");
  // Minutes remaining
  assert.equal(formatTtlRemaining(baseTs, 3_600_000, baseTs + 3_000_000, "en"), "10m");
  // Hours + minutes remaining
  assert.equal(
    formatTtlRemaining(baseTs, 86_400_000, baseTs + 86_400_000 - (2 * 3_600_000 + 30 * 60_000), "en"),
    "2h 30m",
  );
  // Days + hours remaining (also test seconds timestamp normalization)
  const baseTsSec = Math.floor(baseTs / 1000);
  assert.equal(
    formatTtlRemaining(baseTsSec, 604_800_000, baseTs + 86_400_000, "vi"),
    "6 ngày",
  );
  assert.equal(
    formatTtlRemaining(baseTs, 604_800_000, baseTs + 86_400_000 + 12 * 3_600_000, "en"),
    "5d 12h",
  );
});

test("parseSdobToIsoDate and formatIsoDateToSdob convert DD/MM/YYYY <-> YYYY-MM-DD and reject invalid dates", () => {
  // DD/MM/YYYY -> YYYY-MM-DD
  assert.equal(parseSdobToIsoDate("15/08/1995"), "1995-08-15");
  assert.equal(parseSdobToIsoDate("5/8/1995"), "1995-08-05");
  assert.equal(parseSdobToIsoDate("01-01-2000"), "2000-01-01");
  assert.equal(parseSdobToIsoDate("29/02/2000"), "2000-02-29"); // leap year

  // YYYY-MM-DD passthrough & normalization
  assert.equal(parseSdobToIsoDate("1995-08-15"), "1995-08-15");
  assert.equal(parseSdobToIsoDate("1995/8/5"), "1995-08-05");

  // Invalid / masked / empty
  assert.equal(parseSdobToIsoDate(""), "");
  assert.equal(parseSdobToIsoDate(null), "");
  assert.equal(parseSdobToIsoDate("Không hiển thị"), "");
  assert.equal(parseSdobToIsoDate("--/--/----"), "");
  assert.equal(parseSdobToIsoDate("29/02/1999"), ""); // non-leap year
  assert.equal(parseSdobToIsoDate("31/04/1995"), ""); // April has 30 days
  assert.equal(parseSdobToIsoDate("15/13/1995"), ""); // month 13

  // Round-trip YYYY-MM-DD -> DD/MM/YYYY
  assert.equal(formatIsoDateToSdob("1995-08-15"), "15/08/1995");
  assert.equal(formatIsoDateToSdob("2000-02-29"), "29/02/2000");
  assert.equal(formatIsoDateToSdob("1999-02-29"), "");
  assert.equal(formatIsoDateToSdob("15/08/1995"), "");

  assert.equal(isValidIsoDate("1995-08-15"), true);
  assert.equal(isValidIsoDate("15/08/1995"), false);
  assert.equal(isValidIsoDate("1999-02-29"), false);
});

test("chatStore patchThread updates ttl_ms in place and settingsSearch indexes Phase 3 entries", () => {
  const store = createChatStore();
  const thread: ThreadDto = {
    id: "u-100",
    title: "Nguyễn An",
    avatar: "",
    kind: "direct",
    last_preview: "Hi",
    last_ts: 1_700_000_000_000,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    ttl_ms: 0,
  };
  store.setThreads([thread]);
  assert.equal(store.patchThread("u-100", { ttl_ms: 86_400_000 }), true);
  assert.equal(store.getThreadById("u-100")?.ttl_ms, 86_400_000);

  const tVi = (k: TranslationKey) => vi[k];
  const tEn = (k: TranslationKey) => en[k];
  const tKo = (k: TranslationKey) => ko[k];

  const privacyHitsVi = searchSettingsEntries("quyen rieng tu", tVi);
  assert.equal(privacyHitsVi[0]?.entry.tab, "zalo-privacy");
  const privacyHitsEn = searchSettingsEntries("zalo privacy", tEn);
  assert.equal(privacyHitsEn[0]?.entry.tab, "zalo-privacy");
  const qmHitsVi = searchSettingsEntries("tin nhan nhanh", tVi);
  assert.equal(qmHitsVi[0]?.entry.id, "appearance-quick-messages");
  const qmHitsKo = searchSettingsEntries("빠른 메시지", tKo);
  assert.equal(qmHitsKo[0]?.entry.id, "appearance-quick-messages");
});
