import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFolderUnreadFilter,
  countUnreadThreadsInFolder,
  parseAppFolderKey,
  resolveAppRailFolderClick,
  resolveCloudDirectOpenThreadId,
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
    { id: "t2", unread_count: 0 },
    { id: "t3", unread_count: 1 },
    { id: "t4", unread_count: 0 },
  ];

  assert.equal(countUnreadThreadsInFolder(sample), 2);

  assert.deepEqual(
    applyFolderUnreadFilter(sample, false, "t2").map((t) => t.id),
    ["t1", "t2", "t3", "t4"],
  );

  assert.deepEqual(
    applyFolderUnreadFilter(sample, true, "t2").map((t) => t.id),
    ["t1", "t2", "t3"],
  );

  assert.deepEqual(
    applyFolderUnreadFilter(sample, true, "t1").map((t) => t.id),
    ["t1", "t3"],
  );

  const allRead = [
    { id: "r1", unread_count: 0 },
    { id: "r2", unread_count: 0 },
  ];
  assert.equal(countUnreadThreadsInFolder(allRead), 0);
  assert.deepEqual(applyFolderUnreadFilter(allRead, true, null), []);
});

test("resolveCloudDirectOpenThreadId finds real cloud thread id or falls back to cloud-me", () => {
  assert.equal(
    resolveCloudDirectOpenThreadId([
      { id: "u1", kind: "direct" },
      { id: "900123456", kind: "cloud" },
      { id: "g1", kind: "group" },
    ]),
    "900123456",
  );
  assert.equal(
    resolveCloudDirectOpenThreadId([
      { id: "u1", kind: "direct" },
      { id: "g1", kind: "group" },
    ]),
    "cloud-me",
  );
  assert.equal(resolveCloudDirectOpenThreadId([]), "cloud-me");
});
