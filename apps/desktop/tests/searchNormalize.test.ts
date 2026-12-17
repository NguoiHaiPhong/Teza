import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHighlightedSearchSnippet,
  compareThreadSearchRank,
  extractKoreanChoseong,
  filterThreadsBySearchQuery,
  isImeComposingEvent,
  isKoreanChoseongQuery,
  looksLikeInternationalPhoneQuery,
  matchesContiguousSearchPhrase,
  matchesSearchQuery,
  normalizeForSearch,
  scoreSearchMatch,
} from "../src/utils/searchNormalize.ts";

test("normalizeForSearch strips Vietnamese/Latin diacritics without decomposing Hangul or Kana", () => {
  assert.equal(normalizeForSearch("Nguyễn Văn Minh"), "nguyen van minh");
  assert.equal(normalizeForSearch("Đà Nẵng — ĐỨC DŨNG"), "da nang — duc dung");

  const nfdVi = "Nguy\u0065\u0302\u0303n Va\u0306n \u0110u\u031B\u0301c";
  assert.equal(normalizeForSearch(nfdVi), "nguyen van duc");

  assert.equal(normalizeForSearch("김민수 부장님"), "김민수 부장님");
  assert.equal(normalizeForSearch("안").length, 1);
  assert.notEqual(normalizeForSearch("안"), normalizeForSearch("아"));
  assert.equal(normalizeForSearch("안").includes(normalizeForSearch("아")), false);

  const nfdHangul = "\u1112\u1161\u11AB\u1100\u1173\u11AF";
  assert.equal(normalizeForSearch(nfdHangul), "한글");
  assert.equal(normalizeForSearch(nfdHangul).length, 2);

  assert.equal(normalizeForSearch("がぎぐ パピプ"), "がぎぐ パピプ");

  assert.equal(normalizeForSearch("Team 회의 Báo Cáo"), "team 회의 bao cao");
  assert.equal(normalizeForSearch(""), "");

  assert.equal(normalizeForSearch("  Trần   Minh  "), "tran minh");
  assert.equal(normalizeForSearch("Đào\u00A0\tNụ\n"), "dao nu");
  assert.equal(normalizeForSearch("   \t\n  "), "");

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

  assert.equal(
    extractKoreanChoseong("가까나다따라마바빠사싸아자짜차카타파하"),
    "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ",
  );

  const nfdHangul = "\u1112\u1161\u11AB\u1100\u1173\u11AF";
  assert.equal(extractKoreanChoseong(nfdHangul), "ㅎㄱ");

  assert.equal(extractKoreanChoseong("김민수 (PM) 2026"), "ㄱㅁㅅ (PM) 2026");
  assert.equal(extractKoreanChoseong(""), "");

  assert.equal(isKoreanChoseongQuery("ㄱㅁㅅ"), true);
  assert.equal(isKoreanChoseongQuery("ㅎㅇ"), true);
  assert.equal(isKoreanChoseongQuery("ㄱㅁㅅ ㅂㅈ"), true);
  assert.equal(isKoreanChoseongQuery("ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"), true);

  assert.equal(isKoreanChoseongQuery(""), false);
  assert.equal(isKoreanChoseongQuery("   \t\n"), false);
  assert.equal(isKoreanChoseongQuery("김민수"), false);
  assert.equal(isKoreanChoseongQuery("ㄱㅁ1"), false);
  assert.equal(isKoreanChoseongQuery("ㅏㅓㅗㅜ"), false);
  assert.equal(isKoreanChoseongQuery("ㄳ"), false);
  assert.equal(isKoreanChoseongQuery("abc"), false);
});

test("matchesSearchQuery supports Vietnamese, Korean substrings, Choseong, NFD/NFC, and multi-token queries", () => {
  assert.equal(matchesSearchQuery("Nguyễn Văn Minh", "nguyen minh"), true);
  assert.equal(matchesSearchQuery("김민수 부장님", "부장"), true);
  assert.equal(matchesSearchQuery("김민수", "ㄱㅁㅅ"), true);
  assert.equal(matchesSearchQuery("회의실에서", "회의"), true);
  assert.equal(matchesSearchQuery("회의실에서", "실"), true);

  const nfdHangul = "\u1112\u1161\u11AB\u1100\u1173\u11AF";
  assert.equal(matchesSearchQuery("한글", nfdHangul), true);
  assert.equal(matchesSearchQuery(nfdHangul, "한글"), true);
  assert.equal(matchesSearchQuery(nfdHangul, "ㅎㄱ"), true);

  assert.equal(matchesSearchQuery("안", "아"), false);
  assert.equal(matchesSearchQuery("안녕하세요", "아녕"), false);

  assert.equal(matchesSearchQuery("김민수 부장님 (Dev)", "ㄱㅁㅅ 부장"), true);
  assert.equal(matchesSearchQuery("김민수 부장님 (Dev)", "ㄱㅁㅅ dev"), true);
  assert.equal(matchesSearchQuery("김민수 부장님", "ㄱㅁㅅ 과장"), false);

  assert.equal(matchesSearchQuery("김민수 부장님", "ㄱㅁㅅ ㅂㅈ"), true);
  assert.equal(matchesSearchQuery("김민수 부장님", "ㄱㅁㅅ ㅎㅇ"), false);

  assert.equal(matchesSearchQuery("김민수", ""), true);
  assert.equal(matchesSearchQuery("김민수", "   "), true);
  assert.equal(matchesSearchQuery("", "부장"), false);
});

test("matchesSearchQuery handles Vietnamese recipient names (Tran Minh -> Trần Minh, Dao Nu -> Đào Nụ)", () => {
  assert.equal(matchesSearchQuery("Trần Minh", "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "tran minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "TRAN MINH"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "  Tran   Minh  "), true);
  assert.equal(matchesSearchQuery("Trần\u00A0Minh", "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", "Minh Tran"), true);
  assert.equal(matchesSearchQuery("Trần Văn Minh", "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Tran Minh", "Trần Minh"), true);

  assert.equal(matchesSearchQuery("Đào Nụ", "Dao Nu"), true);
  assert.equal(matchesSearchQuery("ĐÀO NỤ", "dao nu"), true);
  assert.equal(matchesSearchQuery("Đào Nụ", "  dao\tnu "), true);
  assert.equal(matchesSearchQuery("Ðào Nụ", "Dao Nu"), true);
  assert.equal(matchesSearchQuery("Nguyễn Thị Phượng", "nguyen phuong"), true);
  assert.equal(matchesSearchQuery("Phòng Kỹ Thuật — Đà Nẵng", "phong ky thuat da nang"), true);

  const nfdTranMinh = "Tra\u0302\u0300n Minh";
  const nfdDaoNu = "\u0110a\u0300o Nu\u0323";
  assert.equal(matchesSearchQuery(nfdTranMinh, "Tran Minh"), true);
  assert.equal(matchesSearchQuery("Trần Minh", nfdTranMinh), true);
  assert.equal(matchesSearchQuery(nfdDaoNu, "Dao Nu"), true);
  assert.equal(matchesSearchQuery("Đào Nụ", nfdDaoNu), true);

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

  assert.equal(filterThreadsBySearchQuery(threads, "", 40).length, 40);
  assert.equal(filterThreadsBySearchQuery(threads, "   ", 40).length, 40);
  assert.deepEqual(
    threads.map((t) => t.id),
    snapshot,
  );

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

  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "uid-dao-nu", 40).map((t) => t.title),
    ["Đào Nụ"],
  );
  assert.deepEqual(
    filterThreadsBySearchQuery(threads, "ㄱㅁㅅ", 40).map((t) => t.title),
    ["김민수 부장님"],
  );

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
  assert.equal(looksLikeInternationalPhoneQuery("0912345678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("0912 345 678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+84 912 345 678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("84912345678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("912345678"), true);

  assert.equal(looksLikeInternationalPhoneQuery("+82 10-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+82-10-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+82 010-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("821012345678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("010-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("010 1234 5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("010.1234.5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("02-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("(010) 1234-5678"), true);

  assert.equal(looksLikeInternationalPhoneQuery("+1 (415) 555-2671"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+81 90-1234-5678"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+44 20 7946 0958"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+1234567"), true);
  assert.equal(looksLikeInternationalPhoneQuery("+123456789012345"), true);

  assert.equal(looksLikeInternationalPhoneQuery(""), false);
  assert.equal(looksLikeInternationalPhoneQuery("   "), false);
  assert.equal(looksLikeInternationalPhoneQuery("2026"), false);
  assert.equal(looksLikeInternationalPhoneQuery("+123456"), false);
  assert.equal(looksLikeInternationalPhoneQuery("+1234567890123456"), false);
  assert.equal(looksLikeInternationalPhoneQuery("+0123456789"), false);
  assert.equal(looksLikeInternationalPhoneQuery("1700000000000"), false);
  assert.equal(looksLikeInternationalPhoneQuery("김민수"), false);
  assert.equal(looksLikeInternationalPhoneQuery("010-abcd-5678"), false);
  assert.equal(looksLikeInternationalPhoneQuery("123+4567890"), false);
});

test("matchesSearchQuery and scoreSearchMatch support %% substring, space-stripped, initials, and ranking", () => {
  assert.equal(matchesSearchQuery("Nguyễn Minh Anh", "inh"), true);
  assert.equal(matchesSearchQuery("Nguyễn Văn Hùng", "ung"), true);
  assert.equal(matchesSearchQuery("Nguyễn Minh Anh", "minhanh"), true);
  assert.equal(matchesSearchQuery("Nguyễn Thị Thu Hà", "thuha"), true);
  assert.equal(matchesSearchQuery("Nguyễn Văn An", "nva"), true);
  assert.equal(matchesSearchQuery("Trần Quốc Bảo", "tqb"), true);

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

test("matchesContiguousSearchPhrase requires adjacent phrase and rejects scattered words", () => {
  assert.equal(matchesContiguousSearchPhrase("Kho mình có không anh?", "có không"), true);
  assert.equal(matchesContiguousSearchPhrase("Kho minh co khong anh?", "có không"), true);
  assert.equal(matchesContiguousSearchPhrase("Kho mình có không anh?", "co khong"), true);
  assert.equal(matchesContiguousSearchPhrase("Trả lời: có, không vấn đề gì", "có không"), true);
  assert.equal(matchesContiguousSearchPhrase("Công ty hôm nay không nghỉ", "có không"), false);
  assert.equal(matchesContiguousSearchPhrase("Có việc gấp nên không đi được", "có không"), false);
  assert.equal(matchesContiguousSearchPhrase("Không có hàng trong kho", "có không"), false);
  assert.equal(matchesContiguousSearchPhrase("회의실에서 만나요", "ㅎㅇ"), true);
  assert.equal(matchesContiguousSearchPhrase("회의실에서 만나요", "ㅎㅁ"), false);
});

test("buildHighlightedSearchSnippet highlights exact accented phrase first, supports unaccented Vietnamese, and centers long text", () => {
  const exactPreferred = buildHighlightedSearchSnippet(
    "Anh hoi co khong hay la có không vay?",
    "có không",
    120,
  );
  assert.deepEqual(exactPreferred, {
    before: "Anh hoi co khong hay la ",
    match: "có không",
    after: " vay?",
  });

  const accentFolded = buildHighlightedSearchSnippet(
    "Hàng ở Đà Nẵng có không em?",
    "co khong",
    120,
  );
  assert.deepEqual(accentFolded, {
    before: "Hàng ở Đà Nẵng ",
    match: "có không",
    after: " em?",
  });

  const withEmoji = buildHighlightedSearchSnippet(
    "🎉 Chào anh, đơn này có không ạ?",
    "co khong",
    120,
  );
  assert.deepEqual(withEmoji, {
    before: "🎉 Chào anh, đơn này ",
    match: "có không",
    after: " ạ?",
  });

  const longText =
    "Báo cáo kiểm kê hàng tồn kho sáng nay của toàn bộ khu vực miền Bắc và miền Trung đã hoàn tất, xin hỏi mã sản phẩm đặc biệt này có không ạ để bên kho xuất hàng kịp chuyến chiều nay luôn nhé.";
  const centered = buildHighlightedSearchSnippet(longText, "có không", 72);
  assert.ok(centered !== null);
  assert.equal(centered.match, "có không");
  assert.ok(centered.before.startsWith("…"));
  assert.ok(centered.after.endsWith("…"));
  assert.ok(centered.before.length + centered.match.length + centered.after.length <= 92);

  assert.equal(buildHighlightedSearchSnippet("Công ty hôm nay không nghỉ", "có không"), null);

  const krChoseong = buildHighlightedSearchSnippet("오늘 회의실에서 만나요", "ㅎㅇㅅ", 60);
  assert.deepEqual(krChoseong, {
    before: "오늘 ",
    match: "회의실",
    after: "에서 만나요",
  });
});
