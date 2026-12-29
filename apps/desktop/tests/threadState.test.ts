import test from "node:test";
import assert from "node:assert/strict";
import type { ChatFolderDto, MessageDto, PollDto, ThreadDto } from "../src/types.ts";
import { parsePollPayload } from "../src/utils/richMessage.ts";
import {
  QUICK_REACTION_EMOJIS,
  applyOpenThreadSearchState,
  applyOptimisticReaction,
  applyOptimisticRemoveOwnReactions,
  applyOptimisticTapReaction,
  applyPollUpdateToMessages,
  applyThreadReadSync,
  bumpThreadList,
  compareMessages,
  compareThreads,
  computeLayoutMode,
  resolveSingleModeTransition,
  computeThreadRenderLimitForTarget,
  countFolderUnread,
  dedupeOptimisticPollMessages,
  dedupePollMessages,
  extractFirstUrl,
  filterThreadsByFolder,
  findFirstUnreadMsgId,
  findNextUnreadThreadId,
  getDisplayBodyText,
  withPinActivityPreview,
  isPollVoteActivityQuestion,
  isValidHiddenPin,
  looksLikePhoneQuery,
  mergePollDto,
  moveArrayItem,
  normalizeReactionEmoji,
  normalizeReactions,
  type RecentMarkReadEntry,
  reconcileRecentlyMarkedReadThreads,
  reconcileUpdatedMessage,
  resolveFolderForOpenedThread,
  shouldAutoMarkReadOnFocus,
  splitTextLinks,
  upsertMsg,
} from "../src/utils/threadState.ts";

function makeMsg(overrides: Partial<MessageDto>): MessageDto {
  return {
    msg_id: "m1",
    thread_id: "t1",
    sender_id: "u1",
    sender_name: "An",
    text: "hello",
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

function makeThread(overrides: Partial<ThreadDto>): ThreadDto {
  return {
    id: "t1",
    title: "Thread 1",
    avatar: "",
    kind: "direct",
    last_preview: "",
    last_ts: 1_700_000_000_000,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    ...overrides,
  };
}

test("upsertMsg maintains ascending timestamp order and replaces existing messages in place", () => {
  const m2 = makeMsg({ msg_id: "m2", ts: 2000, text: "second" });
  const m1 = makeMsg({ msg_id: "m1", ts: 1000, text: "first" });

  let list = upsertMsg([], m2);
  list = upsertMsg(list, m1);
  assert.deepEqual(
    list.map((m) => m.msg_id),
    ["m1", "m2"],
  );

  const m2Updated = makeMsg({ msg_id: "m2", ts: 2000, text: "edited", is_pinned: true });
  list = upsertMsg(list, m2Updated);
  assert.equal(list.length, 2);
  assert.equal(list[1].text, "edited");
  assert.equal(list[1].is_pinned, true);
});

test("compareThreads orders pinned first, then newest timestamp regardless of unread", () => {
  const readOld = makeThread({ id: "a", last_ts: 100, unread_count: 0, is_pinned: false });
  const readNew = makeThread({ id: "b", last_ts: 200, unread_count: 0, is_pinned: false });
  const readSamePinned = makeThread({ id: "c", last_ts: 200, unread_count: 0, is_pinned: true });
  const pinnedOlder = makeThread({ id: "p", last_ts: 50, unread_count: 0, is_pinned: true });
  const unreadOld = makeThread({ id: "d", last_ts: 50, unread_count: 1, is_pinned: false });

  const sorted = [readOld, readNew, readSamePinned, pinnedOlder, unreadOld].sort(compareThreads);
  assert.deepEqual(
    sorted.map((t) => t.id),
    ["c", "p", "b", "a", "d"],
  );
});

test("pin activity uses a complete matching preview for a cached name-only notice", () => {
  const text = "An đã chỉnh sửa danh sách ghim";
  const msg = makeMsg({ msg_type: "group.action", text: "An" });
  const thread = makeThread({ kind: "group", last_preview: text });
  for (const last_preview of [text, "An: " + text, "An: đã chỉnh sửa danh sách ghim"]) {
    const repaired = withPinActivityPreview(msg, { ...thread, last_preview });
    assert.equal(getDisplayBodyText(repaired), text);
    assert.equal(bumpThreadList([thread], repaired, false)[0].last_preview, text);
  }
  assert.equal(msg.text, "An");
  for (const patch of [
    { ts: msg.ts - 1 }, { thread_id: "other" }, { sender_name: "Bình" }, { text: "Khác" },
    { msg_type: "chat.text" }, { msg_type: "chat.poll" }, { is_recalled: true },
    { attachment_url: "https://example.com/file" },
  ]) {
    const other = { ...msg, ...patch };
    assert.equal(withPinActivityPreview(other, thread), other);
  }
  assert.equal(withPinActivityPreview(msg, { ...thread, kind: "direct" }), msg);
  assert.equal(withPinActivityPreview(msg, { ...thread, last_preview: "Bình đã chỉnh sửa danh sách ghim" }), msg);
});

test("bumpThreadList formats group/outgoing previews, increments/clears unread, and preserves newer preview", () => {
  const threads = [
    makeThread({ id: "dm", kind: "direct", last_ts: 1000, last_preview: "Cu", unread_count: 1 }),
    makeThread({ id: "grp", kind: "group", last_ts: 2000, last_preview: "Cu", unread_count: 0 }),
  ];

  const numericSenderMsg = makeMsg({
    thread_id: "grp",
    sender_name: "1234567890",
    text: "Xin chao nhom",
    ts: 3000,
  });
  let next = bumpThreadList(threads, numericSenderMsg, true);
  assert.equal(next[0].id, "grp");
  assert.equal(next[0].last_preview, "Xin chao nhom");
  assert.equal(next[0].unread_count, 1);

  const namedMsg = makeMsg({
    thread_id: "grp",
    sender_name: "Minh",
    attachment_name: "doc.pdf",
    text: "",
    ts: 4000,
  });
  next = bumpThreadList(next, namedMsg, true);
  assert.equal(next[0].id, "grp");
  assert.equal(next[0].last_preview, "Minh: [Tệp: doc.pdf]");
  assert.equal(next[0].unread_count, 2);

  const olderMsg = makeMsg({
    thread_id: "grp",
    sender_name: "Lan",
    text: "Tin cu hon",
    ts: 3500,
  });
  next = bumpThreadList(next, olderMsg, false);
  assert.equal(next[0].last_preview, "Minh: [Tệp: doc.pdf]");
  assert.equal(next[0].last_ts, 4000);
  assert.equal(next[0].unread_count, 2);

  const outMsg = makeMsg({
    thread_id: "dm",
    is_outgoing: true,
    text: "Bạn: Ok nha",
    ts: 5000,
  });
  next = bumpThreadList(next, outMsg, true);
  const dm = next.find((t) => t.id === "dm")!;
  assert.equal(dm.unread_count, 0);
  assert.equal(dm.last_preview, "Bạn: Ok nha");

  const unknown = makeMsg({ thread_id: "missing-999", ts: 9999 });
  assert.deepEqual(bumpThreadList(next, unknown, true), next);
});

test("upsertMsg replaces matching opt- optimistic bubble on confirmed outgoing message", () => {
  const opt = makeMsg({
    msg_id: "opt-123",
    is_outgoing: true,
    text: "Xin chao",
    ts: 1_700_000_001_000,
    send_status: "sending",
  });
  const confirmed = makeMsg({
    msg_id: "srv-456",
    is_outgoing: true,
    text: "Xin chao",
    ts: 1_700_000_002_500,
  });
  const list = upsertMsg([opt], confirmed);
  assert.equal(list.length, 1);
  assert.equal(list[0].msg_id, "srv-456");
});

test("getDisplayBodyText suppresses redundant file/media text and preserves captions", () => {
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "share.file",
        text: "[Tập tin] bao_cao.pdf",
        attachment_url: "https://f.zdn.vn/bao_cao.pdf",
        attachment_name: "bao_cao.pdf",
      }),
    ),
    "",
  );
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "chat.file",
        text: "bao_cao.pdf",
        attachment_url: "https://f.zdn.vn/bao_cao.pdf",
        attachment_name: "bao_cao.pdf",
      }),
    ),
    "",
  );
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "chat.file",
        text: "[Tập tin] bao_cao.pdf\nXem trang 2 nha",
        attachment_url: "https://f.zdn.vn/bao_cao.pdf",
        attachment_name: "bao_cao.pdf",
      }),
    ),
    "Xem trang 2 nha",
  );
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "chat.photo",
        text: "[Hình ảnh]",
        attachment_url: "https://f.zdn.vn/a.jpg",
      }),
    ),
    "",
  );
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "chat.photo",
        text: "@All e gửi todolist nhé",
        attachment_url: "https://f.zdn.vn/a.jpg",
        attachment_name: "@All e gửi todolist nhé",
      }),
    ),
    "@All e gửi todolist nhé",
  );
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "chat.recommended",
        text: "https://example.com/article",
        attachment_url: "https://f10-zpc.zdn.vn/thumb.jpg",
        attachment_name: "https://example.com/article",
      }),
    ),
    "https://example.com/article",
  );
  assert.equal(
    getDisplayBodyText(
      makeMsg({
        msg_type: "chat.link",
        text: "Tiêu đề bài báo",
        attachment_url: "https://f10-zpc.zdn.vn/thumb.jpg",
        attachment_name: "Tiêu đề bài báo",
      }),
    ),
    "Tiêu đề bài báo",
  );
});

test("splitTextLinks parses http/https URLs and trims trailing punctuation cleanly", () => {
  assert.deepEqual(splitTextLinks("Xem http://example.com/a(b)."), [
    { text: "Xem " },
    { text: "http://example.com/a(b)", url: "http://example.com/a(b)" },
    { text: "." },
  ]);
  assert.deepEqual(splitTextLinks("(https://litechat.app/test?x=1), ok"), [
    { text: "(" },
    { text: "https://litechat.app/test?x=1", url: "https://litechat.app/test?x=1" },
    { text: "), ok" },
  ]);
});

test("computeLayoutMode and looksLikePhoneQuery enforce responsive breakpoints and VN phone detection", () => {
  assert.deepEqual(computeLayoutMode(500, false), { mode: "single", autoCompactDrawer: true });
  assert.deepEqual(computeLayoutMode(800, false), { mode: "compact", autoCompactDrawer: true });
  assert.deepEqual(computeLayoutMode(1000, true), { mode: "compact", autoCompactDrawer: true });
  assert.deepEqual(computeLayoutMode(1280, true), { mode: "compact", autoCompactDrawer: false });
  assert.deepEqual(computeLayoutMode(1280, false), { mode: "full", autoCompactDrawer: false });

  assert.deepEqual(resolveSingleModeTransition("full", "single", true), {
    enteredSingleWithActiveChat: true,
    nextMobilePane: "chat",
  });
  assert.deepEqual(resolveSingleModeTransition("compact", "single", true), {
    enteredSingleWithActiveChat: true,
    nextMobilePane: "chat",
  });
  assert.deepEqual(resolveSingleModeTransition("full", "single", false), {
    enteredSingleWithActiveChat: false,
    nextMobilePane: "list",
  });
  assert.deepEqual(resolveSingleModeTransition("single", "single", true), {
    enteredSingleWithActiveChat: false,
    nextMobilePane: null,
  });
  assert.deepEqual(resolveSingleModeTransition("single", "compact", true), {
    enteredSingleWithActiveChat: false,
    nextMobilePane: null,
  });

  assert.equal(looksLikePhoneQuery("0912 345 678"), true);
  assert.equal(looksLikePhoneQuery("+84912345678"), true);
  assert.equal(looksLikePhoneQuery("010-1234-5678"), true);
  assert.equal(looksLikePhoneQuery("+82 10-1234-5678"), true);
  assert.equal(looksLikePhoneQuery("821012345678"), true);
  assert.equal(looksLikePhoneQuery("+1 415 555 0100"), true);
  assert.equal(looksLikePhoneQuery("2025"), false);
  assert.equal(looksLikePhoneQuery("Minh Anh"), false);
  assert.equal(looksLikePhoneQuery("김민수"), false);
});

test("filterThreadsByFolder, countFolderUnread, and extractFirstUrl support custom folders and links", () => {
  const threads = [
    makeThread({ id: "u1", kind: "direct", unread_count: 3, is_muted: false }),
    makeThread({ id: "g1", kind: "group", unread_count: 5, is_muted: true }),
    makeThread({ id: "g2", kind: "group", unread_count: 2, is_muted: false }),
    makeThread({ id: "c1", kind: "cloud", unread_count: 0, is_muted: false }),
  ];
  const folders: ChatFolderDto[] = [
    {
      id: "work",
      name: "Cong viec",
      icon: "briefcase",
      color: "",
      thread_ids: ["u1"],
      excluded_thread_ids: [],
      include_kinds: ["group"],
      only_unread: false,
      exclude_muted: true,
      position: 1,
      remote_label_id: null,
    },
    {
      id: "unread-vip",
      name: "Chua doc VIP",
      icon: "star",
      color: "",
      thread_ids: [],
      excluded_thread_ids: [],
      include_kinds: [],
      only_unread: true,
      exclude_muted: false,
      position: 2,
      remote_label_id: null,
    },
  ];

  assert.deepEqual(
    filterThreadsByFolder(threads, "custom:work", folders).map((t) => t.id),
    ["u1", "g2"],
  );
  assert.equal(countFolderUnread(threads, "custom:work", folders), 5);

  assert.deepEqual(
    filterThreadsByFolder(threads, "custom:unread-vip", folders).map((t) => t.id),
    ["u1", "g1", "g2"],
  );
  assert.equal(countFolderUnread(threads, "unread", folders), 10);
  assert.equal(countFolderUnread(threads, "group", folders), 2);

  assert.equal(
    extractFirstUrl("Tai tai lieu tai https://teza.app/docs(v2)."),
    "https://teza.app/docs(v2)",
  );
  assert.equal(extractFirstUrl("Khong co lien ket"), null);
});

test("findFirstUnreadMsgId uses last_read_in_ts watermark with count fallback and bumpThreadList updates receipt watermarks", () => {
  const msgs = [
    makeMsg({ msg_id: "m1", ts: 1000, is_outgoing: false }),
    makeMsg({ msg_id: "m2", ts: 2000, is_outgoing: true }),
    makeMsg({ msg_id: "m3", ts: 3000, is_outgoing: false }),
    makeMsg({ msg_id: "m4", ts: 4000, is_outgoing: false }),
  ];

  assert.equal(findFirstUnreadMsgId(msgs, 1000, 0), null);
  assert.equal(findFirstUnreadMsgId(msgs, 2500, 1), "m3");
  assert.equal(findFirstUnreadMsgId(msgs, 0, 2), "m3");
  assert.equal(findFirstUnreadMsgId(msgs, 0, 1), "m4");

  const threads = [
    makeThread({ id: "t1", last_ts: 1000, unread_count: 0, last_read_in_ts: 1000, peer_read_ts: 1000 }),
  ];
  const afterUnreadIn = bumpThreadList(
    threads,
    makeMsg({ thread_id: "t1", ts: 3000, is_outgoing: false, text: "Ping" }),
    true,
  );
  assert.equal(afterUnreadIn[0].peer_read_ts, 3000);
  assert.equal(afterUnreadIn[0].last_read_in_ts, 1000);
  assert.equal(afterUnreadIn[0].unread_count, 1);

  const afterReadIn = bumpThreadList(
    afterUnreadIn,
    makeMsg({ thread_id: "t1", ts: 4000, is_outgoing: false, text: "Seen now" }),
    false,
  );
  assert.equal(afterReadIn[0].peer_read_ts, 4000);
  assert.equal(afterReadIn[0].last_read_in_ts, 4000);

  const dayMs = 86_400_000;
  const phoneSyncedMsgs = [
    makeMsg({ msg_id: "y1", ts: 1000, is_outgoing: false }),
    makeMsg({ msg_id: "y2", ts: 2000, is_outgoing: false }),
    makeMsg({ msg_id: "today-out", ts: dayMs + 1000, is_outgoing: true }),
    makeMsg({ msg_id: "today-in", ts: dayMs + 2000, is_outgoing: false }),
  ];
  assert.equal(findFirstUnreadMsgId(phoneSyncedMsgs, 500, 1), "today-in");

  const endingWithOutgoing = [
    makeMsg({ msg_id: "y1", ts: 1000, is_outgoing: false }),
    makeMsg({ msg_id: "today-out", ts: dayMs + 1000, is_outgoing: true }),
  ];
  assert.equal(findFirstUnreadMsgId(endingWithOutgoing, 500, 1), null);

  const manyStaleMsgs = Array.from({ length: 30 }, (_, idx) =>
    makeMsg({
      msg_id: `m-${idx}`,
      ts: 1_000_000 + idx * 1_000_000,
      is_outgoing: false,
    }),
  );
  assert.equal(findFirstUnreadMsgId(manyStaleMsgs, 500_000, 1), "m-29");

  assert.equal(findFirstUnreadMsgId(manyStaleMsgs, 5_000_000, 25), "m-5");
});

test("filterThreadsByFolder handles excluded_thread_ids, archived view, and moveArrayItem", () => {
  const threads = [
    makeThread({ id: "u1", kind: "direct", unread_count: 2 }),
    makeThread({ id: "g1", kind: "group", unread_count: 1 }),
    makeThread({ id: "g2", kind: "group", unread_count: 4 }),
    makeThread({ id: "arch1", kind: "direct", unread_count: 3, is_archived: true }),
  ];
  const folders = [
    {
      id: "work",
      name: "Work",
      icon: "briefcase",
      color: "",
      thread_ids: ["u1"],
      excluded_thread_ids: ["g2"],
      include_kinds: ["group" as const],
      only_unread: false,
      exclude_muted: false,
      position: 1,
      remote_label_id: null,
    },
  ];

  assert.deepEqual(
    filterThreadsByFolder(threads, "all", folders).map((t) => t.id),
    ["u1", "g1", "g2"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "unread", folders).map((t) => t.id),
    ["u1", "g1", "g2"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "custom:work", folders).map((t) => t.id),
    ["u1", "g1"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "archived", folders).map((t) => t.id),
    ["arch1"],
  );
  assert.equal(countFolderUnread(threads, "all", folders), 7);

  const src = ["a", "b", "c"];
  assert.deepEqual(moveArrayItem(src, 2, 0), ["c", "a", "b"]);
  assert.deepEqual(src, ["a", "b", "c"]);
});

test("applyThreadReadSync clears unread & advances watermark on phone read, marks unread on phone unread, and leaves unknown threads untouched", () => {
  const initial = [
    makeThread({ id: "t1", last_ts: 5000, unread_count: 4, last_read_in_ts: 2000 }),
    makeThread({ id: "t2", last_ts: 4000, unread_count: 0, last_read_in_ts: 4500 }),
    makeThread({ id: "t3", last_ts: 3000, unread_count: 2 }),
  ];

  const afterReadT1 = applyThreadReadSync(initial, "t1", false);
  assert.notEqual(afterReadT1, initial);
  assert.equal(initial[0].unread_count, 4);
  assert.equal(afterReadT1[0].unread_count, 0);
  assert.equal(afterReadT1[0].last_read_in_ts, 5000);
  assert.equal(afterReadT1[1], initial[1]);

  const afterReadT3 = applyThreadReadSync(afterReadT1, "t3", false);
  assert.equal(afterReadT3[2].unread_count, 0);
  assert.equal(afterReadT3[2].last_read_in_ts, 3000);

  const afterReadT2 = applyThreadReadSync(afterReadT3, "t2", false);
  assert.equal(afterReadT2[1].unread_count, 0);
  assert.equal(afterReadT2[1].last_read_in_ts, 4500);

  const afterUnreadT1 = applyThreadReadSync(afterReadT2, "t1", true);
  assert.equal(afterUnreadT1[0].unread_count, 1);
  assert.equal(afterUnreadT1[0].last_read_in_ts, 5000);

  const afterUnreadExisting = applyThreadReadSync(initial, "t1", true);
  assert.equal(afterUnreadExisting[0].unread_count, 4);

  assert.equal(applyThreadReadSync(initial, "missing-thread", false), initial);
  assert.equal(applyThreadReadSync(initial, "missing-thread", true), initial);
});

test("shouldAutoMarkReadOnFocus enforces focus, visibility, auth, lock, webApp, unread, and near-bottom guards", () => {
  const base = {
    authed: true,
    isLocked: false,
    hasActiveWebApp: false,
    webAppHubOpen: false,
    windowFocused: true,
    visibilityState: "visible",
    selectedId: "t1",
    pendingMarkReadId: "t1",
    activeThreadUnread: 0,
    distFromBottom: 20,
    isScrollable: true,
    chatPaneVisible: true,
    initialScrollReady: true,
  };

  assert.equal(shouldAutoMarkReadOnFocus(base), true);
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, pendingMarkReadId: null, activeThreadUnread: 2 }),
    true,
  );
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, distFromBottom: 89 }), true);
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, distFromBottom: 0, isScrollable: false }),
    true,
  );
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, distFromBottom: null, isScrollable: false }),
    true,
  );

  assert.equal(shouldAutoMarkReadOnFocus({ ...base, distFromBottom: 90 }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, distFromBottom: 320 }), false);

  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, distFromBottom: null, isScrollable: undefined }),
    false,
  );
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, distFromBottom: null, isScrollable: true }),
    false,
  );

  assert.equal(shouldAutoMarkReadOnFocus({ ...base, windowFocused: false }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, visibilityState: "hidden" }), false);

  assert.equal(shouldAutoMarkReadOnFocus({ ...base, authed: false }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, isLocked: true }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, hasActiveWebApp: true }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, webAppHubOpen: true }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, chatPaneVisible: false }), false);
  assert.equal(shouldAutoMarkReadOnFocus({ ...base, initialScrollReady: false }), false);

  assert.equal(shouldAutoMarkReadOnFocus({ ...base, selectedId: null }), false);
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, pendingMarkReadId: null, activeThreadUnread: 0 }),
    false,
  );
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, pendingMarkReadId: "other", activeThreadUnread: 0 }),
    false,
  );

  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, distFromBottom: 120, nearBottomThresholdPx: 140 }),
    true,
  );
});

test("applyOpenThreadSearchState, resolveFolderForOpenedThread, and computeThreadRenderLimitForTarget clear search and reveal opened threads", () => {
  const threads = [
    makeThread({ id: "dm-minh", title: "Trần Minh", kind: "direct", last_ts: 5000 }),
    makeThread({ id: "grp-1", title: "Nhóm Kỹ thuật", kind: "group", last_ts: 4000 }),
    makeThread({ id: "arch-1", title: "Lưu trữ", kind: "direct", last_ts: 3000, is_archived: true }),
    makeThread({ id: "phone-new", title: "Liên hệ mới", kind: "direct", last_ts: 0 }),
  ];
  const folders: ChatFolderDto[] = [
    {
      id: "work",
      name: "Work",
      icon: "briefcase",
      color: "",
      thread_ids: ["grp-1"],
      excluded_thread_ids: [],
      include_kinds: [],
      only_unread: false,
      exclude_muted: false,
      position: 1,
      remote_label_id: null,
    },
  ];

  assert.deepEqual(
    applyOpenThreadSearchState(
      { filterText: "Kỹ thuật", selectedId: "dm-minh", folder: "group" },
      "grp-1",
      threads,
      folders,
    ),
    {
      filterText: "",
      selectedId: "grp-1",
      folder: "group",
      clearedSearch: true,
      shouldScrollSidebar: true,
    },
  );

  assert.deepEqual(
    applyOpenThreadSearchState(
      { filterText: "Minh", selectedId: "dm-minh", folder: "all" },
      "dm-minh",
      threads,
      folders,
    ),
    {
      filterText: "",
      selectedId: "dm-minh",
      folder: "all",
      clearedSearch: true,
      shouldScrollSidebar: true,
    },
  );

  assert.deepEqual(
    applyOpenThreadSearchState(
      { filterText: "0912345678", selectedId: "grp-1", folder: "group" },
      "phone-new",
      threads,
      folders,
    ),
    {
      filterText: "",
      selectedId: "phone-new",
      folder: "priority",
      clearedSearch: true,
      shouldScrollSidebar: true,
    },
  );

  assert.deepEqual(
    applyOpenThreadSearchState(
      { filterText: "abc", selectedId: "dm-minh", folder: "all" },
      "arch-1",
      threads,
      folders,
    ),
    {
      filterText: "",
      selectedId: "arch-1",
      folder: "archived",
      clearedSearch: true,
      shouldScrollSidebar: true,
    },
  );

  assert.deepEqual(
    applyOpenThreadSearchState(
      { filterText: "", selectedId: "dm-minh", folder: "custom:work" },
      "grp-1",
      threads,
      folders,
    ),
    {
      filterText: "",
      selectedId: "grp-1",
      folder: "custom:work",
      clearedSearch: false,
      shouldScrollSidebar: false,
    },
  );

  assert.equal(resolveFolderForOpenedThread(threads, "dm-minh", "custom:work", folders), "priority");
  assert.equal(resolveFolderForOpenedThread(threads, "grp-1", "custom:work", folders), "custom:work");

  const manyThreads = Array.from({ length: 160 }, (_, idx) =>
    makeThread({ id: `t-${idx}`, last_ts: 10_000 - idx }),
  );
  assert.equal(computeThreadRenderLimitForTarget(manyThreads, "t-0", 100), 100);
  assert.equal(computeThreadRenderLimitForTarget(manyThreads, "t-99", 100), 100);
  assert.equal(computeThreadRenderLimitForTarget(manyThreads, "t-100", 100), 200);
  assert.equal(computeThreadRenderLimitForTarget(manyThreads, "t-142", 100), 200);
  assert.equal(computeThreadRenderLimitForTarget(manyThreads, "missing", 100), 100);
  assert.equal(computeThreadRenderLimitForTarget(manyThreads, null, 100), 100);
});

test("normalizeReactionEmoji and normalizeReactions align canonical palette, variants, and extended mobile emojis", () => {
  assert.deepEqual(QUICK_REACTION_EMOJIS, ["👍", "❤️", "😆", "😮", "😢", "😠"]);

  assert.equal(normalizeReactionEmoji("/-strong"), "👍");
  assert.equal(normalizeReactionEmoji("/-heart"), "❤️");
  assert.equal(normalizeReactionEmoji("❤"), "❤️");
  assert.equal(normalizeReactionEmoji(":>"), "😆");
  assert.equal(normalizeReactionEmoji(":o"), "😮");
  assert.equal(normalizeReactionEmoji(":-(("), "😢");
  assert.equal(normalizeReactionEmoji("😭"), "😢");
  assert.equal(normalizeReactionEmoji(":-h"), "😠");
  assert.equal(normalizeReactionEmoji("😡"), "😠");

  assert.equal(normalizeReactionEmoji(""), "");
  assert.equal(normalizeReactionEmoji("/-none"), "");
  assert.equal(normalizeReactionEmoji("NONE"), "");

  assert.equal(normalizeReactionEmoji("😂"), "😂");
  assert.equal(normalizeReactionEmoji("🔥"), "🔥");
  assert.equal(normalizeReactionEmoji("🎉"), "🎉");

  assert.deepEqual(
    normalizeReactions([
      { emoji: "❤", count: 1, me: false },
      { emoji: "❤️", count: 1, me: true },
      { emoji: "😂", count: 2, me: false },
      { emoji: "😆", count: 1, me: false },
      { emoji: "👍", count: 0, me: false },
      { emoji: "/-none", count: 1, me: false },
    ]),
    [
      { emoji: "❤️", count: 2, me: true },
      { emoji: "😂", count: 2, me: false },
      { emoji: "😆", count: 1, me: false },
    ],
  );
});

test("applyOptimisticReaction and reconcileUpdatedMessage handle 2-way add, switch, unreact, and pagination bounds", () => {
  let reactions = applyOptimisticReaction([], "❤️");
  assert.deepEqual(reactions, [{ emoji: "❤️", count: 1, me: true }]);

  reactions = applyOptimisticReaction(reactions, "👍");
  assert.deepEqual(reactions, [{ emoji: "👍", count: 1, me: true }]);

  reactions = applyOptimisticReaction(reactions, "👍");
  assert.deepEqual(reactions, []);

  const withPeer = [{ emoji: "😮", count: 1, me: false }];
  const joinedPeer = applyOptimisticReaction(withPeer, "😮");
  assert.deepEqual(joinedPeer, [{ emoji: "😮", count: 2, me: true }]);
  const switched = applyOptimisticReaction(joinedPeer, "😢");
  assert.deepEqual(switched, [
    { emoji: "😮", count: 1, me: false },
    { emoji: "😢", count: 1, me: true },
  ]);

  assert.deepEqual(
    applyOptimisticReaction([{ emoji: "❤", count: 1, me: true }], "❤️"),
    [],
  );
  assert.deepEqual(
    applyOptimisticReaction([{ emoji: "🔥", count: 2, me: true }], "🔥"),
    [{ emoji: "🔥", count: 1, me: false }],
  );

  const windowMsgs = [
    makeMsg({ msg_id: "m10", ts: 5000, reactions: [{ emoji: "👍", count: 1, me: true }] }),
    makeMsg({ msg_id: "m11", ts: 6000, reactions: [] }),
  ];
  const afterPhoneSwitch = reconcileUpdatedMessage(
    windowMsgs,
    makeMsg({
      msg_id: "m10",
      ts: 5000,
      reactions: [
        { emoji: "❤", count: 1, me: true },
        { emoji: "😮", count: 1, me: false },
      ],
    }),
  );
  assert.equal(afterPhoneSwitch.length, 2);
  assert.deepEqual(afterPhoneSwitch[0].reactions, [
    { emoji: "❤️", count: 1, me: true },
    { emoji: "😮", count: 1, me: false },
  ]);

  const afterPhoneRemove = reconcileUpdatedMessage(
    afterPhoneSwitch,
    makeMsg({ msg_id: "m10", ts: 5000, reactions: [] }),
  );
  assert.deepEqual(afterPhoneRemove[0].reactions, []);

  const olderUnloaded = makeMsg({
    msg_id: "m1-old",
    ts: 1000,
    reactions: [{ emoji: "❤️", count: 1, me: false }],
  });
  assert.equal(reconcileUpdatedMessage(afterPhoneRemove, olderUnloaded), afterPhoneRemove);
});

test("poll deduplication and merge helpers prevent duplicate optimistic poll cards and preserve metadata", () => {
  const fullPoll: PollDto = {
    poll_id: 9001,
    question: "Trưa nay ăn gì?",
    options: [
      { id: 1, content: "Phở", votes: 1, voted: true },
      { id: 2, content: "Cơm tấm", votes: 0, voted: false },
    ],
    allow_multi: true,
    allow_add_option: true,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };
  const sparsePoll: PollDto = {
    poll_id: 9001,
    question: "Bình chọn",
    options: [],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };

  const mergedSparse = mergePollDto(fullPoll, sparsePoll);
  assert.equal(mergedSparse.question, "Trưa nay ăn gì?");
  assert.equal(mergedSparse.options.length, 2);
  assert.equal(mergedSparse.allow_multi, true);
  assert.equal(mergedSparse.allow_add_option, true);

  const optimisticMsg = makeMsg({
    msg_id: "poll-9001",
    thread_id: "grp-1",
    msg_type: "chat.poll",
    text: "Bình chọn: Trưa nay ăn gì?",
    attachment_name: `teza-poll:${JSON.stringify(fullPoll)}`,
    ts: 10_000,
    is_outgoing: true,
  });
  const realSparseServerMsg = makeMsg({
    msg_id: "srv-778899",
    thread_id: "grp-1",
    msg_type: "chat.poll",
    text: "Bình chọn: Trưa nay ăn gì?",
    attachment_name: `teza-poll:${JSON.stringify(sparsePoll)}`,
    ts: 10_500,
    is_outgoing: true,
  });

  const afterRealArrives = upsertMsg([optimisticMsg], realSparseServerMsg);
  assert.equal(afterRealArrives.length, 1);
  assert.equal(afterRealArrives[0].msg_id, "srv-778899");
  assert.ok(afterRealArrives[0].attachment_name?.includes("Phở"));

  const localOptimistic = makeMsg({
    ...optimisticMsg,
    msg_id: "local-poll-9001",
  });
  const afterReverseRace = upsertMsg([realSparseServerMsg], localOptimistic);
  assert.equal(afterReverseRace.length, 1);
  assert.equal(afterReverseRace[0].msg_id, "srv-778899");
  assert.ok(afterReverseRace[0].attachment_name?.includes("Cơm tấm"));

  const deduped = dedupeOptimisticPollMessages([optimisticMsg, localOptimistic, realSparseServerMsg]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].msg_id, "srv-778899");
  assert.ok(deduped[0].attachment_name?.includes("Phở"));

  const lockedPoll: PollDto = {
    ...fullPoll,
    options: [
      { id: 1, content: "Phở", votes: 2, voted: true },
      { id: 2, content: "Cơm tấm", votes: 1, voted: false },
      { id: 3, content: "Bún bò", votes: 1, voted: true },
    ],
    closed: true,
  };
  const updatedList = applyPollUpdateToMessages(deduped, 9001, lockedPoll, "poll-9001");
  assert.equal(updatedList.length, 1);
  assert.equal(updatedList[0].msg_id, "srv-778899");
  assert.ok(updatedList[0].attachment_name?.includes("Bún bò"));
  assert.ok(updatedList[0].attachment_name?.includes('"closed":true'));

  const anonFullPoll: PollDto = { ...fullPoll, is_anonymous: true };
  const sparseWithRealQuestion: PollDto = {
    poll_id: 9001,
    question: "Trưa nay ăn gì?",
    options: [],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };
  const mergedRealQ = mergePollDto(anonFullPoll, sparseWithRealQuestion);
  assert.equal(mergedRealQ.question, "Trưa nay ăn gì?");
  assert.equal(mergedRealQ.options.length, 2);
  assert.equal(mergedRealQ.allow_multi, true);
  assert.equal(mergedRealQ.allow_add_option, true);
  assert.equal(mergedRealQ.is_anonymous, true);

  const optionsOnlyPartial: PollDto = {
    poll_id: 9001,
    question: "Bình chọn",
    options: [
      { id: 1, content: "Phở", votes: 3, voted: true },
      { id: 2, content: "Cơm tấm", votes: 1, voted: false },
    ],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };
  const mergedOptsOnly = mergePollDto(anonFullPoll, optionsOnlyPartial);
  assert.equal(mergedOptsOnly.question, "Trưa nay ăn gì?");
  assert.equal(mergedOptsOnly.options[0].votes, 3);
  assert.equal(mergedOptsOnly.allow_multi, true);
  assert.equal(mergedOptsOnly.allow_add_option, true);
  assert.equal(mergedOptsOnly.is_anonymous, true);

  const resyncOpen = mergePollDto(lockedPoll, { ...fullPoll, closed: false });
  assert.equal(resyncOpen.closed, true);
});

test("mergePollDto protects real question from vote-activity status strings", () => {
  const basePoll: PollDto = {
    poll_id: 9101,
    question: "Trưa nay ăn gì?",
    options: [
      { id: 1, content: "Phở", votes: 1, voted: true },
      { id: 2, content: "Bún bò", votes: 0, voted: false },
    ],
    allow_multi: true,
    allow_add_option: true,
    is_anonymous: true,
    expired_time: 1_800_000_000_000,
    closed: false,
  };

  const activityStrings = [
    "đã tham gia bình chọn",
    "An đã tham gia bình chọn",
    "Minh đã bình chọn",
    "đã bình chọn",
    "Lan đã khóa bình chọn",
    "Hùng đã thêm lựa chọn vào bình chọn",
    "voted",
    "Alice voted",
    "Bob voted in the poll",
  ];

  for (const statusText of activityStrings) {
    assert.equal(isPollVoteActivityQuestion(statusText), true, `Expected activity text: ${statusText}`);
    const merged = mergePollDto(basePoll, {
      poll_id: 9101,
      question: statusText,
      options: [
        { id: 1, content: "Phở", votes: 2, voted: true },
        { id: 2, content: "Bún bò", votes: 1, voted: false },
      ],
      allow_multi: false,
      allow_add_option: false,
      is_anonymous: false,
      expired_time: 0,
      closed: false,
    });
    assert.equal(merged.question, "Trưa nay ăn gì?", `Must not overwrite question with "${statusText}"`);
    assert.equal(merged.options[0].votes, 2);
    assert.equal(merged.options[1].votes, 1);
    assert.equal(merged.allow_multi, true);
    assert.equal(merged.allow_add_option, true);
    assert.equal(merged.is_anonymous, true);
    assert.equal(merged.expired_time, 1_800_000_000_000);
  }

  assert.equal(isPollVoteActivityQuestion("Bạn đã bình chọn chưa?"), false);
  assert.equal(isPollVoteActivityQuestion("Trưa nay ăn gì?"), false);

  const activityExisting: PollDto = {
    ...basePoll,
    question: "An đã tham gia bình chọn",
  };
  const upgraded = mergePollDto(activityExisting, {
    ...basePoll,
    question: "Tối nay đi đâu?",
  });
  assert.equal(upgraded.question, "Tối nay đi đâu?");
});

test("dedupeOptimisticPollMessages collapses multiple real server poll rows into one canonical card", () => {
  const createPoll: PollDto = {
    poll_id: 9202,
    question: "Chọn địa điểm team building",
    options: [
      { id: 1, content: "Đà Lạt", votes: 0, voted: false },
      { id: 2, content: "Phú Quốc", votes: 0, voted: false },
    ],
    allow_multi: true,
    allow_add_option: true,
    is_anonymous: true,
    expired_time: 0,
    closed: false,
  };
  const vote1Poll: PollDto = {
    poll_id: 9202,
    question: "Bình đã tham gia bình chọn",
    options: [
      { id: 1, content: "Đà Lạt", votes: 1, voted: false },
      { id: 2, content: "Phú Quốc", votes: 0, voted: false },
    ],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };
  const vote2Poll: PollDto = {
    poll_id: 9202,
    question: "Chi đã bình chọn",
    options: [
      { id: 1, content: "Đà Lạt", votes: 1, voted: false },
      { id: 2, content: "Phú Quốc", votes: 2, voted: true },
    ],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: true,
  };

  const realCreate = makeMsg({
    msg_id: "srv-create-100",
    thread_id: "grp-team",
    sender_id: "u-an",
    sender_name: "An",
    is_outgoing: true,
    msg_type: "chat.poll",
    text: "Bình chọn: Chọn địa điểm team building",
    attachment_name: `teza-poll:${JSON.stringify(createPoll)}`,
    ts: 10_000,
  });
  const chatBetween1 = makeMsg({ msg_id: "m-chat-1", thread_id: "grp-team", text: "Vote đi mn", ts: 11_000 });
  const realVote1 = makeMsg({
    msg_id: "srv-vote-200",
    thread_id: "grp-team",
    sender_id: "u-binh",
    sender_name: "Bình",
    is_outgoing: false,
    msg_type: "chat.poll",
    text: "Bình đã tham gia bình chọn",
    attachment_name: `teza-poll:${JSON.stringify(vote1Poll)}`,
    ts: 12_000,
  });
  const chatBetween2 = makeMsg({ msg_id: "m-chat-2", thread_id: "grp-team", text: "Ok nha", ts: 13_000 });
  const realVote2 = makeMsg({
    msg_id: "srv-vote-300",
    thread_id: "grp-team",
    sender_id: "u-chi",
    sender_name: "Chi",
    is_outgoing: false,
    msg_type: "chat.poll",
    text: "Chi đã bình chọn",
    attachment_name: `teza-poll:${JSON.stringify(vote2Poll)}`,
    ts: 15_000,
  });

  const deduped = dedupeOptimisticPollMessages([
    realCreate,
    chatBetween1,
    realVote1,
    chatBetween2,
    realVote2,
  ]);
  assert.equal(deduped.length, 3);
  assert.deepEqual(
    deduped.map((m) => m.msg_id),
    ["srv-create-100", "m-chat-1", "m-chat-2"],
  );
  assert.equal(deduped[0].ts, 10_000);
  assert.equal(deduped[0].sender_id, "u-an");
  assert.equal(deduped[0].sender_name, "An");
  assert.equal(deduped[0].is_outgoing, true);

  const merged = parsePollPayload(deduped[0])!;
  assert.equal(merged.poll_id, 9202);
  assert.equal(merged.question, "Chọn địa điểm team building");
  assert.equal(merged.options[0].votes, 1);
  assert.equal(merged.options[1].votes, 2);
  assert.equal(merged.allow_multi, true);
  assert.equal(merged.allow_add_option, true);
  assert.equal(merged.is_anonymous, true);
  assert.equal(merged.closed, true);

  const outOfOrder = dedupePollMessages([realVote2, realCreate, realVote1]);
  assert.equal(outOfOrder.length, 1);
  assert.equal(outOfOrder[0].msg_id, "srv-create-100");
  assert.equal(outOfOrder[0].ts, 10_000);
  const outOfOrderPoll = parsePollPayload(outOfOrder[0])!;
  assert.equal(outOfOrderPoll.question, "Chọn địa điểm team building");
  assert.equal(outOfOrderPoll.options[1].votes, 2);
  assert.equal(outOfOrderPoll.closed, true);

  const otherThreadPoll = makeMsg({ ...realVote1, msg_id: "srv-other-thread", thread_id: "grp-other" });
  const twoThreads = [realCreate, otherThreadPoll];
  assert.equal(dedupeOptimisticPollMessages(twoThreads), twoThreads);
});

test("upsertMsg and reconcileUpdatedMessage merge real-vs-real poll vote messages in place without duplicating", () => {
  const createPoll: PollDto = {
    poll_id: 9303,
    question: "Họp lúc mấy giờ?",
    options: [
      { id: 1, content: "9:00", votes: 1, voted: true },
      { id: 2, content: "14:00", votes: 0, voted: false },
    ],
    allow_multi: false,
    allow_add_option: true,
    is_anonymous: false,
    expired_time: 0,
    closed: false,
  };
  const realCreate = makeMsg({
    msg_id: "srv-poll-orig",
    thread_id: "grp-1",
    sender_id: "u1",
    sender_name: "An",
    is_outgoing: true,
    msg_type: "chat.poll",
    text: "Bình chọn: Họp lúc mấy giờ?",
    attachment_name: `teza-poll:${JSON.stringify(createPoll)}`,
    ts: 20_000,
  });
  const followUpChat = makeMsg({
    msg_id: "m-after",
    thread_id: "grp-1",
    text: "Mọi người vote sớm nhé",
    ts: 21_000,
  });
  const realVote = makeMsg({
    msg_id: "srv-poll-vote-2",
    thread_id: "grp-1",
    sender_id: "u2",
    sender_name: "Bình",
    is_outgoing: false,
    msg_type: "chat.poll",
    text: "Bình đã tham gia bình chọn",
    attachment_name: `teza-poll:${JSON.stringify({
      poll_id: 9303,
      question: "Bình đã tham gia bình chọn",
      options: [
        { id: 1, content: "9:00", votes: 1, voted: true },
        { id: 2, content: "14:00", votes: 2, voted: false },
      ],
      allow_multi: false,
      allow_add_option: false,
      is_anonymous: false,
      expired_time: 0,
      closed: false,
    } satisfies PollDto)}`,
    ts: 25_000,
  });

  const afterVote = upsertMsg([realCreate, followUpChat], realVote);
  assert.equal(afterVote.length, 2);
  assert.deepEqual(
    afterVote.map((m) => m.msg_id),
    ["srv-poll-orig", "m-after"],
  );
  assert.equal(afterVote[0].ts, 20_000);
  assert.equal(afterVote[0].sender_id, "u1");
  assert.equal(afterVote[0].sender_name, "An");
  assert.equal(afterVote[0].is_outgoing, true);
  const pollAfterVote = parsePollPayload(afterVote[0])!;
  assert.equal(pollAfterVote.question, "Họp lúc mấy giờ?");
  assert.equal(pollAfterVote.options[1].votes, 2);
  assert.equal(pollAfterVote.allow_add_option, true);

  const realLock = makeMsg({
    msg_id: "srv-poll-lock-3",
    thread_id: "grp-1",
    sender_id: "u1",
    sender_name: "An",
    is_outgoing: true,
    msg_type: "chat.poll",
    text: "An đã khóa bình chọn",
    attachment_name: `teza-poll:${JSON.stringify({
      poll_id: 9303,
      question: "An đã khóa bình chọn",
      options: [],
      allow_multi: false,
      allow_add_option: false,
      is_anonymous: false,
      expired_time: 0,
      closed: true,
    } satisfies PollDto)}`,
    ts: 30_000,
  });
  const afterLock = reconcileUpdatedMessage(afterVote, realLock);
  assert.equal(afterLock.length, 2);
  assert.equal(afterLock[0].msg_id, "srv-poll-orig");
  assert.equal(afterLock[0].ts, 20_000);
  const pollAfterLock = parsePollPayload(afterLock[0])!;
  assert.equal(pollAfterLock.question, "Họp lúc mấy giờ?");
  assert.equal(pollAfterLock.options[1].votes, 2);
  assert.equal(pollAfterLock.closed, true);

  const outOfOrderUpsert = upsertMsg([realVote], realCreate);
  assert.equal(outOfOrderUpsert.length, 1);
  assert.equal(outOfOrderUpsert[0].msg_id, "srv-poll-vote-2");
  const outOfOrderPoll = parsePollPayload(outOfOrderUpsert[0])!;
  assert.equal(outOfOrderPoll.question, "Họp lúc mấy giờ?");
  assert.equal(outOfOrderPoll.options[1].votes, 2);
  assert.equal(outOfOrderPoll.allow_add_option, true);
});

test("applyPollUpdateToMessages updates all matching rows and dedupes stray duplicates for pollId", () => {
  const createPoll: PollDto = {
    poll_id: 9404,
    question: "Thứ 6 đi ăn lẩu?",
    options: [
      { id: 1, content: "Đi", votes: 1, voted: true },
      { id: 2, content: "Bận", votes: 0, voted: false },
    ],
    allow_multi: false,
    allow_add_option: true,
    is_anonymous: true,
    expired_time: 0,
    closed: false,
  };
  const optimisticRow = makeMsg({
    msg_id: "poll-9404",
    thread_id: "grp-1",
    msg_type: "chat.poll",
    attachment_name: `teza-poll:${JSON.stringify(createPoll)}`,
    ts: 9_900,
    is_outgoing: true,
  });
  const realCreate = makeMsg({
    msg_id: "srv-9404-a",
    thread_id: "grp-1",
    sender_id: "u1",
    sender_name: "An",
    is_outgoing: true,
    msg_type: "chat.poll",
    attachment_name: `teza-poll:${JSON.stringify({ ...createPoll, options: [], allow_add_option: false, is_anonymous: false })}`,
    ts: 10_000,
  });
  const otherMsg = makeMsg({ msg_id: "m-normal", thread_id: "grp-1", text: "ok", ts: 11_000 });
  const strayVoteDup = makeMsg({
    msg_id: "srv-9404-b",
    thread_id: "grp-1",
    sender_id: "u2",
    sender_name: "Bình",
    is_outgoing: false,
    msg_type: "chat.poll",
    attachment_name: `teza-poll:${JSON.stringify({
      poll_id: 9404,
      question: "Bình đã tham gia bình chọn",
      options: [
        { id: 1, content: "Đi", votes: 2, voted: true },
        { id: 2, content: "Bận", votes: 0, voted: false },
      ],
      allow_multi: false,
      allow_add_option: false,
      is_anonymous: false,
      expired_time: 0,
      closed: false,
    } satisfies PollDto)}`,
    ts: 12_000,
  });
  const unrelatedPoll = makeMsg({
    msg_id: "srv-9999",
    thread_id: "grp-1",
    msg_type: "chat.poll",
    attachment_name: `teza-poll:${JSON.stringify({ ...createPoll, poll_id: 9999, question: "Khác" })}`,
    ts: 13_000,
  });

  const serverUpdate: PollDto = {
    poll_id: 9404,
    question: "voted",
    options: [
      { id: 1, content: "Đi", votes: 3, voted: true },
      { id: 2, content: "Bận", votes: 1, voted: false },
    ],
    allow_multi: false,
    allow_add_option: false,
    is_anonymous: false,
    expired_time: 0,
    closed: true,
  };

  const result = applyPollUpdateToMessages(
    [optimisticRow, realCreate, otherMsg, strayVoteDup, unrelatedPoll],
    9404,
    serverUpdate,
    "srv-9404-b",
  );

  assert.equal(result.length, 3);
  assert.deepEqual(
    result.map((m) => m.msg_id),
    ["srv-9404-a", "m-normal", "srv-9999"],
  );
  assert.equal(result[0].ts, 10_000);
  const updatedPoll = parsePollPayload(result[0])!;
  assert.equal(updatedPoll.question, "Thứ 6 đi ăn lẩu?");
  assert.equal(updatedPoll.options[0].votes, 3);
  assert.equal(updatedPoll.options[1].votes, 1);
  assert.equal(updatedPoll.allow_add_option, true);
  assert.equal(updatedPoll.is_anonymous, true);
  assert.equal(updatedPoll.closed, true);

  assert.equal(parsePollPayload(result[2])!.question, "Khác");
});

test("filterThreadsByFolder and countFolderUnread stop treating expired temporary mutes as muted", () => {
  const now = 1_700_005_000_000;
  const threads = [
    makeThread({
      id: "forever-muted",
      kind: "group",
      unread_count: 4,
      is_muted: true,
      muted_until_ts: 0,
    }),
    makeThread({
      id: "still-muted",
      kind: "group",
      unread_count: 3,
      is_muted: true,
      muted_until_ts: now + 60_000,
    }),
    makeThread({
      id: "expired-mute",
      kind: "group",
      unread_count: 2,
      is_muted: true,
      muted_until_ts: now - 1_000,
    }),
    makeThread({
      id: "unmuted",
      kind: "direct",
      unread_count: 1,
      is_muted: false,
    }),
  ];

  const folders: ChatFolderDto[] = [
    {
      id: "no-muted",
      name: "Active Only",
      icon: "bell",
      color: "",
      thread_ids: [],
      excluded_thread_ids: [],
      include_kinds: ["group", "direct"],
      only_unread: false,
      exclude_muted: true,
      position: 1,
      remote_label_id: null,
    },
  ];

  assert.deepEqual(
    filterThreadsByFolder(threads, "custom:no-muted", folders, now).map((t) => t.id),
    ["expired-mute", "unmuted"],
  );

  assert.equal(countFolderUnread(threads, "all", folders, now), 3);
  assert.equal(countFolderUnread(threads, "group", folders, now), 2);
  assert.equal(countFolderUnread(threads, "custom:no-muted", folders, now), 3);

  const later = now + 120_000;
  assert.deepEqual(
    filterThreadsByFolder(threads, "custom:no-muted", folders, later).map((t) => t.id),
    ["still-muted", "expired-mute", "unmuted"],
  );
  assert.equal(countFolderUnread(threads, "group", folders, later), 5);
});

test("upsertMsg and reconcileUpdatedMessage preserve rich teza-card metadata across sparse echoes", () => {
  const richCard = makeMsg({
    msg_id: "8544827769418",
    thread_id: "u-phong",
    msg_type: "chat.card",
    text: "Danh thiếp: Tinh Thần Thép",
    attachment_url: null,
    attachment_name:
      'teza-card:{"userId":"842918273645123456","displayName":"Tinh Thần Thép","avatar":"https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg","phone":"0909888777","qrCodeUrl":"https://f48-zpg-r.zdn.vn/1/qr.jpg"}',
    ts: 1_700_000_001_000,
    is_outgoing: true,
  });

  const sparseEcho = makeMsg({
    msg_id: "8544827769418",
    thread_id: "u-phong",
    msg_type: "chat.card",
    text: "Danh thiếp: Tinh Thần Thép",
    attachment_url: null,
    attachment_name:
      'teza-card:{"userId":"","displayName":"Tinh Thần Thép","avatar":"https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg","phone":"","qrCodeUrl":""}',
    ts: 1_700_000_001_000,
    is_outgoing: true,
  });

  const afterUpsert = upsertMsg([richCard], sparseEcho);
  assert.equal(afterUpsert.length, 1);
  assert.equal(afterUpsert[0].msg_type, "chat.card");
  assert.equal(afterUpsert[0].attachment_url, null);
  assert.ok(afterUpsert[0].attachment_name?.includes('"userId":"842918273645123456"'));
  assert.ok(afterUpsert[0].attachment_name?.includes('"phone":"0909888777"'));
  assert.ok(afterUpsert[0].attachment_name?.includes('"qrCodeUrl":"https://f48-zpg-r.zdn.vn/1/qr.jpg"'));

  const legacyReconcileEcho = makeMsg({
    msg_id: "8544827769418",
    thread_id: "u-phong",
    msg_type: "chat.recommended",
    text: "Tinh Thần Thép\nhttps://zaloapp.com",
    attachment_url:
      "https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg",
    attachment_name: "Tinh Thần Thép",
    ts: 1_700_000_001_000,
    is_outgoing: true,
    reactions: [{ emoji: "❤️", count: 1, me: false }],
  });

  const afterReconcile = reconcileUpdatedMessage(afterUpsert, legacyReconcileEcho);
  assert.equal(afterReconcile[0].msg_type, "chat.card");
  assert.equal(afterReconcile[0].attachment_url, null);
  assert.ok(afterReconcile[0].attachment_name?.includes('"userId":"842918273645123456"'));
  assert.equal(afterReconcile[0].reactions.length, 1);
});

test("priority, low_priority, hidden threads, and 4-digit PIN rules behave consistently across folders", () => {
  assert.equal(isValidHiddenPin("2580"), true);
  assert.equal(isValidHiddenPin("0000"), true);
  assert.equal(isValidHiddenPin("123"), false);
  assert.equal(isValidHiddenPin("12345"), false);
  assert.equal(isValidHiddenPin("12a4"), false);
  assert.equal(isValidHiddenPin(""), false);

  const threads: ThreadDto[] = [
    makeThread({ id: "t-pri-1", title: "Sếp", unread_count: 2 }),
    makeThread({ id: "t-pri-2", title: "Nhóm Core", kind: "group", unread_count: 3 }),
    makeThread({ id: "t-low-1", title: "Thông báo chung", kind: "group", unread_count: 5, is_low_priority: true }),
    makeThread({ id: "t-arch-1", title: "Cũ", unread_count: 4, is_archived: true }),
    makeThread({ id: "t-sec-1", title: "Bí mật", unread_count: 9, is_hidden: true }),
    makeThread({ id: "t-sec-arch", title: "Bí mật lưu trữ", unread_count: 1, is_hidden: true, is_archived: true }),
    makeThread({ id: "cloud-me", title: "Cloud của tôi", kind: "cloud", unread_count: 0 }),
  ];
  const folders: ChatFolderDto[] = [
    {
      id: "work",
      name: "Work",
      icon: "briefcase",
      color: "",
      thread_ids: ["t-pri-1", "t-sec-1"],
      include_kinds: [],
      only_unread: false,
      exclude_muted: false,
      position: 0,
    },
  ];

  assert.deepEqual(
    filterThreadsByFolder(threads, "priority", folders).map((t) => t.id),
    ["t-pri-1", "t-pri-2", "cloud-me"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "low_priority", folders).map((t) => t.id),
    ["t-low-1"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "all", folders).map((t) => t.id),
    ["t-pri-1", "t-pri-2", "t-low-1", "cloud-me"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "archived", folders).map((t) => t.id),
    ["t-arch-1"],
  );
  assert.deepEqual(
    filterThreadsByFolder(threads, "custom:work", folders).map((t) => t.id),
    ["t-pri-1"],
  );

  assert.equal(countFolderUnread(threads, "priority", folders), 5);
  assert.equal(countFolderUnread(threads, "low_priority", folders), 5);
  assert.equal(countFolderUnread(threads, "all", folders), 10);

  assert.deepEqual(
    applyOpenThreadSearchState(
      { filterText: "2580", selectedId: "t-pri-1", folder: "priority" },
      "t-sec-1",
      threads,
      folders,
    ),
    {
      filterText: "",
      selectedId: "t-sec-1",
      folder: "priority",
      clearedSearch: true,
      shouldScrollSidebar: true,
    },
  );
  assert.equal(resolveFolderForOpenedThread(threads, "t-low-1", "priority", folders), "low_priority");
  assert.equal(resolveFolderForOpenedThread(threads, "t-pri-1", "low_priority", folders), "priority");
});

test("getDisplayBodyText strips Zalo CDN graphic URLs from birthday chat.ecard rows", () => {
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.ecard",
      text: "Hãy gửi lời chúc tốt đẹp!\nhttps://res-zalo.zadn.vn/upload/media/2020/2/7/2x_ecardsn_1581058405234_716426.png",
      attachment_url: "https://s120.avatar.talk.zdn.vn/c/0/7/7/5/120/f8b7860df153a2acdf959ed14f867068.jpg",
      attachment_name: "01/12 Sinh nhật của Trường Nguyễn",
    }),
    "Hãy gửi lời chúc tốt đẹp!",
  );
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.ecard",
      text: "Xem thêm tại\nhttps://example.org/event",
      attachment_url: null,
      attachment_name: "Thiệp mời",
    }),
    "Xem thêm tại\nhttps://example.org/event",
  );
});

test("getDisplayBodyText suppresses synthetic GIF placeholders when media is attached", () => {
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.gif",
      text: "[Ảnh GIF]",
      attachment_url: "https://f48-zpg-r.zdn.vn/123456789/sample.gif",
      attachment_name: "sample.gif",
    }),
    "",
  );
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.gif",
      text: "[GIF]",
      attachment_url: "https://f48-zpg-r.zdn.vn/123456789/sample.gif",
      attachment_name: "sample.gif",
    }),
    "",
  );
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.photo",
      text: "[Ảnh GIF]",
      attachment_url: "https://f48-zpg-r.zdn.vn/123456789/sample.gif",
      attachment_name: "sample.gif",
    }),
    "",
  );
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.gif",
      text: "Cười xỉu",
      attachment_url: "https://f48-zpg-r.zdn.vn/123456789/sample.gif",
      attachment_name: "sample.gif",
    }),
    "Cười xỉu",
  );
  assert.equal(
    getDisplayBodyText({
      msg_type: "chat.gif",
      text: "[Ảnh GIF]",
      attachment_url: null,
      attachment_name: null,
    }),
    "[Ảnh GIF]",
  );
});

test("upsertMsg and reconcileUpdatedMessage preserve text_styles on sparse echoes with identical text and clear on recall or text change", () => {
  const styles = [{ start: 0, len: 5, st: "b" }];
  const styled = makeMsg({
    msg_id: "m-style-1",
    text: "Hello world",
    text_styles: styles,
  });

  const afterUndefined = upsertMsg([styled], makeMsg({ msg_id: "m-style-1", text: "Hello world" }));
  assert.deepEqual(afterUndefined[0].text_styles, styles);

  const afterEmpty = upsertMsg(
    [styled],
    makeMsg({ msg_id: "m-style-1", text: "Hello world", text_styles: [] }),
  );
  assert.deepEqual(afterEmpty[0].text_styles, styles);

  const afterReaction = reconcileUpdatedMessage(
    [styled],
    makeMsg({
      msg_id: "m-style-1",
      text: "Hello world",
      reactions: [{ emoji: "❤️", count: 1 }],
      text_styles: null,
    }),
  );
  assert.deepEqual(afterReaction[0].text_styles, styles);
  assert.equal(afterReaction[0].reactions.length, 1);

  const updatedStyles = [{ start: 6, len: 5, st: "i" }];
  const afterExplicit = upsertMsg(
    [styled],
    makeMsg({ msg_id: "m-style-1", text: "Hello world", text_styles: updatedStyles }),
  );
  assert.deepEqual(afterExplicit[0].text_styles, updatedStyles);

  const afterRecall = upsertMsg(
    [styled],
    makeMsg({ msg_id: "m-style-1", text: "Hello world", is_recalled: true, text_styles: null }),
  );
  assert.equal(afterRecall[0].text_styles, null);

  const afterTextEdit = upsertMsg(
    [styled],
    makeMsg({ msg_id: "m-style-1", text: "Changed text", text_styles: null }),
  );
  assert.equal(afterTextEdit[0].text_styles, null);
});

test("upsertMsg and reconcileUpdatedMessage re-sort chronologically when server echo corrects skewed relay ts", () => {
  const peerReply = makeMsg({
    msg_id: "7450000000102",
    is_outgoing: false,
    text: "Mình trả lời sau",
    ts: 1_796_500_005_000,
  });
  const skewedOut = makeMsg({
    msg_id: "7450000000101",
    cli_msg_id: "1796500120000",
    is_outgoing: true,
    text: "Mình gửi trước",
    ts: 1_796_500_120_000,
  });
  const initial = [peerReply, skewedOut];

  const afterUpdated = reconcileUpdatedMessage(initial, {
    ...skewedOut,
    ts: 1_796_500_001_000,
  });
  assert.deepEqual(
    afterUpdated.map((m) => m.msg_id),
    ["7450000000101", "7450000000102"],
  );

  const afterUpsert = upsertMsg(initial, {
    ...skewedOut,
    ts: 1_796_500_001_000,
  });
  assert.deepEqual(
    afterUpsert.map((m) => m.msg_id),
    ["7450000000101", "7450000000102"],
  );

  const skewedOpt = makeMsg({
    msg_id: "opt-1",
    is_outgoing: true,
    text: "Tin gửi qua relay",
    ts: 1_796_500_120_000,
  });
  const serverConfirmed = makeMsg({
    msg_id: "7450000000201",
    is_outgoing: true,
    text: "Tin gửi qua relay",
    ts: 1_796_500_000_500,
  });
  const reconciled = upsertMsg([peerReply, skewedOpt], serverConfirmed, -120_000);
  assert.deepEqual(
    reconciled.map((m) => m.msg_id),
    ["7450000000201", "7450000000102"],
  );

  const sameTs = [
    makeMsg({ msg_id: "opt-99", ts: 1_796_500_000_000 }),
    makeMsg({ msg_id: "1000", ts: 1_796_500_000_000 }),
    makeMsg({ msg_id: "999", ts: 1_796_500_000_000 }),
  ].sort(compareMessages);
  assert.deepEqual(
    sameTs.map((m) => m.msg_id),
    ["999", "1000", "opt-99"],
  );
});

test("upsertMsg deduplicates optimistic rem-* reminder against real server reminder echo in both orders", () => {
  const dueTs = 1_796_700_000_000;
  const syn = makeMsg({
    msg_id: "rem-55",
    thread_id: "dm-1",
    msg_type: "chat.reminder",
    text: "Nhắc hẹn: Gửi báo giá",
    ts: 1_796_600_000_000,
    is_outgoing: true,
    attachment_name: `teza-reminder:${JSON.stringify({
      title: "Gửi báo giá",
      startTime: dueTs,
      repeat: 1,
      reminderId: "55",
    })}`,
  });
  const realEcard = makeMsg({
    msg_id: "8012345678955",
    thread_id: "dm-1",
    msg_type: "chat.reminder",
    text: "⏰ Gửi báo giá",
    ts: 1_796_600_001_500,
    is_outgoing: true,
    attachment_name: `teza-reminder:${JSON.stringify({
      title: "Gửi báo giá",
      startTime: 0,
      repeat: 0,
      reminderId: "",
      scheduleText: "Thứ Tư lúc 20:00",
    })}`,
  });

  const order1 = upsertMsg([syn], realEcard);
  assert.equal(order1.length, 1);
  assert.equal(order1[0].msg_id, "8012345678955");
  assert.ok(order1[0].attachment_name?.includes(`"startTime":${dueTs}`));
  assert.ok(order1[0].attachment_name?.includes(`"reminderId":"55"`));
  assert.ok(order1[0].attachment_name?.includes("Thứ Tư lúc 20:00"));

  const order2 = upsertMsg([realEcard], syn);
  assert.equal(order2.length, 1);
  assert.equal(order2[0].msg_id, "8012345678955");
  assert.ok(order2[0].attachment_name?.includes(`"repeat":1`));
});

test("applyOptimisticTapReaction stacks same emoji and supports multiple emoji types while applyOptimisticRemoveOwnReactions clears only self", () => {
  let state: {
    reactions: Array<{ emoji: string; count: number; me: boolean }>;
    reaction_actors: Array<{ actor_id: string; emoji: string; count: number; me: boolean }>;
  } = {
    reactions: [{ emoji: "❤️", count: 2, me: false }],
    reaction_actors: [{ actor_id: "u-peer", emoji: "❤️", count: 2, me: false }],
  };

  state = applyOptimisticTapReaction(state, "❤️", "u-me");
  state = applyOptimisticTapReaction(state, "❤️", "u-me");
  state = applyOptimisticTapReaction(state, "😆", "u-me");

  assert.deepEqual(state.reactions, [
    { emoji: "❤️", count: 4, me: true },
    { emoji: "😆", count: 1, me: true },
  ]);
  assert.deepEqual(state.reaction_actors, [
    { actor_id: "u-peer", emoji: "❤️", count: 2, me: false },
    { actor_id: "me", emoji: "❤️", count: 2, me: true },
    { actor_id: "me", emoji: "😆", count: 1, me: true },
  ]);

  const cleared = applyOptimisticRemoveOwnReactions(state, "u-me");
  assert.deepEqual(cleared.reactions, [{ emoji: "❤️", count: 2, me: false }]);
  assert.deepEqual(cleared.reaction_actors, [
    { actor_id: "u-peer", emoji: "❤️", count: 2, me: false },
  ]);

  const legacyCleared = applyOptimisticRemoveOwnReactions({
    reactions: [
      { emoji: "❤️", count: 2, me: true },
      { emoji: "👍", count: 1, me: true },
    ],
    reaction_actors: [],
  });
  assert.deepEqual(legacyCleared.reactions, [{ emoji: "❤️", count: 1, me: false }]);
  assert.deepEqual(legacyCleared.reaction_actors, []);
});

test("shouldAutoMarkReadOnFocus supports explicit unfocused user scroll and visible latest message", () => {
  const base = {
    authed: true,
    isLocked: false,
    hasActiveWebApp: false,
    webAppHubOpen: false,
    windowFocused: false,
    visibilityState: "visible",
    selectedId: "t1",
    pendingMarkReadId: "t1",
    activeThreadUnread: 3,
    distFromBottom: 140,
    isScrollable: true,
    chatPaneVisible: true,
    initialScrollReady: true,
    nearBottomThresholdPx: 180,
  };

  assert.equal(shouldAutoMarkReadOnFocus(base), false);
  assert.equal(
    shouldAutoMarkReadOnFocus({ ...base, allowUnfocusedOnUserScroll: true }),
    true,
  );
  assert.equal(
    shouldAutoMarkReadOnFocus({
      ...base,
      windowFocused: true,
      distFromBottom: 240,
      latestMessageVisible: true,
    }),
    true,
  );
  assert.equal(
    shouldAutoMarkReadOnFocus({
      ...base,
      visibilityState: "hidden",
      allowUnfocusedOnUserScroll: true,
      latestMessageVisible: true,
    }),
    false,
  );
});

test("reconcileRecentlyMarkedReadThreads prevents stale sync unread resurrection while allowing newer messages", () => {
  const now = 1_700_000_050_000;
  const recent = new Map<string, RecentMarkReadEntry>([
    ["t-stale", { markedAt: now - 2_000, readUpToTs: 1_700_000_040_000 }],
    ["t-newer", { markedAt: now - 2_000, readUpToTs: 1_700_000_040_000 }],
    ["t-expired", { markedAt: now - 25_000, readUpToTs: 1_700_000_040_000 }],
  ]);

  const synced = [
    makeThread({
      id: "t-stale",
      last_ts: 1_700_000_040_000,
      unread_count: 4,
      last_read_in_ts: 1_700_000_010_000,
    }),
    makeThread({
      id: "t-newer",
      last_ts: 1_700_000_045_000,
      unread_count: 1,
      last_read_in_ts: 1_700_000_040_000,
    }),
    makeThread({
      id: "t-expired",
      last_ts: 1_700_000_040_000,
      unread_count: 2,
      last_read_in_ts: 1_700_000_010_000,
    }),
  ];

  const reconciled = reconcileRecentlyMarkedReadThreads(synced, recent, now, 15_000);
  assert.equal(reconciled[0].unread_count, 0);
  assert.equal(reconciled[0].last_read_in_ts, 1_700_000_040_000);
  assert.equal(reconciled[1].unread_count, 1);
  assert.equal(recent.has("t-newer"), false);
  assert.equal(reconciled[2].unread_count, 2);
  assert.equal(recent.has("t-expired"), false);

  const alreadyClean = [
    makeThread({
      id: "t-stale",
      last_ts: 1_700_000_040_000,
      unread_count: 0,
      last_read_in_ts: 1_700_000_040_000,
    }),
  ];
  assert.equal(
    reconcileRecentlyMarkedReadThreads(alreadyClean, recent, now + 1_000, 15_000),
    alreadyClean,
  );
});

test("findNextUnreadThreadId cycles forward and backward across unread threads and skips current", () => {
  const list = [
    { id: "t1", unread_count: 0 },
    { id: "t2", unread_count: 3 },
    { id: "t3", unread_count: 0 },
    { id: "t4", unread_count: 1 },
  ];

  // Forward traversal + wrap-around
  assert.equal(findNextUnreadThreadId(list, null, 1), "t2");
  assert.equal(findNextUnreadThreadId(list, "t1", 1), "t2");
  assert.equal(findNextUnreadThreadId(list, "t2", 1), "t4");
  assert.equal(findNextUnreadThreadId(list, "t4", 1), "t2");

  // Backward traversal + wrap-around
  assert.equal(findNextUnreadThreadId(list, null, -1), "t4");
  assert.equal(findNextUnreadThreadId(list, "t4", -1), "t2");
  assert.equal(findNextUnreadThreadId(list, "t2", -1), "t4");
  assert.equal(findNextUnreadThreadId(list, "t1", -1), "t4");

  // Only current thread is unread -> returns null
  assert.equal(
    findNextUnreadThreadId(
      [
        { id: "t1", unread_count: 5 },
        { id: "t2", unread_count: 0 },
      ],
      "t1",
      1,
    ),
    null,
  );

  // No unread threads or empty list -> returns null
  assert.equal(
    findNextUnreadThreadId(
      [
        { id: "t1", unread_count: 0 },
        { id: "t2", unread_count: 0 },
      ],
      "t1",
      1,
    ),
    null,
  );
  assert.equal(findNextUnreadThreadId([], "t1", 1), null);
});
