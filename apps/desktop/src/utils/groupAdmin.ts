export const GROUP_NAME_MAX_CHARS = 100;
export const GROUP_CREATE_MIN_MEMBERS = 2;
export const GROUP_AVATAR_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB

export const GROUP_AVATAR_ALLOWED_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export const GROUP_AVATAR_ALLOWED_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
] as const;

export const PENDING_REVIEW_STATUS = {
  OK: 0,
  NO_PERMISSION: 166,
  NOT_IN_PENDING: 170,
  ALREADY_IN_GROUP: 178,
} as const;

const ALLOWED_MIME_SET: ReadonlySet<string> = new Set(GROUP_AVATAR_ALLOWED_MIMES);
const ALLOWED_EXTENSION_SET: ReadonlySet<string> = new Set(GROUP_AVATAR_ALLOWED_EXTENSIONS);
const NUMERIC_SUFFIX_UID_RE = /^(\d+)_\d+$/;

export interface GroupSettingsShape {
  block_name: boolean;
  sign_admin_msg: boolean;
  set_topic_only: boolean;
  enable_msg_history: boolean;
  join_appr: boolean;
  lock_create_post: boolean;
  lock_create_poll: boolean;
  lock_send_msg: boolean;
  lock_view_member: boolean;
}

export const DEFAULT_GROUP_SETTINGS: GroupSettingsShape = {
  block_name: false,
  sign_admin_msg: false,
  set_topic_only: false,
  enable_msg_history: false,
  join_appr: false,
  lock_create_post: false,
  lock_create_poll: false,
  lock_send_msg: false,
  lock_view_member: false,
};

export interface GroupPermissions {
  isCreator: boolean;
  isAdmin: boolean;
  isLeaderOrDeputy: boolean;
  canEditInfo: boolean;
  canManageSettings: boolean;
  canReviewPending: boolean;
  canManageLink: boolean;
  canManageDeputies: boolean;
}

export type GroupNameValidationReason = "empty" | "too_long";

export type GroupNameValidationResult =
  | { ok: true; value: string }
  | { ok: false; value: string; reason: GroupNameValidationReason };

export type GroupAvatarValidationReason = "empty" | "too_large" | "unsupported_type";

export type GroupAvatarValidationResult =
  | { ok: true }
  | { ok: false; reason: GroupAvatarValidationReason };

export interface GroupAvatarFileLike {
  name: string;
  size: number;
  type?: string;
}

export interface PendingReviewItemLike {
  uid: string;
  status: number;
  ok: boolean;
}

export interface PendingReviewSummary {
  succeededCount: number;
  notInPendingCount: number;
  alreadyInGroupCount: number;
  noPermissionCount: number;
  failedCount: number;
}

/**
 * Normalizes a Zalo user ID by trimming whitespace and stripping numeric
 * `_{device}` suffixes (e.g. `"123456_0"` -> `"123456"`) while leaving
 * non-numeric identifiers intact.
 */
export function normalizeGroupMemberUid(uid: string | null | undefined): string {
  if (typeof uid !== "string") return "";
  const trimmed = uid.trim();
  if (!trimmed) return "";
  const match = NUMERIC_SUFFIX_UID_RE.exec(trimmed);
  return match ? match[1] : trimmed;
}

function buildAdminUidSet(adminIds: readonly string[] | null | undefined): Set<string> {
  const set = new Set<string>();
  if (!adminIds) return set;
  for (const id of adminIds) {
    const clean = normalizeGroupMemberUid(id);
    if (clean) set.add(clean);
  }
  return set;
}

/**
 * Computes effective group management permissions for the current user.
 *
 * - Only the group creator (`isCreator`) can promote/demote deputies (`canManageDeputies`).
 * - Both creator and deputies (`isLeaderOrDeputy`) can manage settings, review pending
 *   members, and manage the invite link.
 * - Editing group name/avatar (`canEditInfo`) is allowed for leaders/deputies OR for all
 *   members when `settings.block_name` is false/unset (matching Zalo defaults).
 */
export function computeGroupPermissions(
  myUid: string | null | undefined,
  creatorId: string | null | undefined,
  adminIds: readonly string[] | null | undefined,
  settings?: Partial<GroupSettingsShape> | null,
): GroupPermissions {
  const cleanMyUid = normalizeGroupMemberUid(myUid);
  const cleanCreatorId = normalizeGroupMemberUid(creatorId);
  const adminSet = buildAdminUidSet(adminIds);

  const isCreator = Boolean(cleanMyUid && cleanCreatorId && cleanMyUid === cleanCreatorId);
  const isAdmin = Boolean(cleanMyUid && adminSet.has(cleanMyUid));
  const isLeaderOrDeputy = isCreator || isAdmin;
  const canEditInfo = isLeaderOrDeputy || !Boolean(settings?.block_name);

  return {
    isCreator,
    isAdmin,
    isLeaderOrDeputy,
    canEditInfo,
    canManageSettings: isLeaderOrDeputy,
    canReviewPending: isLeaderOrDeputy,
    canManageLink: isLeaderOrDeputy,
    canManageDeputies: isCreator,
  };
}

/**
 * Returns `true` if the current user can promote `targetUid` to group deputy.
 * Only the group creator can promote non-self regular members who are not already deputies.
 */
export function canPromoteMember(
  perms: GroupPermissions,
  targetUid: string | null | undefined,
  myUid: string | null | undefined,
  creatorId: string | null | undefined,
  adminIds: readonly string[] | null | undefined,
): boolean {
  if (!perms.canManageDeputies) return false;
  const cleanTarget = normalizeGroupMemberUid(targetUid);
  const cleanMyUid = normalizeGroupMemberUid(myUid);
  if (!cleanTarget || !cleanMyUid || cleanTarget === cleanMyUid) return false;

  const cleanCreatorId = normalizeGroupMemberUid(creatorId);
  if (cleanCreatorId && cleanTarget === cleanCreatorId) return false;

  const adminSet = buildAdminUidSet(adminIds);
  return !adminSet.has(cleanTarget);
}

/**
 * Returns `true` if the current user can demote `targetUid` from group deputy.
 * Only the group creator can demote non-self, non-creator current deputies.
 */
export function canDemoteMember(
  perms: GroupPermissions,
  targetUid: string | null | undefined,
  myUid: string | null | undefined,
  creatorId: string | null | undefined,
  adminIds: readonly string[] | null | undefined,
): boolean {
  if (!perms.canManageDeputies) return false;
  const cleanTarget = normalizeGroupMemberUid(targetUid);
  const cleanMyUid = normalizeGroupMemberUid(myUid);
  if (!cleanTarget || !cleanMyUid || cleanTarget === cleanMyUid) return false;

  const cleanCreatorId = normalizeGroupMemberUid(creatorId);
  if (cleanCreatorId && cleanTarget === cleanCreatorId) return false;

  const adminSet = buildAdminUidSet(adminIds);
  return adminSet.has(cleanTarget);
}

/**
 * Returns `true` if the current user can remove `targetUid` from the group.
 * - Creator can remove any non-self, non-creator member (including deputies).
 * - Deputies can remove non-self regular members only (not the creator or other deputies).
 * - Regular members cannot remove anyone.
 */
export function canKickMember(
  perms: GroupPermissions,
  targetUid: string | null | undefined,
  myUid: string | null | undefined,
  creatorId: string | null | undefined,
  adminIds: readonly string[] | null | undefined,
): boolean {
  if (!perms.isLeaderOrDeputy) return false;
  const cleanTarget = normalizeGroupMemberUid(targetUid);
  const cleanMyUid = normalizeGroupMemberUid(myUid);
  if (!cleanTarget || !cleanMyUid || cleanTarget === cleanMyUid) return false;

  const cleanCreatorId = normalizeGroupMemberUid(creatorId);
  if (cleanCreatorId && cleanTarget === cleanCreatorId) return false;

  if (perms.isCreator) return true;
  if (!perms.isAdmin) return false;

  const adminSet = buildAdminUidSet(adminIds);
  return !adminSet.has(cleanTarget);
}

/**
 * Validates and trims a group name against Zalo's 100-character maximum.
 */
export function validateGroupName(raw: string, required = false): GroupNameValidationResult {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (required && value.length === 0) {
    return { ok: false, value, reason: "empty" };
  }
  if (value.length > GROUP_NAME_MAX_CHARS) {
    return { ok: false, value, reason: "too_long" };
  }
  return { ok: true, value };
}

function extractLowerDotExtension(fileName: string): string {
  const trimmed = typeof fileName === "string" ? fileName.trim() : "";
  if (!trimmed) return "";
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx).toLowerCase();
}

/**
 * Validates a candidate group avatar file for non-empty size (<= 10 MiB) and supported
 * image MIME type (falling back to file extension when MIME is empty or generic octet-stream).
 */
export function validateGroupAvatarFile(file: GroupAvatarFileLike): GroupAvatarValidationResult {
  if (!file || typeof file.size !== "number" || !Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, reason: "empty" };
  }

  const normalizedMime =
    typeof file.type === "string" ? file.type.split(";")[0].trim().toLowerCase() : "";

  let typeAllowed = false;
  if (normalizedMime && normalizedMime !== "application/octet-stream") {
    typeAllowed = ALLOWED_MIME_SET.has(normalizedMime);
  } else {
    const ext = extractLowerDotExtension(file.name);
    typeAllowed = ALLOWED_EXTENSION_SET.has(ext);
  }

  if (!typeAllowed) {
    return { ok: false, reason: "unsupported_type" };
  }

  if (file.size > GROUP_AVATAR_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }

  return { ok: true };
}

/**
 * Merges a partial group-settings update into a complete 9-flag object so full-overwrite
 * `/api/group/setting/update` requests never clobber sibling settings flags.
 */
export function mergeGroupSettingsPatch(
  current: Partial<GroupSettingsShape> | null | undefined,
  patch: Partial<GroupSettingsShape>,
): GroupSettingsShape {
  const base = current ?? DEFAULT_GROUP_SETTINGS;
  return {
    block_name: Boolean(patch.block_name ?? base.block_name ?? DEFAULT_GROUP_SETTINGS.block_name),
    sign_admin_msg: Boolean(
      patch.sign_admin_msg ?? base.sign_admin_msg ?? DEFAULT_GROUP_SETTINGS.sign_admin_msg,
    ),
    set_topic_only: Boolean(
      patch.set_topic_only ?? base.set_topic_only ?? DEFAULT_GROUP_SETTINGS.set_topic_only,
    ),
    enable_msg_history: Boolean(
      patch.enable_msg_history ??
        base.enable_msg_history ??
        DEFAULT_GROUP_SETTINGS.enable_msg_history,
    ),
    join_appr: Boolean(patch.join_appr ?? base.join_appr ?? DEFAULT_GROUP_SETTINGS.join_appr),
    lock_create_post: Boolean(
      patch.lock_create_post ?? base.lock_create_post ?? DEFAULT_GROUP_SETTINGS.lock_create_post,
    ),
    lock_create_poll: Boolean(
      patch.lock_create_poll ?? base.lock_create_poll ?? DEFAULT_GROUP_SETTINGS.lock_create_poll,
    ),
    lock_send_msg: Boolean(
      patch.lock_send_msg ?? base.lock_send_msg ?? DEFAULT_GROUP_SETTINGS.lock_send_msg,
    ),
    lock_view_member: Boolean(
      patch.lock_view_member ?? base.lock_view_member ?? DEFAULT_GROUP_SETTINGS.lock_view_member,
    ),
  };
}

/**
 * Aggregates per-user pending membership review outcomes into mutually exclusive buckets.
 */
export function summarizePendingReview(
  items: readonly PendingReviewItemLike[] | null | undefined,
): PendingReviewSummary {
  const summary: PendingReviewSummary = {
    succeededCount: 0,
    notInPendingCount: 0,
    alreadyInGroupCount: 0,
    noPermissionCount: 0,
    failedCount: 0,
  };
  if (!items) return summary;

  for (const item of items) {
    if (item.ok || item.status === PENDING_REVIEW_STATUS.OK) {
      summary.succeededCount += 1;
    } else if (item.status === PENDING_REVIEW_STATUS.NOT_IN_PENDING) {
      summary.notInPendingCount += 1;
    } else if (item.status === PENDING_REVIEW_STATUS.ALREADY_IN_GROUP) {
      summary.alreadyInGroupCount += 1;
    } else if (item.status === PENDING_REVIEW_STATUS.NO_PERMISSION) {
      summary.noPermissionCount += 1;
    } else {
      summary.failedCount += 1;
    }
  }

  return summary;
}

/**
 * Encodes an image `File` to a clean base64 string (stripping any `data:...;base64,` prefix)
 * ready for Tauri `group_create` / `group_change_avatar` commands.
 */
export async function fileToBase64Payload(file: File): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => {
        reject(reader.error ?? new Error("Failed to read file as base64"));
      };
      reader.onabort = () => {
        reject(new Error("File read aborted"));
      };
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const commaIdx = result.indexOf(",");
        const payload = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
        resolve(payload.replace(/\s+/g, ""));
      };
      reader.readAsDataURL(file);
    });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) return "";
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
