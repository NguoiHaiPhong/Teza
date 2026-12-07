import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
} from "react";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Blocks,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crown,
  Database,
  Download,
  FlaskConical,
  FolderOpen,
  FolderUp,
  Globe,
  KeyRound,
  Link2,
  Link2Off,
  Loader2,
  PanelRightOpen,
  Pencil,
  QrCode,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  UserCheck,
  Wand2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n, type UiLanguage } from "../i18n";
import type {
  GroupBlockedMemberDto,
  GroupBlockedMembersListDto,
  MiniAppGroupBindingDto,
  MiniAppGroupDriverKind,
  MiniAppGroupOverviewDto,
  MiniAppHubChallengeDto,
  MiniAppHubStatusDto,
  MiniAppHubVerifyResultDto,
  ThreadMemberDto,
} from "../types";
import {
  formatHubChallengeMessage,
  hasNetworkAccess,
  normalizeStoreSourceUrl,
  partitionGroupBindings,
  shortSha256,
} from "../utils/miniAppBridge";
import { generateQrMatrix, generateQrSvg } from "../utils/qrSvg";
import { isImeComposingEvent, matchesSearchQuery } from "../utils/searchNormalize";
import { ThreadAvatar } from "./ThreadAvatar";

const MAX_GROUP_NAME_LEN = 100;
const MAX_AVATAR_BYTES = 10 * 1024 * 1024; // 10 MiB
const COPIED_FEEDBACK_MS = 2000;

const ALLOWED_AVATAR_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const ALLOWED_AVATAR_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif"]);

export interface GroupAdminSettings {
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

export interface GroupAdminPendingUser {
  uid: string;
  display_name: string;
  avatar: string;
}

export interface GroupAdminReviewItem {
  uid: string;
  status: number;
  ok: boolean;
  message: string;
}

export interface GroupAdminLinkDetail {
  group_id: string;
  enabled: boolean;
  link: string;
  expiration_date: number;
}

export interface GroupAdminLabels {
  panelAriaLabel: string;
  renameGroupBtn: string;
  changeAvatarBtn: string;
  avatarInputAriaLabel: string;
  renameInputPlaceholder: string;
  renameInputAriaLabel: string;
  renameSaveBtn: string;
  renameCancelBtn: string;
  renameEmptyError: string;
  renameTooLongError: string;
  renameSuccess: string;
  avatarUploading: string;
  avatarSuccess: string;
  avatarEmptyError: string;
  avatarTooLargeError: string;
  avatarUnsupportedTypeError: string;
  settingsSectionTitle: string;
  settingsUnavailableHint: string;
  settingJoinAppr: string;
  settingLockSendMsg: string;
  settingBlockName: string;
  settingEnableMsgHistory: string;
  settingSignAdminMsg: string;
  settingLockCreatePoll: string;
  settingLockCreatePost: string;
  settingSetTopicOnly: string;
  settingsSaveError: string;
  noPermissionError: string;
  pendingSectionTitle: string;
  pendingRefreshAriaLabel: string;
  pendingLoading: string;
  pendingEmpty: string;
  pendingApproveAllBtn: string;
  pendingRejectAllBtn: string;
  pendingApproveBtn: string;
  pendingRejectBtn: string;
  pendingApproveUserAriaLabel: string;
  pendingRejectUserAriaLabel: string;
  pendingApprovedSummary: string;
  pendingRejectedSummary: string;
  pendingAlreadyHandledSummary: string;
  pendingFailedSummary: string;
  pendingLoadError: string;
  linkSectionTitle: string;
  linkRefreshAriaLabel: string;
  linkLoading: string;
  linkDisabledStatus: string;
  linkEnableBtn: string;
  linkCopyBtn: string;
  linkCopiedBtn: string;
  linkRenewBtn: string;
  linkDisableBtn: string;
  linkUrlAriaLabel: string;
  linkCopyError: string;
  linkLoadError: string;
  linkEnabledNotice: string;
  linkRenewedNotice: string;
  linkDisabledNotice: string;
}

export const DEFAULT_GROUP_ADMIN_LABELS: GroupAdminLabels = {
  panelAriaLabel: "Quản trị nhóm",
  renameGroupBtn: "Đổi tên nhóm",
  changeAvatarBtn: "Đổi ảnh nhóm",
  avatarInputAriaLabel: "Chọn ảnh đại diện nhóm",
  renameInputPlaceholder: "Nhập tên nhóm mới...",
  renameInputAriaLabel: "Tên nhóm mới",
  renameSaveBtn: "Lưu",
  renameCancelBtn: "Hủy",
  renameEmptyError: "Vui lòng nhập tên nhóm.",
  renameTooLongError: "Tên nhóm tối đa 100 ký tự.",
  renameSuccess: "Đã cập nhật tên nhóm.",
  avatarUploading: "Đang tải ảnh...",
  avatarSuccess: "Đã cập nhật ảnh đại diện nhóm.",
  avatarEmptyError: "Tệp ảnh trống, vui lòng chọn tệp khác.",
  avatarTooLargeError: "Ảnh đại diện nhóm không được vượt quá 10 MB.",
  avatarUnsupportedTypeError: "Chỉ hỗ trợ định dạng ảnh JPG, PNG, WebP hoặc GIF.",
  settingsSectionTitle: "Cài đặt nhóm",
  settingsUnavailableHint: "Đang hiển thị cấu hình mặc định cho đến khi đồng bộ nhóm.",
  settingJoinAppr: "Duyệt thành viên mới",
  settingLockSendMsg: "Chỉ trưởng/phó nhóm gửi tin nhắn",
  settingBlockName: "Khóa đổi tên & ảnh đại diện nhóm",
  settingEnableMsgHistory: "Cho thành viên mới xem tin nhắn cũ",
  settingSignAdminMsg: "Đánh dấu tin nhắn trưởng/phó nhóm",
  settingLockCreatePoll: "Chỉ trưởng/phó nhóm tạo bình chọn",
  settingLockCreatePost: "Chỉ trưởng/phó nhóm tạo ghi chú/nhắc hẹn",
  settingSetTopicOnly: "Chỉ trưởng/phó nhóm ghim tin nhắn",
  settingsSaveError: "Không thể cập nhật cài đặt nhóm.",
  noPermissionError: "Bạn không có quyền quản trị để thực hiện thao tác này trong nhóm.",
  pendingSectionTitle: "Chờ duyệt tham gia",
  pendingRefreshAriaLabel: "Làm mới danh sách chờ duyệt",
  pendingLoading: "Đang tải danh sách chờ duyệt...",
  pendingEmpty: "Không có yêu cầu tham gia nào đang chờ duyệt.",
  pendingApproveAllBtn: "Duyệt tất cả",
  pendingRejectAllBtn: "Từ chối tất cả",
  pendingApproveBtn: "Duyệt",
  pendingRejectBtn: "Từ chối",
  pendingApproveUserAriaLabel: "Duyệt {name}",
  pendingRejectUserAriaLabel: "Từ chối {name}",
  pendingApprovedSummary: "Đã duyệt {count} yêu cầu.",
  pendingRejectedSummary: "Đã từ chối {count} yêu cầu.",
  pendingAlreadyHandledSummary: "{count} yêu cầu đã được xử lý trước đó.",
  pendingFailedSummary: "{count} yêu cầu xử lý thất bại.",
  pendingLoadError: "Không thể tải danh sách chờ duyệt.",
  linkSectionTitle: "Link mời tham gia nhóm",
  linkRefreshAriaLabel: "Làm mới link mời nhóm",
  linkLoading: "Đang tải link mời nhóm...",
  linkDisabledStatus: "Link mời tham gia nhóm hiện đang tắt.",
  linkEnableBtn: "Bật link mời nhóm",
  linkCopyBtn: "Sao chép link",
  linkCopiedBtn: "Đã sao chép",
  linkRenewBtn: "Tạo link mới",
  linkDisableBtn: "Tắt link",
  linkUrlAriaLabel: "Đường dẫn link mời tham gia nhóm",
  linkCopyError: "Không thể sao chép link mời nhóm.",
  linkLoadError: "Không thể tải thông tin link mời nhóm.",
  linkEnabledNotice: "Đã bật link mời tham gia nhóm.",
  linkRenewedNotice: "Đã tạo link mời nhóm mới.",
  linkDisabledNotice: "Đã tắt link mời tham gia nhóm.",
};

export interface GroupAdminPanelProps {
  groupId: string;
  groupTitle: string;
  isLocked?: boolean;
  canEditInfo: boolean;
  isLeaderOrDeputy: boolean;
  settings: GroupAdminSettings | null;
  onRenameGroup: (groupId: string, nextName: string) => Promise<void>;
  onChangeAvatar: (groupId: string, file: File) => Promise<void>;
  onUpdateSettings: (groupId: string, next: GroupAdminSettings) => Promise<void>;
  onLoadPendingMembers: (groupId: string) => Promise<{ users: GroupAdminPendingUser[] }>;
  onReviewPendingMembers: (
    groupId: string,
    memberIds: string[],
    approve: boolean,
  ) => Promise<{ items: GroupAdminReviewItem[]; message?: string }>;
  onGetLinkDetail: (groupId: string) => Promise<GroupAdminLinkDetail>;
  onEnableLink: (groupId: string) => Promise<GroupAdminLinkDetail>;
  onDisableLink: (groupId: string) => Promise<void>;
  onCopyLink?: (link: string) => Promise<void> | void;
  labels?: Partial<GroupAdminLabels>;
  // Group Mini Apps (Phase 2)
  miniAppOverview?: MiniAppGroupOverviewDto | null;
  miniAppsLoading?: boolean;
  onRefreshMiniApps?: (groupId: string) => Promise<void> | void;
  onOpenGroupMiniApp?: (groupId: string, binding: MiniAppGroupBindingDto) => void;
  onPreviewGroupMiniApp?: (groupId: string, binding: MiniAppGroupBindingDto) => void;
  onSetMiniAppDriver?: (
    groupId: string,
    driverKind: MiniAppGroupDriverKind,
    sharedFolderPath: string,
    hubUrl: string,
  ) => Promise<void>;
  onPickSharedFolder?: () => Promise<string | null>;
  onSubmitGroupMiniAppLocal?: (groupId: string) => Promise<void>;
  onInstallBuiltinOvertime?: (groupId: string) => Promise<MiniAppGroupBindingDto | void>;
  onInstallBuiltinBulletin?: (groupId: string) => Promise<MiniAppGroupBindingDto | void>;
  onReviewGroupMiniApp?: (
    groupId: string,
    appId: string,
    version: string,
    expectedSha256: string,
    approve: boolean,
    rejectReason?: string,
  ) => Promise<void>;
  onRemoveGroupMiniApp?: (groupId: string, appId: string, version: string) => Promise<void>;
  onQuickBuildMiniAppWithAi?: (groupId: string, groupTitle: string) => void;
  onForkGroupMiniAppWithAi?: (
    groupId: string,
    groupTitle: string,
    binding: MiniAppGroupBindingDto,
  ) => Promise<void> | void;
  onQuickBuildMiniAppFromTemplate?: (groupId: string, groupTitle: string) => void;
  onPostHubChallengeToGroup?: (groupId: string, challengeMessage: string) => Promise<void>;
  // Phase 2 (A4): Full Group Admin
  isCreator?: boolean;
  currentUserId?: string;
  members?: ThreadMemberDto[];
  onTransferOwner?: (groupId: string, newOwnerId: string) => Promise<void>;
  onDisperseGroup?: (groupId: string) => Promise<void>;
  onLoadBlockedMembers?: (groupId: string, page?: number) => Promise<GroupBlockedMembersListDto>;
  onUnblockGroupMember?: (groupId: string, memberIds: string[]) => Promise<void>;
}

interface Phase2AdminCopy {
  qrCardTitle: string;
  qrCardHint: string;
  qrDownloadPngBtn: string;
  qrDownloadSuccess: string;
  qrDownloadError: string;
  blockedSectionTitle: string;
  blockedRefreshAria: string;
  blockedLoading: string;
  blockedEmpty: string;
  blockedUnblockBtn: string;
  blockedLoadMoreBtn: string;
  blockedUnblockSuccess: (name: string) => string;
  blockedLoadError: string;
  ownerTransferTitle: string;
  ownerTransferSearchPlaceholder: string;
  ownerTransferEmpty: string;
  ownerTransferConfirm: (name: string) => string;
  ownerTransferConfirmBtn: string;
  ownerTransferCancelBtn: string;
  ownerTransferSuccess: (name: string) => string;
  ownerTransferError: string;
  disperseTitle: string;
  disperseBtn: string;
  disperseStep1Warn: string;
  disperseAckCheckbox: string;
  disperseConfirmBtn: string;
  disperseError: string;
}

const PHASE2_ADMIN_COPY: Record<UiLanguage, Phase2AdminCopy> = {
  vi: {
    qrCardTitle: "Mã QR nhóm",
    qrCardHint: "Quét mã QR bằng Zalo để tham gia nhóm",
    qrDownloadPngBtn: "Tải ảnh PNG",
    qrDownloadSuccess: "Đã lưu ảnh mã QR nhóm.",
    qrDownloadError: "Không thể xuất ảnh mã QR.",
    blockedSectionTitle: "Thành viên bị chặn",
    blockedRefreshAria: "Làm mới danh sách bị chặn",
    blockedLoading: "Đang tải danh sách bị chặn...",
    blockedEmpty: "Chưa có thành viên nào bị chặn quay lại nhóm.",
    blockedUnblockBtn: "Bỏ chặn",
    blockedLoadMoreBtn: "Tải thêm",
    blockedUnblockSuccess: (name) => `Đã bỏ chặn ${name}.`,
    blockedLoadError: "Không thể tải danh sách thành viên bị chặn.",
    ownerTransferTitle: "Chuyển quyền trưởng nhóm",
    ownerTransferSearchPlaceholder: "Tìm thành viên để chuyển quyền...",
    ownerTransferEmpty: "Không có thành viên phù hợp để chuyển quyền.",
    ownerTransferConfirm: (name) =>
      `Chuyển quyền trưởng nhóm cho "${name}"? Bạn sẽ trở thành thành viên thường.`,
    ownerTransferConfirmBtn: "Xác nhận chuyển",
    ownerTransferCancelBtn: "Hủy",
    ownerTransferSuccess: (name) => `Đã chuyển quyền trưởng nhóm cho ${name}.`,
    ownerTransferError: "Không thể chuyển quyền trưởng nhóm.",
    disperseTitle: "Giải tán nhóm",
    disperseBtn: "Giải tán nhóm",
    disperseStep1Warn:
      "Giải tán nhóm sẽ xóa tất cả thành viên và đóng nhóm vĩnh viễn. Hành động này không thể hoàn tác.",
    disperseAckCheckbox: "Tôi hiểu hậu quả và muốn giải tán nhóm này vĩnh viễn",
    disperseConfirmBtn: "Xác nhận giải tán nhóm",
    disperseError: "Không thể giải tán nhóm.",
  },
  en: {
    qrCardTitle: "Group QR Code",
    qrCardHint: "Scan this QR code with Zalo to join the group",
    qrDownloadPngBtn: "Download PNG",
    qrDownloadSuccess: "Saved group QR PNG.",
    qrDownloadError: "Failed to export QR code PNG.",
    blockedSectionTitle: "Blocked members",
    blockedRefreshAria: "Refresh blocked members",
    blockedLoading: "Loading blocked members...",
    blockedEmpty: "No members are blocked from rejoining this group.",
    blockedUnblockBtn: "Unblock",
    blockedLoadMoreBtn: "Load more",
    blockedUnblockSuccess: (name) => `Unblocked ${name}.`,
    blockedLoadError: "Failed to load blocked members.",
    ownerTransferTitle: "Transfer group ownership",
    ownerTransferSearchPlaceholder: "Search member to transfer ownership...",
    ownerTransferEmpty: "No eligible members found.",
    ownerTransferConfirm: (name) =>
      `Transfer group ownership to "${name}"? You will become a regular member.`,
    ownerTransferConfirmBtn: "Confirm transfer",
    ownerTransferCancelBtn: "Cancel",
    ownerTransferSuccess: (name) => `Transferred ownership to ${name}.`,
    ownerTransferError: "Failed to transfer group ownership.",
    disperseTitle: "Disperse group",
    disperseBtn: "Disperse group",
    disperseStep1Warn:
      "Dispersing this group removes all members and permanently closes the group. This cannot be undone.",
    disperseAckCheckbox: "I understand and want to permanently disperse this group",
    disperseConfirmBtn: "Confirm disperse group",
    disperseError: "Failed to disperse group.",
  },
  ko: {
    qrCardTitle: "그룹 QR 코드",
    qrCardHint: "Zalo로 QR 코드를 스캔하여 그룹에 참여하세요",
    qrDownloadPngBtn: "PNG 다운로드",
    qrDownloadSuccess: "그룹 QR PNG를 저장했습니다.",
    qrDownloadError: "QR 코드 PNG를 저장하지 못했습니다.",
    blockedSectionTitle: "차단된 멤버",
    blockedRefreshAria: "차단 목록 새로고침",
    blockedLoading: "차단된 멤버 불러오는 중...",
    blockedEmpty: "재참여가 차단된 멤버가 없습니다.",
    blockedUnblockBtn: "차단 해제",
    blockedLoadMoreBtn: "더 보기",
    blockedUnblockSuccess: (name) => `${name}님의 차단을 해제했습니다.`,
    blockedLoadError: "차단된 멤버 목록을 불러오지 못했습니다.",
    ownerTransferTitle: "그룹장 권한 양도",
    ownerTransferSearchPlaceholder: "권한을 양도할 멤버 검색...",
    ownerTransferEmpty: "양도 가능한 멤버가 없습니다.",
    ownerTransferConfirm: (name) =>
      `"${name}"님에게 그룹장 권한을 양도할까요? 양도 후 일반 멤버로 변경됩니다.`,
    ownerTransferConfirmBtn: "양도 확인",
    ownerTransferCancelBtn: "취소",
    ownerTransferSuccess: (name) => `${name}님에게 그룹장 권한을 양도했습니다.`,
    ownerTransferError: "그룹장 권한을 양도하지 못했습니다.",
    disperseTitle: "그룹 해산",
    disperseBtn: "그룹 해산",
    disperseStep1Warn:
      "그룹을 해산하면 모든 멤버가 제거되고 그룹이 영구적으로 닫힙니다. 이 작업은 되돌릴 수 없습니다.",
    disperseAckCheckbox: "위 내용을 이해했으며 이 그룹을 영구 해산합니다",
    disperseConfirmBtn: "그룹 해산 확인",
    disperseError: "그룹을 해산하지 못했습니다.",
  },
};

function renderQrPngDataUrl(link: string, sizePx = 512): string {
  const matrix = generateQrMatrix(link);
  const n = matrix.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const scale = Math.max(4, Math.floor(sizePx / total));
  const canvasSize = total * scale;
  const canvas = document.createElement("canvas");
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasSize, canvasSize);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c]) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
  return canvas.toDataURL("image/png");
}

type ToggleableSettingKey = Exclude<keyof GroupAdminSettings, "lock_view_member">;
type NoticeTone = "success" | "warn" | "error";

interface NoticeState {
  tone: NoticeTone;
  text: string;
}

const SETTING_ITEMS: ReadonlyArray<{
  key: ToggleableSettingKey;
  labelKey: keyof GroupAdminLabels;
}> = [
  { key: "join_appr", labelKey: "settingJoinAppr" },
  { key: "lock_send_msg", labelKey: "settingLockSendMsg" },
  { key: "block_name", labelKey: "settingBlockName" },
  { key: "enable_msg_history", labelKey: "settingEnableMsgHistory" },
  { key: "sign_admin_msg", labelKey: "settingSignAdminMsg" },
  { key: "lock_create_poll", labelKey: "settingLockCreatePoll" },
  { key: "lock_create_post", labelKey: "settingLockCreatePost" },
  { key: "set_topic_only", labelKey: "settingSetTopicOnly" },
];

function normalizeGroupSettings(
  input: GroupAdminSettings | null | undefined,
): GroupAdminSettings {
  return {
    block_name: Boolean(input?.block_name),
    sign_admin_msg: Boolean(input?.sign_admin_msg),
    set_topic_only: Boolean(input?.set_topic_only),
    enable_msg_history: Boolean(input?.enable_msg_history),
    join_appr: Boolean(input?.join_appr),
    lock_create_post: Boolean(input?.lock_create_post),
    lock_create_poll: Boolean(input?.lock_create_poll),
    lock_send_msg: Boolean(input?.lock_send_msg),
    lock_view_member: Boolean(input?.lock_view_member),
  };
}

function getSettingsSignature(input: GroupAdminSettings | null | undefined): string {
  if (!input) return "null";
  return [
    input.block_name,
    input.sign_admin_msg,
    input.set_topic_only,
    input.enable_msg_history,
    input.join_appr,
    input.lock_create_post,
    input.lock_create_poll,
    input.lock_send_msg,
    input.lock_view_member,
  ]
    .map((flag) => (flag ? "1" : "0"))
    .join("");
}

function formatTemplate(template: string, vars: Record<string, string | number>): string {
  let result = template;
  for (const [k, v] of Object.entries(vars)) {
    result = result.replaceAll(`{${k}}`, String(v));
  }
  return result;
}

function extractFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return "";
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx >= base.length - 1) return "";
  return base.slice(dotIdx + 1).toLowerCase();
}

function validateAvatarFile(file: File, labels: GroupAdminLabels): string | null {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return labels.avatarEmptyError;
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return labels.avatarTooLargeError;
  }
  const mime = (file.type || "").trim().toLowerCase();
  if (mime) {
    if (!ALLOWED_AVATAR_MIME_TYPES.has(mime)) {
      return labels.avatarUnsupportedTypeError;
    }
    return null;
  }
  const ext = extractFileExtension(file.name);
  if (!ALLOWED_AVATAR_EXTENSIONS.has(ext)) {
    return labels.avatarUnsupportedTypeError;
  }
  return null;
}

function isPermissionDeniedErrorText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed === "166") return true;
  return /(?:mã|code|status|error[_\s]?code)[\s:=#(]*166\b/i.test(trimmed);
}

function formatErrorMessage(
  err: unknown,
  labels: GroupAdminLabels,
  fallback: string,
): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err != null
          ? String(err)
          : "";
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (isPermissionDeniedErrorText(trimmed)) {
    return labels.noPermissionError;
  }
  return trimmed;
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

function getNoticeStyle(tone: NoticeTone): CSSProperties {
  if (tone === "error") {
    return {
      background: "var(--danger-bg)",
      color: "var(--danger-text)",
    };
  }
  if (tone === "warn") {
    return {
      background: "var(--bg-sidebar)",
      color: "var(--status-warn-text)",
      border: "1px solid var(--border-subtle)",
    };
  }
  return {
    background: "var(--accent-soft)",
    color: "var(--accent)",
  };
}

export function GroupAdminPanel({
  groupId,
  groupTitle,
  isLocked = false,
  canEditInfo,
  isLeaderOrDeputy,
  settings,
  onRenameGroup,
  onChangeAvatar,
  onUpdateSettings,
  onLoadPendingMembers,
  onReviewPendingMembers,
  onGetLinkDetail,
  onEnableLink,
  onDisableLink,
  onCopyLink,
  labels,
  miniAppOverview = null,
  miniAppsLoading = false,
  onRefreshMiniApps,
  onOpenGroupMiniApp,
  onPreviewGroupMiniApp,
  onSetMiniAppDriver,
  onPickSharedFolder,
  onSubmitGroupMiniAppLocal,
  onInstallBuiltinOvertime,
  onInstallBuiltinBulletin,
  onReviewGroupMiniApp,
  onRemoveGroupMiniApp,
  onQuickBuildMiniAppWithAi,
  onForkGroupMiniAppWithAi,
  onQuickBuildMiniAppFromTemplate,
  onPostHubChallengeToGroup,
  isCreator = false,
  currentUserId = "",
  members = [],
  onTransferOwner,
  onDisperseGroup,
  onLoadBlockedMembers,
  onUnblockGroupMember,
}: GroupAdminPanelProps) {
  const { lang, t } = useI18n();
  const p2 = PHASE2_ADMIN_COPY[lang] ?? PHASE2_ADMIN_COPY.vi;
  const l = useMemo<GroupAdminLabels>(
    () => ({
      ...DEFAULT_GROUP_ADMIN_LABELS,
      ...(labels ?? {}),
    }),
    [labels],
  );

  // Lifecycle & concurrency refs
  const mountedRef = useRef(true);
  const activeGroupIdRef = useRef(groupId);
  const requestSeqRef = useRef(0);
  const renameSeqRef = useRef(0);
  const avatarSeqRef = useRef(0);
  const settingsSeqRef = useRef(0);
  const pendingLoadSeqRef = useRef(0);
  const pendingReviewSeqRef = useRef(0);
  const linkSeqRef = useRef(0);
  const blockedSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  activeGroupIdRef.current = groupId;

  // Section 1: Quick group info state
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState(groupTitle);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [infoNotice, setInfoNotice] = useState<NoticeState | null>(null);

  // Section 2: Group settings state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [localSettings, setLocalSettings] = useState<GroupAdminSettings>(() =>
    normalizeGroupSettings(settings),
  );
  const localSettingsRef = useRef<GroupAdminSettings>(localSettings);
  localSettingsRef.current = localSettings;
  const [savingSettingKey, setSavingSettingKey] = useState<ToggleableSettingKey | null>(null);
  const savingSettingKeyRef = useRef<ToggleableSettingKey | null>(null);
  savingSettingKeyRef.current = savingSettingKey;
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Section 3: Pending members state
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingUsers, setPendingUsers] = useState<GroupAdminPendingUser[]>([]);
  const [reviewingAction, setReviewingAction] = useState<{
    target: "bulk" | string;
    approve: boolean;
  } | null>(null);
  const [pendingNotice, setPendingNotice] = useState<NoticeState | null>(null);

  // Section 4: Invite link state
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkLoaded, setLinkLoaded] = useState(false);
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkDetail, setLinkDetail] = useState<GroupAdminLinkDetail | null>(null);
  const [linkAction, setLinkAction] = useState<"enable" | "renew" | "disable" | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [linkNotice, setLinkNotice] = useState<NoticeState | null>(null);
  const [downloadingQr, setDownloadingQr] = useState(false);

  // Section 4b: Blocked members state
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [blockedLoaded, setBlockedLoaded] = useState(false);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [blockedLoadingMore, setBlockedLoadingMore] = useState(false);
  const [blockedMembers, setBlockedMembers] = useState<GroupBlockedMemberDto[]>([]);
  const [blockedPage, setBlockedPage] = useState(1);
  const [blockedHasMore, setBlockedHasMore] = useState(false);
  const [unblockingUid, setUnblockingUid] = useState<string | null>(null);
  const [blockedNotice, setBlockedNotice] = useState<NoticeState | null>(null);

  // Section 4c: Creator-only Transfer Owner & Disperse Group state
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferQuery, setTransferQuery] = useState("");
  const [transferTarget, setTransferTarget] = useState<ThreadMemberDto | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [transferNotice, setTransferNotice] = useState<NoticeState | null>(null);

  const [disperseConfirmOpen, setDisperseConfirmOpen] = useState(false);
  const [disperseAckChecked, setDisperseAckChecked] = useState(false);
  const [dispersing, setDispersing] = useState(false);
  const [disperseError, setDisperseError] = useState<string | null>(null);

  // Section 5: Group Mini Apps tab state
  const hasMiniAppSupport = Boolean(
    miniAppOverview ||
      onRefreshMiniApps ||
      onSubmitGroupMiniAppLocal ||
      onInstallBuiltinOvertime ||
      onInstallBuiltinBulletin ||
      onSetMiniAppDriver,
  );
  const hasAdminControls = canEditInfo || isLeaderOrDeputy;
  const [activeTab, setActiveTab] = useState<"admin" | "miniapps">(() =>
    hasAdminControls ? "admin" : "miniapps",
  );
  const [driverKind, setDriverKind] = useState<MiniAppGroupDriverKind>(
    miniAppOverview?.driver.driver_kind ?? "zalo_native",
  );
  const [sharedFolderPath, setSharedFolderPath] = useState(
    miniAppOverview?.driver.shared_folder_path ?? "",
  );
  const [hubUrl, setHubUrl] = useState(miniAppOverview?.driver.hub_url ?? "");
  const [savingDriver, setSavingDriver] = useState(false);
  const [miniAppBusyKey, setMiniAppBusyKey] = useState<string | null>(null);
  const [rejectingKey, setRejectingKey] = useState<string | null>(null);
  const [rejectReasonDraft, setRejectReasonDraft] = useState("");
  const [miniAppNotice, setMiniAppNotice] = useState<NoticeState | null>(null);

  // Phase 4: Teza Hub setup & Challenge-Response state
  const [hubTokenDraft, setHubTokenDraft] = useState("");
  const [savingHubToken, setSavingHubToken] = useState(false);
  const [hubHasToken, setHubHasToken] = useState<boolean | null>(null);
  const [hubStatus, setHubStatus] = useState<MiniAppHubStatusDto | null>(null);
  const [checkingHubStatus, setCheckingHubStatus] = useState(false);
  const [hubChallenge, setHubChallenge] = useState<MiniAppHubChallengeDto | null>(null);
  const [startingChallenge, setStartingChallenge] = useState(false);
  const [postingChallenge, setPostingChallenge] = useState(false);
  const [verifyingChallenge, setVerifyingChallenge] = useState(false);
  const [hubVerifyResult, setHubVerifyResult] = useState<MiniAppHubVerifyResultDto | null>(null);
  const [challengeCopied, setChallengeCopied] = useState(false);
  const [hubNotice, setHubNotice] = useState<NoticeState | null>(null);

  useEffect(() => {
    if (!hasAdminControls && hasMiniAppSupport) {
      setActiveTab("miniapps");
    }
  }, [hasAdminControls, hasMiniAppSupport]);

  useEffect(() => {
    const rawKind = miniAppOverview?.driver.driver_kind ?? "zalo_native";
    setDriverKind(rawKind === "teza_hub" ? "hub" : rawKind);
    setSharedFolderPath(miniAppOverview?.driver.shared_folder_path ?? "");
    setHubUrl(miniAppOverview?.driver.hub_url ?? "");
  }, [
    groupId,
    miniAppOverview?.driver.driver_kind,
    miniAppOverview?.driver.shared_folder_path,
    miniAppOverview?.driver.hub_url,
  ]);

  const settingsSignature = getSettingsSignature(settings);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const isStaleRequest = useCallback(
    (
      targetGroupId: string,
      sessionSeq: number,
      channelRef: MutableRefObject<number>,
      channelSeq: number,
    ): boolean => {
      return (
        !mountedRef.current ||
        activeGroupIdRef.current !== targetGroupId ||
        requestSeqRef.current !== sessionSeq ||
        channelRef.current !== channelSeq
      );
    },
    [],
  );

  // Mount/unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCopyTimer();
    };
  }, [clearCopyTimer]);

  // Reset all state cleanly whenever groupId changes
  useEffect(() => {
    requestSeqRef.current += 1;
    renameSeqRef.current += 1;
    avatarSeqRef.current += 1;
    settingsSeqRef.current += 1;
    pendingLoadSeqRef.current += 1;
    pendingReviewSeqRef.current += 1;
    linkSeqRef.current += 1;
    blockedSeqRef.current += 1;
    clearCopyTimer();

    setRenameOpen(false);
    setRenameDraft(groupTitle);
    setRenaming(false);
    setRenameError(null);
    setUploadingAvatar(false);
    setInfoNotice(null);

    const nextSettings = normalizeGroupSettings(settings);
    localSettingsRef.current = nextSettings;
    savingSettingKeyRef.current = null;
    setSettingsOpen(false);
    setLocalSettings(nextSettings);
    setSavingSettingKey(null);
    setSettingsError(null);

    setPendingOpen(false);
    setPendingLoaded(false);
    setPendingLoading(false);
    setPendingUsers([]);
    setReviewingAction(null);
    setPendingNotice(null);

    setLinkOpen(false);
    setLinkLoaded(false);
    setLinkLoading(false);
    setLinkDetail(null);
    setLinkAction(null);
    setLinkCopied(false);
    setLinkNotice(null);
    setDownloadingQr(false);
    setBlockedOpen(false);
    setBlockedLoaded(false);
    setBlockedLoading(false);
    setBlockedLoadingMore(false);
    setBlockedMembers([]);
    setBlockedPage(1);
    setBlockedHasMore(false);
    setUnblockingUid(null);
    setBlockedNotice(null);
    setTransferOpen(false);
    setTransferQuery("");
    setTransferTarget(null);
    setTransferring(false);
    setTransferNotice(null);
    setDisperseConfirmOpen(false);
    setDisperseAckChecked(false);
    setDispersing(false);
    setDisperseError(null);
    setRejectingKey(null);
    setRejectReasonDraft("");
    setMiniAppNotice(null);
    setHubTokenDraft("");
    setSavingHubToken(false);
    setHubHasToken(null);
    setHubStatus(null);
    setCheckingHubStatus(false);
    setHubChallenge(null);
    setStartingChallenge(false);
    setPostingChallenge(false);
    setVerifyingChallenge(false);
    setHubVerifyResult(null);
    setChallengeCopied(false);
    setHubNotice(null);
    // Intentionally reset on groupId switch; latest groupTitle/settings are captured at switch time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, clearCopyTimer]);

  // Sync incoming settings prop changes when not actively saving a switch
  useEffect(() => {
    if (savingSettingKeyRef.current !== null) return;
    const next = normalizeGroupSettings(settings);
    localSettingsRef.current = next;
    setLocalSettings(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, settingsSignature]);

  // Close rename editor if permission is revoked
  useEffect(() => {
    if (!canEditInfo) {
      setRenameOpen(false);
      setRenameError(null);
    }
  }, [canEditInfo]);

  // Auto-focus rename input when opened
  useEffect(() => {
    if (!renameOpen) return;
    const el = renameInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [renameOpen]);

  // Section 1: Rename handlers
  const openRenameEditor = () => {
    if (isLocked || renaming) return;
    if (renameOpen) {
      setRenameOpen(false);
      setRenameError(null);
      return;
    }
    setRenameDraft(groupTitle);
    setRenameError(null);
    setInfoNotice(null);
    setRenameOpen(true);
  };

  const cancelRename = () => {
    if (renaming) return;
    setRenameOpen(false);
    setRenameError(null);
    setRenameDraft(groupTitle);
  };

  const handleSubmitRename = async (e?: FormEvent) => {
    e?.preventDefault();
    if (isLocked || renaming) return;

    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameError(l.renameEmptyError);
      return;
    }
    if (trimmed.length > MAX_GROUP_NAME_LEN) {
      setRenameError(l.renameTooLongError);
      return;
    }
    if (groupTitle.length > 0 && trimmed === groupTitle) {
      setRenameOpen(false);
      setRenameError(null);
      return;
    }

    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++renameSeqRef.current;

    setRenaming(true);
    setRenameError(null);
    setInfoNotice(null);

    try {
      await onRenameGroup(targetGroupId, trimmed);
      if (isStaleRequest(targetGroupId, sessionSeq, renameSeqRef, seq)) return;
      setRenameOpen(false);
      setRenameError(null);
      setInfoNotice({ tone: "success", text: l.renameSuccess });
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, renameSeqRef, seq)) return;
      setRenameError(formatErrorMessage(err, l, l.settingsSaveError));
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, renameSeqRef, seq)) {
        setRenaming(false);
      }
    }
  };

  const handleRenameKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (isImeComposingEvent(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!renaming) {
        cancelRename();
      }
      return;
    }
    if (e.key === "Enter" && e.target === renameInputRef.current) {
      e.preventDefault();
      e.stopPropagation();
      void handleSubmitRename();
    }
  };

  // Section 1: Avatar handlers
  const handleAvatarFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    let startedUpload = false;
    let targetGroupId = groupId;
    let sessionSeq = requestSeqRef.current;
    let seq = avatarSeqRef.current;

    try {
      const file = inputEl.files?.[0];
      if (!file || isLocked || uploadingAvatar) {
        return;
      }

      const validationError = validateAvatarFile(file, l);
      if (validationError) {
        setInfoNotice({ tone: "error", text: validationError });
        return;
      }

      targetGroupId = groupId;
      sessionSeq = requestSeqRef.current;
      seq = ++avatarSeqRef.current;
      startedUpload = true;

      setUploadingAvatar(true);
      setInfoNotice(null);

      await onChangeAvatar(targetGroupId, file);
      if (isStaleRequest(targetGroupId, sessionSeq, avatarSeqRef, seq)) return;
      setInfoNotice({ tone: "success", text: l.avatarSuccess });
    } catch (err) {
      if (startedUpload && !isStaleRequest(targetGroupId, sessionSeq, avatarSeqRef, seq)) {
        setInfoNotice({
          tone: "error",
          text: formatErrorMessage(err, l, l.settingsSaveError),
        });
      }
    } finally {
      inputEl.value = "";
      if (avatarInputRef.current && avatarInputRef.current !== inputEl) {
        avatarInputRef.current.value = "";
      }
      if (startedUpload && !isStaleRequest(targetGroupId, sessionSeq, avatarSeqRef, seq)) {
        setUploadingAvatar(false);
      }
    }
  };

  // Section 2: Settings toggle handler
  const handleToggleSetting = async (key: ToggleableSettingKey) => {
    if (isLocked || savingSettingKeyRef.current !== null) return;

    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++settingsSeqRef.current;

    const previous = localSettingsRef.current;
    const next: GroupAdminSettings = {
      ...previous,
      [key]: !previous[key],
    };

    localSettingsRef.current = next;
    savingSettingKeyRef.current = key;
    setLocalSettings(next);
    setSavingSettingKey(key);
    setSettingsError(null);

    try {
      await onUpdateSettings(targetGroupId, next);
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, settingsSeqRef, seq)) return;
      localSettingsRef.current = previous;
      setLocalSettings(previous);
      setSettingsError(formatErrorMessage(err, l, l.settingsSaveError));
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, settingsSeqRef, seq)) {
        savingSettingKeyRef.current = null;
        setSavingSettingKey(null);
      }
    }
  };

  // Section 3: Pending members handlers
  const loadPendingMembers = useCallback(async () => {
    if (isLocked) return;
    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++pendingLoadSeqRef.current;

    setPendingLoading(true);
    setPendingNotice(null);

    try {
      const res = await onLoadPendingMembers(targetGroupId);
      if (isStaleRequest(targetGroupId, sessionSeq, pendingLoadSeqRef, seq)) return;
      setPendingUsers(Array.isArray(res?.users) ? res.users : []);
      setPendingLoaded(true);
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, pendingLoadSeqRef, seq)) return;
      setPendingNotice({
        tone: "error",
        text: formatErrorMessage(err, l, l.pendingLoadError),
      });
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, pendingLoadSeqRef, seq)) {
        setPendingLoading(false);
      }
    }
  }, [groupId, isLocked, isStaleRequest, l, onLoadPendingMembers]);

  const handleTogglePendingSection = () => {
    if (isLocked) return;
    const nextOpen = !pendingOpen;
    setPendingOpen(nextOpen);
    if (nextOpen && !pendingLoaded && !pendingLoading) {
      void loadPendingMembers();
    }
  };

  const handleRefreshPending = () => {
    if (isLocked || pendingLoading || reviewingAction !== null) return;
    if (!pendingOpen) {
      setPendingOpen(true);
    }
    void loadPendingMembers();
  };

  const handleReviewPending = async (
    memberIds: string[],
    approve: boolean,
    target: "bulk" | string,
  ) => {
    if (isLocked || pendingLoading || reviewingAction !== null || memberIds.length === 0) {
      return;
    }

    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++pendingReviewSeqRef.current;

    setReviewingAction({ target, approve });
    setPendingNotice(null);

    try {
      const res = await onReviewPendingMembers(targetGroupId, memberIds, approve);
      if (isStaleRequest(targetGroupId, sessionSeq, pendingReviewSeqRef, seq)) return;

      const items = Array.isArray(res?.items) ? res.items : [];
      const removableUids = new Set<string>();
      let succeededCount = 0;
      let staleCount = 0;
      let noPermCount = 0;
      const otherFailed: GroupAdminReviewItem[] = [];

      for (const item of items) {
        const isSuccess = Boolean(item.ok) || item.status === 0;
        if (isSuccess) {
          succeededCount += 1;
          removableUids.add(item.uid);
        } else if (item.status === 170 || item.status === 178) {
          staleCount += 1;
          removableUids.add(item.uid);
        } else if (item.status === 166) {
          noPermCount += 1;
        } else {
          otherFailed.push(item);
        }
      }

      if (removableUids.size > 0) {
        setPendingUsers((prev) => prev.filter((u) => !removableUids.has(u.uid)));
      }

      const parts: string[] = [];
      if (succeededCount > 0) {
        parts.push(
          formatTemplate(
            approve ? l.pendingApprovedSummary : l.pendingRejectedSummary,
            { count: succeededCount },
          ),
        );
      }
      if (staleCount > 0) {
        if (items.length === 1 && items[0].message?.trim()) {
          parts.push(items[0].message.trim());
        } else {
          parts.push(formatTemplate(l.pendingAlreadyHandledSummary, { count: staleCount }));
        }
      }

      if (noPermCount > 0) {
        setPendingNotice({
          tone: "error",
          text: parts.length > 0 ? `${parts.join(" ")} ${l.noPermissionError}` : l.noPermissionError,
        });
      } else if (otherFailed.length > 0) {
        const failDetail =
          otherFailed.length === 1 && otherFailed[0].message?.trim()
            ? otherFailed[0].message.trim()
            : formatTemplate(l.pendingFailedSummary, { count: otherFailed.length });
        setPendingNotice({
          tone: succeededCount > 0 || staleCount > 0 ? "warn" : "error",
          text: parts.length > 0 ? `${parts.join(" ")} ${failDetail}` : failDetail,
        });
      } else if (parts.length > 0) {
        setPendingNotice({
          tone: succeededCount > 0 ? "success" : "warn",
          text: parts.join(" "),
        });
      } else if (res?.message?.trim()) {
        setPendingNotice({ tone: "success", text: res.message.trim() });
      }
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, pendingReviewSeqRef, seq)) return;
      setPendingNotice({
        tone: "error",
        text: formatErrorMessage(err, l, l.pendingLoadError),
      });
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, pendingReviewSeqRef, seq)) {
        setReviewingAction(null);
      }
    }
  };

  // Section 4: Invite link handlers
  const loadLinkDetail = useCallback(async () => {
    if (isLocked) return;
    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++linkSeqRef.current;

    setLinkLoading(true);
    setLinkNotice(null);

    try {
      const detail = await onGetLinkDetail(targetGroupId);
      if (isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) return;
      setLinkDetail(detail);
      setLinkLoaded(true);
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) return;
      setLinkNotice({
        tone: "error",
        text: formatErrorMessage(err, l, l.linkLoadError),
      });
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) {
        setLinkLoading(false);
      }
    }
  }, [groupId, isLocked, isStaleRequest, l, onGetLinkDetail]);

  const handleToggleLinkSection = () => {
    if (isLocked) return;
    const nextOpen = !linkOpen;
    setLinkOpen(nextOpen);
    if (nextOpen && !linkLoaded && !linkLoading) {
      void loadLinkDetail();
    }
  };

  const handleRefreshLink = () => {
    if (isLocked || linkLoading || linkAction !== null) return;
    if (!linkOpen) {
      setLinkOpen(true);
    }
    void loadLinkDetail();
  };

  const handleEnableOrRenewLink = async (mode: "enable" | "renew") => {
    if (isLocked || linkLoading || linkAction !== null) return;
    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++linkSeqRef.current;

    clearCopyTimer();
    setLinkCopied(false);
    setLinkAction(mode);
    setLinkNotice(null);

    try {
      const detail = await onEnableLink(targetGroupId);
      if (isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) return;
      setLinkDetail(detail);
      setLinkLoaded(true);
      setLinkNotice({
        tone: "success",
        text: mode === "renew" ? l.linkRenewedNotice : l.linkEnabledNotice,
      });
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) return;
      setLinkNotice({
        tone: "error",
        text: formatErrorMessage(err, l, l.linkLoadError),
      });
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) {
        setLinkAction(null);
      }
    }
  };

  const handleDisableLink = async () => {
    if (isLocked || linkLoading || linkAction !== null) return;
    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;
    const seq = ++linkSeqRef.current;

    clearCopyTimer();
    setLinkCopied(false);
    setLinkAction("disable");
    setLinkNotice(null);

    try {
      await onDisableLink(targetGroupId);
      if (isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) return;
      setLinkDetail({
        group_id: targetGroupId,
        enabled: false,
        link: "",
        expiration_date: 0,
      });
      setLinkLoaded(true);
      setLinkNotice({ tone: "warn", text: l.linkDisabledNotice });
    } catch (err) {
      if (isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) return;
      setLinkNotice({
        tone: "error",
        text: formatErrorMessage(err, l, l.linkLoadError),
      });
    } finally {
      if (!isStaleRequest(targetGroupId, sessionSeq, linkSeqRef, seq)) {
        setLinkAction(null);
      }
    }
  };

  const handleCopyInviteLink = async () => {
    const url = linkDetail?.link?.trim();
    if (isLocked || !url || linkLoading || linkAction !== null) return;

    const targetGroupId = groupId;
    const sessionSeq = requestSeqRef.current;

    setLinkNotice(null);
    try {
      if (onCopyLink) {
        await onCopyLink(url);
      } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else if (!fallbackCopyText(url)) {
        throw new Error(l.linkCopyError);
      }
      if (
        !mountedRef.current ||
        activeGroupIdRef.current !== targetGroupId ||
        requestSeqRef.current !== sessionSeq
      ) {
        return;
      }
      setLinkCopied(true);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (
          mountedRef.current &&
          activeGroupIdRef.current === targetGroupId &&
          requestSeqRef.current === sessionSeq
        ) {
          setLinkCopied(false);
        }
      }, COPIED_FEEDBACK_MS);
    } catch (err) {
      if (
        !mountedRef.current ||
        activeGroupIdRef.current !== targetGroupId ||
        requestSeqRef.current !== sessionSeq
      ) {
        return;
      }
      setLinkNotice({
        tone: "error",
        text: formatErrorMessage(err, l, l.linkCopyError),
      });
    }
  };

  // QR SVG data URL for active invite link
  const inviteQrDataUrl = useMemo(() => {
    const url = linkDetail?.enabled ? linkDetail.link?.trim() : "";
    if (!url) return null;
    try {
      const svg = generateQrSvg(url, 168);
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } catch {
      return null;
    }
  }, [linkDetail?.enabled, linkDetail?.link]);

  const handleDownloadQrPng = async () => {
    const url = linkDetail?.link?.trim();
    if (!url || isLocked || downloadingQr) return;
    setDownloadingQr(true);
    setLinkNotice(null);
    try {
      const pngDataUrl = renderQrPngDataUrl(url, 512);
      const slug =
        groupTitle
          .replace(/[Đđ]/g, (c) => (c === "Đ" ? "D" : "d"))
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^A-Za-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 32) || groupId;
      const saved = await bridge.saveRemoteFile(pngDataUrl, `QR_${slug}.png`);
      if (mountedRef.current && activeGroupIdRef.current === groupId && saved) {
        setLinkNotice({ tone: "success", text: p2.qrDownloadSuccess });
      }
    } catch (err) {
      if (mountedRef.current && activeGroupIdRef.current === groupId) {
        setLinkNotice({
          tone: "error",
          text: formatErrorMessage(err, l, p2.qrDownloadError),
        });
      }
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === groupId) {
        setDownloadingQr(false);
      }
    }
  };

  // Section 4b: Blocked members handlers
  const loadBlockedMembers = useCallback(
    async (page = 1, append = false) => {
      if (isLocked) return;
      const targetGroupId = groupId;
      const sessionSeq = requestSeqRef.current;
      const seq = ++blockedSeqRef.current;

      if (append) {
        setBlockedLoadingMore(true);
      } else {
        setBlockedLoading(true);
        setBlockedNotice(null);
      }

      try {
        const res = onLoadBlockedMembers
          ? await onLoadBlockedMembers(targetGroupId, page)
          : await bridge.groupBlockedMembersList(targetGroupId, page);
        if (isStaleRequest(targetGroupId, sessionSeq, blockedSeqRef, seq)) return;
        const incoming = Array.isArray(res?.members) ? res.members : [];
        if (append) {
          setBlockedMembers((prev) => {
            const seen = new Set(prev.map((m) => m.uid));
            const merged = [...prev];
            for (const m of incoming) {
              if (!seen.has(m.uid)) {
                seen.add(m.uid);
                merged.push(m);
              }
            }
            return merged;
          });
        } else {
          setBlockedMembers(incoming);
        }
        setBlockedHasMore(Boolean(res?.has_more));
        setBlockedPage(page);
        setBlockedLoaded(true);
      } catch (err) {
        if (isStaleRequest(targetGroupId, sessionSeq, blockedSeqRef, seq)) return;
        setBlockedNotice({
          tone: "error",
          text: formatErrorMessage(err, l, p2.blockedLoadError),
        });
      } finally {
        if (!isStaleRequest(targetGroupId, sessionSeq, blockedSeqRef, seq)) {
          setBlockedLoading(false);
          setBlockedLoadingMore(false);
        }
      }
    },
    [groupId, isLocked, isStaleRequest, l, onLoadBlockedMembers, p2.blockedLoadError],
  );

  const handleToggleBlockedSection = () => {
    if (isLocked) return;
    const nextOpen = !blockedOpen;
    setBlockedOpen(nextOpen);
    if (nextOpen && !blockedLoaded && !blockedLoading) {
      void loadBlockedMembers(1, false);
    }
  };

  const handleRefreshBlocked = () => {
    if (isLocked || blockedLoading || blockedLoadingMore || unblockingUid) return;
    if (!blockedOpen) setBlockedOpen(true);
    void loadBlockedMembers(1, false);
  };

  const handleUnblockMember = async (member: GroupBlockedMemberDto) => {
    if (isLocked || unblockingUid) return;
    const targetGroupId = groupId;
    setUnblockingUid(member.uid);
    setBlockedNotice(null);
    try {
      if (onUnblockGroupMember) {
        await onUnblockGroupMember(targetGroupId, [member.uid]);
      } else {
        const res = await bridge.groupBlockedMembersRemove(targetGroupId, [member.uid]);
        if (res && res.ok === false) {
          throw new Error(res.message?.trim() || p2.blockedLoadError);
        }
      }
      if (!mountedRef.current || activeGroupIdRef.current !== targetGroupId) return;
      setBlockedMembers((prev) => prev.filter((m) => m.uid !== member.uid));
      setBlockedNotice({
        tone: "success",
        text: p2.blockedUnblockSuccess(member.display_name?.trim() || member.uid),
      });
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGroupId) return;
      setBlockedNotice({
        tone: "error",
        text: formatErrorMessage(err, l, p2.blockedLoadError),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGroupId) {
        setUnblockingUid(null);
      }
    }
  };

  // Section 4c: Creator-only Transfer Owner & Disperse Group handlers
  const transferCandidates = useMemo(() => {
    const cleanSelf = currentUserId.trim().replace(/_\d+$/, "");
    const base = members.filter((m) => {
      const cleanId = m.id.trim().replace(/_\d+$/, "");
      return cleanId && cleanId !== cleanSelf;
    });
    const q = transferQuery.trim();
    if (!q) return base;
    return base.filter((m) => matchesSearchQuery(`${m.name}\n${m.id}`, q));
  }, [members, currentUserId, transferQuery]);

  const handleConfirmTransferOwner = async () => {
    if (!isCreator || !transferTarget || !onTransferOwner || isLocked || transferring) return;
    const targetGroupId = groupId;
    const targetMember = transferTarget;
    setTransferring(true);
    setTransferNotice(null);
    try {
      await onTransferOwner(targetGroupId, targetMember.id);
      if (!mountedRef.current || activeGroupIdRef.current !== targetGroupId) return;
      setTransferTarget(null);
      setTransferOpen(false);
      setTransferQuery("");
      setTransferNotice({
        tone: "success",
        text: p2.ownerTransferSuccess(targetMember.name || targetMember.id),
      });
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGroupId) return;
      setTransferNotice({
        tone: "error",
        text: formatErrorMessage(err, l, p2.ownerTransferError),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGroupId) {
        setTransferring(false);
      }
    }
  };

  const handleConfirmDisperseGroup = async () => {
    if (!isCreator || !onDisperseGroup || isLocked || dispersing || !disperseAckChecked) return;
    const targetGroupId = groupId;
    setDispersing(true);
    setDisperseError(null);
    try {
      await onDisperseGroup(targetGroupId);
      if (!mountedRef.current || activeGroupIdRef.current !== targetGroupId) return;
      setDisperseConfirmOpen(false);
      setDisperseAckChecked(false);
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGroupId) return;
      setDisperseError(formatErrorMessage(err, l, p2.disperseError));
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGroupId) {
        setDispersing(false);
      }
    }
  };

  const partitionedBindings = useMemo(
    () => partitionGroupBindings(miniAppOverview?.bindings),
    [miniAppOverview?.bindings],
  );

  const handleSaveDriver = async () => {
    if (!onSetMiniAppDriver || isLocked || savingDriver) return;
    setSavingDriver(true);
    setMiniAppNotice(null);
    try {
      await onSetMiniAppDriver(groupId, driverKind, sharedFolderPath.trim(), hubUrl.trim());
      setMiniAppNotice({ tone: "success", text: t("groupMiniAppDriverSaved") });
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setSavingDriver(false);
    }
  };

  const resolveValidHubUrl = (): string | null => {
    const clean = normalizeStoreSourceUrl(hubUrl);
    if (!clean) {
      setHubNotice({ tone: "error", text: t("groupMiniAppHubUrlInvalid") });
      return null;
    }
    return clean.replace(/\/+$/, "");
  };

  const handleSaveHubToken = async (tokenOverride?: string) => {
    if (isLocked || savingHubToken) return;
    const cleanUrl = resolveValidHubUrl();
    if (!cleanUrl) return;
    const rawToken = tokenOverride !== undefined ? tokenOverride : hubTokenDraft;
    const cleanToken = rawToken.trim();
    if (tokenOverride === undefined && !cleanToken) {
      setHubNotice({ tone: "error", text: t("groupMiniAppHubTokenEmptyErr") });
      return;
    }
    const targetGid = groupId;
    setSavingHubToken(true);
    setHubNotice(null);
    try {
      const res = await bridge.miniappHubSaveToken({ hubUrl: cleanUrl, token: cleanToken });
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubTokenDraft("");
      setHubHasToken(res.has_token);
      setHubStatus((prev) => (prev ? { ...prev, has_token: res.has_token } : prev));
      setHubNotice({
        tone: "success",
        text: res.has_token
          ? t("groupMiniAppHubTokenSavedNotice")
          : t("groupMiniAppHubTokenClearedNotice"),
      });
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGid) {
        setSavingHubToken(false);
      }
    }
  };

  const handleCheckHubStatus = async () => {
    if (isLocked || checkingHubStatus) return;
    const cleanUrl = resolveValidHubUrl();
    if (!cleanUrl) return;
    const targetGid = groupId;
    setCheckingHubStatus(true);
    setHubNotice(null);
    try {
      const status = await bridge.miniappHubStatus({ hubUrl: cleanUrl });
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubStatus(status);
      setHubHasToken(status.has_token);
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubStatus({
        hub_url: cleanUrl,
        has_token: Boolean(hubHasToken),
        reachable: false,
        auth_mode: "unknown",
        e2ee_required: false,
        error: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGid) {
        setCheckingHubStatus(false);
      }
    }
  };

  const handleStartHubChallenge = async () => {
    if (isLocked || startingChallenge) return;
    const cleanUrl = resolveValidHubUrl();
    if (!cleanUrl) return;
    const targetGid = groupId;
    setStartingChallenge(true);
    setHubNotice(null);
    setHubVerifyResult(null);
    setChallengeCopied(false);
    try {
      const challenge = await bridge.miniappHubStartChallenge({
        hubUrl: cleanUrl,
        groupId: targetGid,
      });
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubChallenge(challenge);
      setHubNotice({ tone: "warn", text: t("groupMiniAppHubChallengeStartedNotice") });
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGid) {
        setStartingChallenge(false);
      }
    }
  };

  const handleCopyChallengeCode = async () => {
    if (!hubChallenge) return;
    const text = formatHubChallengeMessage(hubChallenge.challenge_code);
    if (!text) return;
    try {
      if (onCopyLink) {
        await onCopyLink(text);
      } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (!fallbackCopyText(text)) {
        throw new Error("copy_failed");
      }
      setChallengeCopied(true);
      window.setTimeout(() => {
        if (mountedRef.current) setChallengeCopied(false);
      }, COPIED_FEEDBACK_MS);
    } catch {
      setHubNotice({ tone: "error", text: l.linkCopyError });
    }
  };

  const handlePostChallengeCode = async () => {
    if (!hubChallenge || !onPostHubChallengeToGroup || isLocked || postingChallenge) return;
    const text = formatHubChallengeMessage(hubChallenge.challenge_code);
    if (!text) return;
    const targetGid = groupId;
    setPostingChallenge(true);
    setHubNotice(null);
    try {
      await onPostHubChallengeToGroup(targetGid, text);
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubNotice({ tone: "success", text: t("groupMiniAppHubChallengePostedNotice") });
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGid) {
        setPostingChallenge(false);
      }
    }
  };

  const handleVerifyHubChallenge = async () => {
    if (!hubChallenge || isLocked || verifyingChallenge) return;
    const cleanUrl = resolveValidHubUrl();
    if (!cleanUrl) return;
    const targetGid = groupId;
    setVerifyingChallenge(true);
    setHubNotice(null);
    try {
      const result = await bridge.miniappHubVerifyChallenge({
        hubUrl: cleanUrl,
        groupId: targetGid,
        challengeCode: hubChallenge.challenge_code,
      });
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubVerifyResult(result);
      if (result.verified) {
        setHubNotice({
          tone: "success",
          text: t("groupMiniAppHubChallengeVerifiedNotice", {
            uid: result.verified_owner_uid || "owner",
          }),
        });
      } else {
        setHubNotice({
          tone: "error",
          text: t("groupMiniAppHubChallengeVerifyFailed"),
        });
      }
    } catch (err) {
      if (!mountedRef.current || activeGroupIdRef.current !== targetGid) return;
      setHubNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppHubChallengeVerifyFailed")),
      });
    } finally {
      if (mountedRef.current && activeGroupIdRef.current === targetGid) {
        setVerifyingChallenge(false);
      }
    }
  };

  const handlePickDriverFolder = async () => {
    if (!onPickSharedFolder || isLocked) return;
    try {
      const picked = await onPickSharedFolder();
      if (picked && picked.trim()) {
        setSharedFolderPath(picked.trim());
      }
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    }
  };

  const handleSubmitLocalApp = async () => {
    if (!onSubmitGroupMiniAppLocal || isLocked || miniAppBusyKey) return;
    setMiniAppBusyKey("submit-local");
    setMiniAppNotice(null);
    try {
      await onSubmitGroupMiniAppLocal(groupId);
      setMiniAppNotice({
        tone: "success",
        text: isLeaderOrDeputy
          ? t("groupMiniAppActivatedNotice")
          : t("groupMiniAppSubmittedPendingNotice"),
      });
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setMiniAppBusyKey(null);
    }
  };

  const handleInstallOvertime = async () => {
    if (!onInstallBuiltinOvertime || isLocked || miniAppBusyKey) return;
    setMiniAppBusyKey("install-overtime");
    setMiniAppNotice(null);
    try {
      const binding = await onInstallBuiltinOvertime(groupId);
      if (binding && binding.status === "pending") {
        setMiniAppNotice({
          tone: "success",
          text: t("miniAppGroupPendingSubmittedNotice", {
            name: binding.manifest?.name || "Đăng ký tăng ca",
          }),
        });
      } else {
        setMiniAppNotice({ tone: "success", text: t("groupMiniAppOvertimeInstalledNotice") });
      }
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setMiniAppBusyKey(null);
    }
  };

  const handleInstallBulletin = async () => {
    if (!onInstallBuiltinBulletin || isLocked || miniAppBusyKey) return;
    setMiniAppBusyKey("install-bulletin");
    setMiniAppNotice(null);
    try {
      const binding = await onInstallBuiltinBulletin(groupId);
      if (binding && binding.status === "pending") {
        setMiniAppNotice({
          tone: "success",
          text: t("miniAppGroupPendingSubmittedNotice", {
            name: binding.manifest?.name || "Bảng tin Ghim",
          }),
        });
      } else {
        setMiniAppNotice({ tone: "success", text: t("groupMiniAppBulletinInstalledNotice") });
      }
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setMiniAppBusyKey(null);
    }
  };

  const handleReviewBinding = async (
    binding: MiniAppGroupBindingDto,
    approve: boolean,
    reason?: string,
  ) => {
    if (!onReviewGroupMiniApp || isLocked || miniAppBusyKey) return;
    const key = `${binding.app_id}@${binding.version}`;
    setMiniAppBusyKey(key);
    setMiniAppNotice(null);
    try {
      await onReviewGroupMiniApp(
        groupId,
        binding.app_id,
        binding.version,
        binding.sha256,
        approve,
        reason,
      );
      setRejectingKey(null);
      setRejectReasonDraft("");
      setMiniAppNotice({
        tone: approve ? "success" : "warn",
        text: approve
          ? t("groupMiniAppApprovedNotice", { name: binding.manifest.name })
          : t("groupMiniAppRejectedNotice", { name: binding.manifest.name }),
      });
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setMiniAppBusyKey(null);
    }
  };

  const handleRemoveBinding = async (binding: MiniAppGroupBindingDto) => {
    if (!onRemoveGroupMiniApp || isLocked || miniAppBusyKey) return;
    const key = `remove:${binding.app_id}@${binding.version}`;
    setMiniAppBusyKey(key);
    setMiniAppNotice(null);
    try {
      await onRemoveGroupMiniApp(groupId, binding.app_id, binding.version);
      setMiniAppNotice({
        tone: "warn",
        text: t("groupMiniAppRemovedNotice", { name: binding.manifest.name }),
      });
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setMiniAppBusyKey(null);
    }
  };

  const handleForkBindingWithAi = async (binding: MiniAppGroupBindingDto) => {
    if (!onForkGroupMiniAppWithAi || isLocked || miniAppBusyKey) return;
    const key = `fork:${binding.app_id}@${binding.version}`;
    setMiniAppBusyKey(key);
    setMiniAppNotice(null);
    try {
      await onForkGroupMiniAppWithAi(groupId, groupTitle, binding);
    } catch (err) {
      setMiniAppNotice({
        tone: "error",
        text: formatErrorMessage(err, l, t("groupMiniAppActionError")),
      });
    } finally {
      setMiniAppBusyKey(null);
    }
  };

  if (!hasAdminControls && !hasMiniAppSupport) {
    return null;
  }

  const hasActiveLink = Boolean(linkDetail?.enabled && linkDetail.link?.trim());
  const isReviewing = reviewingAction !== null;
  const isLinkBusy = linkLoading || linkAction !== null;
  const showingMiniAppsTab = hasMiniAppSupport && (!hasAdminControls || activeTab === "miniapps");

  return (
    <section
      data-testid="group-admin-panel"
      aria-label={l.panelAriaLabel}
      className="mb-4 space-y-2"
    >
      {hasMiniAppSupport && hasAdminControls && (
        <div
          role="tablist"
          className="grid grid-cols-2 gap-1 rounded-xl p-1"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={!showingMiniAppsTab}
            data-testid="group-admin-tab-admin"
            onClick={() => setActiveTab("admin")}
            className="flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition"
            style={{
              background: !showingMiniAppsTab ? "var(--accent)" : "transparent",
              color: !showingMiniAppsTab ? "var(--text-on-accent)" : "var(--text-secondary)",
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{l.panelAriaLabel}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={showingMiniAppsTab}
            data-testid="group-admin-tab-miniapps"
            onClick={() => {
              setActiveTab("miniapps");
              if (onRefreshMiniApps && !miniAppsLoading) {
                void onRefreshMiniApps(groupId);
              }
            }}
            className="flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition"
            style={{
              background: showingMiniAppsTab ? "var(--accent)" : "transparent",
              color: showingMiniAppsTab ? "var(--text-on-accent)" : "var(--text-secondary)",
            }}
          >
            <Blocks className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t("groupMiniAppsTabTitle")}</span>
            {partitionedBindings.pending.length > 0 && (
              <span
                className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold leading-none"
                style={{
                  background: showingMiniAppsTab
                    ? "rgba(0,0,0,0.22)"
                    : "rgba(245, 158, 11, 0.22)",
                  color: showingMiniAppsTab ? "var(--text-on-accent)" : "var(--status-warn-text)",
                }}
              >
                {partitionedBindings.pending.length}
              </span>
            )}
          </button>
        </div>
      )}

      {showingMiniAppsTab ? (
        <div data-testid="group-miniapps-panel" className="space-y-2.5">
          {/* Header row when Member only (no tab bar above) */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <Blocks className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
              <span>{t("groupMiniAppsTabTitle")}</span>
            </div>
            {onRefreshMiniApps && (
              <button
                type="button"
                disabled={isLocked || miniAppsLoading}
                onClick={() => void onRefreshMiniApps(groupId)}
                title={t("miniAppReloadTitle")}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${miniAppsLoading ? "animate-spin" : ""}`} />
              </button>
            )}
          </div>

          {miniAppNotice && (
            <div
              role={miniAppNotice.tone === "error" ? "alert" : "status"}
              className="flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-snug"
              style={getNoticeStyle(miniAppNotice.tone)}
            >
              {miniAppNotice.tone === "error" ? (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 break-words">{miniAppNotice.text}</span>
            </div>
          )}

          {/* Action Buttons (Admin vs Member) */}
          {isLeaderOrDeputy ? (
            <div className="space-y-1.5">
              <div className="grid grid-cols-1 gap-1.5">
                {onSubmitGroupMiniAppLocal && (
                  <button
                    type="button"
                    data-testid="group-miniapps-admin-upload-btn"
                    disabled={isLocked || Boolean(miniAppBusyKey)}
                    onClick={() => void handleSubmitLocalApp()}
                    className="tf-btn flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11.5px] font-semibold disabled:opacity-50"
                  >
                    {miniAppBusyKey === "submit-local" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FolderUp className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">{t("groupMiniAppUploadActivateBtn")}</span>
                  </button>
                )}
                {onInstallBuiltinOvertime && (
                  <button
                    type="button"
                    data-testid="group-miniapps-install-overtime-btn"
                    disabled={isLocked || Boolean(miniAppBusyKey)}
                    onClick={() => void handleInstallOvertime()}
                    className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {miniAppBusyKey === "install-overtime" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Blocks className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    )}
                    <span className="truncate">{t("groupMiniAppInstallOvertimeBtn")}</span>
                  </button>
                )}
                {onInstallBuiltinBulletin && (
                  <button
                    type="button"
                    data-testid="group-miniapps-install-bulletin-btn"
                    disabled={isLocked || Boolean(miniAppBusyKey)}
                    onClick={() => void handleInstallBulletin()}
                    className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {miniAppBusyKey === "install-bulletin" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Blocks className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    )}
                    <span className="truncate">{t("groupMiniAppInstallBulletinBtn")}</span>
                  </button>
                )}
                {onQuickBuildMiniAppFromTemplate && (
                  <button
                    type="button"
                    data-testid="group-miniapps-quick-template-btn"
                    disabled={isLocked}
                    onClick={() => onQuickBuildMiniAppFromTemplate(groupId, groupTitle)}
                    className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--accent)",
                      color: "var(--accent)",
                    }}
                  >
                    <Wand2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{t("miniAppQuickBuilderBtn")}</span>
                  </button>
                )}
                {onQuickBuildMiniAppWithAi && (
                  <button
                    type="button"
                    data-testid="group-miniapps-quick-ai-btn"
                    disabled={isLocked}
                    onClick={() => onQuickBuildMiniAppWithAi(groupId, groupTitle)}
                    className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{t("groupMiniAppQuickAiBtn")}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            onSubmitGroupMiniAppLocal && (
              <button
                type="button"
                data-testid="group-miniapps-member-submit-btn"
                disabled={isLocked || Boolean(miniAppBusyKey)}
                onClick={() => void handleSubmitLocalApp()}
                className="tf-btn flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11.5px] font-semibold disabled:opacity-50"
              >
                {miniAppBusyKey === "submit-local" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderUp className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="truncate">{t("groupMiniAppMemberSubmitBtn")}</span>
              </button>
            )
          )}

          {/* Active Group Mini Apps */}
          <div
            className="space-y-1.5 rounded-xl p-2.5"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("groupMiniAppActiveHeading", { count: partitionedBindings.active.length })}
            </div>
            {partitionedBindings.active.length === 0 ? (
              <div className="py-1.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("groupMiniAppActiveEmpty")}
              </div>
            ) : (
              <div className="space-y-1.5">
                {partitionedBindings.active.map((binding) => {
                  const key = `${binding.app_id}@${binding.version}`;
                  const netFlag = hasNetworkAccess(binding.manifest);
                  return (
                    <div
                      key={key}
                      className="space-y-1.5 rounded-lg p-2"
                      style={{ background: "var(--bg-sidebar)" }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-semibold">
                            {binding.manifest.name}
                          </div>
                          <div
                            className="truncate font-mono text-[10px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            v{binding.version} · {shortSha256(binding.sha256, 10)}
                          </div>
                        </div>
                        {netFlag && (
                          <span
                            className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold"
                            style={{
                              background: "var(--danger-bg)",
                              color: "var(--danger-text)",
                            }}
                          >
                            <Globe className="h-2.5 w-2.5" />
                            Net
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        {onOpenGroupMiniApp && (
                          <button
                            type="button"
                            onClick={() => onOpenGroupMiniApp(groupId, binding)}
                            className="hover-menu inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold"
                            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                          >
                            <PanelRightOpen className="h-3 w-3" />
                            <span>{t("miniAppLaunchSidePanelBtn")}</span>
                          </button>
                        )}
                        {onForkGroupMiniAppWithAi && (
                          <button
                            type="button"
                            data-testid={`group-miniapp-fork-ai-btn-${binding.app_id}`}
                            disabled={isLocked || Boolean(miniAppBusyKey)}
                            onClick={() => void handleForkBindingWithAi(binding)}
                            title={t("miniAppEditWithAiTitle")}
                            className="hover-menu inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold disabled:opacity-50"
                            style={{
                              background: "var(--bg-surface)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--accent)",
                            }}
                          >
                            {miniAppBusyKey === `fork:${key}` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            <span>{t("miniAppEditWithAiBtn")}</span>
                          </button>
                        )}
                        {isLeaderOrDeputy && onRemoveGroupMiniApp && (
                          <button
                            type="button"
                            disabled={isLocked || Boolean(miniAppBusyKey)}
                            onClick={() => void handleRemoveBinding(binding)}
                            title={t("groupMiniAppRemoveBtn")}
                            className="inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold disabled:opacity-50"
                            style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>{t("groupMiniAppRemoveBtn")}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Pending Member Submissions */}
          {partitionedBindings.pending.length > 0 && (
            <div
              data-testid="group-miniapps-pending-section"
              className="space-y-2 rounded-xl p-2.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid rgba(245, 158, 11, 0.45)",
              }}
            >
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--status-warn-text)" }}
              >
                {t("groupMiniAppPendingHeading", { count: partitionedBindings.pending.length })}
              </div>
              <div className="space-y-2">
                {partitionedBindings.pending.map((binding) => {
                  const key = `${binding.app_id}@${binding.version}`;
                  const isRejecting = rejectingKey === key;
                  const netFlag = hasNetworkAccess(binding.manifest);
                  return (
                    <div
                      key={key}
                      className="space-y-2 rounded-lg p-2"
                      style={{ background: "var(--bg-sidebar)" }}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-semibold">
                          {binding.manifest.name}
                        </div>
                        <div
                          className="truncate text-[10.5px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("groupMiniAppSubmittedBy", {
                            user: binding.submitted_by_name || binding.submitted_by || "—",
                          })}{" "}
                          · v{binding.version}
                        </div>
                        <div
                          className="truncate font-mono text-[10px]"
                          style={{ color: "var(--text-secondary)" }}
                          title={binding.sha256}
                        >
                          SHA-256: {shortSha256(binding.sha256, 12)}
                        </div>
                      </div>

                      {netFlag && (
                        <div
                          className="flex items-start gap-1.5 rounded-lg p-1.5 text-[10.5px]"
                          style={{
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }}
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span className="break-all">
                            {t("groupMiniAppNetworkDomainsWarn", {
                              domains: binding.manifest.networkAllowlist.join(", ") || "net:fetch",
                            })}
                          </span>
                        </div>
                      )}

                      {isLeaderOrDeputy ? (
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {onPreviewGroupMiniApp && (
                              <button
                                type="button"
                                disabled={isLocked}
                                onClick={() => onPreviewGroupMiniApp(groupId, binding)}
                                className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold"
                                style={{
                                  background: "var(--bg-surface)",
                                  border: "1px solid var(--border-subtle)",
                                }}
                              >
                                <FlaskConical className="h-3 w-3" style={{ color: "var(--accent)" }} />
                                <span>{t("groupMiniAppSandboxTestBtn")}</span>
                              </button>
                            )}
                            {onReviewGroupMiniApp && (
                              <>
                                <button
                                  type="button"
                                  disabled={isLocked || Boolean(miniAppBusyKey)}
                                  onClick={() => void handleReviewBinding(binding, true)}
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold disabled:opacity-50"
                                  style={{
                                    background: "rgba(34, 197, 94, 0.16)",
                                    color: "var(--status-success-text)",
                                  }}
                                >
                                  <Check className="h-3 w-3" />
                                  <span>{l.pendingApproveBtn}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isLocked || Boolean(miniAppBusyKey)}
                                  onClick={() => {
                                    setRejectingKey(isRejecting ? null : key);
                                    setRejectReasonDraft("");
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold disabled:opacity-50"
                                  style={{
                                    background: "var(--danger-bg)",
                                    color: "var(--danger-text)",
                                  }}
                                >
                                  <X className="h-3 w-3" />
                                  <span>{l.pendingRejectBtn}</span>
                                </button>
                              </>
                            )}
                          </div>

                          {isRejecting && (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={rejectReasonDraft}
                                onChange={(e) => setRejectReasonDraft(e.target.value)}
                                placeholder={t("groupMiniAppRejectReasonPlaceholder")}
                                className="min-w-0 flex-1 rounded-lg px-2 py-1 text-[11.5px] outline-none"
                                style={{
                                  background: "var(--bg-surface)",
                                  border: "1px solid var(--border-subtle)",
                                }}
                              />
                              <button
                                type="button"
                                disabled={Boolean(miniAppBusyKey)}
                                onClick={() =>
                                  void handleReviewBinding(binding, false, rejectReasonDraft)
                                }
                                className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-semibold"
                                style={{
                                  background: "var(--danger-bg)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                {t("groupMiniAppConfirmRejectBtn")}
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div
                          className="text-[11px] font-medium"
                          style={{ color: "var(--status-warn-text)" }}
                        >
                          {t("groupMiniAppAwaitingAdminLabel")}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Rejected Submissions */}
          {partitionedBindings.rejected.length > 0 && (
            <div
              className="space-y-1.5 rounded-xl p-2.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("groupMiniAppRejectedHeading", { count: partitionedBindings.rejected.length })}
              </div>
              {partitionedBindings.rejected.map((binding) => (
                <div
                  key={`${binding.app_id}@${binding.version}`}
                  className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px]"
                  style={{ background: "var(--bg-sidebar)" }}
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{binding.manifest.name}</div>
                    {binding.reject_reason && (
                      <div className="truncate" style={{ color: "var(--danger-text)" }}>
                        {binding.reject_reason}
                      </div>
                    )}
                  </div>
                  {isLeaderOrDeputy && onRemoveGroupMiniApp && (
                    <button
                      type="button"
                      disabled={isLocked || Boolean(miniAppBusyKey)}
                      onClick={() => void handleRemoveBinding(binding)}
                      className="shrink-0 rounded p-1"
                      style={{ color: "var(--danger-text)" }}
                      title={t("groupMiniAppRemoveBtn")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Group Storage Driver Selector */}
          <div
            data-testid="group-miniapps-driver-section"
            className="space-y-2 rounded-xl p-2.5"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
              <Database className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
              <span>{t("groupMiniAppDriverTitle")}</span>
            </div>

            {isLeaderOrDeputy && onSetMiniAppDriver ? (
              <div className="space-y-2">
                <div className="space-y-1">
                  {(
                    [
                      {
                        id: "zalo_native",
                        label: t("groupMiniAppDriverZaloNative"),
                        desc: t("groupMiniAppDriverZaloNativeDesc"),
                      },
                      {
                        id: "shared_folder",
                        label: t("groupMiniAppDriverSharedFolder"),
                        desc: t("groupMiniAppDriverSharedFolderDesc"),
                      },
                      {
                        id: "hub",
                        label: t("groupMiniAppDriverTezaHub"),
                        desc: t("groupMiniAppDriverTezaHubDesc"),
                      },
                    ] as const
                  ).map((opt) => {
                    const selected =
                      driverKind === opt.id || (opt.id === "hub" && driverKind === "teza_hub");
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={isLocked}
                        onClick={() => setDriverKind(opt.id)}
                        className="flex w-full items-start gap-2 rounded-lg p-2 text-left transition"
                        style={{
                          background: selected ? "var(--accent-soft)" : "var(--bg-sidebar)",
                          border: selected
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                        }}
                      >
                        <span
                          className="mt-0.5 h-3 w-3 shrink-0 rounded-full border-2"
                          style={{
                            borderColor: selected ? "var(--accent)" : "var(--text-secondary)",
                            background: selected ? "var(--accent)" : "transparent",
                          }}
                        />
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-semibold">{opt.label}</div>
                          <div
                            className="text-[10.5px] leading-snug"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {opt.desc}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {driverKind === "shared_folder" && (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={sharedFolderPath}
                      onChange={(e) => setSharedFolderPath(e.target.value)}
                      placeholder={t("groupMiniAppSharedFolderPlaceholder")}
                      className="min-w-0 flex-1 rounded-lg px-2 py-1.5 font-mono text-[11px] outline-none"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                    {onPickSharedFolder && (
                      <button
                        type="button"
                        onClick={() => void handlePickDriverFolder()}
                        title={t("aiPermPickFolderBtn")}
                        className="hover-menu shrink-0 rounded-lg p-1.5"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <FolderOpen className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                      </button>
                    )}
                  </div>
                )}

                {(driverKind === "hub" || driverKind === "teza_hub") && (
                  <div
                    data-testid="group-miniapps-hub-config"
                    className="space-y-2 rounded-xl p-2.5"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    {/* Hub URL input + live connection check */}
                    <div className="space-y-1">
                      <label
                        className="text-[10.5px] font-semibold"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("groupMiniAppHubUrlLabel")}
                      </label>
                      <input
                        type="text"
                        data-testid="group-miniapps-hub-url-input"
                        value={hubUrl}
                        onChange={(e) => {
                          setHubUrl(e.target.value);
                          setHubStatus(null);
                          setHubChallenge(null);
                          setHubVerifyResult(null);
                          setHubNotice(null);
                        }}
                        placeholder={t("groupMiniAppHubUrlPlaceholder")}
                        className="w-full rounded-lg px-2 py-1.5 font-mono text-[11px] outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      />
                    </div>

                    {/* Write-only masked Bearer token save form */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <label
                          className="flex items-center gap-1 text-[10.5px] font-semibold"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <KeyRound className="h-3 w-3" style={{ color: "var(--accent)" }} />
                          <span>{t("groupMiniAppHubTokenLabel")}</span>
                        </label>
                        {(hubHasToken || hubStatus?.has_token) && (
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[9.5px] font-bold"
                            style={{
                              background: "rgba(34, 197, 94, 0.16)",
                              color: "var(--status-success-text)",
                            }}
                          >
                            {t("groupMiniAppHubTokenStoredBadge")}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="password"
                          autoComplete="off"
                          data-testid="group-miniapps-hub-token-input"
                          value={hubTokenDraft}
                          onChange={(e) => {
                            setHubTokenDraft(e.target.value);
                            setHubNotice(null);
                          }}
                          placeholder={
                            hubHasToken || hubStatus?.has_token
                              ? t("groupMiniAppHubTokenReplacePlaceholder")
                              : t("groupMiniAppHubTokenPlaceholder")
                          }
                          className="min-w-0 flex-1 rounded-lg px-2 py-1.5 font-mono text-[11px] outline-none"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        />
                        <button
                          type="button"
                          data-testid="group-miniapps-hub-token-save-btn"
                          disabled={isLocked || savingHubToken || !hubUrl.trim()}
                          onClick={() => void handleSaveHubToken()}
                          className="hover-menu shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                          style={{
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          {savingHubToken ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            t("groupMiniAppHubTokenSaveBtn")
                          )}
                        </button>
                        {(hubHasToken || hubStatus?.has_token) && (
                          <button
                            type="button"
                            disabled={isLocked || savingHubToken}
                            onClick={() => void handleSaveHubToken("")}
                            title={t("groupMiniAppHubTokenClearBtn")}
                            className="hover-menu shrink-0 rounded-lg p-1.5 disabled:opacity-50"
                            style={{ color: "var(--danger-text)" }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Live Connection Check + Status Pill */}
                    <div className="space-y-1.5">
                      <button
                        type="button"
                        data-testid="group-miniapps-hub-check-btn"
                        disabled={isLocked || checkingHubStatus || !hubUrl.trim()}
                        onClick={() => void handleCheckHubStatus()}
                        className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {checkingHubStatus ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wifi className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                        )}
                        <span>{t("groupMiniAppHubCheckBtn")}</span>
                      </button>

                      {hubStatus && (
                        <div
                          data-testid="group-miniapps-hub-status-pill"
                          className="space-y-1 rounded-lg px-2.5 py-1.5 text-[10.5px]"
                          style={
                            hubStatus.reachable
                              ? {
                                  background: "rgba(34, 197, 94, 0.14)",
                                  color: "var(--status-success-text)",
                                }
                              : {
                                  background: "var(--danger-bg)",
                                  color: "var(--danger-text)",
                                }
                          }
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
                            <span className="inline-flex items-center gap-1">
                              {hubStatus.reachable ? (
                                <Wifi className="h-3 w-3 shrink-0" />
                              ) : (
                                <WifiOff className="h-3 w-3 shrink-0" />
                              )}
                              <span>
                                {hubStatus.reachable
                                  ? t("groupMiniAppHubStatusReachable")
                                  : t("groupMiniAppHubStatusUnreachable")}
                              </span>
                            </span>
                            {hubStatus.reachable && (
                              <span className="font-mono text-[10px]">
                                {hubStatus.auth_mode}
                                {hubStatus.e2ee_required ? " · E2EE" : ""}
                              </span>
                            )}
                          </div>
                          {hubStatus.error && (
                            <div className="break-words opacity-90">{hubStatus.error}</div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 1-Click Group Owner Challenge-Response Verification */}
                    <div
                      className="space-y-1.5 border-t pt-2"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold">
                          <ShieldCheck className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                          <span>{t("groupMiniAppHubChallengeTitle")}</span>
                        </span>
                        {hubVerifyResult?.verified && (
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[9.5px] font-bold"
                            style={{
                              background: "rgba(34, 197, 94, 0.16)",
                              color: "var(--status-success-text)",
                            }}
                          >
                            {t("groupMiniAppHubVerifiedBadge")}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        data-testid="group-miniapps-hub-start-challenge-btn"
                        disabled={isLocked || startingChallenge || !hubUrl.trim()}
                        onClick={() => void handleStartHubChallenge()}
                        className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {startingChallenge ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                        )}
                        <span>{t("groupMiniAppHubStartChallengeBtn")}</span>
                      </button>

                      {hubChallenge && (
                        <div
                          data-testid="group-miniapps-hub-challenge-box"
                          className="space-y-1.5 rounded-lg p-2"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div
                            className="text-[10.5px] leading-snug"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {t("groupMiniAppHubChallengeStepHint")}
                          </div>
                          <input
                            type="text"
                            readOnly
                            value={hubChallenge.challenge_code}
                            onFocus={(e) => e.currentTarget.select()}
                            onClick={(e) => e.currentTarget.select()}
                            className="selectable-text w-full rounded px-2 py-1 font-mono text-[11px] font-semibold outline-none"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          />
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCopyChallengeCode()}
                              className="hover-menu inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                              }}
                            >
                              {challengeCopied ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span>
                                {challengeCopied
                                  ? l.linkCopiedBtn
                                  : t("groupMiniAppHubCopyCodeBtn")}
                              </span>
                            </button>
                            {onPostHubChallengeToGroup && (
                              <button
                                type="button"
                                disabled={isLocked || postingChallenge}
                                onClick={() => void handlePostChallengeCode()}
                                className="hover-menu inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold disabled:opacity-50"
                                style={{
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }}
                              >
                                {postingChallenge ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Send className="h-3 w-3" />
                                )}
                                <span>{t("groupMiniAppHubPostCodeBtn")}</span>
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            data-testid="group-miniapps-hub-verify-challenge-btn"
                            disabled={isLocked || verifyingChallenge}
                            onClick={() => void handleVerifyHubChallenge()}
                            className="tf-btn flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                          >
                            {verifyingChallenge ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            <span>{t("groupMiniAppHubVerifyChallengeBtn")}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {hubNotice && (
                      <div
                        role={hubNotice.tone === "error" ? "alert" : "status"}
                        className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px] leading-snug"
                        style={getNoticeStyle(hubNotice.tone)}
                      >
                        {hubNotice.tone === "error" ? (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="min-w-0 flex-1 break-words">{hubNotice.text}</span>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isLocked || savingDriver}
                  onClick={() => void handleSaveDriver()}
                  className="tf-btn flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
                >
                  {savingDriver ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  <span>{t("groupMiniAppSaveDriverBtn")}</span>
                </button>
              </div>
            ) : (
              <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {driverKind === "shared_folder"
                  ? t("groupMiniAppDriverSharedFolder")
                  : driverKind === "hub" || driverKind === "teza_hub"
                    ? t("groupMiniAppDriverTezaHub")
                    : t("groupMiniAppDriverZaloNative")}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Section 1: Quick Group Info Actions Bar */}
      {canEditInfo && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="group-admin-rename-btn"
              disabled={isLocked || renaming}
              onClick={openRenameEditor}
              className="hover-menu flex min-w-0 items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                background: renameOpen ? "var(--accent-soft)" : "var(--bg-surface)",
                color: renameOpen ? "var(--accent)" : "var(--text-primary)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <Pencil className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{l.renameGroupBtn}</span>
            </button>

            <button
              type="button"
              data-testid="group-admin-avatar-btn"
              disabled={isLocked || uploadingAvatar}
              onClick={() => avatarInputRef.current?.click()}
              className="hover-menu flex min-w-0 items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                background: "var(--bg-surface)",
                color: "var(--text-primary)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {uploadingAvatar ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" style={{ color: "var(--accent)" }} />
              ) : (
                <Camera className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {uploadingAvatar ? l.avatarUploading : l.changeAvatarBtn}
              </span>
            </button>
          </div>

          <input
            ref={avatarInputRef}
            data-testid="group-admin-avatar-input"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            aria-label={l.avatarInputAriaLabel}
            disabled={isLocked || uploadingAvatar}
            onChange={(e) => void handleAvatarFileChange(e)}
            className="hidden"
          />

          {renameOpen && (
            <form
              data-testid="group-admin-rename-form"
              onSubmit={(e) => void handleSubmitRename(e)}
              onKeyDown={handleRenameKeyDown}
              className="space-y-2 rounded-xl p-2.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="space-y-1">
                <input
                  ref={renameInputRef}
                  data-testid="group-admin-rename-input"
                  type="text"
                  value={renameDraft}
                  maxLength={MAX_GROUP_NAME_LEN}
                  disabled={isLocked || renaming}
                  placeholder={l.renameInputPlaceholder}
                  aria-label={l.renameInputAriaLabel}
                  onChange={(e) => {
                    setRenameDraft(e.target.value);
                    if (renameError) setRenameError(null);
                  }}
                  className="w-full rounded-lg px-2.5 py-1.5 text-[12.5px] outline-none transition disabled:opacity-50"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                />
                {renameDraft.length > 80 && (
                  <div
                    className="text-right text-[10.5px]"
                    style={{
                      color:
                        renameDraft.length >= MAX_GROUP_NAME_LEN
                          ? "var(--status-warn-text)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {renameDraft.length}/{MAX_GROUP_NAME_LEN}
                  </div>
                )}
              </div>

              {renameError && (
                <div
                  role="alert"
                  className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] leading-snug"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }}
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{renameError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  data-testid="group-admin-rename-cancel-btn"
                  disabled={isLocked || renaming}
                  onClick={cancelRename}
                  className="hover-menu rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {l.renameCancelBtn}
                </button>
                <button
                  type="submit"
                  data-testid="group-admin-rename-save-btn"
                  disabled={isLocked || renaming}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  {renaming && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>{l.renameSaveBtn}</span>
                </button>
              </div>
            </form>
          )}

          {infoNotice && (
            <div
              role={infoNotice.tone === "error" ? "alert" : "status"}
              className="flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-snug"
              style={getNoticeStyle(infoNotice.tone)}
            >
              {infoNotice.tone === "error" ? (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 break-words">{infoNotice.text}</span>
            </div>
          )}
        </div>
      )}

      {/* Leader / Deputy Administration Sections */}
      {isLeaderOrDeputy && (
        <div className="space-y-2">
          {/* Section 2: Group Settings */}
          <div
            data-testid="group-admin-settings-section"
            className="overflow-hidden rounded-xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <button
              type="button"
              data-testid="group-admin-settings-toggle"
              aria-expanded={settingsOpen}
              disabled={isLocked}
              onClick={() => setSettingsOpen((prev) => !prev)}
              className="hover-menu flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span
                  className="truncate text-[12.5px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {l.settingsSectionTitle}
                </span>
              </span>
              {settingsOpen ? (
                <ChevronDown
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--text-secondary)" }}
                />
              ) : (
                <ChevronRight
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--text-secondary)" }}
                />
              )}
            </button>

            {settingsOpen && (
              <div
                className="space-y-2.5 border-t px-2.5 py-2.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {settings === null && (
                  <p
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {l.settingsUnavailableHint}
                  </p>
                )}

                {settingsError && (
                  <div
                    role="alert"
                    className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] leading-snug"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                    }}
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 break-words">{settingsError}</span>
                  </div>
                )}

                <div className="space-y-2">
                  {SETTING_ITEMS.map((item) => {
                    const checked = localSettings[item.key];
                    const isSavingThis = savingSettingKey === item.key;
                    const labelText = l[item.labelKey];
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2.5"
                      >
                        <span
                          className="min-w-0 flex-1 text-[12px] leading-snug"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {labelText}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {isSavingThis && (
                            <Loader2
                              className="h-3 w-3 animate-spin"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                          <button
                            type="button"
                            role="switch"
                            data-testid={`group-admin-setting-${item.key}`}
                            aria-checked={checked}
                            aria-label={labelText}
                            disabled={isLocked || savingSettingKey !== null}
                            onClick={() => void handleToggleSetting(item.key)}
                            className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50"
                            style={{
                              background: checked ? "var(--accent)" : "var(--bg-sidebar)",
                              boxShadow: checked
                                ? "none"
                                : "inset 0 0 0 1px var(--border-subtle)",
                            }}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full shadow transition ${
                                checked ? "translate-x-[19px]" : "translate-x-[3px]"
                              }`}
                              style={{
                                background: checked
                                  ? "var(--text-on-accent)"
                                  : "var(--text-secondary)",
                              }}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Section 3: Pending Members */}
          <div
            data-testid="group-admin-pending-section"
            className="overflow-hidden rounded-xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-1 px-2.5 py-2">
              <button
                type="button"
                data-testid="group-admin-pending-toggle"
                aria-expanded={pendingOpen}
                disabled={isLocked}
                onClick={handleTogglePendingSection}
                className="hover-menu -my-1 -ml-1 flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-1 py-1 text-left transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <UserCheck
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span
                    className="truncate text-[12.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {l.pendingSectionTitle}
                  </span>
                  {pendingLoaded && (
                    <span
                      data-testid="group-admin-pending-count"
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none"
                      style={{
                        background:
                          pendingUsers.length > 0
                            ? "var(--accent-soft)"
                            : "var(--bg-sidebar)",
                        color:
                          pendingUsers.length > 0
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                      }}
                    >
                      {pendingUsers.length}
                    </span>
                  )}
                </span>
                {pendingOpen ? (
                  <ChevronDown
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                ) : (
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                )}
              </button>

              <button
                type="button"
                data-testid="group-admin-pending-refresh-btn"
                aria-label={l.pendingRefreshAriaLabel}
                title={l.pendingRefreshAriaLabel}
                disabled={isLocked || pendingLoading || isReviewing}
                onClick={handleRefreshPending}
                className="hover-menu shrink-0 rounded-lg p-1 transition disabled:cursor-not-allowed disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${pendingLoading ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            {pendingOpen && (
              <div
                className="space-y-2 border-t px-2.5 py-2.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {pendingNotice && (
                  <div
                    role={pendingNotice.tone === "error" ? "alert" : "status"}
                    className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] leading-snug"
                    style={getNoticeStyle(pendingNotice.tone)}
                  >
                    {pendingNotice.tone === "error" ? (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 break-words">{pendingNotice.text}</span>
                  </div>
                )}

                {pendingLoading && !pendingLoaded ? (
                  <div
                    className="flex items-center justify-center gap-1.5 py-3 text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{l.pendingLoading}</span>
                  </div>
                ) : !pendingLoaded ? null : pendingUsers.length === 0 ? (
                  <div
                    className="py-2 text-center text-[11.5px] leading-snug"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {l.pendingEmpty}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {pendingUsers.length > 1 && (
                      <div
                        className="grid grid-cols-2 gap-1.5 border-b pb-2"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <button
                          type="button"
                          data-testid="group-admin-pending-approve-all"
                          disabled={isLocked || pendingLoading || isReviewing}
                          onClick={() =>
                            void handleReviewPending(
                              pendingUsers.map((u) => u.uid),
                              true,
                              "bulk",
                            )
                          }
                          className="inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                          style={{
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          {reviewingAction?.target === "bulk" && reviewingAction.approve ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                          ) : (
                            <Check className="h-3 w-3 shrink-0" />
                          )}
                          <span className="truncate">{l.pendingApproveAllBtn}</span>
                        </button>

                        <button
                          type="button"
                          data-testid="group-admin-pending-reject-all"
                          disabled={isLocked || pendingLoading || isReviewing}
                          onClick={() =>
                            void handleReviewPending(
                              pendingUsers.map((u) => u.uid),
                              false,
                              "bulk",
                            )
                          }
                          className="inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                          style={{
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }}
                        >
                          {reviewingAction?.target === "bulk" && !reviewingAction.approve ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                          ) : (
                            <X className="h-3 w-3 shrink-0" />
                          )}
                          <span className="truncate">{l.pendingRejectAllBtn}</span>
                        </button>
                      </div>
                    )}

                    <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                      {pendingUsers.map((user) => {
                        const displayName = user.display_name?.trim() || user.uid;
                        const isApprovingRow =
                          reviewingAction?.target === user.uid && reviewingAction.approve;
                        const isRejectingRow =
                          reviewingAction?.target === user.uid && !reviewingAction.approve;
                        return (
                          <div
                            key={user.uid}
                            data-testid={`group-admin-pending-user-${user.uid}`}
                            className="flex items-center gap-2 rounded-lg px-2 py-1.5"
                            style={{ background: "var(--bg-sidebar)" }}
                          >
                            <ThreadAvatar
                              avatar={user.avatar}
                              title={displayName}
                              kind="direct"
                              size="sm"
                            />
                            <div
                              className="min-w-0 flex-1 truncate text-[12px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                              title={displayName}
                            >
                              {displayName}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                data-testid={`group-admin-pending-approve-${user.uid}`}
                                disabled={isLocked || pendingLoading || isReviewing}
                                title={l.pendingApproveBtn}
                                aria-label={formatTemplate(l.pendingApproveUserAriaLabel, {
                                  name: displayName,
                                })}
                                onClick={() =>
                                  void handleReviewPending([user.uid], true, user.uid)
                                }
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-50"
                                style={{
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }}
                              >
                                {isApprovingRow ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                              </button>

                              <button
                                type="button"
                                data-testid={`group-admin-pending-reject-${user.uid}`}
                                disabled={isLocked || pendingLoading || isReviewing}
                                title={l.pendingRejectBtn}
                                aria-label={formatTemplate(l.pendingRejectUserAriaLabel, {
                                  name: displayName,
                                })}
                                onClick={() =>
                                  void handleReviewPending([user.uid], false, user.uid)
                                }
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-50"
                                style={{
                                  background: "var(--danger-bg)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                {isRejectingRow ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <X className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 4: Invite Link */}
          <div
            data-testid="group-admin-link-section"
            className="overflow-hidden rounded-xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-1 px-2.5 py-2">
              <button
                type="button"
                data-testid="group-admin-link-toggle"
                aria-expanded={linkOpen}
                disabled={isLocked}
                onClick={handleToggleLinkSection}
                className="hover-menu -my-1 -ml-1 flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-1 py-1 text-left transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Link2
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span
                    className="truncate text-[12.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {l.linkSectionTitle}
                  </span>
                </span>
                {linkOpen ? (
                  <ChevronDown
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                ) : (
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                )}
              </button>

              <button
                type="button"
                data-testid="group-admin-link-refresh-btn"
                aria-label={l.linkRefreshAriaLabel}
                title={l.linkRefreshAriaLabel}
                disabled={isLocked || isLinkBusy}
                onClick={handleRefreshLink}
                className="hover-menu shrink-0 rounded-lg p-1 transition disabled:cursor-not-allowed disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${linkLoading ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            {linkOpen && (
              <div
                className="space-y-2 border-t px-2.5 py-2.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {linkNotice && (
                  <div
                    role={linkNotice.tone === "error" ? "alert" : "status"}
                    className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] leading-snug"
                    style={getNoticeStyle(linkNotice.tone)}
                  >
                    {linkNotice.tone === "error" ? (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 break-words">{linkNotice.text}</span>
                  </div>
                )}

                {linkLoading && !linkLoaded ? (
                  <div
                    className="flex items-center justify-center gap-1.5 py-3 text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{l.linkLoading}</span>
                  </div>
                ) : !linkLoaded ? null : hasActiveLink && linkDetail ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      readOnly
                      data-testid="group-admin-link-url"
                      value={linkDetail.link}
                      disabled={isLocked}
                      aria-label={l.linkUrlAriaLabel}
                      onFocus={(e) => e.currentTarget.select()}
                      onClick={(e) => e.currentTarget.select()}
                      className="selectable-text w-full rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] outline-none disabled:opacity-50"
                      style={{
                        background: "var(--bg-sidebar)",
                        color: "var(--text-primary)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />

                    <button
                      type="button"
                      data-testid="group-admin-link-copy-btn"
                      disabled={isLocked || isLinkBusy}
                      onClick={() => void handleCopyInviteLink()}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                      style={{
                        background: "var(--accent)",
                        color: "var(--text-on-accent)",
                      }}
                    >
                      {linkCopied ? (
                        <Check className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{linkCopied ? l.linkCopiedBtn : l.linkCopyBtn}</span>
                    </button>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        data-testid="group-admin-link-renew-btn"
                        disabled={isLocked || isLinkBusy}
                        onClick={() => void handleEnableOrRenewLink("renew")}
                        className="hover-menu flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
                        style={{
                          background: "var(--bg-sidebar)",
                          color: "var(--text-primary)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {linkAction === "renew" ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="truncate">{l.linkRenewBtn}</span>
                      </button>

                      <button
                        type="button"
                        data-testid="group-admin-link-disable-btn"
                        disabled={isLocked || isLinkBusy}
                        onClick={() => void handleDisableLink()}
                        className="flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        style={{
                          background: "var(--danger-bg)",
                          color: "var(--danger-text)",
                        }}
                      >
                        {linkAction === "disable" ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                        ) : (
                          <Link2Off className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="truncate">{l.linkDisableBtn}</span>
                      </button>
                    </div>

                    {inviteQrDataUrl && (
                      <div
                        data-testid="group-admin-qr-card"
                        className="mt-2 space-y-2 rounded-xl p-2.5 text-center"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center justify-center gap-1.5 text-[11.5px] font-semibold">
                          <QrCode className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                          <span>{p2.qrCardTitle}</span>
                        </div>
                        <div className="mx-auto inline-flex rounded-xl bg-white p-2 shadow-xs">
                          <img
                            src={inviteQrDataUrl}
                            alt={p2.qrCardTitle}
                            width={156}
                            height={156}
                            className="h-[156px] w-[156px] select-none"
                            style={{ imageRendering: "pixelated" }}
                          />
                        </div>
                        <p
                          className="text-[10.5px] leading-snug"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {p2.qrCardHint}
                        </p>
                        <button
                          type="button"
                          data-testid="group-admin-qr-download-btn"
                          disabled={isLocked || downloadingQr}
                          onClick={() => void handleDownloadQrPng()}
                          className="hover-menu inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition disabled:opacity-50"
                          style={{
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          {downloadingQr ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          <span>{p2.qrDownloadPngBtn}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div
                      className="text-[11.5px] leading-snug"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {l.linkDisabledStatus}
                    </div>
                    <button
                      type="button"
                      data-testid="group-admin-link-enable-btn"
                      disabled={isLocked || isLinkBusy}
                      onClick={() => void handleEnableOrRenewLink("enable")}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                      style={{
                        background: "var(--accent)",
                        color: "var(--text-on-accent)",
                      }}
                    >
                      {linkAction === "enable" ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      ) : (
                        <Link2 className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{l.linkEnableBtn}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 4b: Blocked Members */}
          <div
            data-testid="group-admin-blocked-section"
            className="overflow-hidden rounded-xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-1 px-2.5 py-2">
              <button
                type="button"
                data-testid="group-admin-blocked-toggle"
                aria-expanded={blockedOpen}
                disabled={isLocked}
                onClick={handleToggleBlockedSection}
                className="hover-menu -my-1 -ml-1 flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-1 py-1 text-left transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Ban className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                  <span
                    className="truncate text-[12.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {p2.blockedSectionTitle}
                  </span>
                  {blockedLoaded && (
                    <span
                      data-testid="group-admin-blocked-count"
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none"
                      style={{
                        background:
                          blockedMembers.length > 0 ? "var(--danger-bg)" : "var(--bg-sidebar)",
                        color:
                          blockedMembers.length > 0
                            ? "var(--danger-text)"
                            : "var(--text-secondary)",
                      }}
                    >
                      {blockedMembers.length}
                    </span>
                  )}
                </span>
                {blockedOpen ? (
                  <ChevronDown
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                ) : (
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                )}
              </button>

              <button
                type="button"
                data-testid="group-admin-blocked-refresh-btn"
                aria-label={p2.blockedRefreshAria}
                title={p2.blockedRefreshAria}
                disabled={isLocked || blockedLoading || blockedLoadingMore || Boolean(unblockingUid)}
                onClick={handleRefreshBlocked}
                className="hover-menu shrink-0 rounded-lg p-1 transition disabled:cursor-not-allowed disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${blockedLoading ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            {blockedOpen && (
              <div
                className="space-y-2 border-t px-2.5 py-2.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {blockedNotice && (
                  <div
                    role={blockedNotice.tone === "error" ? "alert" : "status"}
                    className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] leading-snug"
                    style={getNoticeStyle(blockedNotice.tone)}
                  >
                    {blockedNotice.tone === "error" ? (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 break-words">{blockedNotice.text}</span>
                  </div>
                )}

                {blockedLoading && !blockedLoaded ? (
                  <div
                    className="flex items-center justify-center gap-1.5 py-3 text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{p2.blockedLoading}</span>
                  </div>
                ) : !blockedLoaded ? null : blockedMembers.length === 0 ? (
                  <div
                    className="py-2 text-center text-[11.5px] leading-snug"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {p2.blockedEmpty}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                      {blockedMembers.map((member) => {
                        const displayName = member.display_name?.trim() || member.uid;
                        const isUnblocking = unblockingUid === member.uid;
                        return (
                          <div
                            key={member.uid}
                            data-testid={`group-admin-blocked-user-${member.uid}`}
                            className="flex items-center gap-2 rounded-lg px-2 py-1.5"
                            style={{ background: "var(--bg-sidebar)" }}
                          >
                            <ThreadAvatar
                              avatar={member.avatar}
                              title={displayName}
                              kind="direct"
                              size="sm"
                            />
                            <div
                              className="min-w-0 flex-1 truncate text-[12px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                              title={displayName}
                            >
                              {displayName}
                            </div>
                            <button
                              type="button"
                              data-testid={`group-admin-unblock-${member.uid}`}
                              disabled={isLocked || Boolean(unblockingUid)}
                              onClick={() => void handleUnblockMember(member)}
                              className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50"
                              style={{
                                background: "var(--bg-surface)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {isUnblocking ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Undo2 className="h-3 w-3" />
                              )}
                              <span>{p2.blockedUnblockBtn}</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {blockedHasMore && (
                      <button
                        type="button"
                        disabled={isLocked || blockedLoadingMore}
                        onClick={() => void loadBlockedMembers(blockedPage + 1, true)}
                        className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition disabled:opacity-50"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {blockedLoadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>{p2.blockedLoadMoreBtn}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 4c: Creator-only Transfer Owner & Disperse Group */}
          {isCreator && (onTransferOwner || onDisperseGroup) && (
            <div className="space-y-2">
              {onTransferOwner && (
                <div
                  data-testid="group-admin-transfer-section"
                  className="overflow-hidden rounded-xl"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <button
                    type="button"
                    data-testid="group-admin-transfer-toggle"
                    aria-expanded={transferOpen}
                    disabled={isLocked}
                    onClick={() => {
                      setTransferOpen((prev) => !prev);
                      setTransferTarget(null);
                      setTransferNotice(null);
                    }}
                    className="hover-menu flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Crown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                      <span
                        className="truncate text-[12.5px] font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {p2.ownerTransferTitle}
                      </span>
                    </span>
                    {transferOpen ? (
                      <ChevronDown
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: "var(--text-secondary)" }}
                      />
                    ) : (
                      <ChevronRight
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: "var(--text-secondary)" }}
                      />
                    )}
                  </button>

                  {transferOpen && (
                    <div
                      className="space-y-2 border-t px-2.5 py-2.5"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      {transferNotice && (
                        <div
                          role={transferNotice.tone === "error" ? "alert" : "status"}
                          className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] leading-snug"
                          style={getNoticeStyle(transferNotice.tone)}
                        >
                          {transferNotice.tone === "error" ? (
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="min-w-0 flex-1 break-words">{transferNotice.text}</span>
                        </div>
                      )}

                      {transferTarget ? (
                        <div
                          className="space-y-2 rounded-lg p-2 text-[11.5px]"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--accent)",
                          }}
                        >
                          <p className="leading-snug">
                            {p2.ownerTransferConfirm(transferTarget.name || transferTarget.id)}
                          </p>
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={transferring}
                              onClick={() => setTransferTarget(null)}
                              className="hover-menu rounded-lg px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                              style={{ background: "var(--bg-surface)" }}
                            >
                              {p2.ownerTransferCancelBtn}
                            </button>
                            <button
                              type="button"
                              data-testid="group-admin-transfer-confirm-btn"
                              disabled={transferring || isLocked}
                              onClick={() => void handleConfirmTransferOwner()}
                              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                              style={{
                                background: "var(--accent)",
                                color: "var(--text-on-accent)",
                              }}
                            >
                              {transferring && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>{p2.ownerTransferConfirmBtn}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {members.length > 5 && (
                            <div
                              className="flex items-center gap-1.5 rounded-lg px-2 py-1"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                              }}
                            >
                              <Search
                                className="h-3.5 w-3.5 shrink-0"
                                style={{ color: "var(--text-secondary)" }}
                              />
                              <input
                                type="text"
                                value={transferQuery}
                                onChange={(e) => setTransferQuery(e.target.value)}
                                onKeyDown={(e) => {
                                  if (isImeComposingEvent(e)) return;
                                  if (e.key === "Escape" && transferQuery) {
                                    e.preventDefault();
                                    setTransferQuery("");
                                  }
                                }}
                                placeholder={p2.ownerTransferSearchPlaceholder}
                                className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none"
                              />
                            </div>
                          )}

                          {transferCandidates.length === 0 ? (
                            <div
                              className="py-2 text-center text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {p2.ownerTransferEmpty}
                            </div>
                          ) : (
                            <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                              {transferCandidates.map((mem) => (
                                <button
                                  key={mem.id}
                                  type="button"
                                  data-testid={`group-admin-transfer-pick-${mem.id}`}
                                  disabled={isLocked || transferring}
                                  onClick={() => {
                                    setTransferNotice(null);
                                    setTransferTarget(mem);
                                  }}
                                  className="hover-menu flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition disabled:opacity-50"
                                  style={{ background: "var(--bg-sidebar)" }}
                                >
                                  <ThreadAvatar
                                    avatar={mem.avatar}
                                    title={mem.name || mem.id}
                                    kind="direct"
                                    size="sm"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[12px] font-medium">
                                      {mem.name || mem.id}
                                    </div>
                                    {mem.role && mem.role !== "Thành viên" && (
                                      <div
                                        className="text-[10.5px]"
                                        style={{ color: "var(--accent)" }}
                                      >
                                        {mem.role}
                                      </div>
                                    )}
                                  </div>
                                  <Crown
                                    className="h-3.5 w-3.5 shrink-0 opacity-60"
                                    style={{ color: "var(--accent)" }}
                                  />
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {onDisperseGroup && (
                <div
                  data-testid="group-admin-disperse-section"
                  className="overflow-hidden rounded-xl p-2.5"
                  style={{
                    background: "var(--danger-bg)",
                    border: "1px solid rgba(244, 63, 94, 0.35)",
                  }}
                >
                  {!disperseConfirmOpen ? (
                    <button
                      type="button"
                      data-testid="group-admin-disperse-open-btn"
                      disabled={isLocked || dispersing}
                      onClick={() => {
                        setDisperseError(null);
                        setDisperseAckChecked(false);
                        setDisperseConfirmOpen(true);
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg py-1 text-[12px] font-semibold transition hover:opacity-85 disabled:opacity-50"
                      style={{ color: "var(--danger-text)" }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{p2.disperseBtn}</span>
                    </button>
                  ) : (
                    <div className="space-y-2 text-[11.5px]">
                      <div
                        className="flex items-start gap-1.5 font-semibold"
                        style={{ color: "var(--danger-text)" }}
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{p2.disperseTitle}</span>
                      </div>
                      <p
                        className="leading-snug"
                        style={{ color: "var(--danger-text)" }}
                      >
                        {p2.disperseStep1Warn}
                      </p>
                      <label
                        className="flex cursor-pointer items-start gap-2 text-[11px] select-none"
                        style={{ color: "var(--text-primary)" }}
                      >
                        <input
                          type="checkbox"
                          data-testid="group-admin-disperse-ack"
                          checked={disperseAckChecked}
                          disabled={dispersing}
                          onChange={(e) => setDisperseAckChecked(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 rounded accent-rose-600"
                        />
                        <span>{p2.disperseAckCheckbox}</span>
                      </label>
                      {disperseError && (
                        <div className="text-[11px] text-rose-400">{disperseError}</div>
                      )}
                      <div className="flex items-center justify-end gap-1.5 pt-0.5">
                        <button
                          type="button"
                          disabled={dispersing}
                          onClick={() => {
                            setDisperseConfirmOpen(false);
                            setDisperseAckChecked(false);
                            setDisperseError(null);
                          }}
                          className="hover-menu rounded-lg px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {p2.ownerTransferCancelBtn}
                        </button>
                        <button
                          type="button"
                          data-testid="group-admin-disperse-confirm-btn"
                          disabled={!disperseAckChecked || dispersing || isLocked}
                          onClick={() => void handleConfirmDisperseGroup()}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {dispersing && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>{p2.disperseConfirmBtn}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
        </>
      )}
    </section>
  );
}

export default GroupAdminPanel;
