import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPOSER_RIGHT_OVERHEAD_PX,
  COMPOSER_WRAP_HYSTERESIS_PX,
  computeComposerBaseButtonsWidth,
  computeComposerInlineMenuWidth,
  computeComposerToolbarWrapped,
  partitionComposerUtilityItems,
} from "../src/utils/composerLayout.ts";

test("computeComposerInlineMenuWidth computes compact inline toolbar width with Quick Messages & Voice in dropdown", () => {
  const full = computeComposerInlineMenuWidth({
    hasAttach: true,
    hasScreenshot: true,
    hasDraftTranslate: true,
    hasUtilitiesButton: true,
  });
  assert.equal(full, 168);

  const withoutTranslate = computeComposerInlineMenuWidth({
    hasAttach: true,
    hasScreenshot: true,
    hasDraftTranslate: false,
    hasUtilitiesButton: true,
  });
  assert.equal(withoutTranslate, 128);
});

test("computeComposerToolbarWrapped wraps whenever input width falls below 2x menu width and applies hysteresis", () => {
  const menuW = 168;
  const threshold = menuW * 3 + COMPOSER_RIGHT_OVERHEAD_PX;

  assert.equal(computeComposerToolbarWrapped(threshold - 1, menuW, false), true);
  assert.equal(computeComposerToolbarWrapped(threshold, menuW, false), false);

  assert.equal(
    computeComposerToolbarWrapped(threshold + COMPOSER_WRAP_HYSTERESIS_PX - 1, menuW, true),
    true,
  );
  assert.equal(
    computeComposerToolbarWrapped(threshold + COMPOSER_WRAP_HYSTERESIS_PX, menuW, true),
    false,
  );

  assert.equal(computeComposerToolbarWrapped(0, menuW, true), true);
  assert.equal(computeComposerToolbarWrapped(400, 0, true), false);
});

test("partitionComposerUtilityItems keeps utilities inside dropdown inline and promotes priority tools on wrapped top row", () => {
  const items = [
    { key: "quickMessages" },
    { key: "voice" },
    { key: "rtf" },
    { key: "urgency" },
    { key: "reminder" },
    { key: "poll" },
    { key: "schedule" },
    { key: "contactCard" },
  ];
  const base = computeComposerBaseButtonsWidth({
    hasAttach: true,
    hasScreenshot: true,
    hasDraftTranslate: true,
  });
  assert.deepEqual(base, { width: 128, count: 3 });

  const inlinePart = partitionComposerUtilityItems(false, 800, base.width, base.count, items, true);
  assert.equal(inlinePart.promoted.length, 0);
  assert.equal(inlinePart.overflow.length, 8);

  const narrowWrapped = partitionComposerUtilityItems(true, 360, base.width, base.count, items, true);
  assert.deepEqual(
    narrowWrapped.promoted.map((x) => x.key),
    ["quickMessages", "voice", "rtf", "urgency"],
  );
  assert.deepEqual(
    narrowWrapped.overflow.map((x) => x.key),
    ["reminder", "poll", "schedule", "contactCard"],
  );

  const wideWrapped = partitionComposerUtilityItems(true, 560, base.width, base.count, items, true);
  assert.equal(wideWrapped.promoted.length, 8);
  assert.equal(wideWrapped.overflow.length, 0);

  const noExtra = partitionComposerUtilityItems(true, 520, base.width, base.count, items, false);
  assert.equal(noExtra.promoted.length, 8);
  assert.equal(noExtra.overflow.length, 0);
});

test("composer layout accounts for attach/LAN dropdown width inline and dual attach + LAN buttons on wrapped top row", () => {
  const inlineWithAttachDropdown = computeComposerInlineMenuWidth({
    hasAttach: true,
    hasAttachMenu: true,
    hasScreenshot: true,
    hasDraftTranslate: true,
    hasUtilitiesButton: true,
  });
  assert.equal(inlineWithAttachDropdown, 180);

  const wrappedBaseWithLan = computeComposerBaseButtonsWidth({
    hasAttach: true,
    hasLanShare: true,
    hasScreenshot: true,
    hasDraftTranslate: true,
  });
  assert.deepEqual(wrappedBaseWithLan, { width: 168, count: 4 });
});

test("Composer exposes peer attach/LAN dropdown inline, promotes both buttons on wrap, and preserves quote on reply+attachment", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const composerSrc = readFileSync(join(dir, "../src/components/Composer.tsx"), "utf8");
  for (const snippet of [
    'data-testid="composer-attach-menu"',
    'data-testid="composer-attach-menu-zalo"',
    'data-testid="composer-attach-menu-lan"',
    'data-testid="composer-lan-share-btn"',
    "hasAttachDropdown && !toolbarWrapped",
    "if (hasActiveReply && trimmedRawCaption)",
    "if (hasActiveReply && !companionQuoteSent && enqueuedIndices.length > 0)",
    "onCancelReply();",
  ]) {
    assert.ok(composerSrc.includes(snippet), `Composer must include ${snippet}`);
  }
});
