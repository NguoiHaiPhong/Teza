import test from "node:test";
import assert from "node:assert/strict";
import { translateKey } from "../src/i18n/core.ts";
import {
  consumeWhatsNewForVersion,
  formatReleaseDate,
  LAST_SEEN_VERSION_STORAGE_KEY,
  markWhatsNewSeen,
  parseReleaseNoteInlines,
  parseReleaseNotes,
  PENDING_WHATS_NEW_STORAGE_KEY,
  savePendingWhatsNew,
  stripOfflineInstallSection,
} from "../src/utils/releaseNotes.ts";
import type { UpdateVersionStorage } from "../src/utils/updateBanner.ts";

function createMemoryStorage(initial: Record<string, string> = {}): UpdateVersionStorage & {
  dump: () => Record<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test("stripOfflineInstallSection removes trailing offline install instructions cleanly", () => {
  const body = `### Tinh nang moi
- **LAN Share:** gui file toc do cao

---

### Cài đặt trên máy không có Internet (Offline / Mạng nội bộ)
- [WebView2](https://go.microsoft.com/fwlink/?linkid=2124701)
- [docs/OFFLINE_INSTALL.md](https://github.com/NguoiHaiPhong/Teza/blob/main/docs/OFFLINE_INSTALL.md)`;

  const stripped = stripOfflineInstallSection(body);
  assert.equal(stripped.includes("LAN Share"), true);
  assert.equal(stripped.includes("Cài đặt trên máy không có Internet"), false);
  assert.equal(stripped.includes("OFFLINE_INSTALL"), false);
});

test("parseReleaseNotes parses headings, bullets, bold, italic, inline code, and safe links", () => {
  const raw = `### Chia sẻ LAN
- **Tốc độ cao:** dùng \`sync:RECV\` và *chế độ tạm*.
- Xem [tài liệu](https://example.com/guide) và [unsafe](javascript:alert(1)).`;

  const blocks = parseReleaseNotes(raw);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[1].kind, "bullet");
  assert.deepEqual(parseReleaseNoteInlines("**Đậm** `code` *nghiêng*"), [
    { kind: "bold", text: "Đậm" },
    { kind: "text", text: " " },
    { kind: "code", text: "code" },
    { kind: "text", text: " " },
    { kind: "italic", text: "nghiêng" },
  ]);
  const linkBlock = blocks[2];
  assert.equal(linkBlock.kind, "bullet");
  const links = linkBlock.inlines.filter((x) => x.kind === "link");
  assert.equal(links.length, 1);
  assert.deepEqual(links[0], {
    kind: "link",
    text: "tài liệu",
    url: "https://example.com/guide",
  });
});

test("formatReleaseDate handles ISO dates and rejects invalid strings", () => {
  assert.ok(formatReleaseDate("2026-12-21T09:16:12Z", "vi")?.includes("2026"));
  assert.equal(formatReleaseDate("not-a-date", "en"), null);
  assert.equal(formatReleaseDate("", "vi"), null);
});

test("whats new storage saves before update, shows once after upgrade, and skips fresh installs", () => {
  const storage = createMemoryStorage();

  assert.equal(consumeWhatsNewForVersion("0.14.35", storage), null);
  assert.equal(storage.dump()[LAST_SEEN_VERSION_STORAGE_KEY], "0.14.35");

  assert.equal(
    savePendingWhatsNew(
      {
        version: "v0.14.36",
        body: "### Mới\n- Lưu nguyên bản `.jxl`\n\n---\n\n### Cài đặt trên máy không có Internet\n- skip",
        date: "2026-12-21T12:00:00Z",
      },
      storage,
    ),
    true,
  );

  assert.equal(consumeWhatsNewForVersion("0.14.35", storage), null);

  const pending = consumeWhatsNewForVersion("0.14.36", storage);
  assert.ok(pending);
  assert.equal(pending.version, "0.14.36");
  assert.equal(pending.body.includes("OFFLINE"), false);
  assert.equal(pending.body.includes("Cài đặt trên máy không có Internet"), false);

  markWhatsNewSeen("0.14.36", storage);
  assert.equal(PENDING_WHATS_NEW_STORAGE_KEY in storage.dump(), false);
  assert.equal(storage.dump()[LAST_SEEN_VERSION_STORAGE_KEY], "0.14.36");
  assert.equal(consumeWhatsNewForVersion("0.14.36", storage), null);
});

test("new release-notes and whats-new i18n keys exist across vi, en, and ko", () => {
  for (const lang of ["vi", "en", "ko"] as const) {
    assert.ok(translateKey(lang, "updateWhatsNewHeading").trim().length > 0);
    assert.ok(translateKey(lang, "updateNoReleaseNotes").trim().length > 0);
    assert.ok(translateKey(lang, "whatsNewModalTitle", { version: "0.14.36" }).includes("0.14.36"));
    assert.ok(translateKey(lang, "whatsNewModalSubtitle").trim().length > 0);
    assert.ok(translateKey(lang, "whatsNewGotItBtn").trim().length > 0);
  }
});
