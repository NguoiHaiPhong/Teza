import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { translateKey } from "../src/i18n/core.ts";
import {
  buildOutgoingMentions,
  extractCompletedMentionSpans,
  type CompletedMentionSpan,
} from "../src/utils/mentions.ts";
import {
  buildBilingualDraftWithMentions,
  collectDraftMentionSpans,
  DRAFT_TRANSLATE_LANG_OPTIONS,
  formatBilingualDraft,
  mergeDraftMentionSpans,
  OUTGOING_TRANSLATE_LANG_STORAGE_KEY,
  protectDraftTokens,
  readOutgoingTranslateLang,
  resolveDefaultDraftEngine,
  restoreDraftTokens,
  restoreDraftTokensDetailed,
  writeOutgoingTranslateLang,
} from "../src/utils/draftTranslate.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    rawMap: map,
  };
}

test("protectDraftTokens & restoreDraftTokens preserve @mentions and URLs in normal order", () => {
  const draft = "@Đào Nụ xem giúp mình link https://teza.app/docs?v=1&tab=api nhé!";
  const members = [{ id: "100200300", name: "Đào Nụ" }];
  const mentions = extractCompletedMentionSpans(draft, members);
  assert.equal(mentions.length, 1);
  assert.equal(mentions[0].text, "@Đào Nụ ");

  const { protectedText, tokens } = protectDraftTokens(draft, mentions);
  assert.equal(protectedText, "[[TZ0]] xem giúp mình link [[TZ1]] nhé!");
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].kind, "mention");
  assert.equal(tokens[0].original, "@Đào Nụ");
  assert.equal(tokens[1].kind, "url");
  assert.equal(tokens[1].original, "https://teza.app/docs?v=1&tab=api");

  const simulatedEn = "[[TZ0]], please check the link [[TZ1]] for me!";
  const restored = restoreDraftTokens(simulatedEn, tokens);
  assert.equal(
    restored,
    "@Đào Nụ, please check the link https://teza.app/docs?v=1&tab=api for me!",
  );
});

test("word-order reversal (Vietnamese -> Korean & Japanese) preserves @mentions, URLs, and Zalo mentionInfo", () => {
  const draft = "@Nguyễn Thanh Tùng gửi báo cáo ở https://teza.app/report/q4 trước 5h nhé";
  const members = [{ id: "987654321", name: "Nguyễn Thanh Tùng" }];
  const explicitMentions: CompletedMentionSpan[] = [
    { start: 0, text: "@Nguyễn Thanh Tùng ", userId: "987654321" },
  ];

  const { protectedText, tokens } = protectDraftTokens(draft, explicitMentions);
  assert.equal(
    protectedText,
    "[[TZ0]] gửi báo cáo ở [[TZ1]] trước 5h nhé",
  );

  // Korean reverses object & recipient order and attaches particles directly to placeholders
  const simulatedKo = "[[TZ1]]에 있는 보고서를 5시 전까지 [[TZ0]]님께 보내 주세요";
  const koDetailed = restoreDraftTokensDetailed(simulatedKo, tokens);
  assert.equal(
    koDetailed.text,
    "https://teza.app/report/q4 에 있는 보고서를 5시 전까지 @Nguyễn Thanh Tùng 님께 보내 주세요",
  );
  assert.equal(koDetailed.droppedMentionsRestored, 0);
  assert.equal(koDetailed.mentions.length, 1);
  assert.equal(koDetailed.mentions[0].userId, "987654321");

  // Verify Zalo mentionInfo (`buildOutgoingMentions`) resolves the exact UID & UTF-16 span
  const koOutgoing = buildOutgoingMentions(koDetailed.text, members, koDetailed.mentions);
  assert.equal(koOutgoing.mentions.length, 1);
  assert.equal(koOutgoing.mentions[0].uid, "987654321");
  assert.equal(
    koOutgoing.text.slice(
      koOutgoing.mentions[0].pos,
      koOutgoing.mentions[0].pos + koOutgoing.mentions[0].len,
    ),
    "@Nguyễn Thanh Tùng",
  );

  // Japanese also reverses order and puts particle directly before/after placeholder
  const simulatedJa = "5時までに[[TZ1]]のレポートを[[TZ0]]さんへ送ってください";
  const jaRestored = restoreDraftTokens(simulatedJa, tokens);
  assert.equal(
    jaRestored,
    "5時までに https://teza.app/report/q4 のレポートを @Nguyễn Thanh Tùng さんへ送ってください",
  );
  const jaOutgoing = buildOutgoingMentions(jaRestored, members);
  assert.equal(jaOutgoing.mentions.length, 1);
  assert.equal(jaOutgoing.mentions[0].uid, "987654321");
});

test("restoreDraftTokens tolerates translator spacing, casing, and CJK fullwidth bracket variations", () => {
  const draft = "@Minh @All check https://teza.app/a";
  const mentions: CompletedMentionSpan[] = [
    { start: 0, text: "@Minh ", userId: "111" },
    { start: 6, text: "@All ", isAll: true },
  ];
  const { tokens } = protectDraftTokens(draft, mentions);
  assert.equal(tokens.length, 3);

  const mangled = "[[ TZ0 ]] and [ [ tz 1 ] ] please review 【【TZ2】】 now";
  const restored = restoreDraftTokens(mangled, tokens);
  assert.equal(restored, "@Minh and @All please review https://teza.app/a now");

  const fullwidthSingle = "［TZ0］ / ［［tz1］］ / [TZ2]";
  assert.equal(
    restoreDraftTokens(fullwidthSingle, tokens),
    "@Minh / @All / https://teza.app/a",
  );
});

test("missing-mention safety fallback re-prepends dropped @mentions and recovers dropped URLs", () => {
  const draft = "@Đào Nụ @Minh họp gấp lúc 3h tại https://meet.teza.app/room1";
  const mentions: CompletedMentionSpan[] = [
    { start: 0, text: "@Đào Nụ ", userId: "201" },
    { start: 8, text: "@Minh ", userId: "202" },
  ];
  const { tokens } = protectDraftTokens(draft, mentions);

  // Translator drops [[TZ0]] completely, keeps [[TZ1]], and drops [[TZ2]]
  const translated = "Urgent meeting at 3pm with [[TZ1]]";
  const detailed = restoreDraftTokensDetailed(translated, tokens);
  assert.equal(
    detailed.text,
    "@Đào Nụ Urgent meeting at 3pm with @Minh https://meet.teza.app/room1",
  );
  assert.equal(detailed.droppedMentionsRestored, 1);
  assert.equal(detailed.droppedUrlsRestored, 1);
  assert.equal(detailed.mentions.length, 2);
  assert.equal(detailed.mentions[0].text, "@Đào Nụ");
  assert.equal(detailed.mentions[0].start, 0);
  assert.equal(detailed.mentions[1].text, "@Minh");
  assert.equal(
    detailed.text.slice(detailed.mentions[1].start, detailed.mentions[1].start + "@Minh".length),
    "@Minh",
  );

  // Translator drops ALL mentions
  const allDropped = restoreDraftTokens("Urgent meeting at 3pm [[TZ2]]", tokens);
  assert.equal(allDropped, "@Đào Nụ @Minh Urgent meeting at 3pm https://meet.teza.app/room1");
});

test("protectDraftTokens avoids literal placeholder collisions and handles URL punctuation & parens", () => {
  const draft =
    "Code [[TZ0]] ref (see https://en.wikipedia.org/wiki/Rust_(programming_language)). Email a@b.com";
  const { protectedText, tokens } = protectDraftTokens(draft, []);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].placeholder, "[[TZ1]]");
  assert.equal(
    tokens[0].original,
    "https://en.wikipedia.org/wiki/Rust_(programming_language)",
  );
  assert.equal(
    protectedText,
    "Code [[TZ0]] ref (see [[TZ1]]). Email a@b.com",
  );

  // Restoring must preserve literal [[TZ0]] untouched while restoring [[TZ1]]
  const restored = restoreDraftTokens(
    "Mã [[TZ0]] tham khảo (xem [[TZ1]]). Email a@b.com",
    tokens,
  );
  assert.equal(
    restored,
    "Mã [[TZ0]] tham khảo (xem https://en.wikipedia.org/wiki/Rust_(programming_language)). Email a@b.com",
  );
});

test("formatBilingualDraft formats single-line, multi-line, and identical drafts cleanly", () => {
  assert.equal(
    formatBilingualDraft("Please review this file", "Nhờ bạn xem file này"),
    "Please review this file\n(Nhờ bạn xem file này)",
  );

  assert.equal(
    formatBilingualDraft("Line 1\nLine 2", "Dòng 1\nDòng 2"),
    "Line 1\nLine 2\n(Dòng 1\nDòng 2)",
  );

  // Identical text (exact, whitespace-normalized, or case-only diff) returns single copy
  assert.equal(formatBilingualDraft("OK", "OK"), "OK");
  assert.equal(formatBilingualDraft("  Hello world ", "hello   world"), "Hello world");

  // Empty edge cases
  assert.equal(formatBilingualDraft("Hello", "   "), "Hello");
  assert.equal(formatBilingualDraft("", "Xin chào"), "Xin chào");
  assert.equal(formatBilingualDraft("  ", "  "), "");
});

test("resolveDefaultDraftEngine enforces Relay policy and fallback preference order", () => {
  // Relay enabled: AI is blocked -> DeepL if key exists, else none
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: true, aiEnabled: true, relayEnabled: true }),
    "deepl",
  );
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: true, aiEnabled: false, relayEnabled: true }),
    "deepl",
  );
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: false, aiEnabled: true, relayEnabled: true }),
    "none",
  );
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: false, aiEnabled: false, relayEnabled: true }),
    "none",
  );

  // Relay disabled: prefer DeepL -> AI -> none
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: true, aiEnabled: true, relayEnabled: false }),
    "deepl",
  );
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: true, aiEnabled: false, relayEnabled: false }),
    "deepl",
  );
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: false, aiEnabled: true, relayEnabled: false }),
    "ai",
  );
  assert.equal(
    resolveDefaultDraftEngine({ hasDeeplKey: false, aiEnabled: false, relayEnabled: false }),
    "none",
  );
});

test("per-thread outgoing language localStorage helpers persist, clear, and fail safely", () => {
  const storage = createMemoryStorage();

  assert.equal(OUTGOING_TRANSLATE_LANG_STORAGE_KEY, "teza.outgoingTranslateLangByThread");
  assert.equal(readOutgoingTranslateLang("thread-1", storage), null);
  assert.equal(readOutgoingTranslateLang("", storage), null);
  assert.equal(readOutgoingTranslateLang(null, storage), null);

  writeOutgoingTranslateLang("thread-1", "ko", storage);
  writeOutgoingTranslateLang("thread-2", " en-us ", storage);
  assert.equal(readOutgoingTranslateLang("thread-1", storage), "KO");
  assert.equal(readOutgoingTranslateLang("thread-2", storage), "EN-US");
  assert.equal(readOutgoingTranslateLang("thread-3", storage), null);

  // Clearing a single thread leaves other threads intact
  writeOutgoingTranslateLang("thread-1", null, storage);
  assert.equal(readOutgoingTranslateLang("thread-1", storage), null);
  assert.equal(readOutgoingTranslateLang("thread-2", storage), "EN-US");

  // Corrupt JSON does not throw
  storage.setItem(OUTGOING_TRANSLATE_LANG_STORAGE_KEY, "{not-valid-json");
  assert.equal(readOutgoingTranslateLang("thread-2", storage), null);
  writeOutgoingTranslateLang("thread-2", "JA", storage);
  assert.equal(readOutgoingTranslateLang("thread-2", storage), "JA");

  // Storage throwing errors (SecurityError / QuotaExceededError) must not throw
  const brokenStorage = {
    getItem(): string | null {
      throw new Error("SecurityError");
    },
    setItem(): void {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(readOutgoingTranslateLang("thread-1", brokenStorage), null);
  assert.doesNotThrow(() => writeOutgoingTranslateLang("thread-1", "KO", brokenStorage));

  // Verify default language catalog covers all 10 required target languages
  const codes = DRAFT_TRANSLATE_LANG_OPTIONS.map((o) => o.code);
  assert.deepEqual(codes, ["EN", "KO", "JA", "ZH", "VI", "FR", "DE", "RU", "TH", "ID"]);
});

test("globalThis.localStorage default fallback works when storage arg is omitted", () => {
  const storage = createMemoryStorage();
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  try {
    writeOutgoingTranslateLang("g-thread-1", "ja");
    assert.equal(readOutgoingTranslateLang("g-thread-1"), "JA");
    writeOutgoingTranslateLang("g-thread-1", null);
    assert.equal(readOutgoingTranslateLang("g-thread-1"), null);
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, "localStorage", prevDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  }
});

test("collectDraftMentionSpans & mergeDraftMentionSpans protect mixed dropdown + typed @mentions and preserve duplicate-name UIDs", () => {
  const members = [
    { id: "100001", name: "Minh" },
    { id: "100002", name: "Minh" },
    { id: "200001", name: "Đào Nụ" },
    { id: "300001", name: "An" },
  ];

  // User picked second Minh (100002) from dropdown, then manually typed @Đào Nụ, and @An at EOL
  const draft = "@Minh và @Đào Nụ, gửi giúp @An";
  const explicitFromDropdown: CompletedMentionSpan[] = [
    { start: 0, text: "@Minh ", userId: "100002" },
  ];

  const merged = collectDraftMentionSpans(draft, members, explicitFromDropdown);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].start, 0);
  assert.equal(merged[0].userId, "100002");
  assert.equal(merged[1].text, "@Đào Nụ");
  assert.equal(merged[2].text, "@An");

  // All 3 mentions are protected before translation
  const { protectedText, tokens } = protectDraftTokens(draft, merged);
  assert.equal(protectedText, "[[TZ0]] và [[TZ1]], gửi giúp [[TZ2]]");
  assert.equal(tokens.length, 3);
  assert.equal(tokens[0].mention?.userId, "100002");

  // Reorder during translation (Korean): [[TZ2]] moves first, [[TZ0]] moves last
  const simulatedKo = "[[TZ2]]님께 보내주세요, [[TZ1]]님과 [[TZ0]]님";
  const restored = restoreDraftTokensDetailed(simulatedKo, tokens);
  assert.equal(restored.text, "@An 님께 보내주세요, @Đào Nụ 님과 @Minh 님");
  assert.equal(restored.mentions.length, 3);

  // buildOutgoingMentions preserves exact UID 100002 for duplicate-name @Minh
  const outgoing = buildOutgoingMentions(restored.text, members, restored.mentions);
  assert.deepEqual(
    outgoing.mentions.map((m) => ({
      slice: outgoing.text.slice(m.pos, m.pos + m.len),
      uid: m.uid,
    })),
    [
      { slice: "@An", uid: "300001" },
      { slice: "@Đào Nụ", uid: "200001" },
      { slice: "@Minh", uid: "100002" },
    ],
  );

  // Stale explicit span that no longer matches sourceText must not shadow valid extracted span
  const cleaned = mergeDraftMentionSpans(
    [{ start: 0, text: "@Stale ", userId: "999999" }],
    [{ start: 0, text: "@Minh " }],
    "@Minh hello",
  );
  assert.deepEqual(cleaned, [{ start: 0, text: "@Minh " }]);
});

test("buildBilingualDraftWithMentions preserves duplicate-name UIDs on both translated and original lines", () => {
  const members = [
    { id: "100001", name: "Minh" },
    { id: "100002", name: "Minh" },
  ];
  const original = "  @Minh xem giúp nhé  ";
  const translated = "  @Minh, please check  ";
  const origMentions: CompletedMentionSpan[] = [{ start: 2, text: "@Minh ", userId: "100002" }];
  const trMentions: CompletedMentionSpan[] = [{ start: 2, text: "@Minh", userId: "100002" }];

  const bilingual = buildBilingualDraftWithMentions(
    translated,
    original,
    trMentions,
    origMentions,
  );
  assert.equal(bilingual.text, "@Minh, please check\n(@Minh xem giúp nhé)");
  assert.equal(bilingual.mentions.length, 2);
  assert.equal(bilingual.mentions[0].userId, "100002");
  assert.equal(bilingual.mentions[1].userId, "100002");

  const outgoing = buildOutgoingMentions(bilingual.text, members, bilingual.mentions);
  assert.equal(outgoing.mentions.length, 2);
  assert.equal(outgoing.mentions[0].uid, "100002");
  assert.equal(outgoing.mentions[1].uid, "100002");
  assert.equal(
    outgoing.text.slice(outgoing.mentions[1].pos, outgoing.mentions[1].pos + outgoing.mentions[1].len),
    "@Minh",
  );

  // Identical text collapses to single line with single preserved mention
  const same = buildBilingualDraftWithMentions("@Minh OK", "@Minh ok", [{ start: 0, text: "@Minh", userId: "100002" }], []);
  assert.equal(same.text, "@Minh OK");
  assert.equal(same.mentions.length, 1);
  assert.equal(same.mentions[0].userId, "100002");
});

test("DraftTranslateBar & Composer i18n labels and empty-draft / attachment / Escape UX contracts hold", () => {
  assert.equal(translateKey("vi", "draftTranslateBtn"), "Dịch");
  assert.equal(translateKey("en", "draftTranslateBtn"), "Translate");
  assert.equal(translateKey("ko", "draftTranslateBtn"), "번역");

  for (const lang of ["vi", "en", "ko"] as const) {
    assert.ok(translateKey(lang, "draftTranslateEngineAriaLabel").trim().length > 0);
    assert.ok(translateKey(lang, "draftTranslateToneAriaLabel").trim().length > 0);
    assert.ok(translateKey(lang, "ecardAlt").trim().length > 0);
  }

  const barSrc = readFileSync(
    join(__dirname, "../src/components/DraftTranslateBar.tsx"),
    "utf8",
  );
  assert.equal(
    barSrc.includes('aria-label="Translation engine"'),
    false,
    "DraftTranslateBar engine group aria-label must be localized",
  );
  assert.equal(
    barSrc.includes('aria-label="AI translation tone"'),
    false,
    "DraftTranslateBar tone group aria-label must be localized",
  );
  assert.ok(barSrc.includes("l.translateBtn"), "DraftTranslateBar must render localized translateBtn");
  assert.ok(
    barSrc.includes("hasSource && !hasTranslation && !isOutdated"),
    "DraftTranslateBar must style initial empty-draft-then-type trigger distinctly",
  );

  const composerSrc = readFileSync(
    join(__dirname, "../src/components/Composer.tsx"),
    "utf8",
  );
  assert.ok(
    composerSrc.includes("stickerSuggestEnabled && Boolean(onSendSticker) && !draftTranslateOpen"),
    "Composer must suppress sticker suggestions while DraftTranslateBar is open",
  );
  assert.ok(
    composerSrc.includes("sendPendingAttachmentsWithCaption(trimmed, submitThreadKey)"),
    "sendTranslatedBody must send staged attachments with translated/bilingual caption",
  );
  assert.ok(
    composerSrc.includes("restoreDraftTokensDetailed("),
    "Composer must use restoreDraftTokensDetailed to preserve restored mention UIDs",
  );
});
