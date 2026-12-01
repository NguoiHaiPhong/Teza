import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Phone,
  Search,
  Users,
  X,
} from "lucide-react";
import {
  GROUP_AVATAR_ALLOWED_MIMES,
  GROUP_CREATE_MIN_MEMBERS,
  GROUP_NAME_MAX_CHARS,
  fileToBase64Payload,
  normalizeGroupMemberUid,
  validateGroupAvatarFile,
  validateGroupName,
} from "../utils/groupAdmin";
import {
  isImeComposingEvent,
  looksLikeInternationalPhoneQuery,
  matchesSearchQuery,
} from "../utils/searchNormalize";
import { ThreadAvatar } from "./ThreadAvatar";

const COUNTRY_CODE_OPTIONS = [
  { code: "84", label: "+84 VN" },
  { code: "82", label: "+82 KR" },
] as const;

const AVATAR_INPUT_ACCEPT = GROUP_AVATAR_ALLOWED_MIMES.join(",");
const MAX_VISIBLE_CANDIDATES = 150;
const NAME_COUNTER_THRESHOLD = 80;

export interface CreateGroupLabels {
  title: string;
  closeAria: string;
  avatarPickerAria: string;
  avatarChangeTitle: string;
  avatarRemoveAria: string;
  avatarPreviewAlt: string;
  avatarErrorEmpty: string;
  avatarErrorTooLarge: string;
  avatarErrorUnsupported: string;
  groupNameLabel: string;
  groupNamePlaceholder: string;
  groupNameTooLongError: string;
  defaultGroupTitle: string;
  selectedCounter: string;
  selectedEmptyHint: string;
  removeMemberAria: string;
  searchPlaceholder: string;
  clearSearchAria: string;
  togglePhoneLookupBtn: string;
  countryCodeAria: string;
  countryOverrideTitle: string;
  phonePlaceholder: string;
  findPhoneBtn: string;
  phoneCannotAddSelf: string;
  phoneAlreadyPicked: string;
  quickPhoneHint: string;
  noCandidatesFound: string;
  noCandidatesAvailable: string;
  cancelBtn: string;
  closeBtn: string;
  createBtn: string;
  creatingBtn: string;
  createdWithAvatarWarning: string;
  createdSuccessNotice: string;
}

export const DEFAULT_CREATE_GROUP_LABELS: CreateGroupLabels = {
  title: "Tạo nhóm mới",
  closeAria: "Đóng hộp thoại tạo nhóm",
  avatarPickerAria: "Chọn ảnh đại diện nhóm",
  avatarChangeTitle: "Đổi ảnh đại diện nhóm",
  avatarRemoveAria: "Xóa ảnh đại diện đã chọn",
  avatarPreviewAlt: "Ảnh đại diện nhóm",
  avatarErrorEmpty: "Tệp ảnh rỗng, vui lòng chọn ảnh khác.",
  avatarErrorTooLarge: "Ảnh đại diện vượt quá giới hạn 10 MB.",
  avatarErrorUnsupported: "Chỉ hỗ trợ định dạng ảnh JPG, PNG, WebP hoặc GIF.",
  groupNameLabel: "Tên nhóm",
  groupNamePlaceholder: "Nhập tên nhóm (không bắt buộc)...",
  groupNameTooLongError: "Tên nhóm tối đa 100 ký tự.",
  defaultGroupTitle: "Nhóm mới",
  selectedCounter: "Đã chọn {count} / tối thiểu {min}",
  selectedEmptyHint: "Chọn ít nhất {min} thành viên để tạo nhóm.",
  removeMemberAria: "Bỏ chọn {name}",
  searchPlaceholder: "Tìm bạn bè theo tên hoặc ID...",
  clearSearchAria: "Xóa từ khóa tìm kiếm",
  togglePhoneLookupBtn: "Tìm bằng SĐT",
  countryCodeAria: "Mã quốc gia",
  countryOverrideTitle: "Nhập dấu + ở đầu số để dùng mã quốc gia khác",
  phonePlaceholder: "Nhập số điện thoại để thêm thành viên...",
  findPhoneBtn: "Tìm",
  phoneCannotAddSelf: "Không thể tự thêm tài khoản của bạn vào nhóm.",
  phoneAlreadyPicked: "{name} đã có trong danh sách đã chọn.",
  quickPhoneHint: "Tìm nhanh số \"{phone}\" qua SĐT",
  noCandidatesFound: "Không tìm thấy thành viên phù hợp.",
  noCandidatesAvailable: "Chưa có liên hệ gần đây. Bạn có thể tìm bằng số điện thoại.",
  cancelBtn: "Hủy",
  closeBtn: "Đóng",
  createBtn: "Tạo nhóm ({count})",
  creatingBtn: "Đang tạo nhóm...",
  createdWithAvatarWarning:
    "Nhóm đã được tạo, nhưng chưa cập nhật được ảnh đại diện: {warning}",
  createdSuccessNotice: "Nhóm đã được tạo thành công.",
};

export interface CreateGroupCandidate {
  id: string;
  title: string;
  avatar: string;
}

export interface CreateGroupSubmitPayload {
  name?: string;
  memberIds: string[];
  avatarBase64?: string;
}

export interface CreateGroupSubmitResult {
  group_id: string;
  success_members: string[];
  error_members: string[];
  avatar_updated: boolean;
  avatar_warning?: string | null;
  message?: string;
}

export interface CreateGroupModalProps {
  open: boolean;
  isLocked?: boolean;
  myUid?: string;
  candidates: CreateGroupCandidate[];
  defaultCountryCode?: "84" | "82";
  onFindUserByPhone: (
    phone: string,
    countryCode?: string,
  ) => Promise<{ uid: string; display_name: string; account_name?: string; avatar: string }>;
  onCreateGroup: (payload: CreateGroupSubmitPayload) => Promise<CreateGroupSubmitResult>;
  onCreated: (result: CreateGroupSubmitResult, fallbackTitle: string) => void;
  onClose: () => void;
  labels?: Partial<CreateGroupLabels>;
}

function formatLabel(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const val = vars[key];
    return val === undefined ? `{${key}}` : String(val);
  });
}

function cleanErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message.replace(/^Error:\s*/i, "").trim();
  }
  return String(err).replace(/^Error:\s*/i, "").trim();
}

export function CreateGroupModal({
  open,
  isLocked = false,
  myUid,
  candidates,
  defaultCountryCode = "84",
  onFindUserByPhone,
  onCreateGroup,
  onCreated,
  onClose,
  labels,
}: CreateGroupModalProps) {
  const titleId = useId();
  const l = useMemo<CreateGroupLabels>(
    () => ({ ...DEFAULT_CREATE_GROUP_LABELS, ...labels }),
    [labels],
  );

  const [groupName, setGroupName] = useState("");
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [phoneLookupOpen, setPhoneLookupOpen] = useState(false);
  const [phoneQuery, setPhoneQuery] = useState("");
  const [countryCode, setCountryCode] = useState<string>(defaultCountryCode);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [extraUsers, setExtraUsers] = useState<CreateGroupCandidate[]>([]);
  const [searchingPhone, setSearchingPhone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [avatarWarning, setAvatarWarning] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const openSessionSeqRef = useRef(0);
  const phoneSearchSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const avatarPreviewUrlRef = useRef<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const groupNameInputRef = useRef<HTMLInputElement | null>(null);
  const pickedIdsRef = useRef<string[]>(pickedIds);
  pickedIdsRef.current = pickedIds;
  const defaultCountryCodeRef = useRef(defaultCountryCode);
  defaultCountryCodeRef.current = defaultCountryCode;

  const revokeAvatarPreview = useCallback(() => {
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current);
      avatarPreviewUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      revokeAvatarPreview();
    };
  }, [revokeAvatarPreview]);

  useEffect(() => {
    openSessionSeqRef.current += 1;
    phoneSearchSeqRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
    setSearchingPhone(false);
    revokeAvatarPreview();
    setAvatarFile(null);
    setAvatarPreviewUrl(null);
    if (avatarInputRef.current) {
      avatarInputRef.current.value = "";
    }
    if (!open) return;
    setGroupName("");
    setQuery("");
    setPhoneLookupOpen(false);
    setPhoneQuery("");
    setCountryCode(defaultCountryCodeRef.current);
    setPickedIds([]);
    setExtraUsers([]);
    setError(null);
    setInfoNotice(null);
    setAvatarWarning(null);
  }, [open, revokeAvatarPreview]);

  useEffect(() => {
    if (!open || isLocked) return;
    const raf = window.requestAnimationFrame(() => {
      if (mountedRef.current) {
        groupNameInputRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, isLocked]);

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting && !submittingRef.current) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, submitting, onClose]);

  const cleanMyUid = useMemo(() => normalizeGroupMemberUid(myUid), [myUid]);

  const memberMap = useMemo(() => {
    const map = new Map<string, CreateGroupCandidate>();
    for (const ex of extraUsers) {
      const cleanId = normalizeGroupMemberUid(ex.id);
      if (!cleanId || (cleanMyUid && cleanId === cleanMyUid)) continue;
      if (!map.has(cleanId)) {
        map.set(cleanId, { id: cleanId, title: ex.title || cleanId, avatar: ex.avatar || "" });
      }
    }
    for (const c of candidates) {
      const cleanId = normalizeGroupMemberUid(c.id);
      if (!cleanId || (cleanMyUid && cleanId === cleanMyUid)) continue;
      if (!map.has(cleanId)) {
        map.set(cleanId, { id: cleanId, title: c.title || cleanId, avatar: c.avatar || "" });
      }
    }
    return map;
  }, [candidates, extraUsers, cleanMyUid]);

  const visibleCandidates = useMemo(() => {
    const all = Array.from(memberMap.values());
    const q = query.trim();
    const matched = q
      ? all.filter((u) => matchesSearchQuery(`${u.title}\n${u.id}`, q))
      : all;
    return matched.slice(0, MAX_VISIBLE_CANDIDATES);
  }, [memberMap, query]);

  const pickedMembers = useMemo(() => {
    return pickedIds
      .filter((id) => !cleanMyUid || id !== cleanMyUid)
      .map(
        (id) =>
          memberMap.get(id) ?? {
            id,
            title: id,
            avatar: "",
          },
      );
  }, [pickedIds, memberMap, cleanMyUid]);

  if (!open) return null;

  const isDisabled = submitting || isLocked;
  const createdWithWarning = avatarWarning !== null;
  const trimmedQuery = query.trim();
  const showQuickPhoneShortcut =
    Boolean(trimmedQuery) &&
    visibleCandidates.length === 0 &&
    looksLikeInternationalPhoneQuery(trimmedQuery);
  const canSubmit =
    !createdWithWarning &&
    pickedMembers.length >= GROUP_CREATE_MIN_MEMBERS &&
    !submitting &&
    !isLocked;

  const handleRequestClose = () => {
    if (submitting || submittingRef.current || isLocked) return;
    onClose();
  };

  const togglePick = (uid: string) => {
    if (isDisabled || createdWithWarning) return;
    const cleanId = normalizeGroupMemberUid(uid);
    if (!cleanId || (cleanMyUid && cleanId === cleanMyUid)) return;
    setError(null);
    setInfoNotice(null);
    setPickedIds((prev) =>
      prev.includes(cleanId) ? prev.filter((x) => x !== cleanId) : [...prev, cleanId],
    );
  };

  const handleRemovePicked = (uid: string) => {
    if (isDisabled || createdWithWarning) return;
    setInfoNotice(null);
    setPickedIds((prev) => prev.filter((x) => x !== uid));
  };

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (!file || isDisabled || createdWithWarning) return;

    const validation = validateGroupAvatarFile(file);
    if (!validation.ok) {
      if (validation.reason === "empty") {
        setError(l.avatarErrorEmpty);
      } else if (validation.reason === "too_large") {
        setError(l.avatarErrorTooLarge);
      } else {
        setError(l.avatarErrorUnsupported);
      }
      return;
    }

    revokeAvatarPreview();
    const nextUrl = URL.createObjectURL(file);
    avatarPreviewUrlRef.current = nextUrl;
    setAvatarFile(file);
    setAvatarPreviewUrl(nextUrl);
    setError(null);
  };

  const handleRemoveAvatar = () => {
    if (isDisabled || createdWithWarning) return;
    revokeAvatarPreview();
    setAvatarFile(null);
    setAvatarPreviewUrl(null);
    if (avatarInputRef.current) {
      avatarInputRef.current.value = "";
    }
  };

  const handleFindPhone = async (overridePhone?: string) => {
    const trimmed = (overridePhone ?? phoneQuery).trim();
    if (!trimmed || searchingPhone || isDisabled || createdWithWarning) return;
    const sessionSeq = openSessionSeqRef.current;
    const searchSeq = ++phoneSearchSeqRef.current;
    setSearchingPhone(true);
    setError(null);
    setInfoNotice(null);
    try {
      const effectiveCountry = trimmed.startsWith("+") ? undefined : countryCode;
      const profile = await onFindUserByPhone(trimmed, effectiveCountry);
      if (
        !mountedRef.current ||
        openSessionSeqRef.current !== sessionSeq ||
        phoneSearchSeqRef.current !== searchSeq
      ) {
        return;
      }

      const foundId = normalizeGroupMemberUid(profile.uid);
      if (!foundId || (cleanMyUid && foundId === cleanMyUid)) {
        setError(l.phoneCannotAddSelf);
        return;
      }

      const foundTitle = profile.display_name || profile.account_name || foundId;
      setExtraUsers((prev) => {
        if (prev.some((x) => normalizeGroupMemberUid(x.id) === foundId)) return prev;
        return [{ id: foundId, title: foundTitle, avatar: profile.avatar || "" }, ...prev];
      });

      if (pickedIdsRef.current.includes(foundId)) {
        setInfoNotice(formatLabel(l.phoneAlreadyPicked, { name: foundTitle }));
      } else {
        setPickedIds((prev) => (prev.includes(foundId) ? prev : [...prev, foundId]));
      }
      setPhoneQuery("");
      if (overridePhone) {
        setQuery("");
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        openSessionSeqRef.current !== sessionSeq ||
        phoneSearchSeqRef.current !== searchSeq
      ) {
        return;
      }
      setError(cleanErrorMessage(err));
    } finally {
      if (
        mountedRef.current &&
        openSessionSeqRef.current === sessionSeq &&
        phoneSearchSeqRef.current === searchSeq
      ) {
        setSearchingPhone(false);
      }
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit || submittingRef.current) return;

    const nameCheck = validateGroupName(groupName, false);
    if (!nameCheck.ok) {
      setError(l.groupNameTooLongError);
      return;
    }

    if (avatarFile) {
      const avatarCheck = validateGroupAvatarFile(avatarFile);
      if (!avatarCheck.ok) {
        if (avatarCheck.reason === "empty") {
          setError(l.avatarErrorEmpty);
        } else if (avatarCheck.reason === "too_large") {
          setError(l.avatarErrorTooLarge);
        } else {
          setError(l.avatarErrorUnsupported);
        }
        return;
      }
    }

    const memberIds = pickedMembers.map((m) => m.id);
    if (memberIds.length < GROUP_CREATE_MIN_MEMBERS) return;

    const sessionSeq = openSessionSeqRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    setInfoNotice(null);
    setAvatarWarning(null);

    try {
      let avatarBase64: string | undefined;
      if (avatarFile) {
        const encoded = await fileToBase64Payload(avatarFile);
        if (!mountedRef.current || openSessionSeqRef.current !== sessionSeq) return;
        if (encoded) {
          avatarBase64 = encoded;
        }
      }

      const payload: CreateGroupSubmitPayload = {
        memberIds,
        ...(nameCheck.value ? { name: nameCheck.value } : {}),
        ...(avatarBase64 ? { avatarBase64 } : {}),
      };

      const fallbackTitle =
        nameCheck.value ||
        pickedMembers
          .slice(0, 3)
          .map((m) => m.title.trim())
          .filter(Boolean)
          .join(", ") ||
        l.defaultGroupTitle;

      const result = await onCreateGroup(payload);
      if (!mountedRef.current || openSessionSeqRef.current !== sessionSeq) return;

      onCreated(result, fallbackTitle);

      const warningText = result.avatar_warning?.trim() || "";
      if (warningText) {
        setAvatarWarning(warningText);
      } else {
        onClose();
      }
    } catch (err) {
      if (!mountedRef.current || openSessionSeqRef.current !== sessionSeq) return;
      setError(cleanErrorMessage(err));
    } finally {
      if (openSessionSeqRef.current === sessionSeq) {
        submittingRef.current = false;
        if (mountedRef.current) {
          setSubmitting(false);
        }
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={handleRequestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2 font-semibold">
            <Users className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
            <h2 id={titleId} className="truncate text-[15.5px]">
              {l.title}
            </h2>
          </div>
          <button
            type="button"
            disabled={isDisabled}
            aria-label={l.closeAria}
            onClick={handleRequestClose}
            className="hover-menu rounded-lg p-1.5 disabled:opacity-45"
          >
            <X className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
          {/* Avatar picker + Group name input */}
          <div className="flex shrink-0 items-center gap-3">
            <div className="relative shrink-0">
              <input
                ref={avatarInputRef}
                type="file"
                accept={AVATAR_INPUT_ACCEPT}
                disabled={isDisabled || createdWithWarning}
                onChange={handleAvatarFileChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={isDisabled || createdWithWarning}
                aria-label={l.avatarPickerAria}
                title={l.avatarChangeTitle}
                onClick={() => avatarInputRef.current?.click()}
                className="group relative flex h-14 w-14 items-center justify-center overflow-hidden rounded-full transition disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  border: avatarPreviewUrl
                    ? "2px solid var(--accent)"
                    : "1px dashed var(--border-subtle)",
                }}
              >
                {avatarPreviewUrl ? (
                  <img
                    src={avatarPreviewUrl}
                    alt={l.avatarPreviewAlt}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Camera
                    className="h-5 w-5 transition-transform group-hover:scale-105"
                    style={{ color: "var(--text-secondary)" }}
                  />
                )}
                <span
                  className="pointer-events-none absolute right-0 bottom-0 flex h-5 w-5 items-center justify-center rounded-full shadow"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  <Camera className="h-3 w-3" />
                </span>
              </button>
              {avatarPreviewUrl && !createdWithWarning && (
                <button
                  type="button"
                  disabled={isDisabled}
                  aria-label={l.avatarRemoveAria}
                  onClick={handleRemoveAvatar}
                  className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full shadow transition hover:scale-105 disabled:opacity-45"
                  style={{
                    background: "var(--bg-panel-solid)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor={`${titleId}-group-name`}
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {l.groupNameLabel}
                </label>
                {groupName.length > NAME_COUNTER_THRESHOLD && (
                  <span
                    className="text-[11px] tabular-nums"
                    style={{
                      color:
                        groupName.trim().length > GROUP_NAME_MAX_CHARS
                          ? "var(--danger-text)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {groupName.length}/{GROUP_NAME_MAX_CHARS}
                  </span>
                )}
              </div>
              <input
                id={`${titleId}-group-name`}
                ref={groupNameInputRef}
                type="text"
                value={groupName}
                maxLength={GROUP_NAME_MAX_CHARS}
                disabled={isDisabled || createdWithWarning}
                onChange={(e) => {
                  setGroupName(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                  }
                }}
                placeholder={l.groupNamePlaceholder}
                className="w-full rounded-xl px-3 py-2 text-sm outline-none disabled:opacity-60"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>

          {/* Selected members counter & removable chip strip */}
          <div className="shrink-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span
                className="font-medium"
                style={{
                  color:
                    pickedMembers.length >= GROUP_CREATE_MIN_MEMBERS
                      ? "var(--accent)"
                      : "var(--text-secondary)",
                }}
              >
                {formatLabel(l.selectedCounter, {
                  count: pickedMembers.length,
                  min: GROUP_CREATE_MIN_MEMBERS,
                })}
              </span>
              {pickedMembers.length < GROUP_CREATE_MIN_MEMBERS && (
                <span className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {formatLabel(l.selectedEmptyHint, { min: GROUP_CREATE_MIN_MEMBERS })}
                </span>
              )}
            </div>

            {pickedMembers.length > 0 && (
              <div
                className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto rounded-xl p-2"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {pickedMembers.map((member) => (
                  <span
                    key={member.id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full py-0.5 pr-1.5 pl-1 text-xs"
                    style={{
                      background: "var(--accent-soft)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <ThreadAvatar
                      avatar={member.avatar}
                      title={member.title}
                      kind="direct"
                      size="xs"
                    />
                    <span className="max-w-[120px] truncate font-medium">{member.title}</span>
                    <button
                      type="button"
                      disabled={isDisabled || createdWithWarning}
                      aria-label={formatLabel(l.removeMemberAria, { name: member.title })}
                      onClick={() => handleRemovePicked(member.id)}
                      className="hover-menu rounded-full p-0.5 disabled:opacity-45"
                    >
                      <X className="h-3 w-3" style={{ color: "var(--text-secondary)" }} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Search box + collapsible phone lookup toggle */}
          <div className="shrink-0 space-y-2">
            <div className="flex items-center gap-2">
              <div
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Search
                  className="h-4 w-4 shrink-0"
                  style={{ color: "var(--text-secondary)" }}
                />
                <input
                  type="text"
                  value={query}
                  disabled={isDisabled || createdWithWarning}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) return;
                  }}
                  placeholder={l.searchPlaceholder}
                  className="w-full bg-transparent text-sm outline-none disabled:opacity-60"
                  style={{ color: "var(--text-primary)" }}
                />
                {query && (
                  <button
                    type="button"
                    disabled={isDisabled || createdWithWarning}
                    aria-label={l.clearSearchAria}
                    onClick={() => setQuery("")}
                    className="rounded p-0.5 opacity-70 hover:opacity-100 disabled:opacity-40"
                  >
                    <X className="h-3.5 w-3.5" style={{ color: "var(--text-secondary)" }} />
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={isDisabled || createdWithWarning}
                aria-expanded={phoneLookupOpen}
                onClick={() => setPhoneLookupOpen((prev) => !prev)}
                className="hover-menu flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-2 text-xs font-medium transition disabled:opacity-45"
                style={{
                  background: phoneLookupOpen ? "var(--accent-soft)" : "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: phoneLookupOpen ? "var(--accent)" : "var(--text-primary)",
                }}
              >
                <Phone className="h-3.5 w-3.5 shrink-0" />
                <span>{l.togglePhoneLookupBtn}</span>
                {phoneLookupOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                )}
              </button>
            </div>

            {phoneLookupOpen && (
              <div className="flex items-center gap-2">
                <select
                  value={countryCode}
                  disabled={isDisabled || searchingPhone || createdWithWarning}
                  onChange={(e) => setCountryCode(e.target.value)}
                  aria-label={l.countryCodeAria}
                  title={l.countryOverrideTitle}
                  className={`shrink-0 rounded-xl px-2 py-1.5 text-xs font-medium outline-none transition disabled:opacity-50 ${
                    phoneQuery.trim().startsWith("+") ? "opacity-60" : ""
                  }`}
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {COUNTRY_CODE_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={phoneQuery}
                  disabled={isDisabled || searchingPhone || createdWithWarning}
                  onChange={(e) => setPhoneQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleFindPhone();
                    }
                  }}
                  placeholder={l.phonePlaceholder}
                  className="min-w-0 flex-1 rounded-xl px-3 py-1.5 text-xs outline-none disabled:opacity-60"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="button"
                  disabled={
                    !phoneQuery.trim() || searchingPhone || isDisabled || createdWithWarning
                  }
                  onClick={() => void handleFindPhone()}
                  className="hover-menu shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--accent)",
                  }}
                >
                  {searchingPhone ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    l.findPhoneBtn
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Inline error, info, or gentle avatar warning banner */}
          {error && (
            <div
              role="alert"
              className="shrink-0 rounded-xl px-3 py-2 text-xs"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              {error}
            </div>
          )}

          {infoNotice && !error && !avatarWarning && (
            <div
              role="status"
              className="shrink-0 rounded-xl px-3 py-2 text-xs"
              style={{
                background: "var(--accent-soft)",
                color: "var(--text-primary)",
              }}
            >
              {infoNotice}
            </div>
          )}

          {avatarWarning && (
            <div
              role="status"
              className="flex shrink-0 items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--border-subtle)",
                color: "var(--status-warn-text)",
              }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {formatLabel(l.createdWithAvatarWarning, { warning: avatarWarning })}
              </span>
            </div>
          )}

          {/* Candidate list */}
          <div
            className="min-h-[160px] flex-1 space-y-1 overflow-y-auto rounded-xl p-2"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {visibleCandidates.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                <span>{trimmedQuery ? l.noCandidatesFound : l.noCandidatesAvailable}</span>
                {showQuickPhoneShortcut && !createdWithWarning && (
                  <button
                    type="button"
                    disabled={isDisabled || searchingPhone}
                    onClick={() => {
                      setPhoneLookupOpen(true);
                      setPhoneQuery(trimmedQuery);
                      void handleFindPhone(trimmedQuery);
                    }}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    {searchingPhone ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Phone className="h-3.5 w-3.5" />
                    )}
                    <span>{formatLabel(l.quickPhoneHint, { phone: trimmedQuery })}</span>
                  </button>
                )}
              </div>
            ) : (
              visibleCandidates.map((u) => {
                const picked = pickedIds.includes(u.id);
                return (
                  <button
                    key={u.id}
                    type="button"
                    disabled={isDisabled || createdWithWarning}
                    aria-pressed={picked}
                    onClick={() => togglePick(u.id)}
                    className="hover-surface flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition disabled:opacity-60"
                    style={picked ? { background: "var(--accent-soft)" } : undefined}
                  >
                    <span
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                      style={{
                        borderColor: picked ? "var(--accent)" : "var(--border-subtle)",
                        background: picked ? "var(--accent)" : "transparent",
                        color: "var(--text-on-accent)",
                      }}
                    >
                      {picked && <Check className="h-3 w-3" />}
                    </span>
                    <ThreadAvatar avatar={u.avatar} title={u.title} kind="direct" size="sm" />
                    <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
                      {u.title}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex shrink-0 items-center justify-end gap-2 px-4 py-3"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          {createdWithWarning ? (
            <button
              type="button"
              disabled={isLocked}
              onClick={handleRequestClose}
              className="tf-btn flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {l.closeBtn}
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isDisabled}
                onClick={handleRequestClose}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-45"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {l.cancelBtn}
              </button>
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void handleSubmit()}
                className="tf-btn flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {submitting
                    ? l.creatingBtn
                    : formatLabel(l.createBtn, { count: pickedMembers.length })}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default CreateGroupModal;
