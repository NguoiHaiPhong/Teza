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
import {
  DEFAULT_SUB_TABS,
  resolveCanonicalSettingsTarget,
  resolveSettingsJumpSubTab,
} from "../src/features/settings/targetResolver.ts";

const tVi = (k: TranslationKey) => vi[k];
const tEn = (k: TranslationKey) => en[k];
const tKo = (k: TranslationKey) => ko[k];

test("SETTINGS_SEARCH_INDEX covers all 11 consolidated SettingsModal tabs with unique IDs and valid i18n keys", () => {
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
    "security",
    "appearance",
    "notifications",
    "folders",
    "shortcuts",
    "storage",
    "sync-backup",
    "calls",
    "ai",
    "system",
  ];
  for (const tab of expectedTabs) {
    assert.ok(tabs.has(tab), `missing tab coverage: ${tab}`);
  }
  assert.equal(tabs.size, expectedTabs.length);
});

test("searchSettingsEntries finds settings across vi accent-free, en, ko, and technical keywords", () => {
  assert.deepEqual(searchSettingsEntries("   ", tVi), []);

  const recallHits = searchSettingsEntries("thu hoi", tVi);
  assert.equal(recallHits[0]?.entry.id, "storage-keep-recalled");
  assert.equal(recallHits[0]?.entry.tab, "storage");

  const klipyHits = searchSettingsEntries("klipy", tVi);
  assert.equal(klipyHits[0]?.entry.id, "storage-klipy");
  assert.equal(klipyHits[0]?.entry.tab, "storage");

  const bdayHits = searchSettingsEntries("sinh nhat", tVi);
  assert.equal(bdayHits[0]?.entry.id, "appearance-birthday-reminders");
  assert.equal(bdayHits[0]?.entry.tab, "appearance");

  const obsidianHits = searchSettingsEntries("obsidian", tVi);
  assert.equal(obsidianHits[0]?.entry.tab, "ai");

  const translateHits = searchSettingsEntries("dich thuat", tVi);
  assert.equal(translateHits[0]?.entry.id, "translate-config");
  assert.equal(translateHits[0]?.entry.tab, "ai");

  const proxyHits = searchSettingsEntries("socks5", tEn);
  assert.equal(proxyHits[0]?.entry.id, "network-relay");
  assert.equal(proxyHits[0]?.entry.tab, "system");

  const localApiHits = searchSettingsEntries("local api", tVi);
  assert.equal(localApiHits[0]?.entry.id, "local-api-server");
  assert.equal(localApiHits[0]?.entry.tab, "system");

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

test("resolveSettingsJumpSubTab resolves subtabs for every multi-subtab search entry and legacy alias", () => {
  for (const entry of SETTINGS_SEARCH_INDEX) {
    const resolved = resolveCanonicalSettingsTarget(entry.tab);
    const targetSubTab = resolveSettingsJumpSubTab(resolved.tab, entry.id, resolved.subTab);
    if (DEFAULT_SUB_TABS[resolved.tab]) {
      assert.ok(
        targetSubTab,
        `multi-subtab search entry '${entry.id}' on tab '${resolved.tab}' must resolve to a target subtab so dirty/secret guards run`,
      );
    }
  }
  assert.equal(resolveSettingsJumpSubTab("system", "network-relay"), "network");
  assert.equal(resolveSettingsJumpSubTab("system", "local-api-server"), "local-api");
  assert.equal(resolveSettingsJumpSubTab("ai", "translate-config"), "translate");
  assert.equal(resolveSettingsJumpSubTab("system", "unknown-setting", "network"), "network");
});
