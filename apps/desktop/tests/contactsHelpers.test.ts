import test from "node:test";
import assert from "node:assert/strict";
import type { ContactFriendDto, ThreadDto } from "../src/types.ts";
import {
  buildEffectiveOnlineByUid,
  buildThreadSearchHaystack,
  filterAndSortGroups,
  formatDisplayNameWithOriginal,
  formatOnlinePresence,
  getContactBucketLetter,
  groupFriendsAlphabetically,
  mergeServerOnlineStatuses,
  PEER_ACTIVE_THRESHOLD_MS,
  recordLivePeerActivity,
  resolveEffectiveOnlineStatus,
  SERVER_ONLINE_STALE_MS,
} from "../src/utils/contactsHelpers.ts";
import { matchesSearchQuery } from "../src/utils/searchNormalize.ts";

function makeFriend(overrides: Partial<ContactFriendDto> & { uid: string }): ContactFriendDto {
  return {
    display_name: "",
    zalo_name: "",
    alias: "",
    avatar: "",
    phone: "",
    is_close_friend: false,
    is_blocked: false,
    is_online: false,
    last_online_ts: 0,
    last_action_ts: 0,
    ...overrides,
  };
}

function makeThread(overrides: Partial<ThreadDto> & { id: string; title: string }): ThreadDto {
  return {
    avatar: "",
    kind: "group",
    last_preview: "",
    last_ts: 0,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    ...overrides,
  };
}

test("formatDisplayNameWithOriginal shows alias as primary and original as secondary when they differ", () => {
  assert.deepEqual(
    formatDisplayNameWithOriginal("Anh Minh PM", "Anh Minh PM", "Trần Minh"),
    { primary: "Anh Minh PM", secondary: "Trần Minh" },
  );

  assert.deepEqual(
    formatDisplayNameWithOriginal("Trần Minh", "Anh Minh PM", "Trần Minh"),
    { primary: "Anh Minh PM", secondary: "Trần Minh" },
  );

  assert.deepEqual(
    formatDisplayNameWithOriginal("Trần Minh", "trần   minh", "TRẦN MINH"),
    { primary: "trần   minh", secondary: null },
  );

  assert.deepEqual(
    formatDisplayNameWithOriginal("Đào Nụ", "", "Đào Nụ"),
    { primary: "Đào Nụ", secondary: null },
  );

  assert.deepEqual(
    formatDisplayNameWithOriginal("Sếp Hùng", "", "Nguyễn Văn Hùng"),
    { primary: "Sếp Hùng", secondary: "Nguyễn Văn Hùng" },
  );

  assert.deepEqual(
    formatDisplayNameWithOriginal("Trần Minh", "Minh Dev"),
    { primary: "Minh Dev", secondary: "Trần Minh" },
  );
  assert.deepEqual(
    formatDisplayNameWithOriginal("Minh Dev", "Minh Dev"),
    { primary: "Minh Dev", secondary: null },
  );

  assert.deepEqual(
    formatDisplayNameWithOriginal("", "", "Nguyễn An"),
    { primary: "Nguyễn An", secondary: null },
  );
  assert.deepEqual(
    formatDisplayNameWithOriginal("", "", ""),
    { primary: "", secondary: null },
  );
});

test("buildThreadSearchHaystack combines and deduplicates title, alias, original_name, and id", () => {
  const haystack = buildThreadSearchHaystack({
    id: "u-1001",
    title: "Anh Minh PM",
    alias: "Anh Minh PM",
    original_name: "Trần Văn Minh",
  });
  assert.equal(haystack, "Anh Minh PM\nTrần Văn Minh\nu-1001");

  assert.equal(matchesSearchQuery(haystack, "minh pm"), true);
  assert.equal(matchesSearchQuery(haystack, "tran van minh"), true);
  assert.equal(matchesSearchQuery(haystack, "anh tran"), true);
  assert.equal(matchesSearchQuery(haystack, "u-1001"), true);

  assert.equal(
    buildThreadSearchHaystack({
      id: "g-42",
      title: "  Nhóm Dự Án  ",
      alias: "  ",
      original_name: undefined,
    }),
    "Nhóm Dự Án\ng-42",
  );
});

test("getContactBucketLetter buckets Vietnamese diacritics, Korean Hangul, and non-letters safely", () => {
  assert.equal(getContactBucketLetter("Ánh Tuyết"), "A");
  assert.equal(getContactBucketLetter("Ân Phạm"), "A");
  assert.equal(getContactBucketLetter("Đào Nụ"), "D");
  assert.equal(getContactBucketLetter("đức dũng"), "D");
  assert.equal(getContactBucketLetter("Ước Mơ"), "U");
  assert.equal(getContactBucketLetter("  bảo ngọc"), "B");

  assert.equal(getContactBucketLetter("김민수"), "ㄱ");
  assert.equal(getContactBucketLetter("박지성"), "ㅂ");
  assert.equal(getContactBucketLetter("\u1112\u1161\u11AB\u1100\u1173\u11AF"), "ㅎ");

  assert.equal(getContactBucketLetter("0912345678"), "#");
  assert.equal(getContactBucketLetter("[VIP] Support"), "#");
  assert.equal(getContactBucketLetter("@teza_bot"), "#");
  assert.equal(getContactBucketLetter(""), "#");
  assert.equal(getContactBucketLetter("   "), "#");
});

test("groupFriendsAlphabetically sorts asc/desc, respects alias bucketing, keeps # last, and filters close friends", () => {
  const friends: ContactFriendDto[] = [
    makeFriend({ uid: "u1", display_name: "Trần Minh", alias: "Anh Minh", is_close_friend: true }),
    makeFriend({ uid: "u2", display_name: "Đào Nụ", is_close_friend: false }),
    makeFriend({ uid: "u3", display_name: "Dũng Lê", is_close_friend: true }),
    makeFriend({ uid: "u4", display_name: "김민수", is_close_friend: true }),
    makeFriend({ uid: "u5", display_name: "0988123456", is_close_friend: false }),
    makeFriend({ uid: "u6", display_name: "Ánh Hồng", is_close_friend: false }),
  ];

  const asc = groupFriendsAlphabetically(friends, "asc", "");
  assert.deepEqual(
    asc.map((g) => g.letter),
    ["A", "D", "ㄱ", "#"],
  );
  assert.deepEqual(
    asc[0].items.map((f) => f.uid),
    ["u6", "u1"],
  );
  assert.deepEqual(
    asc[1].items.map((f) => f.uid),
    ["u2", "u3"],
  );

  const desc = groupFriendsAlphabetically(friends, "desc", "");
  assert.deepEqual(
    desc.map((g) => g.letter),
    ["D", "A", "ㄱ", "#"],
  );
  assert.deepEqual(
    desc[0].items.map((f) => f.uid),
    ["u3", "u2"],
  );
  assert.deepEqual(
    desc[1].items.map((f) => f.uid),
    ["u1", "u6"],
  );

  const closeOnly = groupFriendsAlphabetically(friends, "asc", "", true);
  assert.deepEqual(
    closeOnly.flatMap((g) => g.items.map((f) => f.uid)),
    ["u1", "u3", "u4"],
  );
});

test("groupFriendsAlphabetically searches alias, original name, phone, Korean Choseong, and ranks stronger matches first", () => {
  const friends: ContactFriendDto[] = [
    makeFriend({
      uid: "u-exact",
      display_name: "Minh",
      zalo_name: "Minh",
      phone: "0901111111",
    }),
    makeFriend({
      uid: "u-mid",
      display_name: "Mỹ Linh",
      zalo_name: "Mỹ Linh",
      phone: "0902222222",
    }),
    makeFriend({
      uid: "u-alias",
      display_name: "Trần Văn Minh",
      alias: "Sếp Phòng Kỹ Thuật",
      phone: "0903333333",
    }),
    makeFriend({
      uid: "u-kr",
      display_name: "김민수 부장님",
      phone: "+821012345678",
    }),
  ];

  const byOriginal = groupFriendsAlphabetically(friends, "asc", "tran van minh");
  assert.deepEqual(
    byOriginal.flatMap((g) => g.items.map((f) => f.uid)),
    ["u-alias"],
  );

  const byPhone = groupFriendsAlphabetically(friends, "asc", "0902222");
  assert.deepEqual(
    byPhone.flatMap((g) => g.items.map((f) => f.uid)),
    ["u-mid"],
  );

  const byChoseong = groupFriendsAlphabetically(friends, "asc", "ㄱㅁㅅ");
  assert.deepEqual(
    byChoseong.flatMap((g) => g.items.map((f) => f.uid)),
    ["u-kr"],
  );

  const rankedM = groupFriendsAlphabetically(friends, "asc", "minh");
  const bucketM = rankedM.find((g) => g.letter === "M");
  assert.ok(bucketM, "expected bucket M");
  assert.equal(bucketM.items[0].uid, "u-exact");

  const crossField = groupFriendsAlphabetically(friends, "asc", "sep tran");
  assert.deepEqual(
    crossField.flatMap((g) => g.items.map((f) => f.uid)),
    ["u-alias"],
  );
});

test("formatOnlinePresence formats online, seconds/ms timestamps, and vi/en/ko ranges accurately", () => {
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);

  assert.equal(formatOnlinePresence(true, 0, "vi", now), "Đang hoạt động");
  assert.equal(formatOnlinePresence(true, 0, "en", now), "Online");
  assert.equal(formatOnlinePresence(true, 0, "ko", now), "온라인");

  assert.equal(formatOnlinePresence(false, 0, "vi", now), "");
  assert.equal(formatOnlinePresence(false, -1, "en", now), "");
  assert.equal(formatOnlinePresence(false, Number.NaN, "ko", now), "");

  assert.equal(formatOnlinePresence(false, now - 25_000, "vi", now), "Vừa truy cập");
  assert.equal(formatOnlinePresence(false, now + 10_000, "en", now), "Active just now");
  assert.equal(formatOnlinePresence(false, now - 5_000, "ko", now), "방금 전 접속");

  assert.equal(formatOnlinePresence(false, now - 15 * 60_000, "vi", now), "Truy cập 15 phút trước");
  assert.equal(
    formatOnlinePresence(false, Math.floor((now - 15 * 60_000) / 1000), "vi", now),
    "Truy cập 15 phút trước",
  );
  assert.equal(formatOnlinePresence(false, now - 7 * 60_000, "en", now), "Active 7m ago");
  assert.equal(formatOnlinePresence(false, now - 42 * 60_000, "ko", now), "42분 전 접속");

  assert.equal(formatOnlinePresence(false, now - 3 * 3_600_000, "vi", now), "Truy cập 3 giờ trước");
  assert.equal(formatOnlinePresence(false, now - 5 * 3_600_000, "en", now), "Active 5h ago");
  assert.equal(formatOnlinePresence(false, now - 12 * 3_600_000, "ko", now), "12시간 전 접속");

  assert.equal(formatOnlinePresence(false, now - 4 * 86_400_000, "vi", now), "Truy cập 4 ngày trước");
  assert.equal(formatOnlinePresence(false, now - 2 * 86_400_000, "en", now), "Active 2d ago");
  assert.equal(formatOnlinePresence(false, now - 10 * 86_400_000, "ko", now), "10일 전 접속");

  const oldTs = Date.UTC(2026, 9, 5, 12, 0, 0);
  const viOld = formatOnlinePresence(false, oldTs, "vi", now);
  const enOld = formatOnlinePresence(false, oldTs, "en", now);
  const koOld = formatOnlinePresence(false, oldTs, "ko", now);
  assert.ok(viOld.startsWith("Truy cập "), `unexpected vi date: ${viOld}`);
  assert.ok(enOld.startsWith("Last seen "), `unexpected en date: ${enOld}`);
  assert.ok(koOld.endsWith(" 접속"), `unexpected ko date: ${koOld}`);
});

test("filterAndSortGroups filters strictly non-hidden groups, supports %% search, and sorts cleanly", () => {
  const threads: ThreadDto[] = [
    makeThread({ id: "cloud-me", title: "Cloud của tôi", kind: "cloud", last_ts: 9000 }),
    makeThread({ id: "dm-1", title: "Trần Minh", kind: "direct", last_ts: 8000 }),
    makeThread({ id: "g-hidden", title: "Nhóm Bí Mật", kind: "group", is_hidden: true, last_ts: 7000 }),
    makeThread({
      id: "g-dev",
      title: "Đội Kỹ Thuật",
      original_name: "Team Desktop Rust",
      kind: "group",
      last_ts: 3000,
    }),
    makeThread({ id: "g-hr", title: "Ban Nhân Sự", kind: "group", last_ts: 5000 }),
    makeThread({ id: "g-kr", title: "개발 회의실", kind: "group", last_ts: 4000 }),
  ];
  const origOrder = threads.map((t) => t.id);

  assert.deepEqual(
    filterAndSortGroups(threads, "", "recent").map((t) => t.id),
    ["g-hr", "g-kr", "g-dev"],
  );

  assert.deepEqual(
    filterAndSortGroups(threads, "", "name_asc").map((t) => t.id),
    ["g-hr", "g-dev", "g-kr"],
  );

  assert.deepEqual(
    filterAndSortGroups(threads, "", "name_desc").map((t) => t.id),
    ["g-kr", "g-dev", "g-hr"],
  );

  assert.deepEqual(
    filterAndSortGroups(threads, "desktop rust", "recent").map((t) => t.id),
    ["g-dev"],
  );
  assert.deepEqual(
    filterAndSortGroups(threads, "nhan su", "recent").map((t) => t.id),
    ["g-hr"],
  );
  assert.deepEqual(
    filterAndSortGroups(threads, "ㄱㅂ", "recent").map((t) => t.id),
    ["g-kr"],
  );

  assert.deepEqual(
    threads.map((t) => t.id),
    origOrder,
  );
});

test("mergeServerOnlineStatuses downgrades vanished online peers while preserving fresher live activity", () => {
  const now = 1_797_843_300_000;
  const prev = {
    "1001": {
      uid: "1001",
      is_online: true,
      last_online_ts: now - 10 * 60_000,
      status: "online",
    },
    "1002": {
      uid: "1002",
      is_online: true,
      last_online_ts: now - 30_000,
      status: "online",
    },
    "1003": {
      uid: "1003",
      is_online: true,
      last_online_ts: 0,
      status: "online",
    },
  };

  const merged = mergeServerOnlineStatuses(
    prev,
    [
      {
        uid: "1002",
        is_online: false,
        last_online_ts: now - 23 * 3_600_000,
        status: "offline",
      },
      {
        uid: "1004",
        is_online: true,
        last_online_ts: now - 5_000,
        status: "online",
      },
    ],
    now,
  );

  assert.equal(merged["1001"].is_online, false);
  assert.equal(merged["1001"].last_online_ts, now - 10 * 60_000);
  assert.equal(merged["1002"].is_online, true);
  assert.equal(merged["1002"].last_online_ts, now - 30_000);
  assert.equal(merged["1003"], undefined);
  assert.equal(merged["1004"].is_online, true);
});

test("recordLivePeerActivity promotes fresh messages/typing/seen, ignores old history and group IDs, and decays cleanly", () => {
  const now = 1_797_843_300_000;
  const initial = {
    "8344052058834250119": {
      uid: "8344052058834250119",
      is_online: false,
      last_online_ts: now - 23 * 3_600_000,
      status: "offline",
    },
  };

  const afterOldBackfill = recordLivePeerActivity(
    initial,
    "8344052058834250119",
    now - 2 * 3_600_000,
    now,
  );
  assert.equal(afterOldBackfill["8344052058834250119"].is_online, false);
  assert.equal(afterOldBackfill["8344052058834250119"].last_online_ts, now - 2 * 3_600_000);

  const afterGroup = recordLivePeerActivity(afterOldBackfill, "g12345", now, now);
  assert.equal(afterGroup, afterOldBackfill);

  const afterLiveMsg = recordLivePeerActivity(
    afterOldBackfill,
    "8344052058834250119_0",
    now - 10_000,
    now,
  );
  assert.equal(afterLiveMsg["8344052058834250119"].is_online, true);
  assert.equal(afterLiveMsg["8344052058834250119"].last_online_ts, now - 10_000);

  const expired = resolveEffectiveOnlineStatus(
    afterLiveMsg["8344052058834250119"],
    false,
    now + SERVER_ONLINE_STALE_MS + 1_000,
  );
  assert.equal(expired?.is_online, false);

  const lanEffective = buildEffectiveOnlineByUid(
    initial,
    {
      "8344052058834250119": {
        uid: "8344052058834250119",
        display_name: "Phong",
        app_version: "0.14.34",
        last_seen_ts: now - 5_000,
      },
    },
    now + PEER_ACTIVE_THRESHOLD_MS + 60_000,
  );
  assert.equal(lanEffective["8344052058834250119"].is_online, true);
});
