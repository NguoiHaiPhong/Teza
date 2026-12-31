import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accountAccent,
  readOlderMessages,
  bubbleGesture,
  cycle,
  filterAccountCards,
  formatDurationCompact,
  formatParallelDayLabel,
  formatParallelRowTime,
  InboxMemory,
  isFileMessage,
  isImageMessage,
  isStickerMessage,
  isVoiceMessage,
  refreshHistory,
  noticeRoute,
  reorderAccountKeys,
  routeId,
  selectMergedAccountKeys,
  validMessages,
  type Message,
} from "../src/domain/parallel.ts";

test("same group in two profiles restores separate selections and drafts", () => {
  const memory = new InboxMemory();
  const a = { key: "a", epoch: 1, thread: "shared" };
  const b = { ...a, key: "b" };
  const rows = [{ id: "shared", title: "", preview: "", ts: 1, unread: 1, pinned: false, muted: false }];
  for (const route of [a, b]) {
    memory.remember(route);
    memory.drafts.set(routeId(route), route.key);
  }
  for (const route of [b, a]) {
    const restored = memory.restore(route.key, { epoch: 1, rows });
    assert.equal(memory.drafts.get(routeId(restored!)), route.key);
  }
  assert.equal(memory.restore("a", { epoch: 2, rows }), undefined);
  assert.equal(memory.restore("a", { epoch: 1, rows: [] }), undefined);
  assert.equal(memory.drafts.get(routeId({ ...a, epoch: 2 })), undefined);
});

test("cycle wraps in both directions and expired messages disappear", () => {
  assert.equal(cycle(["a","b","c"], "c", 1), "a");
  assert.equal(cycle(["a","b","c"], "a", -1), "c");
  assert.equal(cycle([], "a", 1), "");
  const rows = [{ ttl: 0, ts: 1 }, { ttl: 10, ts: 1 }, { ttl: 12, ts: 1 }] as Message[];
  assert.deepEqual(validMessages(rows, 11), [rows[0], rows[2]]);
});

test("a delayed reply cannot change owner or erase a new draft after a tab switch", async () => {
  const memory = new InboxMemory();
  const route = { key: "A", epoch: 1, thread: "shared" };
  const original = { ...route };
  const b = { ...route, key: "B" };
  memory.drafts.set(routeId(route), "message A");
  memory.drafts.set(routeId(b), "message B");
  const sent: string[] = [];
  const task = memory.send(route, async (to, text) => { sent.push(routeId(to) + text); });
  assert.equal(memory.send(route, async () => { throw Error("duplicate"); }), undefined);
  route.key = "B";
  memory.drafts.set(routeId(original), "new draft");
  assert.equal(await task, true);
  assert.deepEqual(sent, [routeId(original) + "message A"]);
  assert.equal(memory.drafts.get(routeId(b)), "message B");
  assert.equal(memory.drafts.get(routeId(original)), "new draft");
  assert.equal(memory.pending.size, 0);
});

test("failure retains the draft and requires a manual retry", async () => {
  const memory = new InboxMemory();
  const route = { key: "B", epoch: 3, thread: "shared" };
  const id = routeId(route);
  memory.drafts.set(id, "retry");
  assert.equal(await memory.send(route, async () => { throw Error("timeout"); }), false);
  assert.ok(memory.errors.has(id));
  assert.equal(memory.drafts.get(id), "retry");
  assert.equal(await memory.send(route, async () => {}), true);
  assert.ok(!memory.errors.has(id));
  assert.equal(memory.drafts.size, 0);
});

test("a frozen notice never selects a different account, session or stale thread", () => {
  const target = { key: "b", epoch: 4, thread: "shared" };
  const rows = [{ id: "shared", title: "", preview: "", ts: 1, unread: 1, pinned: false, muted: false }];
  assert.deepEqual(noticeRoute(target, { epoch: 4, rows }), target);
  assert.equal(noticeRoute(target, { epoch: 5, rows }), undefined);
  assert.equal(noticeRoute(target, { epoch: 4, rows: [] }), undefined);
  assert.equal(noticeRoute(target, null), undefined);
});

test("authoritative refresh includes older pages, applies recalls and removes deleted rows", async () => {
  const mk = (id: string, ts: number, text: string, recalled = false): Message => ({
    id, ts, outgoing: false, sender: "An", text, recalled, type: "chat.text", file: null, ttl: 0,
  });
  const existing = [
    mk("m1", 100, "older-1"),
    mk("m2", 200, "older-2"),
    mk("m3", 300, "recent-old"),
    mk("m4", 400, "recent-2"),
  ];
  const latest = [
    mk("m3", 300, "recent-old", true),
    mk("m4", 400, "recent-2"),
    mk("m5", 500, "newly-sent"),
  ];
  const previous = { messages: existing, more: false };
  const refreshed = await refreshHistory(previous, async before => {
    if (before) assert.deepEqual(before, [300, "m3"]);
    return before ? { messages: existing.slice(0, 2), more: false } : { messages: latest, more: true };
  }, () => true);
  const merged = refreshed.messages;
  assert.deepEqual(
    merged.map((m) => [m.id, m.recalled]),
    [["m1", false], ["m2", false], ["m3", true], ["m4", false], ["m5", false]],
  );
});

test("InboxMemory binds reply target per route and clears it after send", async () => {
  const memory = new InboxMemory();
  const route = { key: "a", epoch: 1, thread: "g1" };
  const id = routeId(route);
  const targetMsg: Message = {
    id: "orig-42", ts: 1000, outgoing: false, sender: "Lan", text: "Xin báo giá",
    recalled: false, type: "chat.text", file: null, ttl: 0,
  };
  memory.drafts.set(id, "Đã gửi ạ");
  memory.replies.set(id, targetMsg);
  let capturedReply: string | undefined;
  const ok = await memory.send(route, async (_dest, _text, replyTo) => {
    capturedReply = replyTo;
  });
  assert.equal(ok, true);
  assert.equal(capturedReply, "orig-42");
  assert.equal(memory.replies.has(id), false);
});

test("parallel media classifiers, account accents, and date/time helpers behave cleanly", () => {
  assert.notEqual(accountAccent(0).fg, accountAccent(1).fg);
  assert.equal(isImageMessage({ type: "chat.photo", url: "https://a/b.jpg", thumb: null, recalled: false }), true);
  assert.equal(isImageMessage({ type: "chat.photo", url: "https://a/b.jpg", thumb: null, recalled: true }), false);
  assert.equal(isStickerMessage({ type: "chat.sticker", url: null, thumb: "https://a/s.png", recalled: false }), true);
  assert.equal(isVoiceMessage({ type: "chat.voice", durationMs: 14_000, recalled: false }), true);
  assert.equal(isFileMessage({ type: "share.file", file: "report.pdf", recalled: false }), true);
  assert.equal(formatDurationCompact(65_000), "1:05");

  const now = new Date(2026, 11, 30, 15, 0, 0).getTime();
  const todayTs = new Date(2026, 11, 30, 9, 5, 0).getTime();
  const yesterdayTs = new Date(2026, 11, 29, 18, 0, 0).getTime();
  assert.equal(
    formatParallelDayLabel(todayTs, now, "vi", { today: "Hôm nay", yesterday: "Hôm qua" }),
    "Hôm nay",
  );
  assert.equal(
    formatParallelDayLabel(yesterdayTs, now, "vi", { today: "Hôm nay", yesterday: "Hôm qua" }),
    "Hôm qua",
  );
  assert.equal(formatParallelRowTime(yesterdayTs, now, "vi", "Hôm qua"), "Hôm qua");
});

test("account reordering, card filtering, and merged inbox selection behave predictably", () => {
  assert.deepEqual(reorderAccountKeys(["home", "a", "b"], 2, 0), ["b", "home", "a"]);
  assert.deepEqual(reorderAccountKeys(["home", "a", "b"], 0, 2), ["a", "b", "home"]);
  assert.deepEqual(reorderAccountKeys(["home", "a"], -1, 1), ["home", "a"]);
  assert.deepEqual(reorderAccountKeys(["home", "a"], 1, 1), ["home", "a"]);

  const cards = [
    { key: "home", name: "Nam", label: "Cá nhân", uid: "194300", includeInMerged: false },
    { key: "shop1", name: "Hoa Mai", label: "Shop CSKH 1", uid: "735021", includeInMerged: true },
    { key: "shop2", name: "Kho sỉ", label: "", uid: "889900" },
  ];
  assert.equal(filterAccountCards(cards, "").length, 3);
  assert.deepEqual(
    filterAccountCards(cards, "cskh").map((c) => c.key),
    ["shop1"],
  );
  assert.deepEqual(
    filterAccountCards(cards, "8899").map((c) => c.key),
    ["shop2"],
  );
  assert.deepEqual(selectMergedAccountKeys(cards), ["shop1", "shop2"]);
});

test("a cleared history and a deleted first row do not reappear after refresh", async () => {
  const rows = ["deleted", "kept"].map(id => ({ id, ts: 11 } as Message));
  const original = { messages: rows, more: true };
  for (const messages of [[], rows.slice(1)]) {
    const read = async () => ({ messages, more: false });
    const result = await refreshHistory(original, read, () => true);
    assert.deepEqual(result.messages, messages);
    assert.equal(await refreshHistory(original, read, () => false), original);
  }
});

import {
  accountStep,
  followInboxEnd,
  resolveUnifiedThreadAction,
  workspaceRoute,
} from "../src/domain/parallel.ts";

test("keyboard tabs start from the visible account and return to the full primary chat", () => {
  const profiles = [{ key: "A", active: false }, { key: "B", active: true }];
  assert.deepEqual(accountStep(profiles, undefined, 1), { key: "A", primary: false });
  assert.deepEqual(accountStep(profiles, "A", -1), { key: "B", primary: true });
  assert.equal(accountStep(profiles.slice(1), undefined, 1), undefined);
  assert.equal(accountStep([], "missing", 1), undefined);
});

test("late images follow the bottom only when not reading older history", () => {
  assert.equal(followInboxEnd(true, false, false), true);
  assert.equal(followInboxEnd(false, false, false), false);
  assert.equal(followInboxEnd(true, true, false), false);
  assert.equal(followInboxEnd(true, false, true), false);
});

test("live accounts use their own main window and global actions return to the coordinator", () => {
  for (const [active, peer] of [["A", "B"], ["B", "A"]]) {
    const route = (target: Parameters<typeof workspaceRoute>[0], worker = false) =>
      workspaceRoute(target, active, worker, "*");
    assert.deepEqual(route({ key: peer }), { kind: "account", key: peer });
    assert.deepEqual(route({ key: peer }, true), { kind: "account", key: peer });
    assert.equal(route({ key: active }), undefined);
    assert.equal(route({ key: "*" }), undefined);
    assert.deepEqual(route({ key: "*" }, true), { kind: "unified" });
    assert.deepEqual(route({ addAccount: true }, true), { kind: "add" });
    assert.deepEqual(route({ botStudio: true }, true), { kind: "bot" });
    assert.deepEqual(route({ botStudio: true, botTab: "queue" }, true), { kind: "bot", tab: "queue" });
    assert.deepEqual(route({ manage: true }, true), { kind: "manage" });
    assert.deepEqual(route({ key: peer, thread: "dm", epoch: 1 }), {
      kind: "account", key: peer, target: { thread: "dm", epoch: 1 },
    });
    assert.equal(route({ key: peer, thread: "dm" }), undefined);
    assert.equal(route({ key: peer, thread: "dm", epoch: -1 }), undefined);
    assert.equal(route({ key: peer, thread: "dm", epoch: 1 }, true), undefined);
  }
});

test("unified inbox Option B routes every thread directly to its account full chat window", () => {
  assert.equal(
    resolveUnifiedThreadAction({ key: "home", epoch: 1, thread: "t1" }, "home", true),
    "main",
  );
  assert.equal(
    resolveUnifiedThreadAction({ key: "acc2", epoch: 3, thread: "t2" }, "home", true),
    "workspace",
  );
  assert.equal(
    resolveUnifiedThreadAction({ key: "acc2", epoch: 3, thread: "t2" }, "home", false),
    "quick",
  );
});

test("bubble shortcuts ignore controls, selections, mixed modifiers and repeated Shift clicks", () => {
  const click = { type: "click", button: 0, altKey: false, metaKey: false, ctrlKey: false, shiftKey: true, detail: 1 };
  const dbl = { ...click, type: "dblclick", shiftKey: false, detail: 2 };
  assert.equal(bubbleGesture(click, false, false), "heart");
  assert.equal(bubbleGesture(dbl, false, false), "reply");
  for (const event of [click, dbl]) {
    assert.equal(bubbleGesture(event, true, false), undefined);
    assert.equal(bubbleGesture(event, false, true), undefined);
    assert.equal(bubbleGesture({ ...event, ctrlKey: true }, false, false), undefined);
  }
  assert.equal(bubbleGesture({ ...click, detail: 2 }, false, false), undefined);
});

test("quoted history uses both cursor fields, stops on match and deduplicates pages", async () => {
  const msg = (id: string) => ({ ts: 10, id } as Message);
  const cursors: [number, string][] = [];
  const page = await readOlderMessages(msg("c"), "a", async before => {
    cursors.push(before);
    return { messages: [msg(before[1] === "c" ? "b" : "a"), msg(before[1])], more: true };
  }, () => true);
  assert.deepEqual(cursors, [[10, "c"], [10, "b"]]);
  assert.deepEqual(page?.messages.map(m => m.id), ["a", "b"]);
  assert.equal(page?.more, true);
});

test("quote search stops on no progress, tab change or five pages", async () => {
  const first = { ts: 20, id: "now" } as Message;
  const repeating = async () => ({ messages: [first], more: true });
  assert.deepEqual(await readOlderMessages(first, "old", repeating, () => true), { messages: [], more: false });
  let active = true;
  const cancelled = await readOlderMessages(first, "old", () => {
    active = false;
    return repeating();
  }, () => active);
  assert.equal(cancelled, undefined);
  const page = await readOlderMessages(first, "old", async ([ts]) => ({
    messages: [{ id: String(ts), ts: ts - 1 } as Message], more: true,
  }), () => true);
  assert.equal(page?.messages.length, 5);
  assert.equal(page?.more, true);
});
