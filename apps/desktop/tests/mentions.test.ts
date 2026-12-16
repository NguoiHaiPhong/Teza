import test from "node:test";
import assert from "node:assert/strict";
import {
  buildComposerMentionMembers,
  buildOutgoingMentions,
  extractCompletedMentionSpans,
  filterMentionCandidates,
  findActiveMentionQuery,
  foldVietnameseText,
  isMentionAllMember,
  isPlaceholderMemberName,
  MENTION_ALL_ID,
  reconcileCompletedMentions,
  tokenizeMentions,
} from "../src/utils/mentions.ts";

test("tokenizeMentions highlights multi-word @mention name and links userId cleanly", () => {
  const text =
    "@Đào Nụ chạy như này thì PCBA đi làm ngày lễ à c. 3 line còn chưa nuốt nổi";
  const tokens = tokenizeMentions(text, [{ id: "u-nu", name: "Đào Nụ" }]);

  assert.deepEqual(tokens, [
    { kind: "mention", text: "@Đào Nụ", userId: "u-nu", displayName: "Đào Nụ" },
    {
      kind: "text",
      text: " chạy như này thì PCBA đi làm ngày lễ à c. 3 line còn chưa nuốt nổi",
    },
  ]);

  const fallbackTokens = tokenizeMentions(text, []);
  assert.deepEqual(fallbackTokens, [
    { kind: "mention", text: "@Đào Nụ", userId: null },
    {
      kind: "text",
      text: " chạy như này thì PCBA đi làm ngày lễ à c. 3 line còn chưa nuốt nổi",
    },
  ]);
});

test("tokenizeMentions handles multiple mentions, longest match, accent-insensitive match, and commas", () => {
  const candidates = [
    { id: "u-thanh", name: "Nguyễn Thanh" },
    { id: "u-tung", name: "Nguyễn Thanh Tùng" },
    { id: "u-da", name: "Đ A Nguyễn" },
    { id: "u-ha", name: "Hà Minh Thường" },
    { id: "u-nu", name: "Đào Nụ" },
    { id: "u-choi", name: "Korea Choi" },
  ];

  const longest = tokenizeMentions("@Nguyễn Thanh Tùng xem giúp nhé", candidates);
  assert.equal(longest[0].kind, "mention");
  if (longest[0].kind === "mention") {
    assert.equal(longest[0].text, "@Nguyễn Thanh Tùng");
    assert.equal(longest[0].userId, "u-tung");
  }

  const multi = tokenizeMentions(
    "@Nguyễn Thanh @Đ A Nguyễn @Hà Minh Thường e gửi todolist nhé",
    candidates,
  );
  assert.deepEqual(
    multi.filter((t) => t.kind === "mention"),
    [
      { kind: "mention", text: "@Nguyễn Thanh", userId: "u-thanh", displayName: "Nguyễn Thanh" },
      { kind: "mention", text: "@Đ A Nguyễn", userId: "u-da", displayName: "Đ A Nguyễn" },
      { kind: "mention", text: "@Hà Minh Thường", userId: "u-ha", displayName: "Hà Minh Thường" },
    ],
  );

  const unaccented = tokenizeMentions("@Dao Nu please share", candidates);
  assert.deepEqual(unaccented, [
    { kind: "mention", text: "@Dao Nu", userId: "u-nu", displayName: "Đào Nụ" },
    { kind: "text", text: " please share" },
  ]);

  const comma = tokenizeMentions("Dear Mr. @Sky and Mr. @Korea Choi, please verify", candidates);
  assert.deepEqual(
    comma.filter((t) => t.kind === "mention"),
    [
      { kind: "mention", text: "@Sky", userId: null },
      { kind: "mention", text: "@Korea Choi", userId: "u-choi", displayName: "Korea Choi" },
    ],
  );
  assert.equal(comma[comma.length - 1]?.text, ", please verify");
});

test("tokenizeMentions distinguishes @All and ignores email addresses", () => {
  const tokens = tokenizeMentions("@All gửi mail về support@teza.app nhé", [
    { id: "u1", name: "An" },
  ]);
  assert.deepEqual(tokens, [
    { kind: "mention", text: "@All", userId: null, isAll: true },
    { kind: "text", text: " gửi mail về support@teza.app nhé" },
  ]);

  const boundary = tokenizeMentions("@Anh kiểm tra nhé", [{ id: "u1", name: "An" }]);
  assert.deepEqual(boundary, [
    { kind: "mention", text: "@Anh", userId: null },
    { kind: "text", text: " kiểm tra nhé" },
  ]);

  const punct = tokenizeMentions("Tặng hoa @};- và @#$ nhé", [{ id: "u1", name: "An" }]);
  assert.deepEqual(punct, [{ kind: "text", text: "Tặng hoa @};- và @#$ nhé" }]);

  const moiNguoi = tokenizeMentions("@Mọi người xem lịch họp nhé", [
    { id: MENTION_ALL_ID, name: "All" },
  ]);
  assert.deepEqual(moiNguoi, [
    { kind: "mention", text: "@Mọi người", userId: null, isAll: true },
    { kind: "text", text: " xem lịch họp nhé" },
  ]);
});

test("foldVietnameseText normalizes NFC, NFD, case, diacritics, and đ/Đ identically", () => {
  const nfcLoc = "Lộc";
  const nfdLoc = "Lo\u0302\u0323c";
  assert.equal(foldVietnameseText(nfcLoc), "loc");
  assert.equal(foldVietnameseText(nfdLoc), "loc");
  assert.equal(foldVietnameseText("LỘC"), "loc");
  assert.equal(foldVietnameseText("Đức Lộc"), "duc loc");
  assert.equal(foldVietnameseText("đào nụ"), "dao nu");
  assert.equal(foldVietnameseText("ĐÀO NỤ"), "dao nu");
  assert.equal(foldVietnameseText("ĂÂĐÊÔƠƯ ăâđêôơư"), "aadeoou aadeoou");
  assert.equal(foldVietnameseText("Trần Văn Lộc"), "tran van loc");
});

test("findActiveMentionQuery detects single/multi-word queries and blocks emails & invalid delimiters", () => {
  assert.deepEqual(findActiveMentionQuery("@", 1), { start: 0, query: "" });
  assert.deepEqual(findActiveMentionQuery("@L", 2), { start: 0, query: "L" });
  assert.deepEqual(findActiveMentionQuery("@loc", 4), { start: 0, query: "loc" });
  assert.deepEqual(findActiveMentionQuery("@Lộc", 4), { start: 0, query: "Lộc" });

  const nfdDraft = "@Lo\u0302\u0323c";
  assert.deepEqual(findActiveMentionQuery(nfdDraft, nfdDraft.length), {
    start: 0,
    query: "Lo\u0302\u0323c",
  });

  assert.deepEqual(findActiveMentionQuery("Chào @Lộc", 9), { start: 5, query: "Lộc" });
  assert.deepEqual(findActiveMentionQuery("(@Nguyễn L", 10), { start: 1, query: "Nguyễn L" });
  assert.deepEqual(findActiveMentionQuery('"@Tran Van', 10), { start: 1, query: "Tran Van" });
  assert.deepEqual(findActiveMentionQuery("Line 1\n@Lộc", 11), { start: 7, query: "Lộc" });

  assert.deepEqual(findActiveMentionQuery("@Nguyễn ", 8), { start: 0, query: "Nguyễn " });
  assert.deepEqual(findActiveMentionQuery("@Nguyễn L", 9), { start: 0, query: "Nguyễn L" });
  assert.deepEqual(findActiveMentionQuery("@Trần Văn Lộc", 13), {
    start: 0,
    query: "Trần Văn Lộc",
  });
  assert.deepEqual(findActiveMentionQuery("@Nguyễn Thị Thanh Thảo", 22), {
    start: 0,
    query: "Nguyễn Thị Thanh Thảo",
  });

  assert.deepEqual(findActiveMentionQuery("@An chào @Lộc", 13), { start: 9, query: "Lộc" });
  assert.deepEqual(findActiveMentionQuery("Chào @Lộc đi ăn nhé", 9), { start: 5, query: "Lộc" });

  assert.equal(findActiveMentionQuery("foo@bar.com", 11), null);
  assert.equal(findActiveMentionQuery("foo@bar", 7), null);
  assert.equal(findActiveMentionQuery("Gửi mail user.name@domain.com", 29), null);
  assert.equal(findActiveMentionQuery("a_b@test", 8), null);

  assert.equal(findActiveMentionQuery("@ ", 2), null);
  assert.equal(findActiveMentionQuery("@Lộc  ", 6), null);
  assert.equal(findActiveMentionQuery("@Lộc  đang bận", 14), null);
  assert.equal(findActiveMentionQuery("@Lộc\nchào", 9), null);
  assert.equal(findActiveMentionQuery("@Lộc, anh ơi", 12), null);
  assert.equal(findActiveMentionQuery("@Lộc.", 5), null);
  assert.equal(findActiveMentionQuery("@};-", 4), null);
  assert.equal(findActiveMentionQuery("@a b c d ", 9), null);
  assert.equal(findActiveMentionQuery("@a b c d e", 10), null);
  assert.equal(findActiveMentionQuery("@" + "a".repeat(33), 34), null);
  assert.equal(findActiveMentionQuery("@Lộc", 0), null);
});

test("filterMentionCandidates matches Vietnamese diacritics, NFD/NFC, đ/Đ, multi-word queries, and deduplicates", () => {
  const members = [
    { id: "u-nguyen-loc", name: "Nguyễn Lộc" },
    { id: "u-tran-van-loc", name: "Trần Văn Lộc" },
    { id: "u-duc-loc", name: "Đức Lộc" },
    { id: "u-loc", name: "Lộc" },
    { id: "u-loc-dup", name: "Lộc" },
    { id: "u-loc", name: "Lộc Duplicate ID" },
    { id: "u-an", name: "Nguyễn An" },
    { id: "u-nfd", name: "Đa\u0300o Nu\u0323" },
  ];

  for (const q of ["Lộc", "loc", "lộc", "Loc", "L", "Lo\u0302\u0323c"]) {
    const res = filterMentionCandidates(members, q, 10);
    const ids = res.map((m) => m.id);
    assert.ok(ids.includes("u-loc"), `query "${q}" should match Lộc`);
    assert.ok(ids.includes("u-nguyen-loc"), `query "${q}" should match Nguyễn Lộc`);
    assert.ok(ids.includes("u-tran-van-loc"), `query "${q}" should match Trần Văn Lộc`);
    assert.ok(ids.includes("u-duc-loc"), `query "${q}" should match Đức Lộc`);
    assert.equal(
      ids.filter((id) => id === "u-loc").length,
      1,
      `query "${q}" must deduplicate by id`,
    );
  }

  const ducRes = filterMentionCandidates(members, "duc", 10);
  assert.deepEqual(
    ducRes.map((m) => m.id),
    ["u-duc-loc"],
  );
  const daoRes = filterMentionCandidates(members, "Đào N", 10);
  assert.deepEqual(
    daoRes.map((m) => m.id),
    ["u-nfd"],
  );

  const nguyenL = filterMentionCandidates(members, "Nguyễn L", 10);
  assert.deepEqual(
    nguyenL.map((m) => m.id),
    ["u-nguyen-loc"],
  );

  const tranLoc = filterMentionCandidates(members, "tran loc", 10);
  assert.deepEqual(
    tranLoc.map((m) => m.id),
    ["u-tran-van-loc"],
  );

  const locTrailing = filterMentionCandidates(
    [
      { id: "u1", name: "Lộc" },
      { id: "u2", name: "Lộc Phát" },
    ],
    "Lộc ",
    10,
  );
  assert.deepEqual(
    locTrailing.map((m) => m.id),
    ["u2"],
  );
});

test("filterMentionCandidates enforces ranking priority: accented prefix > folded prefix > substring", () => {
  const members = [
    { id: "block", name: "Block" },
    { id: "phuc-loc-tho", name: "Phúc Lộc Thọ" },
    { id: "tran-loc-ascii", name: "Trần Loc" },
    { id: "nguyen-loc", name: "Nguyễn Lộc" },
    { id: "loc-phat", name: "Lộc Phát" },
    { id: "loc", name: "Lộc" },
  ];

  const accented = filterMentionCandidates(members, "Lộc", 10).map((m) => m.id);
  assert.deepEqual(accented, [
    "loc",
    "loc-phat",
    "nguyen-loc",
    "phuc-loc-tho",
    "tran-loc-ascii",
    "block",
  ]);

  const unaccented = filterMentionCandidates(members, "loc", 10).map((m) => m.id);
  assert.ok(unaccented.indexOf("loc") < unaccented.indexOf("block"));
  assert.ok(unaccented.indexOf("nguyen-loc") < unaccented.indexOf("block"));
  assert.ok(unaccented.indexOf("phuc-loc-tho") < unaccented.indexOf("block"));
  assert.equal(unaccented[unaccented.length - 1], "block");
});

test("filterMentionCandidates supports @All / @Mọi người matching without polluting @L queries", () => {
  const members = [
    { id: MENTION_ALL_ID, name: "All" },
    { id: "u-loc", name: "Lộc" },
    { id: "u-minh", name: "Minh" },
  ];

  assert.equal(filterMentionCandidates(members, "", 8)[0]?.id, MENTION_ALL_ID);

  for (const q of ["all", "All", "al", "moi", "mọi", "mọi người", "everyone"]) {
    const ids = filterMentionCandidates(members, q, 8).map((m) => m.id);
    assert.ok(ids.includes(MENTION_ALL_ID), `query "${q}" should match @All`);
  }

  for (const q of ["L", "l", "loc", "Lộc"]) {
    const ids = filterMentionCandidates(members, q, 8).map((m) => m.id);
    assert.ok(!ids.includes(MENTION_ALL_ID), `query "${q}" must not match @All`);
    assert.ok(ids.includes("u-loc"), `query "${q}" should match Lộc`);
  }
});

test("buildComposerMentionMembers merges group details, message senders, direct partner, and excludes self", () => {
  const directDirectory = new Map([
    ["u-loc", { name: "Nguyễn Lộc", avatar: "https://cdn.example/loc.jpg" }],
    ["u-an", { name: "Trần An", avatar: "https://cdn.example/an.jpg" }],
  ]);

  const groupList = buildComposerMentionMembers({
    thread: { id: "g-1", title: "Team Core", avatar: "", kind: "group" },
    groupMembers: [
      { id: "u-me", name: "Tôi", avatar: "", role: "Trưởng nhóm" },
      { id: "u-loc", name: "123456789", avatar: "", role: "Thành viên" },
    ],
    messages: [
      { sender_id: "u-me", sender_name: "Bạn", is_outgoing: true },
      { sender_id: "u-an", sender_name: "Trần An", is_outgoing: false },
      { sender_id: "u-raw", sender_name: "987654321", is_outgoing: false },
      { sender_id: "u-duc", sender_name: "Đức Lộc", is_outgoing: false },
    ],
    selfUid: "u-me",
    directDirectory,
    mentionAllRole: "Mọi người",
  });

  assert.equal(groupList[0]?.id, MENTION_ALL_ID);
  assert.equal(groupList[0]?.name, "All");
  assert.equal(groupList[0]?.role, "Mọi người");
  assert.ok(!groupList.some((m) => m.id === "u-me"), "must exclude self");
  assert.ok(!groupList.some((m) => m.id === "u-raw"), "must skip unresolved raw numeric IDs");

  const loc = groupList.find((m) => m.id === "u-loc");
  assert.equal(loc?.name, "Nguyễn Lộc");
  assert.equal(loc?.avatar, "https://cdn.example/loc.jpg");

  const ducIdx = groupList.findIndex((m) => m.id === "u-duc");
  const anIdx = groupList.findIndex((m) => m.id === "u-an");
  assert.ok(ducIdx > 0 && anIdx > ducIdx);

  const directList = buildComposerMentionMembers({
    thread: {
      id: "u-loc",
      title: "Nguyễn Lộc",
      avatar: "https://cdn.example/loc.jpg",
      kind: "direct",
    },
    groupMembers: [],
    messages: [{ sender_id: "u-me", sender_name: "Bạn", is_outgoing: true }],
    selfUid: "u-me",
    directDirectory,
  });
  assert.deepEqual(directList, [
    {
      id: "u-loc",
      name: "Nguyễn Lộc",
      avatar: "https://cdn.example/loc.jpg",
      role: "",
    },
  ]);

  const cloudList = buildComposerMentionMembers({
    thread: { id: "cloud", title: "Cloud của tôi", avatar: "", kind: "cloud" },
    groupMembers: [],
    messages: [],
    selfUid: "u-me",
  });
  assert.deepEqual(cloudList, []);
});

test("tokenizeMentions recognizes @tất cả / @tat ca / @everyone as all-mentions with boundaries", () => {
  const tatCa = tokenizeMentions("@tất cả chuẩn bị họp nhé", [{ id: "u1", name: "An" }]);
  assert.deepEqual(tatCa, [
    { kind: "mention", text: "@tất cả", userId: null, isAll: true },
    { kind: "text", text: " chuẩn bị họp nhé" },
  ]);

  const tatCaFolded = tokenizeMentions("Chào @Tat Ca, kiểm tra báo cáo", []);
  assert.deepEqual(tatCaFolded, [
    { kind: "text", text: "Chào " },
    { kind: "mention", text: "@Tat Ca", userId: null, isAll: true },
    { kind: "text", text: ", kiểm tra báo cáo" },
  ]);

  const tatCaNfd = tokenizeMentions("@ta\u0302\u0301t ca\u0309 xem nhé", []);
  assert.deepEqual(tatCaNfd, [
    { kind: "mention", text: "@tất cả", userId: null, isAll: true },
    { kind: "text", text: " xem nhé" },
  ]);

  const everyone = tokenizeMentions("@everyone check PR", []);
  assert.deepEqual(everyone, [
    { kind: "mention", text: "@everyone", userId: null, isAll: true },
    { kind: "text", text: " check PR" },
  ]);

  const email = tokenizeMentions("Gửi mail contact@allianz.com hoặc user@everyone.org", []);
  assert.deepEqual(email, [
    { kind: "text", text: "Gửi mail contact@allianz.com hoặc user@everyone.org" },
  ]);

  const prefixOnly = tokenizeMentions("@tất cảabc test", []);
  assert.equal(prefixOnly[0]?.kind, "mention");
  if (prefixOnly[0]?.kind === "mention") {
    assert.equal(prefixOnly[0].isAll, undefined);
  }

  assert.equal(isMentionAllMember({ id: "x", name: "tất cả" }), true);
  assert.equal(isMentionAllMember({ id: "x", name: "Tat Ca" }), true);
});

test("isPlaceholderMemberName identifies generic/numeric placeholders and keeps real names", () => {
  for (const placeholder of [
    "",
    "   ",
    "Bạn",
    "bạn",
    "You",
    "you",
    "123456",
    "9876543210",
    "Người dùng",
    "Người dùng 12345",
    "nguoi dung 99",
  ]) {
    assert.equal(
      isPlaceholderMemberName(placeholder),
      true,
      `expected "${placeholder}" to be treated as placeholder`,
    );
  }

  for (const realName of ["An", "Lộc", "Đào Nụ", "Nguyễn Văn A", "Team 2026", "12345", "Bạn Bè"]) {
    assert.equal(
      isPlaceholderMemberName(realName),
      false,
      `expected "${realName}" to be treated as a real name`,
    );
  }
});

test("reconcileCompletedMentions preserves multi-mention spans across prepends and drops edited spans", () => {
  const initial = [
    { start: 0, text: "@An " },
    { start: 4, text: "@Lộc " },
  ];

  assert.deepEqual(
    reconcileCompletedMentions(initial, "@An @Lộc ", "@An @Lộc xem PR nhé"),
    initial,
  );

  assert.deepEqual(
    reconcileCompletedMentions(initial, "@An @Lộc ", "Chào @An @Lộc "),
    [
      { start: 5, text: "@An " },
      { start: 9, text: "@Lộc " },
    ],
  );

  assert.deepEqual(
    reconcileCompletedMentions(initial, "@An @Lộc ", "@An@Lộc "),
    [{ start: 3, text: "@Lộc " }],
  );

  assert.deepEqual(reconcileCompletedMentions(initial, "@An @Lộc ", ""), []);
});

test("tokenizeMentions suppresses @all/@everyone/@mọi người when allowAll is false (direct/cloud chats)", () => {
  const candidates = [{ id: "u-an", name: "An" }];

  for (const sample of [
    "@all gửi file giúp nhé",
    "Chào @everyone nhé",
    "@Mọi người kiểm tra lại",
    "@tất cả xem giúp",
  ]) {
    const tokens = tokenizeMentions(sample, candidates, { allowAll: false });
    assert.deepEqual(tokens, [{ kind: "text", text: sample }]);
  }

  const mixed = tokenizeMentions("Chào @An và @all nhé", candidates, { allowAll: false });
  assert.deepEqual(mixed, [
    { kind: "text", text: "Chào " },
    { kind: "mention", text: "@An", userId: "u-an", displayName: "An" },
    { kind: "text", text: " và @all nhé" },
  ]);

  const allen = tokenizeMentions("Hi @Allen!", [{ id: "u-allen", name: "Allen" }], {
    allowAll: false,
  });
  assert.deepEqual(allen, [
    { kind: "text", text: "Hi " },
    { kind: "mention", text: "@Allen", userId: "u-allen", displayName: "Allen" },
    { kind: "text", text: "!" },
  ]);
});

test("extractCompletedMentionSpans seeds already-complete @Name spans on restored drafts", () => {
  const members = [
    { id: MENTION_ALL_ID, name: "All" },
    { id: "u-thanh", name: "Nguyễn Thanh" },
    { id: "u-tung", name: "Nguyễn Thanh Tùng" },
    { id: "u-nu", name: "Đào Nụ" },
    { id: "u-an", name: "An" },
  ];

  assert.deepEqual(extractCompletedMentionSpans("@Nguyễn Thanh Tùng ", members), [
    { start: 0, text: "@Nguyễn Thanh Tùng " },
  ]);

  assert.deepEqual(extractCompletedMentionSpans("Chào @An @Đào Nụ @All ", members), [
    { start: 5, text: "@An " },
    { start: 9, text: "@Đào Nụ " },
    { start: 17, text: "@All " },
  ]);

  assert.deepEqual(extractCompletedMentionSpans("@Đào Nụ", members), []);

  assert.deepEqual(extractCompletedMentionSpans("mail user@An @Unknown ", members), []);

  const nfdDraft = "@Đa\u0300o Nu\u0323 ";
  assert.deepEqual(extractCompletedMentionSpans(nfdDraft, members), [
    { start: 0, text: nfdDraft },
  ]);

  assert.deepEqual(
    extractCompletedMentionSpans("@Đào Nụ", members, { allowTrailingPunctuationOrEnd: true }),
    [{ start: 0, text: "@Đào Nụ" }],
  );
  assert.deepEqual(
    extractCompletedMentionSpans(
      "@An, @Đào Nụ: xem giúp (@Nguyễn Thanh Tùng)! OK @All? @Nguyễn Thanh; @An.",
      members,
      { allowTrailingPunctuationOrEnd: true },
    ),
    [
      { start: 0, text: "@An" },
      { start: 5, text: "@Đào Nụ" },
      { start: 24, text: "@Nguyễn Thanh Tùng" },
      { start: 48, text: "@All" },
      { start: 54, text: "@Nguyễn Thanh" },
      { start: 69, text: "@An" },
    ],
  );

  assert.deepEqual(
    extractCompletedMentionSpans("@Anh, mail user@An.com và @An\nnext", members, {
      allowTrailingPunctuationOrEnd: true,
    }),
    [{ start: 26, text: "@An" }],
  );

  const nfdComma = "@Đa\u0300o Nu\u0323, xem";
  assert.deepEqual(
    extractCompletedMentionSpans(nfdComma, members, { allowTrailingPunctuationOrEnd: true }),
    [{ start: 0, text: "@Đa\u0300o Nu\u0323" }],
  );
});

test("buildOutgoingMentions resolves exact UTF-16 pos/len/uid/type for Vietnamese names, emoji, @All, and duplicate names", () => {
  const members = [
    { id: MENTION_ALL_ID, name: "All" },
    { id: "842918273645123456", name: "Luân Đoàn Thành" },
    { id: "100001", name: "Minh" },
    { id: "100002", name: "Minh" },
  ];

  const res1 = buildOutgoingMentions(
    "   😊 @Luân Đoàn Thành check giúp @All nhé ",
    members,
    [{ start: 6, text: "@Luân Đoàn Thành ", userId: "842918273645123456" }],
    { allowAll: true },
  );
  assert.equal(res1.text, "😊 @Luân Đoàn Thành check giúp @All nhé");
  assert.deepEqual(res1.mentions, [
    { pos: 3, len: 16, uid: "842918273645123456", type: 0 },
    { pos: 31, len: 4, uid: "-1", type: 1 },
  ]);
  assert.equal(res1.text.slice(3, 3 + 16), "@Luân Đoàn Thành");
  assert.equal(res1.text.slice(31, 31 + 4), "@All");

  const resDup = buildOutgoingMentions(
    "@Minh và @Minh ơi @Unknown",
    members,
    [
      { start: 0, text: "@Minh ", userId: "100002" },
      { start: 9, text: "@Minh ", userId: "100001" },
    ],
    { allowAll: true },
  );
  assert.deepEqual(resDup.mentions, [
    { pos: 0, len: 5, uid: "100002", type: 0 },
    { pos: 9, len: 5, uid: "100001", type: 0 },
  ]);

  const resOutOfOrder = buildOutgoingMentions(
    "@Minh và @Minh ơi",
    members,
    [
      { start: 9, text: "@Minh ", userId: "100001" },
      { start: 0, text: "@Minh ", userId: "100002" },
    ],
    { allowAll: true },
  );
  assert.deepEqual(resOutOfOrder.mentions, [
    { pos: 0, len: 5, uid: "100002", type: 0 },
    { pos: 9, len: 5, uid: "100001", type: 0 },
  ]);

  const resMixed = buildOutgoingMentions(
    "@Minh và @Minh ơi",
    members,
    [{ start: 9, text: "@Minh ", userId: "100002" }],
    { allowAll: true },
  );
  assert.deepEqual(resMixed.mentions, [
    { pos: 0, len: 5, uid: "100001", type: 0 },
    { pos: 9, len: 5, uid: "100002", type: 0 },
  ]);

  const resNoAll = buildOutgoingMentions("@All chào @Luân Đoàn Thành", members, [], {
    allowAll: false,
  });
  assert.deepEqual(resNoAll.mentions, [
    { pos: 10, len: 16, uid: "842918273645123456", type: 0 },
  ]);
});

test("tokenizeMentions prefers structured server mentions (pos/len/uid) even when member renamed/left or candidates empty", () => {
  const tokens = tokenizeMentions(
    "Xin chào @Old Nick và @All nhé!",
    [{ id: "u-999", name: "Completely Different" }],
    {
      structuredMentions: [
        { pos: 9, len: 9, uid: "u-renamed", type: 0 },
        { pos: 22, len: 4, uid: "-1", type: 1 },
      ],
    },
  );
  assert.deepEqual(tokens, [
    { kind: "text", text: "Xin chào " },
    { kind: "mention", text: "@Old Nick", userId: "u-renamed", displayName: undefined },
    { kind: "text", text: " và " },
    { kind: "mention", text: "@All", userId: null, isAll: true },
    { kind: "text", text: " nhé!" },
  ]);

  const resilient = tokenizeMentions("Hi @An!", [{ id: "u1", name: "An" }], {
    structuredMentions: [
      { pos: 3, len: 3, uid: "u1", type: 0 },
      { pos: 4, len: 10, uid: "u-overlap", type: 0 },
      { pos: 99, len: 5, uid: "u-oob", type: 0 },
    ],
  });
  assert.deepEqual(resilient, [
    { kind: "text", text: "Hi " },
    { kind: "mention", text: "@An", userId: "u1", displayName: "An" },
    { kind: "text", text: "!" },
  ]);
});
