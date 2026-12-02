import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFolderUnreadFilter,
  countUnreadThreadsInFolder,
  parseAppFolderKey,
  resolveAppRailFolderClick,
  resolveRailFolderClick,
  supportsFolderKeyUnreadFilter,
  supportsRailUnreadFilter,
} from "../src/utils/folderUnreadFilter.ts";

test("supportsRailUnreadFilter & supportsFolderKeyUnreadFilter include priority/low_priority/all/custom and exclude cloud/archived", () => {
  assert.equal(supportsRailUnreadFilter("priority", null, false), true);
  assert.equal(supportsRailUnreadFilter("low_priority", null, false), true);
  assert.equal(supportsRailUnreadFilter("all", null, false), true);
  assert.equal(supportsRailUnreadFilter("priority", "work", false), true);
  assert.equal(supportsRailUnreadFilter("cloud", "work", false), true);
  assert.equal(supportsRailUnreadFilter("cloud", null, false), false);
  assert.equal(supportsRailUnreadFilter("priority", null, true), false);
  assert.equal(supportsRailUnreadFilter("priority", "work", true), false);

  assert.equal(supportsFolderKeyUnreadFilter("priority"), true);
  assert.equal(supportsFolderKeyUnreadFilter("low_priority"), true);
  assert.equal(supportsFolderKeyUnreadFilter("all"), true);
  assert.equal(supportsFolderKeyUnreadFilter("custom:work"), true);
  assert.equal(supportsFolderKeyUnreadFilter("cloud"), false);
  assert.equal(supportsFolderKeyUnreadFilter("archived"), false);
});

test("resolveAppRailFolderClick switches inactive tabs with unreadOnly=false and toggles active tabs false->true->false", () => {
  // First click on inactive tab switches to low_priority with unreadOnly=false
  const firstClick = resolveAppRailFolderClick({
    targetFolderKey: "low_priority",
    currentFolderKey: "priority",
    overlayOpen: false,
    currentUnreadOnly: false,
  });
  assert.deepEqual(firstClick, {
    nextFolderKey: "low_priority",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });

  // Second click on already-active low_priority enables unread filter
  const secondClick = resolveAppRailFolderClick({
    targetFolderKey: "low_priority",
    currentFolderKey: "low_priority",
    overlayOpen: false,
    currentUnreadOnly: false,
  });
  assert.deepEqual(secondClick, {
    nextFolderKey: "low_priority",
    nextUnreadOnly: true,
    shouldScrollToTop: true,
  });

  // Third click on already-active low_priority clears unread filter back to all threads
  const thirdClick = resolveAppRailFolderClick({
    targetFolderKey: "low_priority",
    currentFolderKey: "low_priority",
    overlayOpen: false,
    currentUnreadOnly: true,
  });
  assert.deepEqual(thirdClick, {
    nextFolderKey: "low_priority",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });

  // Switching to another folder while unreadOnly=true auto-resets unreadOnly=false
  const switchWhileFiltered = resolveAppRailFolderClick({
    targetFolderKey: "priority",
    currentFolderKey: "low_priority",
    overlayOpen: false,
    currentUnreadOnly: true,
  });
  assert.deepEqual(switchWhileFiltered, {
    nextFolderKey: "priority",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });
});

test("resolveAppRailFolderClick handles custom folders, cloud exclusion, archived view, and overlayOpen (WebAppHub / AI Chat)", () => {
  // Custom folder: click inactive -> unreadOnly=false; click active -> toggles true -> false
  const enterCustom = resolveAppRailFolderClick({
    targetFolderKey: "custom:vip",
    currentFolderKey: "priority",
    overlayOpen: false,
    currentUnreadOnly: true,
  });
  assert.deepEqual(enterCustom, {
    nextFolderKey: "custom:vip",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });

  const toggleCustomOn = resolveAppRailFolderClick({
    targetFolderKey: "custom:vip",
    currentFolderKey: "custom:vip",
    overlayOpen: false,
    currentUnreadOnly: false,
  });
  assert.deepEqual(toggleCustomOn, {
    nextFolderKey: "custom:vip",
    nextUnreadOnly: true,
    shouldScrollToTop: true,
  });

  // Clicking cloud twice never enables unreadOnly
  const cloudAgain = resolveAppRailFolderClick({
    targetFolderKey: "cloud",
    currentFolderKey: "cloud",
    overlayOpen: false,
    currentUnreadOnly: false,
  });
  assert.deepEqual(cloudAgain, {
    nextFolderKey: "cloud",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });

  // Clicking the same folder while WebAppHub or AI Chat overlay is open returns with unreadOnly=false
  const returnFromOverlay = resolveAppRailFolderClick({
    targetFolderKey: "priority",
    currentFolderKey: "priority",
    overlayOpen: true,
    currentUnreadOnly: true,
  });
  assert.deepEqual(returnFromOverlay, {
    nextFolderKey: "priority",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });

  // Clicking priority while viewing archived switches out of archived with unreadOnly=false
  const leaveArchived = resolveAppRailFolderClick({
    targetFolderKey: "priority",
    currentFolderKey: "archived",
    overlayOpen: false,
    currentUnreadOnly: false,
  });
  assert.deepEqual(leaveArchived, {
    nextFolderKey: "priority",
    nextUnreadOnly: false,
    shouldScrollToTop: true,
  });

  // Direct resolveRailFolderClick + parseAppFolderKey sanity checks
  assert.deepEqual(parseAppFolderKey("archived"), {
    folder: "priority",
    customFolderId: null,
    showArchived: true,
  });
  assert.deepEqual(parseAppFolderKey("custom:sales"), {
    folder: "priority",
    customFolderId: "sales",
    showArchived: false,
  });
  const directToggle = resolveRailFolderClick({
    target: { kind: "builtin", folder: "all" },
    currentFolder: "all",
    currentCustomFolderId: null,
    showArchived: false,
    overlayOpen: false,
    currentUnreadOnly: false,
  });
  assert.equal(directToggle.nextUnreadOnly, true);
});

test("applyFolderUnreadFilter preserves selectedId after it becomes read and countUnreadThreadsInFolder counts strictly unread", () => {
  const sample = [
    { id: "t1", unread_count: 3 },
    { id: "t2", unread_count: 0 }, // currently selected, just read
    { id: "t3", unread_count: 1 },
    { id: "t4", unread_count: 0 },
  ];

  assert.equal(countUnreadThreadsInFolder(sample), 2);

  // Filter OFF returns all threads unchanged
  assert.deepEqual(
    applyFolderUnreadFilter(sample, false, "t2").map((t) => t.id),
    ["t1", "t2", "t3", "t4"],
  );

  // Filter ON keeps unread threads AND currently selected read thread t2
  assert.deepEqual(
    applyFolderUnreadFilter(sample, true, "t2").map((t) => t.id),
    ["t1", "t2", "t3"],
  );

  // Once user selects another thread (t1), previously read t2 disappears
  assert.deepEqual(
    applyFolderUnreadFilter(sample, true, "t1").map((t) => t.id),
    ["t1", "t3"],
  );

  // Zero unread threads + no selected thread -> empty array (triggers empty state)
  const allRead = [
    { id: "r1", unread_count: 0 },
    { id: "r2", unread_count: 0 },
  ];
  assert.equal(countUnreadThreadsInFolder(allRead), 0);
  assert.deepEqual(applyFolderUnreadFilter(allRead, true, null), []);
});
