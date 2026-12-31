import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { translateKey } from "../src/i18n/core.ts";
import {
  DISMISSED_UPDATE_VERSION_STORAGE_KEY,
  UPDATE_FOCUS_STALE_MS,
  UPDATE_INITIAL_CHECK_DELAY_MS,
  UPDATE_ONLINE_MIN_GAP_MS,
  UPDATE_PERIODIC_INTERVAL_MS,
  UPDATE_RETRY_DELAYS_MS,
  computeUpdateRetryDelayMs,
  formatUpdateVersionTag,
  isUpdateBannerVisible,
  loadDismissedUpdateVersion,
  normalizeUpdateVersion,
  saveDismissedUpdateVersion,
  shouldRunBackgroundUpdateCheck,
  type UpdateVersionStorage,
} from "../src/utils/updateBanner.ts";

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

test("normalizeUpdateVersion strips leading v/V and whitespace", () => {
  assert.equal(normalizeUpdateVersion("0.7.1"), "0.7.1");
  assert.equal(normalizeUpdateVersion("v0.7.1"), "0.7.1");
  assert.equal(normalizeUpdateVersion("  V0.7.1  "), "0.7.1");
  assert.equal(normalizeUpdateVersion("   "), "");
  assert.equal(normalizeUpdateVersion(null), "");
  assert.equal(normalizeUpdateVersion(undefined), "");
});

test("formatUpdateVersionTag prefixes a single v or returns empty string", () => {
  assert.equal(formatUpdateVersionTag("0.7.1"), "v0.7.1");
  assert.equal(formatUpdateVersionTag("v0.7.1"), "v0.7.1");
  assert.equal(formatUpdateVersionTag(" V1.2.3-beta.1 "), "v1.2.3-beta.1");
  assert.equal(formatUpdateVersionTag(""), "");
  assert.equal(formatUpdateVersionTag(null), "");
});

test("isUpdateBannerVisible handles null, matching dismissed version, and newer versions", () => {
  assert.equal(isUpdateBannerVisible(null, null), false);
  assert.equal(isUpdateBannerVisible(undefined, null), false);
  assert.equal(isUpdateBannerVisible({ version: "   " }, null), false);

  assert.equal(isUpdateBannerVisible({ version: "0.7.1" }, null), true);
  assert.equal(isUpdateBannerVisible({ version: "0.7.1" }, ""), true);

  assert.equal(isUpdateBannerVisible({ version: "0.7.1" }, "0.7.1"), false);
  assert.equal(isUpdateBannerVisible({ version: "v0.7.1" }, "0.7.1"), false);
  assert.equal(isUpdateBannerVisible({ version: "0.7.1" }, "v0.7.1"), false);

  assert.equal(isUpdateBannerVisible({ version: "0.7.2" }, "0.7.1"), true);
  assert.equal(isUpdateBannerVisible({ version: "v0.7.2" }, "v0.7.1"), true);
});

test("loadDismissedUpdateVersion and saveDismissedUpdateVersion persist normalized versions safely", () => {
  const storage = createMemoryStorage();
  assert.equal(loadDismissedUpdateVersion(storage), null);

  assert.equal(saveDismissedUpdateVersion("v0.7.1", storage), "0.7.1");
  assert.equal(storage.dump()[DISMISSED_UPDATE_VERSION_STORAGE_KEY], "0.7.1");
  assert.equal(loadDismissedUpdateVersion(storage), "0.7.1");

  assert.equal(saveDismissedUpdateVersion(" 0.7.2 ", storage), "0.7.2");
  assert.equal(loadDismissedUpdateVersion(storage), "0.7.2");

  assert.equal(saveDismissedUpdateVersion(null, storage), null);
  assert.equal(DISMISSED_UPDATE_VERSION_STORAGE_KEY in storage.dump(), false);
  assert.equal(loadDismissedUpdateVersion(storage), null);
});

test("storage helpers fail gracefully when storage throws or is null", () => {
  assert.equal(loadDismissedUpdateVersion(null), null);
  assert.equal(saveDismissedUpdateVersion("0.7.1", null), "0.7.1");

  const brokenStorage: UpdateVersionStorage = {
    getItem: () => {
      throw new Error("storage blocked");
    },
    setItem: () => {
      throw new Error("quota exceeded");
    },
    removeItem: () => {
      throw new Error("storage blocked");
    },
  };
  assert.equal(loadDismissedUpdateVersion(brokenStorage), null);
  assert.equal(saveDismissedUpdateVersion("0.7.1", brokenStorage), "0.7.1");
  assert.equal(saveDismissedUpdateVersion("", brokenStorage), null);
});

test("update banner and rail update i18n keys interpolate versions across vi, en, and ko", () => {
  for (const lang of ["vi", "en", "ko"] as const) {
    const banner = translateKey(lang, "updateBannerText", { version: "0.7.2" });
    const tooltip = translateKey(lang, "railUpdateTooltip", { version: "0.7.2" });
    const railLabel = translateKey(lang, "railUpdateLabel");
    const updateNow = translateKey(lang, "updateNowBtn");
    const later = translateKey(lang, "updateLaterTitle");

    assert.ok(banner.includes("v0.7.2"), `${lang}.updateBannerText should include v0.7.2`);
    assert.ok(tooltip.includes("v0.7.2"), `${lang}.railUpdateTooltip should include v0.7.2`);
    assert.ok(railLabel.trim().length > 0, `${lang}.railUpdateLabel should be non-empty`);
    assert.ok(updateNow.trim().length > 0, `${lang}.updateNowBtn should be non-empty`);
    assert.ok(later.trim().length > 0, `${lang}.updateLaterTitle should be non-empty`);
  }
});

test("shouldRunBackgroundUpdateCheck enforces in-flight, installing, cooldown, and staleness bounds", () => {
  const now = 1_000_000;
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: null,
      lastAttemptAtMs: null,
      inFlight: false,
      installing: false,
      minStaleMs: UPDATE_FOCUS_STALE_MS,
      minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
    }),
    true,
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: null,
      lastAttemptAtMs: now - 10_000,
      inFlight: false,
      installing: false,
      minStaleMs: UPDATE_FOCUS_STALE_MS,
      minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: null,
      lastAttemptAtMs: now - UPDATE_ONLINE_MIN_GAP_MS,
      inFlight: false,
      installing: false,
      minStaleMs: UPDATE_FOCUS_STALE_MS,
      minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
    }),
    true,
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: now - UPDATE_FOCUS_STALE_MS + 1,
      lastAttemptAtMs: now - UPDATE_FOCUS_STALE_MS + 1,
      inFlight: false,
      installing: false,
      minStaleMs: UPDATE_FOCUS_STALE_MS,
      minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: now - UPDATE_FOCUS_STALE_MS,
      lastAttemptAtMs: now - UPDATE_FOCUS_STALE_MS,
      inFlight: false,
      installing: false,
      minStaleMs: UPDATE_FOCUS_STALE_MS,
      minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
    }),
    true,
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: 0,
      lastAttemptAtMs: 0,
      inFlight: true,
      installing: false,
      minStaleMs: UPDATE_PERIODIC_INTERVAL_MS,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      nowMs: now,
      lastSuccessAtMs: 0,
      lastAttemptAtMs: 0,
      inFlight: false,
      installing: true,
      minStaleMs: UPDATE_PERIODIC_INTERVAL_MS,
    }),
    false,
  );
});

test("computeUpdateRetryDelayMs returns bounded backoff schedule and stops after max retries", () => {
  assert.equal(computeUpdateRetryDelayMs(0), null);
  assert.equal(computeUpdateRetryDelayMs(-1), null);
  assert.equal(computeUpdateRetryDelayMs(1), UPDATE_RETRY_DELAYS_MS[0]);
  assert.equal(computeUpdateRetryDelayMs(2), UPDATE_RETRY_DELAYS_MS[1]);
  assert.equal(computeUpdateRetryDelayMs(3), UPDATE_RETRY_DELAYS_MS[2]);
  assert.equal(computeUpdateRetryDelayMs(4), null);
  assert.ok(UPDATE_INITIAL_CHECK_DELAY_MS > 0);
  assert.equal(UPDATE_PERIODIC_INTERVAL_MS, 30 * 60 * 1_000);
});

test("App.tsx wires periodic, focus/visibility, online, and relay update checks with full-shell banner", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const appSrc = readFileSync(join(here, "../src/App.tsx"), "utf8");
  const updates = readFileSync(join(here, "../src/app/updates/useAppUpdates.ts"), "utf8");
  assert.ok(updates.includes("UPDATE_PERIODIC_INTERVAL_MS"));
  assert.ok(updates.includes("UPDATE_FOCUS_STALE_MS"));
  assert.ok(updates.includes("computeUpdateRetryDelayMs("));
  assert.ok(updates.includes("shouldRunBackgroundUpdateCheck("));
  assert.ok(
    updates.includes("window.setInterval(() => {"),
    "useAppUpdates must run periodic background update checks",
  );
  assert.ok(
    updates.includes('window.addEventListener("online", triggerOnlineCheck)'),
    "useAppUpdates must re-check updates when network reconnects",
  );
  assert.ok(
    appSrc.includes('ref={appShellRef} className="relative flex h-full w-full min-w-0 flex-1 flex-col overflow-hidden"'),
    "App.tsx must host UpdateBanner at the top of the full app shell",
  );
});
