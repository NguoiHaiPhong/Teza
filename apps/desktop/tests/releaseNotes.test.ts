import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { translateKey } from "../src/i18n/core.ts";
import {
  checkWhatsNewOnLaunch,
  compareVersionStrings,
  consumeWhatsNewForVersion,
  filterChangelogVersions,
  findChangelogVersion,
  formatReleaseDate,
  LAST_SEEN_VERSION_STORAGE_KEY,
  markWhatsNewSeen,
  parseChangelogVersions,
  parseReleaseNoteInlines,
  parseReleaseNotes,
  PENDING_WHATS_NEW_STORAGE_KEY,
  resolveManualUpgradeWhatsNew,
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
  assert.equal(blocks[1].badge, null);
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

test("parseReleaseNotes detects [Mới], [Cải tiến], [Sửa lỗi], [Lưu ý], and [Bảo mật] category badges", () => {
  const blocks = parseReleaseNotes(
    [
      "- [Mới] Gửi tệp nhanh chỉ 1 lần bấm",
      "- [Cải tiến] Tự chọn đường truyền tốt nhất",
      "- [Sửa lỗi] Hiển thị gọn tin nhắn mã hóa",
      "- [New] English badge",
      "- [Lưu ý] Giữ nguyên thư mục bản ghi cũ",
      "- [Bảo mật] Kiểm tra SHA-256 gói tải về",
    ].join("\n"),
  );
  assert.equal(blocks.length, 6);
  assert.equal(blocks[0].kind === "bullet" ? blocks[0].badge : null, "new");
  assert.equal(blocks[1].kind === "bullet" ? blocks[1].badge : null, "improved");
  assert.equal(blocks[2].kind === "bullet" ? blocks[2].badge : null, "fixed");
  assert.equal(blocks[3].kind === "bullet" ? blocks[3].badge : null, "new");
  assert.equal(blocks[4].kind === "bullet" ? blocks[4].badge : null, "notice");
  assert.equal(blocks[5].kind === "bullet" ? blocks[5].badge : null, "security");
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
    assert.ok(translateKey(lang, "versionHistoryHeading").trim().length > 0);
    assert.ok(translateKey(lang, "versionHistoryCount", { count: 17 }).includes("17"));
    assert.ok(translateKey(lang, "tabSecurity").trim().length > 0);
    assert.ok(translateKey(lang, "tabSyncBackup").trim().length > 0);
    assert.ok(translateKey(lang, "tabShortcuts").trim().length > 0);
  }
});

test("parseChangelogVersions parses real CHANGELOG.md and filters accent-insensitively", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const changelogPath = path.resolve(here, "../../../CHANGELOG.md");
  const pkgPath = path.resolve(here, "../package.json");
  const pkgVersion = (JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version: string }).version;
  const raw = fs.readFileSync(changelogPath, "utf8");
  const entries = parseChangelogVersions(raw);
  assert.ok(entries.length >= 25, `expected >= 25 releases, got ${entries.length}`);
  assert.equal(entries[0].version, pkgVersion);
  assert.match(entries[0].date ?? "", /^\d{4}-\d{2}-\d{2}$/);
  // Head moves on every release. Assert feature text against its own version.
  const v59 = findChangelogVersion(entries, "0.14.59");
  assert.ok(v59?.body.includes("Bot Studio"));
  assert.ok(v59?.body.includes("Bỏ qua người gửi"));
  assert.ok(v59?.body.includes("Lưu vị trí cửa sổ"));
  assert.ok(v59?.body.includes("khung chat nhanh trong Hộp thư chung"));
  const v58 = findChangelogVersion(entries, "0.14.58");
  assert.ok(v58?.body.includes("Đa tài khoản & Hộp thư chung"));
  assert.ok(v58?.body.includes("Đồng bộ cài đặt giao diện"));
  assert.ok(v58?.body.includes("Khôi phục đúng nhóm chat"));
  const v57 = findChangelogVersion(entries, "0.14.57");
  assert.ok(v57?.body.includes("Tự phục hồi kết nối"));
  assert.ok(v57?.body.includes("khay hệ thống"));
  assert.ok(v57?.body.includes("Hiệu ứng thả cảm xúc nhanh"));
  const v56 = findChangelogVersion(entries, "0.14.56");
  assert.ok(v56?.body.includes("Theo giao diện hệ thống"));
  assert.ok(v56?.body.includes("Thu phóng giao diện"));
  assert.ok(v56?.body.includes("Thông báo nhiều thẻ xếp chồng"));
  assert.ok(v56?.body.includes("Tải thêm"));
  const v55 = findChangelogVersion(entries, "0.14.55");
  assert.ok(v55?.body.includes("Ghi âm cuộc gọi theo tài khoản"));
  assert.ok(v55?.body.includes("Đồng bộ Android"));
  const v54 = findChangelogVersion(entries, "0.14.54");
  assert.ok(v54?.body.includes("Ghi âm cuộc gọi"));
  assert.ok(v54?.body.includes("Phụ đề cuộc gọi trực tiếp"));

  const v53 = findChangelogVersion(entries, "0.14.53");
  assert.ok(v53);
  assert.ok(v53.body.includes("Chọn hàng loạt hội thoại"));
  assert.ok(v53.body.includes("Ưu tiên thấp"));

  const v52 = findChangelogVersion(entries, "0.14.52");
  assert.ok(v52);
  assert.ok(v52.body.includes("VieNeu TTS"));
  assert.ok(v52.body.includes("thẻ hội thoại"));

  const v51 = findChangelogVersion(entries, "0.14.51");
  assert.ok(v51);
  assert.ok(v51.body.includes("Thả cảm xúc nhanh"));

  const v50 = findChangelogVersion(entries, "0.14.50");
  assert.ok(v50);
  assert.ok(v50.body.includes("Gửi thư mục"));

  const v49 = findChangelogVersion(entries, "0.14.49");
  assert.ok(v49);
  assert.ok(v49.body.includes("Bản đồ hướng dẫn"));

  const v48 = findChangelogVersion(entries, "0.14.48");
  assert.ok(v48);
  assert.ok(v48.body.includes("Meme Studio"));

  const v47 = findChangelogVersion(entries, "0.14.47");
  assert.ok(v47);
  assert.ok(v47.body.includes("Meme Studio"));

  const v46 = findChangelogVersion(entries, "0.14.46");
  assert.ok(v46);
  assert.ok(v46.body.includes("Meme Studio"));

  const v45 = findChangelogVersion(entries, "0.14.45");
  assert.ok(v45);
  assert.ok(v45.body.includes("Thẻ hội thoại"));

  const v44 = findChangelogVersion(entries, "0.14.44");
  assert.ok(v44);
  assert.ok(v44.body.includes("Gửi tệp nhanh"));

  const v43 = findChangelogVersion(entries, "0.14.43");
  assert.ok(v43);
  assert.ok(v43.body.includes("Kiểm tra") || v43.body.includes("kiểm tra"));

  const v42 = findChangelogVersion(entries, "0.14.42");
  assert.ok(v42);
  assert.ok(v42.body.includes("Trợ lý AI"));

  const v40 = findChangelogVersion(entries, "0.14.40");
  assert.ok(v40);
  assert.ok(v40.body.includes("Teza Media Viewer"));

  const v38 = findChangelogVersion(entries, "0.14.38");
  assert.ok(v38);
  assert.ok(v38.body.includes("Teza Media Viewer"));

  const v37 = findChangelogVersion(entries, "0.14.37");
  assert.ok(v37);
  assert.ok(v37.body.includes("SubTabBar"));

  const v36 = findChangelogVersion(entries, "0.14.36");
  assert.ok(v36);
  assert.ok(v36.body.includes(".jxl"));

  const v35 = findChangelogVersion(entries, "v0.14.35");
  assert.ok(v35);
  assert.ok(v35.body.includes("VietQR"));

  const vietQrHits = filterChangelogVersions(entries, "vietqr");
  assert.ok(vietQrHits.some((e) => e.version === "0.14.35"));

  const accentHits = filterChangelogVersions(entries, "nhat ky loi");
  assert.ok(accentHits.some((e) => e.version === "0.14.36"));

  const forbiddenTerms = [
    /\bZalo PC\b/i,
    /\bZalo Android\b/i,
    /\/api\/alias\//i,
    /api\/social\/profile\//i,
    /\bzpw_sek\b/i,
    /\brType=-?1\b/i,
    /\bgetServerInfo\b/i,
    /\bmd5\(/i,
    /\bcacheimg\b/i,
  ];
  for (const pattern of forbiddenTerms) {
    assert.equal(
      pattern.test(raw),
      false,
      `CHANGELOG.md must not expose internal or brand-comparison term: ${pattern}`,
    );
  }
});

test("checkWhatsNewOnLaunch & resolveManualUpgradeWhatsNew support manual upgrades without firing on fresh install or downgrade", () => {
  const sampleChangelog = `# Changelog

## [0.14.36] - 2026-12-21
### Mới
- Hỗ trợ \`.jxl\` nguyên bản

## [0.14.35] - 2026-12-21
### Cũ hơn
- VietQR`;

  assert.equal(compareVersionStrings("0.14.36", "0.14.35"), 1);
  assert.equal(compareVersionStrings("0.14.10", "0.14.9"), 1);
  assert.equal(compareVersionStrings("0.14.35", "0.14.36"), -1);
  assert.equal(compareVersionStrings("v0.14.36", "0.14.36"), 0);

  const storage = createMemoryStorage();
  assert.deepEqual(checkWhatsNewOnLaunch("0.14.35", storage), { kind: "none" });
  assert.equal(storage.dump()[LAST_SEEN_VERSION_STORAGE_KEY], "0.14.35");

  assert.deepEqual(checkWhatsNewOnLaunch("0.14.35", storage), { kind: "none" });

  const upgradeCheck = checkWhatsNewOnLaunch("0.14.36", storage);
  assert.deepEqual(upgradeCheck, {
    kind: "manual_upgrade",
    version: "0.14.36",
    previousVersion: "0.14.35",
  });
  const resolved = resolveManualUpgradeWhatsNew("0.14.36", sampleChangelog, storage);
  assert.ok(resolved);
  assert.equal(resolved.version, "0.14.36");
  assert.equal(resolved.date, "2026-12-21");
  assert.ok(resolved.body.includes(".jxl"));

  markWhatsNewSeen("0.14.36", storage);
  assert.deepEqual(checkWhatsNewOnLaunch("0.14.36", storage), { kind: "none" });

  assert.deepEqual(checkWhatsNewOnLaunch("0.14.35", storage), { kind: "none" });
  assert.equal(storage.dump()[LAST_SEEN_VERSION_STORAGE_KEY], "0.14.35");

  const missingCheck = checkWhatsNewOnLaunch("0.14.99", storage);
  assert.equal(missingCheck.kind, "manual_upgrade");
  assert.equal(resolveManualUpgradeWhatsNew("0.14.99", sampleChangelog, storage), null);
  assert.equal(storage.dump()[LAST_SEEN_VERSION_STORAGE_KEY], "0.14.99");
});
