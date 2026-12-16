import test from "node:test";
import assert from "node:assert/strict";
import {
  RECALLED_DISPLAY_MODES,
  countHiddenRecalledMessages,
  countRecalledMessages,
  hasArchivedRecalledOriginal,
  isRecalledTombstonePayload,
  normalizeRecalledDisplayMode,
  resolveRecalledBubblePresentation,
  shouldIncludeRecalledInSearch,
  shouldIncludeRecalledInTimeline,
} from "../src/utils/recalledDisplay.ts";

const normalMsg = {
  is_recalled: false,
  text: "Chào mọi người",
  attachment_url: null,
  attachment_name: null,
  quote: null,
};

const archivedTextMsg = {
  is_recalled: true,
  text: "Nội dung nhạy cảm đã thu hồi",
  attachment_url: null,
  attachment_name: null,
  quote: null,
};

const archivedPhotoMsg = {
  is_recalled: true,
  text: "",
  attachment_url: "https://cdn.example/pic.jpg",
  attachment_name: "pic.jpg",
  quote: null,
};

const wipedTombstoneMsg = {
  is_recalled: true,
  text: "[Tin nhắn đã thu hồi]",
  attachment_url: null,
  attachment_name: null,
  quote: null,
};

test("normalizeRecalledDisplayMode validates modes and falls back safely to show", () => {
  assert.deepEqual(RECALLED_DISPLAY_MODES, ["show", "mask", "hide"]);
  assert.equal(normalizeRecalledDisplayMode("show"), "show");
  assert.equal(normalizeRecalledDisplayMode("mask"), "mask");
  assert.equal(normalizeRecalledDisplayMode("hide"), "hide");
  assert.equal(normalizeRecalledDisplayMode("unknown"), "show");
  assert.equal(normalizeRecalledDisplayMode(null), "show");
  assert.equal(normalizeRecalledDisplayMode(undefined), "show");
});

test("tombstone and archived original detection handles text, media, and wiped placeholders", () => {
  assert.equal(isRecalledTombstonePayload(normalMsg), false);
  assert.equal(hasArchivedRecalledOriginal(normalMsg), false);

  assert.equal(isRecalledTombstonePayload(archivedTextMsg), false);
  assert.equal(hasArchivedRecalledOriginal(archivedTextMsg), true);

  assert.equal(isRecalledTombstonePayload(archivedPhotoMsg), false);
  assert.equal(hasArchivedRecalledOriginal(archivedPhotoMsg), true);

  assert.equal(isRecalledTombstonePayload(wipedTombstoneMsg), true);
  assert.equal(hasArchivedRecalledOriginal(wipedTombstoneMsg), false);

  assert.equal(
    isRecalledTombstonePayload({
      is_recalled: true,
      text: "Tin nhắn đã được thu hồi",
      attachment_url: null,
      attachment_name: null,
      quote: null,
    }),
    true,
  );
});

test("timeline and search filtering respect show, mask, and hide modes", () => {
  // Timeline filtering: only "hide" removes recalled messages
  assert.equal(shouldIncludeRecalledInTimeline(normalMsg, "hide"), true);
  assert.equal(shouldIncludeRecalledInTimeline(archivedTextMsg, "show"), true);
  assert.equal(shouldIncludeRecalledInTimeline(archivedTextMsg, "mask"), true);
  assert.equal(shouldIncludeRecalledInTimeline(archivedTextMsg, "hide"), false);
  assert.equal(shouldIncludeRecalledInTimeline(wipedTombstoneMsg, "hide"), false);

  // Search filtering: "mask" and "hide" both exclude recalled messages to prevent leaks
  assert.equal(shouldIncludeRecalledInSearch(normalMsg, "hide"), true);
  assert.equal(shouldIncludeRecalledInSearch(normalMsg, "mask"), true);
  assert.equal(shouldIncludeRecalledInSearch(archivedTextMsg, "show"), true);
  assert.equal(shouldIncludeRecalledInSearch(archivedTextMsg, "mask"), false);
  assert.equal(shouldIncludeRecalledInSearch(archivedTextMsg, "hide"), false);
  assert.equal(shouldIncludeRecalledInSearch(wipedTombstoneMsg, "show"), false);
});

test("resolveRecalledBubblePresentation drives full, masked peek/remask, and wiped tombstone states", () => {
  assert.deepEqual(resolveRecalledBubblePresentation(normalMsg, "mask", false), {
    renderAsTombstone: false,
    showArchivedBadge: false,
    canRevealOriginal: false,
    canRemaskOriginal: false,
  });

  // Wiped tombstone never offers "View original"
  assert.deepEqual(resolveRecalledBubblePresentation(wipedTombstoneMsg, "mask", false), {
    renderAsTombstone: true,
    showArchivedBadge: false,
    canRevealOriginal: false,
    canRemaskOriginal: false,
  });

  // Full mode shows archived body + badge without mask controls
  assert.deepEqual(resolveRecalledBubblePresentation(archivedTextMsg, "show", false), {
    renderAsTombstone: false,
    showArchivedBadge: true,
    canRevealOriginal: false,
    canRemaskOriginal: false,
  });

  // Mask mode hides archived body behind tombstone with "View original" button
  assert.deepEqual(resolveRecalledBubblePresentation(archivedTextMsg, "mask", false), {
    renderAsTombstone: true,
    showArchivedBadge: false,
    canRevealOriginal: true,
    canRemaskOriginal: false,
  });

  // Clicking "View original" temporarily reveals body with "Hide again" button
  assert.deepEqual(resolveRecalledBubblePresentation(archivedTextMsg, "mask", true), {
    renderAsTombstone: false,
    showArchivedBadge: true,
    canRevealOriginal: false,
    canRemaskOriginal: true,
  });
});

test("recalled message counters report hidden and total counts accurately", () => {
  const list = [normalMsg, archivedTextMsg, wipedTombstoneMsg, normalMsg];
  assert.equal(countRecalledMessages(list), 2);
  assert.equal(countHiddenRecalledMessages(list, "show"), 0);
  assert.equal(countHiddenRecalledMessages(list, "mask"), 0);
  assert.equal(countHiddenRecalledMessages(list, "hide"), 2);
});
