import test from "node:test";
import assert from "node:assert/strict";
import {
  compareThreadSearchRank,
  extractKoreanChoseong,
  filterThreadsBySearchQuery,
  isImeComposingEvent,
  isKoreanChoseongQuery,
  looksLikeInternationalPhoneQuery,
  matchesSearchQuery,
  normalizeForSearch,
  scoreSearchMatch,
} from "../src/utils/searchNormalize.ts";

test("normalizeForSearch strips Vietnamese/Latin diacritics without decomposing Hangul or Kana", () => {
  assert.equal(normalizeForSearch("Nguyễn Văn Minh"), "nguyen van minh");
  assert.equal(normalizeForSearch("Đà Nẵng — ĐỨC DŨNG"), "da nang — duc dung");

  // NFD Vietnamese normalizes identically to NFC Vietnamese
  const nfdVi = "Nguy\u0065\u0302\u0303n Va\u0306n \u0110u\u031B\u0301c";
  assert.equal(normalizeForSearch(nfdVi), "nguyen van duc");

  // NFC Hangul stays intact as NFC syllables (never decomposed into Jamo)
  assert.equal(normalizeForSearch("김민수 부장님"), "김민수 부장님");
  assert.equal(normalizeForSearch("안").length, 1);
  assert.notEqual(normalizeForSearch("안"), normalizeForSearch("아"));
  assert.equal(normalizeForSearch("안").includes(normalizeForSearch("아")), false);

  // NFD Hangul Jamo composes cleanly to canonical NFC Hangul
  const nfdHangul = "\u1112\u1161\u11AB\u1100\u1173\u11AF"; // 한글
  assert.equal(normalizeForSearch(nfdHangul), "한글");
  assert.equal(normalizeForSearch(nfdHangul).length, 2);

  // Japanese Kana dakuten/handakuten stay intact
  assert.equal(normalizeForSearch("がぎぐ パピプ"), "がぎぐ パピプ");

  // Mixed Korean + Vietnamese + English
  assert.equal(normalizeForSearch("Team 회의 Báo Cáo"), "team 회의 bao cao");
  assert.equal(normalizeForSearch(""), "");

  // Whitespace normalization (leading/trailing, repeated spaces, tabs, NBSP)
  assert.equal(normalizeForSearch("  Trần   Minh  "), "tran minh");
  assert.equal(normalizeForSearch("Đào\u00A0\tNụ\n"), "dao nu");
  assert.equal(normalizeForSearch("   \t\n  "), "");

  // Eth lookalike `Ð`/`ð` (U+00D0/U+00F0) from legacy fonts folds to `d` just like `Đ`/`đ`
  assert.equal(normalizeForSearch("Ðào Nụ — ðức"), "dao nu — duc");
});

test("normalizeForSearch folds every Vietnamese diacritic vowel and đ/Đ identically in NFC and NFD", () => {
  const groups: readonly [string, string][] = [
    ["áàảãạăắằẳẵặâấầẩẫậÁÀẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬ", "a"],
    ["éèẻẽẹêếềểễệÉÈẺẼẸÊẾỀỂỄỆ", "e"],
    ["íìỉĩịÍÌỈĨỊ", "i"],
    ["óòỏõọôốồổỗộơớờởỡợÓÒỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢ", "o"],
    ["úùủũụưứừửữựÚÙỦŨỤƯỨỪỬỮỰ", "u"],
    ["ýỳỷỹỵÝỲỶỸỴ", "y"],
    ["đĐðÐ", "d"],
  ];

  for (const [chars, expectedBase] of groups) {
    for (const ch of chars) {
      assert.equal(normalizeForSearch(ch), expectedBase, `NFC char ${ch}`);
      assert.equal(normalizeForSearch(ch.normalize("NFD")), expectedBase, `NFD char ${ch}`);
    }
  }
});

test("extractKoreanChoseong and isKoreanChoseongQuery handle all 19 consonants, NFD, and non-choseong inputs", () => {
  assert.equal(extractKoreanChoseong("김민수"), "ㄱㅁㅅ");
  assert.equal(extractKoreanChoseong("회의실"), "ㅎㅇㅅ");
  assert.equal(extractKoreanChoseong("회의실에서 만나요"), "ㅎㅇㅅㅇㅅ ㅁㄴㅇ");
  assert.equal(extractKoreanChoseong("김민수 부장님"), "ㄱㅁㅅ ㅂㅈㄴ");

  // All 19 modern initial consonants in Unicode order
  assert.equal(
    extractKoreanChoseong("가까나다따라마바빠사싸아자짜차카타파하"),
    "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ",
  );

  // NFD Hangul composes before extraction
  const nfdHangul = "\u1112\u1161\u11AB\u1100\u1173\u11AF"; // 한글
  assert.equal(extractKoreanChoseong(nfdHangul), "ㅎㄱ");

  // Non-Hangul chars are preserved in place
  assert.equal(extractKoreanChoseong("김민수 (PM) 2026"), "ㄱㅁㅅ (PM) 2026");
  assert.equal(extractKoreanChoseong(""), "");

  // Choseong query detection
  assert.equal(isKoreanChoseongQuery("ㄱㅁㅅ"), true);
  assert.equal(isKoreanChoseongQuery("ㅎㅇ"), true);
  assert.equal(isKoreanChoseongQuery("ㄱㅁㅅ ㅂㅈ"), true);
  assert.equal(isKoreanChoseongQuery("ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"), true);

  assert.equal(isKoreanChoseongQuery(""), false);
  assert.equal(isKoreanChoseongQuery("   \t\n"), false);
  assert.equal(isKoreanChoseongQuery("김민수"), false);
  assert.equal(isKoreanChoseongQuery("ㄱㅁ1"), false);
  assert.equal(isKoreanChoseongQuery("ㅏㅓㅗㅜ"), false); // vowels
  assert.equal(isKoreanChoseongQuery("ㄳ"), false); // compound jongseong
  assert.equal(isKoreanChoseongQuery("abc"), false);
});

test("matchesSearchQuery supports Vietnamese, Korean substrings, Choseong, NFD/NFC, and multi-token queries", () => {
  // Required core cases
  assert.equal(matchesSearchQuery("Nguyễn Văn Minh", "nguyen minh"), true);
  assert.equal(matchesSearchQuery("김민수 부장님", "부장"), true);
  assert.equal(matchesSearchQuery("김민수", "ㄱㅁㅅ"), true);
  assert.equal(matchesSearchQuery("회의실에서", "회의"), true);
  assert.equal(matchesSearchQuery("회의실에서", "실"), true);

  // NFD Hangul matches NFC Hangul in both directions
  const nfdHangul = "\u1112\u1161\u11AB\u1100\u1173\u11AF"; // 한글
  assert.equal(matchesSearchQuery("한글", nfdHangul), true);
  assert.equal(matchesSearchQuery(nfdHangul, "한글"), true);
  assert.equal(matchesSearchQuery(nfdHangul, "ㅎㄱ"), true);

  // No NFD Hangul false positive ("아" must NOT match "안")
  assert.equal(matchesSearchQuery("안", "아"), false);
  assert.equal(matchesSearchQuery("안녕하세요", "아녕"), false);

  // Mixed Choseong + Hangul/Latin multi-token AND
  assert.equal(matchesSearchQuery("김민수 부장님 (Dev)", "ㄱㅁㅅ 부장"), true);
  assert.equal(matchesSearchQuery("김민수 부장님 (Dev)", "ㄱㅁㅅ dev"), true);
  assert.equal(matchesSearchQuery("김민수 부장님", "ㄱㅁㅅ 과장"), false);

  // Multi-token Choseong
  assert.equal(matchesSearchQuery("김민수 부장님", "ㄱㅁㅅ ㅂㅈ"), true);
  assert.equal(matchesSearchQuery("김민수 부장님", "ㄱㅁㅅ ㅎㅇ"), false);

  // Empty / whitespace query matches all; non-empty query does not match empty haystack
  assert.equal(matchesSearchQuery("김민수", ""), true);
  assert.equal(matchesSearchQuery("김민수", "   "), true);
  assert.equal(matchesSearchQuery("", "부장"), false);
});

test("matchesSearchQuery handles Vietnamese recipient names (Tran Minh -> Trần Minh, Dao Nu -> Đào Nụ)", () => {
  // Reported ForwardModal repros and case/whitespace/token-order variants
  assert.equal(matchesSearchQuery("Trần Minh", "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "tran minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "TRAN MINH"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "  Tran   Minh  "), true);
  assert.equal(matchesSearchQuery("Trần\u00A0Minh", "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "Minh Tran"), true);
  assert.equal(matchesSearchQuery("Trần Văn Minh", "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Tran Minh", "Trần Minh"), true);

  // `đ`/`Đ` and combined tones (`Đào Nụ`, `Đức Dũng`, `Phượng`)
  assert.equal(matchesSearchQuery("Đào Nụ", "Dao Nu"), true);
  assert.equal(matchesSearchQuery("ĐÀO NỤ", "dao nu"), true);
  assert.equal(matchesSearchQuery("Đào Nụ", "  dao\tnu "), true);
  assert.equal(matchesSearchQuery("Ðào Nụ", "Dao Nu"), true);
  assert.equal(matchesSearchQuery("Nguyễn Thị Phượng", "nguyen phuong"), true);
  assert.equal(matchesSearchQuery("Phòng Kỹ Thuật — Đà Nẵng", "phong ky thuat da nang"), true);

  // Decomposed NFD Vietnamese names match accentless queries (and vice versa)
  const nfdTranMinh = "Tra\u0302\u0300n Minh";
  const nfdDaoNu = "\u0110a\u0300o Nu\u0323";
  assert.equal(matchesSearchQuery(nfdTranMinh, "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", nfdTranMinh), true);
  assert.equal(matchesSearchQuery(nfdDaoNu, "Dao Nu"), true);
  assert.equal(matchesSearchQuery("Đào Nụ", nfdDaoNu), true);

  // Non-matching Vietnamese names remain rejected
  assert.equal(matchesSearchQuery("Trần Minh", "Tran Tuan"), false);
  assert.equal(matchesSearchQuery("Đào Nụ", "Dao Anh"), false);
});

test("filterThreadsBySearchQuery filters diacritic-insensitively before applying result limit", () => {
  const filler = Array.from({ length: 50 }, (_, idx) => ({
    id: `uid-${idx + 1}`,
    title: `Liên hệ ${idx + 1}`,
  }));
  const threads = [
    ...filler,
    { id: "uid-tran-minh", title: "Trần Minh" },
    { id: "uid-dao-nu", title: "Đào Nụ" },
    { id: "uid-nhom-kd", title: "Nhóm Kinh Doanh — Đà Nẵng" },
    { id: "uid-kr-1", title: "김민수 부장님" },
  ];
  const snapshot = threads.map((t) => t.id);

  // Empty / whitespace query returns leading items up to limit without mutating input
  assert.equal(filterThreadsBySearchQuery(threads, "", 40).length, 40);
  assert.equal(filterThreadsBySearchQuery(threads, "   ", 40).length, 40);
  assert.deepEqual(
    threads.map((t) => t.id),
    snapshot,
  );

  // Deep items past the ForwardModal 40-item slice cap are still found via accentless queries
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "Tran Minh", 40).map((t) => t.title),
    ["Trần Minh"],
  );
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "Dao Nu", 40).map((t) => t.title),
    ["Đào Nụ"],
  );
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "da nang", 40).map((t) => t.title),
    ["Nhóm Kinh Doanh — Đà Nẵng"],
  );

  // Supports thread ID lookup and Korean Choseong lookup
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "uid-dao-nu", 40).map((t) => t.title),
    ["Đào Nụ"],
  );
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "ㄱㅁㅅ", 40).map((t) => t.title),
    ["김민수 부장님"],
  );

  // Non-matching query returns empty list
  assert.deepEqual(filterThreadsBySearchQuery(threads, "Khong Ton Tai", 40), []);
});

test("isImeComposingEvent detects React nativeEvent composition, DOM composition, and keyCode 229", () => {
  assert.equal(isImeComposingEvent({ nativeEvent: { isComposing: true, keyCode: 13 } }), true);
  assert.equal(isImeComposingEvent({ nativeEvent: { isComposing: false, keyCode: 229 } }), true);
  assert.equal(isImeComposingEvent({ keyCode: 229 }), true);
  assert.equal(isImeComposingEvent({ isComposing: true, keyCode: 13 }), true);

  assert.equal(isImeComposingEvent({ keyCode: 13, nativeEvent: { isComposing: false, keyCode: 13 } }), false);
  assert.equal(isImeComposingEvent({}), false);
  assert.equal(isImeComposingEvent(null), false);
  assert.equal(isImeComposingEvent(undefined), false);
});

test("looksLikeInternationalPhoneQuery accepts VN, Korea, and E.164 numbers and rejects non-phone queries", () => {
  // Vietnam
  assert.equal(looksLikeInternationalPhoneQuery("0912345678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("0912 345 678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+84 912 345 678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("84912345678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("912345678"), true);

  // Korea
  assert.equal(looksLikeInternationalPhoneQuery("+82 10-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+82-10-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+82 010-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("821012345678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("010-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("010 1234 5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("010.1234.5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("02-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("(010) 1234-5678"), true);

  // General E.164 (+<7..15 digits>)
  assert.equal(looksLikeInternationalPhoneQuery("+1 (415) 555-2671"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+81 90-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+44 20 7946 0958"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+1234567"), true); // 7 digits
  assert.equal(looksLikeInternationalPhoneQuery("+123456789012345"), true); // 15 digits

  // Reject non-phone strings
  assert.equal(looksLikeInternationalPhoneQuery(""), false);
  assert.equal(looksLikeInternationalPhoneQuery("   "), false);
  assert.equal(looksLikeInternationalPhoneQuery("2026"), false);
  assert.equal(looksLikeInternationalPhoneQuery("+123456"), false); // 6 digits < 7
  assert.equal(looksLikeInternationalPhoneQuery("+1234567890123456"), false); // 16 digits > 15
  assert.equal(looksLikeInternationalPhoneQuery("+0123456789"), false); // country code cannot start with 0
  assert.equal(looksLikeInternationalPhoneQuery("1700000000000"), false); // 13-digit ms timestamp
  assert.equal(looksLikeInternationalPhoneQuery("김민수"), false);
  assert.equal(looksLikeInternationalPhoneQuery("010-abcd-5678"), false);
  assert.equal(looksLikeInternationalPhoneQuery("123+4567890"), false);
});

test("matchesSearchQuery and scoreSearchMatch support %% substring, space-stripped, initials, and ranking", () => {
  // Mid-word %% substring match
  assert.equal(matchesSearchQuery("Nguyễn Minh Anh", "inh"), true);
  assert.equal(matchesSearchQuery("Nguyễn Văn Hùng", "ung"), true);
  // Space-stripped compact match
  assert.equal(matchesSearchQuery("Nguyễn Minh Anh", "minhanh"), true);
  assert.equal(matchesSearchQuery("Nguyễn Thị Thu Hà", "thuha"), true);
  // Initials match
  assert.equal(matchesSearchQuery("Nguyễn Văn An", "nva"), true);
  assert.equal(matchesSearchQuery("Trần Quốc Bảo", "tqb"), true);

  // Ranking: exact > prefix > word-boundary > mid-word substring > compact/initials
  const exact = scoreSearchMatch("Minh Anh", "minh anh");
  const prefix = scoreSearchMatch("Minh Anh Nguyễn", "minh anh");
  const midWord = scoreSearchMatch("Hoàng Minh Anh", "inh");
  const compact = scoreSearchMatch("Nguyễn Minh Anh", "minhanh");
  const initials = scoreSearchMatch("Nguyễn Minh Anh", "nma");
  assert.ok(exact > prefix, `expected exact (${exact}) > prefix (${prefix})`);
  assert.ok(prefix > midWord, `expected prefix (${prefix}) > midWord (${midWord})`);
  assert.ok(compact > 0, `expected compact (${compact}) > 0`);
  assert.ok(initials > 0, `expected initials (${initials}) > 0`);
  assert.equal(scoreSearchMatch("Nguyễn Văn An", "xyz"), 0);
});

test("thread search ranking prioritizes most recent interaction first while keeping title matches above preview matches", () => {
  // Even when "Nam Cu" starts with "nam" (higher prefix score 80), "HS. Nam IVI" (word match 65)
  // with a much newer last_ts MUST appear first.
  const threads = [
    { id: "old-prefix", title: "Nam Cũ 2024", last_ts: 1_700_000_000_000 },
    { id: "recent-word", title: "HS. Nam IVI", last_ts: 1_796_900_000_000 },
    { id: "mid-sub", title: "Lê Quang Nam", last_ts: 1_796_500_000_000 },
    { id: "never-chatted-exact", title: "Nam", last_ts: 0 },
  ];
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "nam").map((t) => t.id),
    ["recent-word", "mid-sub", "old-prefix", "never-chatted-exact"],
  );

  // Title-matched threads always stay above preview-only matches, and visible threads stay above hidden threads.
  const ranked = [
    { id: "preview-newest", score: 40, titleMatched: false, lastTs: 1_797_000_000_000, isHidden: false },
    { id: "hidden-recent", score: 80, titleMatched: true, lastTs: 1_796_950_000_000, isHidden: true },
    { id: "title-old", score: 100, titleMatched: true, lastTs: 1_700_000_000_000, isHidden: false },
    { id: "title-recent", score: 65, titleMatched: true, lastTs: 1_796_900_000_000, isHidden: false },
  ].sort(compareThreadSearchRank);
  assert.deepEqual(
    ranked.map((r) => r.id),
    ["title-recent", "title-old", "hidden-recent", "preview-newest"],
  );
});
