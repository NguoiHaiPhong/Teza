import test from "node:test";
import assert from "node:assert/strict";
import { vi } from "../src/i18n/vi.ts";
import { en } from "../src/i18n/en.ts";
import { ko } from "../src/i18n/ko.ts";
import type { TranslationKey } from "../src/i18n/vi.ts";
import {
  SETTINGS_SEARCH_INDEX,
  searchSettingsEntries,
  type SettingsSearchTabId,
} from "../src/utils/settingsSearch.ts";

const tVi = (k: TranslationKey) => vi[k];
const tEn = (k: TranslationKey) => en[k];
const tKo = (k: TranslationKey) => ko[k];

test("SETTINGS_SEARCH_INDEX covers all 16 SettingsModal tabs with unique IDs and valid i18n keys", () => {
  const tabs = new Set<SettingsSearchTabId>();
  const ids = new Set<string>();
  for (const item of SETTINGS_SEARCH_INDEX) {
    assert.ok(!ids.has(item.id), `duplicate setting id: ${item.id}`);
    ids.add(item.id);
    tabs.add(item.tab);
    assert.ok(vi[item.titleKey], `missing vi key ${item.titleKey}`);
    assert.ok(en[item.titleKey], `missing en key ${item.titleKey}`);
    assert.ok(ko[item.titleKey], `missing ko key ${item.titleKey}`);
    assert.ok(vi[item.tabLabelKey], `missing tab vi key ${item.tabLabelKey}`);
    if (item.descKey) {
      assert.ok(vi[item.descKey], `missing desc vi key ${item.descKey}`);
    }
  }
  const expectedTabs: SettingsSearchTabId[] = [
    "account",
    "zalo-privacy",
    "security",
    "appearance",
    "notifications",
    "folders",
    "shortcuts",
    "storage",
    "sync-backup",
    "calls",
    "translate",
    "ai",
    "webapps",
    "network",
    "local-api",
    "system",
  ];
  for (const tab of expectedTabs) {
    assert.ok(tabs.has(tab), `missing tab coverage: ${tab}`);
  }
});

test("searchSettingsEntries finds settings across vi accent-free, en, ko, and technical keywords", () => {
  assert.deepEqual(searchSettingsEntries("   ", tVi), []);

  const recallHits = searchSettingsEntries("thu hoi", tVi);
  assert.equal(recallHits[0]?.entry.id, "storage-keep-recalled");
  assert.equal(recallHits[0]?.entry.tab, "storage");

  const obsidianHits = searchSettingsEntries("obsidian", tVi);
  assert.equal(obsidianHits[0]?.entry.tab, "ai");

  const proxyHits = searchSettingsEntries("socks5", tEn);
  assert.equal(proxyHits[0]?.entry.id, "network-relay");
  assert.equal(proxyHits[0]?.entry.tab, "network");

  const pinHits = searchSettingsEntries("잠금", tKo);
  assert.equal(pinHits[0]?.entry.id, "system-passcode");
  assert.equal(pinHits[0]?.entry.tab, "security");

  const changelogHits = searchSettingsEntries("lich su phien ban", tVi);
  assert.equal(changelogHits[0]?.entry.id, "system-changelog");
  assert.equal(changelogHits[0]?.entry.tab, "system");

  const shortcutHits = searchSettingsEntries("screenshot", tEn);
  assert.equal(shortcutHits[0]?.entry.id, "system-shortcuts");
  assert.equal(shortcutHits[0]?.entry.tab, "shortcuts");

  const adbHits = searchSettingsEntries("adb", tVi);
  assert.equal(adbHits[0]?.entry.id, "storage-phone-sync");
  assert.equal(adbHits[0]?.entry.tab, "sync-backup");
});
