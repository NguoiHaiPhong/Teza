import test from "node:test";
import assert from "node:assert/strict";
import { resolveNotificationThread } from "../src/utils/notifyPrefs.ts";
import type { ChatFolderDto, MessageDto, ThreadDto, TtsConfigDto } from "../src/types.ts";
import {
  evaluateNotificationBurst,
  formatNotificationForSpeech,
  sanitizeTextForSpeech,
  shouldSpeakIncomingNotification,
  type BurstTrackerEntry,
} from "../src/utils/ttsText.ts";

function makeTtsConfig(overrides: Partial<TtsConfigDto> = {}): TtsConfigDto {
  return {
    source: "vieneu_auto",
    auto_prefetch: true,
    prefetch_opted_out: false,
    local_dir: "",
    server_url: "",
    has_server_api_key: false,
    voice: "hai_dang",
    speed: 1.0,
    prosody: "auto",
    volume: 0.95,
    fallback_to_system: true,
    notify_read_enabled: true,
    notify_read_scope: "mentions_and_urgent",
    notify_read_folder_ids: [],
    notify_read_max_chars: 150,
    ai_auto_read_replies: false,
    ai_allow_speak_tool: true,
    ...overrides,
  };
}

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    msg_id: "m1",
    thread_id: "t1",
    sender_id: "u2",
    sender_name: "Cường",
    text: "Đã giao xong lô hàng A",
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

function makeThread(overrides: Partial<ThreadDto> = {}): ThreadDto {
  return {
    id: "t1",
    title: "MTL",
    avatar: "",
    kind: "group",
    last_preview: "",
    last_ts: 1_700_000_000_000,
    unread_count: 1,
    is_pinned: false,
    is_muted: false,
    last_read_in_ts: 0,
    peer_read_ts: 0,
    muted_until_ts: 0,
    is_archived: false,
    ...overrides,
  };
}

test("sanitizeTextForSpeech strips markdown, code fences, raw URLs, emojis, and truncates cleanly", () => {
  const md = [
    "### Báo cáo **hôm nay**",
    "- Xem [tài liệu](https://example.com/doc) hoặc https://example.com/raw/123",
    "```ts",
    "const x = 42;",
    "```",
    "Mọi việc đã hoàn tất!!!! 🎉🔥",
  ].join("\n");

  const cleaned = sanitizeTextForSpeech(md, 400, "vi");
  assert.ok(cleaned.includes("Báo cáo hôm nay"));
  assert.ok(cleaned.includes("tài liệu"));
  assert.ok(cleaned.includes("một đường dẫn"));
  assert.ok(!cleaned.includes("https://"));
  assert.ok(!cleaned.includes("const x = 42"));
  assert.ok(!cleaned.includes("🎉"));
  assert.ok(!cleaned.includes("!!!!"));

  const short = sanitizeTextForSpeech(
    "Câu thứ nhất đã xong. Câu thứ hai rất dài để kiểm tra việc cắt tại ranh giới câu cho gọn.",
    48,
    "vi",
  );
  assert.ok(short.length <= 50);
  assert.ok(short.startsWith("Câu thứ nhất"));
});

test("formatNotificationForSpeech respects previewMode, lock state, groups, and media attachments", () => {
  const group = makeThread({ id: "g1", title: "MTL", kind: "group" });
  const dm = makeThread({ id: "u2", title: "Phong", kind: "direct" });

  assert.equal(
    formatNotificationForSpeech({
      msg: makeMsg({ text: "Bí mật" }),
      thread: dm,
      previewMode: "full",
      locked: true,
      maxChars: 150,
    }),
    "Bạn có tin nhắn mới.",
  );

  assert.equal(
    formatNotificationForSpeech({
      msg: makeMsg({ sender_name: "Phong", text: "Họp nhé" }),
      thread: dm,
      previewMode: "sender_only",
      locked: false,
      maxChars: 150,
    }),
    "Bạn có tin nhắn mới từ Phong.",
  );

  assert.equal(
    formatNotificationForSpeech({
      msg: makeMsg({ sender_name: "Cường", text: "Xong rồi" }),
      thread: group,
      previewMode: "full",
      locked: false,
      maxChars: 150,
    }),
    "Nhóm MTL, Cường nhắn: Xong rồi",
  );

  assert.equal(
    formatNotificationForSpeech({
      msg: makeMsg({ sender_name: "Phong", text: "", msg_type: "chat.photo" }),
      thread: dm,
      previewMode: "full",
      locked: false,
      maxChars: 150,
    }),
    "Phong gửi một hình ảnh.",
  );
});

test("shouldSpeakIncomingNotification respects opt-in, calls, muted threads, scopes, and folders", () => {
  const group = makeThread({ id: "g1", title: "MTL", kind: "group" });
  const dm = makeThread({ id: "u2", title: "Phong", kind: "direct" });
  const folders: ChatFolderDto[] = [
    {
      id: "vip",
      name: "VIP",
      icon: "star",
      color: "",
      thread_ids: ["g1"],
      excluded_thread_ids: [],
      include_kinds: [],
      only_unread: false,
      exclude_muted: false,
      position: 1,
      remote_label_id: null,
    },
  ];
  const base = {
    ttsConfig: makeTtsConfig(),
    msg: makeMsg({ thread_id: "u2" }),
    thread: dm,
    folders,
    isActiveThread: false,
    windowFocused: false,
    isInActiveCall: false,
    locked: false,
    myUid: "me-1",
    myName: "Nam",
  };

  // Direct message allowed by default mentions_and_urgent scope
  assert.equal(shouldSpeakIncomingNotification(base), true);
  // Disabled globally
  assert.equal(
    shouldSpeakIncomingNotification({
      ...base,
      ttsConfig: makeTtsConfig({ notify_read_enabled: false }),
    }),
    false,
  );
  // Silent during active call
  assert.equal(shouldSpeakIncomingNotification({ ...base, isInActiveCall: true }), false);
  // Silent if user is actively viewing this chat while focused
  assert.equal(
    shouldSpeakIncomingNotification({ ...base, isActiveThread: true, windowFocused: true }),
    false,
  );
  // Regular group message skipped under mentions_and_urgent
  assert.equal(
    shouldSpeakIncomingNotification({
      ...base,
      thread: group,
      msg: makeMsg({ thread_id: "g1", text: "Chào mọi người" }),
    }),
    false,
  );
  // Urgent group message spoken under mentions_and_urgent
  assert.equal(
    shouldSpeakIncomingNotification({
      ...base,
      thread: group,
      msg: makeMsg({ thread_id: "g1", text: "Cần gấp!", urgency: 2 }),
    }),
    true,
  );
  // Selected folders scope matches VIP folder
  assert.equal(
    shouldSpeakIncomingNotification({
      ...base,
      ttsConfig: makeTtsConfig({
        notify_read_scope: "selected_folders",
        notify_read_folder_ids: ["vip"],
      }),
      thread: group,
      msg: makeMsg({ thread_id: "g1", text: "Cập nhật tiến độ" }),
    }),
    true,
  );
  // Muted thread stays silent unless mentioned/urgent
  assert.equal(
    shouldSpeakIncomingNotification({
      ...base,
      ttsConfig: makeTtsConfig({ notify_read_scope: "all" }),
      thread: { ...group, is_muted: true },
      msg: makeMsg({ thread_id: "g1", text: "Tin bình thường" }),
    }),
    false,
  );
});

test("evaluateNotificationBurst coalesces 3+ rapid messages in the same thread to prevent spam", () => {
  const tracker = new Map<string, BurstTrackerEntry>();
  assert.deepEqual(evaluateNotificationBurst(tracker, "g1", "MTL", 1000), {
    mode: "speak_single",
  });
  assert.deepEqual(evaluateNotificationBurst(tracker, "g1", "MTL", 2000), {
    mode: "speak_single",
  });
  const third = evaluateNotificationBurst(tracker, "g1", "MTL", 3000);
  assert.equal(third.mode, "speak_summary");
  if (third.mode === "speak_summary") {
    assert.ok(third.text.includes("MTL"));
  }
  assert.deepEqual(evaluateNotificationBurst(tracker, "g1", "MTL", 4000), {
    mode: "skip_burst",
  });
  // After quiet window passes, resets to single speech
  assert.deepEqual(evaluateNotificationBurst(tracker, "g1", "MTL", 12000), {
    mode: "speak_single",
  });
});

test("speech uses the recovered group and respects calls, hidden rows and lock", () => {
  const msg = makeMsg({ thread_kind: "group", thread_title: "Team" });
  const thread = resolveNotificationThread(msg, makeThread({ kind: "direct", title: "An" }));
  const args = {
    msg, thread, ttsConfig: makeTtsConfig({ notify_read_scope: "direct_only" }),
    isActiveThread: false, windowFocused: false, isInActiveCall: false, locked: false,
    myUid: "me", myName: "Me", folders: [],
  };
  assert.equal(shouldSpeakIncomingNotification(args), false);
  const all = { ...args, ttsConfig: makeTtsConfig({ notify_read_scope: "all" }) };
  assert.equal(shouldSpeakIncomingNotification(all), true);
  assert.equal(shouldSpeakIncomingNotification({ ...all, isInActiveCall: true }), false);
  const hidden = resolveNotificationThread({ ...msg, thread_is_hidden: true });
  assert.equal(shouldSpeakIncomingNotification({ ...all, thread: hidden }), false);
  const text = formatNotificationForSpeech({ msg, thread, previewMode: "full", locked: true, maxChars: 150 });
  assert.doesNotMatch(text, /Team|Cường|giao xong/);
});
