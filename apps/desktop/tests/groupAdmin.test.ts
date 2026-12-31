import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canDemoteMember,
  canKickMember,
  canPromoteMember,
  computeGroupPermissions,
  DEFAULT_GROUP_SETTINGS,
  fileToBase64Payload,
  GROUP_AVATAR_ALLOWED_MIMES,
  GROUP_AVATAR_MAX_BYTES,
  GROUP_CREATE_MIN_MEMBERS,
  GROUP_NAME_MAX_CHARS,
  mergeGroupSettingsPatch,
  normalizeGroupMemberUid,
  summarizePendingReview,
  validateGroupAvatarFile,
  validateGroupName,
  type GroupSettingsShape,
} from "../src/utils/groupAdmin.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIB = 1024 * 1024;

test("groupAdmin constants and DEFAULT_GROUP_SETTINGS match protocol limits", () => {
  assert.equal(GROUP_NAME_MAX_CHARS, 100);
  assert.equal(GROUP_CREATE_MIN_MEMBERS, 2);
  assert.equal(GROUP_AVATAR_MAX_BYTES, 10 * MIB);
  assert.deepEqual(
    [...GROUP_AVATAR_ALLOWED_MIMES],
    ["image/jpeg", "image/png", "image/webp", "image/gif"],
  );
  assert.deepEqual(DEFAULT_GROUP_SETTINGS, {
    block_name: false,
    sign_admin_msg: false,
    set_topic_only: false,
    enable_msg_history: false,
    join_appr: false,
    lock_create_post: false,
    lock_create_poll: false,
    lock_send_msg: false,
    lock_view_member: false,
  });
});

test("normalizeGroupMemberUid strips numeric _device suffix without colliding non-numeric IDs", () => {
  assert.equal(normalizeGroupMemberUid("100001_0"), "100001");
  assert.equal(normalizeGroupMemberUid("  100001_2 "), "100001");
  assert.equal(normalizeGroupMemberUid("100001"), "100001");
  assert.equal(normalizeGroupMemberUid("user_1"), "user_1");
  assert.equal(normalizeGroupMemberUid("user_2"), "user_2");
  assert.equal(normalizeGroupMemberUid("   "), "");
  assert.equal(normalizeGroupMemberUid(null), "");
  assert.equal(normalizeGroupMemberUid(undefined), "");
});

test("computeGroupPermissions handles Creator, Deputy/Admin, Regular Member, and block_name toggle", () => {
  const creatorId = "10001";
  const deputyId = "10002";
  const memberId = "10003";
  const adminIds = [deputyId];

  const creatorPerms = computeGroupPermissions(creatorId, creatorId, adminIds, {
    ...DEFAULT_GROUP_SETTINGS,
    block_name: true,
  });
  assert.deepEqual(creatorPerms, {
    isCreator: true,
    isAdmin: false,
    isLeaderOrDeputy: true,
    canEditInfo: true,
    canManageSettings: true,
    canReviewPending: true,
    canManageLink: true,
    canManageDeputies: true,
  });

  const creatorAlsoInAdmins = computeGroupPermissions(
    "10001_0",
    "10001",
    ["10001_0", "10002"],
    { block_name: true },
  );
  assert.equal(creatorAlsoInAdmins.isCreator, true);
  assert.equal(creatorAlsoInAdmins.isAdmin, true);
  assert.equal(creatorAlsoInAdmins.isLeaderOrDeputy, true);
  assert.equal(creatorAlsoInAdmins.canManageDeputies, true);
  assert.equal(creatorAlsoInAdmins.canEditInfo, true);

  const deputyPerms = computeGroupPermissions(deputyId, creatorId, adminIds, {
    ...DEFAULT_GROUP_SETTINGS,
    block_name: true,
  });
  assert.deepEqual(deputyPerms, {
    isCreator: false,
    isAdmin: true,
    isLeaderOrDeputy: true,
    canEditInfo: true,
    canManageSettings: true,
    canReviewPending: true,
    canManageLink: true,
    canManageDeputies: false,
  });

  const memberUnlocked = computeGroupPermissions(memberId, creatorId, adminIds, {
    ...DEFAULT_GROUP_SETTINGS,
    block_name: false,
  });
  assert.deepEqual(memberUnlocked, {
    isCreator: false,
    isAdmin: false,
    isLeaderOrDeputy: false,
    canEditInfo: true,
    canManageSettings: false,
    canReviewPending: false,
    canManageLink: false,
    canManageDeputies: false,
  });

  const memberUnknownSettings = computeGroupPermissions(memberId, creatorId, adminIds);
  assert.equal(memberUnknownSettings.canEditInfo, true);
  assert.equal(memberUnknownSettings.isLeaderOrDeputy, false);

  const memberNullSettings = computeGroupPermissions(memberId, creatorId, adminIds, null);
  assert.equal(memberNullSettings.canEditInfo, true);

  const memberLocked = computeGroupPermissions(memberId, creatorId, adminIds, {
    ...DEFAULT_GROUP_SETTINGS,
    block_name: true,
  });
  assert.equal(memberLocked.canEditInfo, false);
  assert.equal(memberLocked.canManageSettings, false);
  assert.equal(memberLocked.canManageDeputies, false);

  const emptyUidPerms = computeGroupPermissions("", creatorId, adminIds, { block_name: true });
  assert.equal(emptyUidPerms.isCreator, false);
  assert.equal(emptyUidPerms.isAdmin, false);
  assert.equal(emptyUidPerms.isLeaderOrDeputy, false);
  assert.equal(emptyUidPerms.canEditInfo, false);
});

test("canPromoteMember, canDemoteMember, and canKickMember enforce exact Zalo role hierarchy", () => {
  const creatorId = "user_1";
  const deputyA = "user_2";
  const deputyB = "user_3";
  const memberA = "user_4";
  const adminIds = [creatorId, deputyA, deputyB];

  const creatorPerms = computeGroupPermissions(creatorId, creatorId, adminIds);
  const deputyPerms = computeGroupPermissions(deputyA, creatorId, adminIds);
  const memberPerms = computeGroupPermissions(memberA, creatorId, adminIds);

  assert.equal(canPromoteMember(creatorPerms, memberA, creatorId, creatorId, adminIds), true);
  assert.equal(canPromoteMember(creatorPerms, deputyA, creatorId, creatorId, adminIds), false);
  assert.equal(canPromoteMember(creatorPerms, creatorId, creatorId, creatorId, adminIds), false);
  assert.equal(canPromoteMember(creatorPerms, "", creatorId, creatorId, adminIds), false);

  assert.equal(canDemoteMember(creatorPerms, deputyA, creatorId, creatorId, adminIds), true);
  assert.equal(canDemoteMember(creatorPerms, memberA, creatorId, creatorId, adminIds), false);
  assert.equal(canDemoteMember(creatorPerms, creatorId, creatorId, creatorId, adminIds), false);

  assert.equal(canKickMember(creatorPerms, memberA, creatorId, creatorId, adminIds), true);
  assert.equal(canKickMember(creatorPerms, deputyA, creatorId, creatorId, adminIds), true);
  assert.equal(canKickMember(creatorPerms, creatorId, creatorId, creatorId, adminIds), false);

  assert.equal(canPromoteMember(deputyPerms, memberA, deputyA, creatorId, adminIds), false);
  assert.equal(canDemoteMember(deputyPerms, deputyB, deputyA, creatorId, adminIds), false);
  assert.equal(canKickMember(deputyPerms, memberA, deputyA, creatorId, adminIds), true);
  assert.equal(canKickMember(deputyPerms, deputyB, deputyA, creatorId, adminIds), false);
  assert.equal(canKickMember(deputyPerms, creatorId, deputyA, creatorId, adminIds), false);
  assert.equal(canKickMember(deputyPerms, deputyA, deputyA, creatorId, adminIds), false);

  assert.equal(canPromoteMember(memberPerms, deputyA, memberA, creatorId, adminIds), false);
  assert.equal(canDemoteMember(memberPerms, deputyA, memberA, creatorId, adminIds), false);
  assert.equal(canKickMember(memberPerms, deputyA, memberA, creatorId, adminIds), false);
  assert.equal(canKickMember(memberPerms, creatorId, memberA, creatorId, adminIds), false);
  assert.equal(canKickMember(memberPerms, "user_5", memberA, creatorId, adminIds), false);

  const numCreatorPerms = computeGroupPermissions("5001_0", "5001", ["5002_0"]);
  assert.equal(canDemoteMember(numCreatorPerms, "5002", "5001_0", "5001", ["5002_0"]), true);
  assert.equal(canPromoteMember(numCreatorPerms, "5002_0", "5001", "5001", ["5002"]), false);
  assert.equal(canKickMember(numCreatorPerms, "5001", "5001_0", "5001", ["5002"]), false);
});

test("validateGroupName validates optional/required emptiness, trimming, and 100-char boundary", () => {
  assert.deepEqual(validateGroupName(""), { ok: true, value: "" });
  assert.deepEqual(validateGroupName("   \t\n  "), { ok: true, value: "" });
  assert.deepEqual(validateGroupName("", false), { ok: true, value: "" });

  assert.deepEqual(validateGroupName("", true), { ok: false, value: "", reason: "empty" });
  assert.deepEqual(validateGroupName("   ", true), { ok: false, value: "", reason: "empty" });

  assert.deepEqual(validateGroupName("  Nhóm Dự Án Teza  ", true), {
    ok: true,
    value: "Nhóm Dự Án Teza",
  });
  assert.deepEqual(validateGroupName("  개발팀 회의방  "), {
    ok: true,
    value: "개발팀 회의방",
  });

  const exact100 = "a".repeat(100);
  assert.deepEqual(validateGroupName(`  ${exact100}  `, true), { ok: true, value: exact100 });
  assert.deepEqual(validateGroupName(exact100, false), { ok: true, value: exact100 });

  const over100 = "b".repeat(101);
  assert.deepEqual(validateGroupName(over100, false), {
    ok: false,
    value: over100,
    reason: "too_long",
  });
  assert.deepEqual(validateGroupName(` ${over100} `, true), {
    ok: false,
    value: over100,
    reason: "too_long",
  });
});

test("validateGroupAvatarFile checks supported image MIME/extension, non-empty size, and 10 MiB cap", () => {
  assert.deepEqual(
    validateGroupAvatarFile({ name: "photo.jpg", size: 120_000, type: "image/jpeg" }),
    { ok: true },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "logo.png", size: 10 * MIB, type: "image/png" }),
    { ok: true },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "banner.webp", size: 50_000, type: "image/webp" }),
    { ok: true },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "anim.gif", size: 500_000, type: "image/gif" }),
    { ok: true },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "blob", size: 2048, type: "IMAGE/PNG; charset=binary" }),
    { ok: true },
  );

  assert.deepEqual(
    validateGroupAvatarFile({ name: "huge.png", size: 10 * MIB + 1, type: "image/png" }),
    { ok: false, reason: "too_large" },
  );

  assert.deepEqual(
    validateGroupAvatarFile({ name: "empty.jpg", size: 0, type: "image/jpeg" }),
    { ok: false, reason: "empty" },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "neg.png", size: -5, type: "image/png" }),
    { ok: false, reason: "empty" },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "nan.png", size: Number.NaN, type: "image/png" }),
    { ok: false, reason: "empty" },
  );

  assert.deepEqual(
    validateGroupAvatarFile({
      name: "setup.exe",
      size: 4096,
      type: "application/x-msdownload",
    }),
    { ok: false, reason: "unsupported_type" },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "spec.pdf", size: 8192, type: "application/pdf" }),
    { ok: false, reason: "unsupported_type" },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "vector.svg", size: 1024, type: "image/svg+xml" }),
    { ok: false, reason: "unsupported_type" },
  );
  assert.deepEqual(
    validateGroupAvatarFile({ name: "spoof.png", size: 1024, type: "application/pdf" }),
    { ok: false, reason: "unsupported_type" },
  );

  for (const name of [
    "avatar.jpg",
    "avatar.JPEG",
    "C:\\Users\\Teza\\Pictures\\team.PNG",
    "/tmp/icon.webp",
    "fun.Gif",
  ]) {
    assert.deepEqual(validateGroupAvatarFile({ name, size: 1024, type: "" }), { ok: true });
    assert.deepEqual(validateGroupAvatarFile({ name, size: 1024 }), { ok: true });
    assert.deepEqual(
      validateGroupAvatarFile({ name, size: 1024, type: "application/octet-stream" }),
      { ok: true },
    );
  }

  for (const badName of ["malware.exe", "doc.pdf", "README", ".png", "file."]) {
    assert.deepEqual(validateGroupAvatarFile({ name: badName, size: 1024, type: "" }), {
      ok: false,
      reason: "unsupported_type",
    });
  }
});

test("mergeGroupSettingsPatch always produces all 9 flags and preserves untouched sibling flags", () => {
  const initial: GroupSettingsShape = {
    block_name: true,
    sign_admin_msg: true,
    set_topic_only: false,
    enable_msg_history: true,
    join_appr: true,
    lock_create_post: false,
    lock_create_poll: true,
    lock_send_msg: false,
    lock_view_member: true,
  };

  const patched = mergeGroupSettingsPatch(initial, { lock_send_msg: true });
  assert.deepEqual(patched, {
    block_name: true,
    sign_admin_msg: true,
    set_topic_only: false,
    enable_msg_history: true,
    join_appr: true,
    lock_create_post: false,
    lock_create_poll: true,
    lock_send_msg: true,
    lock_view_member: true,
  });
  assert.equal(initial.lock_send_msg, false);

  const turnedOff = mergeGroupSettingsPatch(initial, { join_appr: false, block_name: false });
  assert.equal(turnedOff.join_appr, false);
  assert.equal(turnedOff.block_name, false);
  assert.equal(turnedOff.lock_view_member, true);
  assert.equal(turnedOff.sign_admin_msg, true);
  assert.equal(turnedOff.enable_msg_history, true);
  assert.equal(turnedOff.lock_create_poll, true);

  const fromNull = mergeGroupSettingsPatch(null, { join_appr: true });
  assert.deepEqual(fromNull, {
    ...DEFAULT_GROUP_SETTINGS,
    join_appr: true,
  });
  assert.equal(Object.keys(fromNull).length, 9);

  const fromUndef = mergeGroupSettingsPatch(undefined, {});
  assert.deepEqual(fromUndef, DEFAULT_GROUP_SETTINGS);
  assert.notEqual(fromUndef, DEFAULT_GROUP_SETTINGS);
});

test("summarizePendingReview buckets 0, 170, 178, 166, and unknown error statuses accurately", () => {
  assert.deepEqual(summarizePendingReview([]), {
    succeededCount: 0,
    notInPendingCount: 0,
    alreadyInGroupCount: 0,
    noPermissionCount: 0,
    failedCount: 0,
  });
  assert.deepEqual(summarizePendingReview(null), {
    succeededCount: 0,
    notInPendingCount: 0,
    alreadyInGroupCount: 0,
    noPermissionCount: 0,
    failedCount: 0,
  });

  const summary = summarizePendingReview([
    { uid: "u1", status: 0, ok: true },
    { uid: "u2", status: 0, ok: true },
    { uid: "u3", status: 170, ok: false },
    { uid: "u4", status: 178, ok: false },
    { uid: "u5", status: 178, ok: false },
    { uid: "u6", status: 166, ok: false },
    { uid: "u7", status: 500, ok: false },
    { uid: "u8", status: -1, ok: false },
  ]);

  assert.deepEqual(summary, {
    succeededCount: 2,
    notInPendingCount: 1,
    alreadyInGroupCount: 2,
    noPermissionCount: 1,
    failedCount: 2,
  });
});

test("fileToBase64Payload encodes File bytes cleanly and strips FileReader data URL prefix", async () => {
  const sample = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], "icon.png", {
    type: "image/png",
  });
  const encoded = await fileToBase64Payload(sample);
  assert.equal(encoded, "iVBORw0K");

  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
  class MockFileReader {
    result: string | ArrayBuffer | null = null;
    error: DOMException | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    readAsDataURL(_blob: Blob): void {
      this.result = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
      queueMicrotask(() => {
        this.onload?.();
      });
    }
  }
  Object.defineProperty(globalThis, "FileReader", {
    value: MockFileReader,
    configurable: true,
    writable: true,
  });
  try {
    const viaReader = await fileToBase64Payload(sample);
    assert.equal(viaReader, "/9j/4AAQSkZJRg==");
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, "FileReader", prevDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).FileReader;
    }
  }
});

test("CreateGroupModal enforces dialog accessibility, lifecycle cleanup, theme tokens, and localized labels", () => {
  const modalSrc = readFileSync(
    join(__dirname, "../src/components/CreateGroupModal.tsx"),
    "utf8",
  );

  for (const snippet of [
    'role="dialog"',
    'aria-modal="true"',
    "URL.revokeObjectURL",
    "isImeComposingEvent",
    "matchesSearchQuery",
    "validateGroupAvatarFile",
    "validateGroupName",
    "GROUP_CREATE_MIN_MEMBERS",
    "GROUP_NAME_MAX_CHARS",
    "openSessionSeqRef",
    "mountedRef",
    "--bg-panel-solid",
    "--bg-surface",
    "--bg-sidebar",
    "--border-subtle",
    "--text-primary",
    "--text-secondary",
    "--accent",
    "--accent-soft",
    "--text-on-accent",
    "--danger-bg",
    "--danger-text",
    "+84 VN",
    "+82 KR",
  ]) {
    assert.ok(modalSrc.includes(snippet), `CreateGroupModal must include ${snippet}`);
  }

  assert.equal(
    /aria-label="[^"]+"/.test(modalSrc),
    false,
    "CreateGroupModal must localize all aria-label attributes via CreateGroupLabels",
  );
});

test("ChatInfoDrawer exposes quick inline group rename and avatar controls gated by canEditInfo", () => {
  const drawerSrc = readFileSync(
    join(__dirname, "../src/components/ChatInfoDrawer.tsx"),
    "utf8",
  );

  for (const snippet of [
    "canQuickEditGroupInfo = Boolean(headerGroupPerms?.canEditInfo && !effectiveLocked)",
    'data-testid="drawer-header-group-rename-btn"',
    'data-testid="drawer-header-group-rename-form"',
    'data-testid="drawer-header-group-avatar-btn"',
    "validateGroupName(groupRenameDraft, true)",
    "handleRenameGroup(targetTid, validation.value)",
    "handleChangeGroupAvatar(targetTid, file)",
  ]) {
    assert.ok(drawerSrc.includes(snippet), `ChatInfoDrawer must include ${snippet}`);
  }
});

test("Main chat header exposes direct group rename button and EditGroupNameModal matching user alias UX", () => {
  const headerSrc = readFileSync(
    join(__dirname, "../src/app/conversation/ConversationHeader.tsx"),
    "utf8",
  );
  const dialogsSrc = readFileSync(join(__dirname, "../src/app/contacts/ProfileDialogs.tsx"), "utf8");
  const modalSrc = readFileSync(
    join(__dirname, "../src/components/EditGroupNameModal.tsx"),
    "utf8",
  );

  for (const snippet of [
    'activeThread.kind === "group" && canQuickEditActiveGroupInfo',
    'data-testid="chat-header-group-rename-btn"',
  ]) {
    assert.ok(headerSrc.includes(snippet), `Chat header must include ${snippet}`);
  }
  assert.ok(dialogsSrc.includes("<EditGroupNameModal"));
  assert.ok(dialogsSrc.includes("onSave={handleSaveGroupNameModal}"));

  for (const snippet of [
    'data-testid="edit-group-name-modal"',
    'data-testid="edit-group-name-input"',
    'data-testid="edit-group-name-save-btn"',
    "validateGroupName(draft, true)",
    "GROUP_NAME_MAX_CHARS",
  ]) {
    assert.ok(modalSrc.includes(snippet), `EditGroupNameModal must include ${snippet}`);
  }
});
