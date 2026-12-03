import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Check,
  Clock,
  ExternalLink,
  Link2,
  Loader2,
  Search,
  Users,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n, type UiLanguage } from "../i18n";
import type { GroupLinkPreviewDto } from "../types";
import { normalizeZaloGroupInviteInput } from "../utils/qrSvg";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { ThreadAvatar } from "./ThreadAvatar";

export interface JoinGroupByLinkModalProps {
  open: boolean;
  initialLink?: string;
  isLocked?: boolean;
  onClose: () => void;
  onJoined?: (groupId: string) => void;
  onOpenGroup?: (groupId: string) => void;
}

interface JoinGroupCopy {
  title: string;
  inputLabel: string;
  inputPlaceholder: string;
  previewBtn: string;
  loadingPreview: string;
  invalidLinkError: string;
  expiredLinkError: string;
  membersCount: (count: number, hasMore: boolean) => string;
  noDesc: string;
  alreadyMemberBadge: string;
  pendingApprovalNotice: string;
  joinedSuccessNotice: string;
  joinBtn: string;
  joiningBtn: string;
  openGroupBtn: string;
  closeBtn: string;
  pasteHint: string;
}

const COPY_BY_LANG: Record<UiLanguage, JoinGroupCopy> = {
  vi: {
    title: "Tham gia nhóm qua link mời",
    inputLabel: "Link mời nhóm Zalo",
    inputPlaceholder: "Dán link dạng https://zalo.me/g/...",
    previewBtn: "Xem nhóm",
    loadingPreview: "Đang tải thông tin nhóm...",
    invalidLinkError: "Vui lòng nhập link mời nhóm Zalo hợp lệ (ví dụ: https://zalo.me/g/...).",
    expiredLinkError: "Link mời nhóm không tồn tại, đã bị tắt hoặc hết hạn.",
    membersCount: (n, more) => `${n}${more ? "+" : ""} thành viên`,
    noDesc: "Nhóm chưa có mô tả.",
    alreadyMemberBadge: "Bạn đã là thành viên của nhóm này.",
    pendingApprovalNotice:
      "Đã gửi yêu cầu tham gia nhóm. Vui lòng chờ trưởng/phó nhóm phê duyệt.",
    joinedSuccessNotice: "Đã tham gia nhóm thành công!",
    joinBtn: "Tham gia nhóm",
    joiningBtn: "Đang tham gia...",
    openGroupBtn: "Mở nhóm",
    closeBtn: "Đóng",
    pasteHint: "Hỗ trợ link zalo.me/g/... hoặc zaloapp.com/g/...",
  },
  en: {
    title: "Join group via invite link",
    inputLabel: "Zalo group invite link",
    inputPlaceholder: "Paste link like https://zalo.me/g/...",
    previewBtn: "Preview",
    loadingPreview: "Loading group info...",
    invalidLinkError: "Please enter a valid Zalo group invite link (e.g. https://zalo.me/g/...).",
    expiredLinkError: "This group invite link is invalid, disabled, or expired.",
    membersCount: (n, more) => `${n}${more ? "+" : ""} members`,
    noDesc: "No group description.",
    alreadyMemberBadge: "You are already a member of this group.",
    pendingApprovalNotice:
      "Join request submitted. Please wait for a group admin to approve.",
    joinedSuccessNotice: "Joined the group successfully!",
    joinBtn: "Join group",
    joiningBtn: "Joining...",
    openGroupBtn: "Open group",
    closeBtn: "Close",
    pasteHint: "Supports zalo.me/g/... and zaloapp.com/g/... invite links",
  },
  ko: {
    title: "초대 링크로 그룹 참여",
    inputLabel: "Zalo 그룹 초대 링크",
    inputPlaceholder: "https://zalo.me/g/... 형식의 링크 붙여넣기",
    previewBtn: "미리보기",
    loadingPreview: "그룹 정보를 불러오는 중...",
    invalidLinkError: "유효한 Zalo 그룹 초대 링크를 입력해 주세요 (예: https://zalo.me/g/...).",
    expiredLinkError: "초대 링크가 유효하지 않거나 만료되었습니다.",
    membersCount: (n, more) => `멤버 ${n}${more ? "+" : ""}명`,
    noDesc: "그룹 설명이 없습니다.",
    alreadyMemberBadge: "이미 이 그룹의 멤버입니다.",
    pendingApprovalNotice: "그룹 참여 요청을 보냈습니다. 관리자의 승인을 기다려 주세요.",
    joinedSuccessNotice: "그룹에 참여했습니다!",
    joinBtn: "그룹 참여",
    joiningBtn: "참여 중...",
    openGroupBtn: "그룹 열기",
    closeBtn: "닫기",
    pasteHint: "zalo.me/g/... 또는 zaloapp.com/g/... 링크 지원",
  },
};

function normalizeInviteLinkInput(raw: string): string | null {
  return normalizeZaloGroupInviteInput(raw);
}

function cleanErrText(err: unknown): string {
  return String(err).replace(/^Error:\s*/i, "").trim();
}

function hasErrorCode(text: string, codes: number[]): boolean {
  for (const code of codes) {
    if (
      new RegExp(`(?:^|[\\s:=#(\\[])(?:code|mã|status|err)?[\\s:=#(]*${code}(?:$|[\\s)\\],.!])`, "i").test(
        text,
      )
    ) {
      return true;
    }
  }
  return false;
}

export function JoinGroupByLinkModal({
  open,
  initialLink = "",
  isLocked = false,
  onClose,
  onJoined,
  onOpenGroup,
}: JoinGroupByLinkModalProps) {
  const { lang } = useI18n();
  const copy = COPY_BY_LANG[lang] ?? COPY_BY_LANG.vi;

  const [linkInput, setLinkInput] = useState(initialLink);
  const [preview, setPreview] = useState<GroupLinkPreviewDto | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    tone: "success" | "warn";
    text: string;
    groupId?: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const previewSeqRef = useRef(0);
  const joinSeqRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchPreview = useCallback(
    async (raw: string) => {
      const normalized = normalizeInviteLinkInput(raw);
      if (!normalized) {
        setPreview(null);
        setError(copy.invalidLinkError);
        setStatusNotice(null);
        return;
      }

      const seq = ++previewSeqRef.current;
      setLoadingPreview(true);
      setError(null);
      setStatusNotice(null);
      try {
        const res = await bridge.groupLinkPreview(normalized);
        if (!mountedRef.current || seq !== previewSeqRef.current) return;
        setPreview(res);
      } catch (err) {
        if (!mountedRef.current || seq !== previewSeqRef.current) return;
        const msg = cleanErrText(err);
        setPreview(null);
        if (hasErrorCode(msg, [227, 228]) || /expired|hết hạn|invalid/i.test(msg)) {
          setError(msg || copy.expiredLinkError);
        } else {
          setError(msg || copy.expiredLinkError);
        }
      } finally {
        if (mountedRef.current && seq === previewSeqRef.current) {
          setLoadingPreview(false);
        }
      }
    },
    [copy.expiredLinkError, copy.invalidLinkError],
  );

  // Reset modal state and optionally auto-preview initialLink when opened
  useEffect(() => {
    if (!open) {
      previewSeqRef.current += 1;
      joinSeqRef.current += 1;
      setLoadingPreview(false);
      setJoining(false);
      return;
    }
    const cleanInit = initialLink.trim();
    setLinkInput(cleanInit);
    setPreview(null);
    setError(null);
    setStatusNotice(null);
    if (cleanInit) {
      void fetchPreview(cleanInit);
    } else {
      window.setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open, initialLink, fetchPreview]);

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!joining) onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, joining, onClose]);

  if (!open) return null;

  const handleSubmitPreview = (e: FormEvent) => {
    e.preventDefault();
    if (loadingPreview || joining) return;
    void fetchPreview(linkInput);
  };

  const handleJoinGroup = async () => {
    if (!preview || joining || loadingPreview || isLocked) return;
    const targetLink = (preview.link || normalizeInviteLinkInput(linkInput) || "").trim();
    if (!targetLink) {
      setError(copy.invalidLinkError);
      return;
    }

    const seq = ++joinSeqRef.current;
    setJoining(true);
    setError(null);
    setStatusNotice(null);
    try {
      const res = await bridge.groupLinkJoin(targetLink);
      if (!mountedRef.current || seq !== joinSeqRef.current) return;

      const msg = (res?.message || "").trim();
      const targetGroupId = (res?.group_id || preview.group_id || "").trim();

      if (hasErrorCode(msg, [240]) || /chờ duyệt|pending|approval/i.test(msg)) {
        setStatusNotice({
          tone: "warn",
          text: msg || copy.pendingApprovalNotice,
        });
        return;
      }

      if (hasErrorCode(msg, [178]) || /đã ở trong nhóm|already.*member/i.test(msg)) {
        setPreview((prev) => (prev ? { ...prev, is_member: true } : prev));
        setStatusNotice({
          tone: "success",
          text: msg || copy.alreadyMemberBadge,
          groupId: targetGroupId,
        });
        if (targetGroupId) onJoined?.(targetGroupId);
        return;
      }

      if (res && res.ok === false) {
        if (hasErrorCode(msg, [227, 228])) {
          setError(msg || copy.expiredLinkError);
        } else {
          setError(msg || copy.expiredLinkError);
        }
        return;
      }

      setPreview((prev) => (prev ? { ...prev, is_member: true } : prev));
      setStatusNotice({
        tone: "success",
        text: msg || copy.joinedSuccessNotice,
        groupId: targetGroupId,
      });
      if (targetGroupId) {
        onJoined?.(targetGroupId);
      }
    } catch (err) {
      if (!mountedRef.current || seq !== joinSeqRef.current) return;
      const msg = cleanErrText(err);
      if (hasErrorCode(msg, [240]) || /chờ duyệt|pending|approval/i.test(msg)) {
        setStatusNotice({
          tone: "warn",
          text: msg || copy.pendingApprovalNotice,
        });
      } else if (hasErrorCode(msg, [178]) || /đã ở trong nhóm|already.*member/i.test(msg)) {
        setPreview((prev) => (prev ? { ...prev, is_member: true } : prev));
        setStatusNotice({
          tone: "success",
          text: msg || copy.alreadyMemberBadge,
          groupId: preview.group_id,
        });
      } else if (hasErrorCode(msg, [227, 228])) {
        setError(msg || copy.expiredLinkError);
      } else {
        setError(msg || copy.expiredLinkError);
      }
    } finally {
      if (mountedRef.current && seq === joinSeqRef.current) {
        setJoining(false);
      }
    }
  };

  const handleOpenGroup = (groupId: string) => {
    if (!groupId) return;
    onOpenGroup?.(groupId);
    onClose();
  };

  return (
    <div
      data-testid="join-group-by-link-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!joining) onClose();
      }}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2 font-semibold">
            <Link2 className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="truncate text-[15.5px]">{copy.title}</span>
          </div>
          <button
            type="button"
            disabled={joining}
            onClick={onClose}
            aria-label={copy.closeBtn}
            className="hover-menu rounded-lg p-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 p-5">
          <form onSubmit={handleSubmitPreview} className="space-y-2">
            <label
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.inputLabel}
            </label>
            <div className="flex items-center gap-2">
              <input
                ref={inputRef}
                type="text"
                data-testid="join-group-link-input"
                value={linkInput}
                disabled={joining || isLocked}
                onChange={(e) => {
                  setLinkInput(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!joining) onClose();
                  }
                }}
                placeholder={copy.inputPlaceholder}
                className="min-w-0 flex-1 rounded-xl px-3 py-2 text-sm outline-none disabled:opacity-55"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="submit"
                data-testid="join-group-preview-btn"
                disabled={loadingPreview || joining || isLocked || !linkInput.trim()}
                className="tf-btn inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {loadingPreview ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                <span>{copy.previewBtn}</span>
              </button>
            </div>
            <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {copy.pasteHint}
            </p>
          </form>

          {loadingPreview && (
            <div
              className="flex items-center justify-center gap-2 rounded-xl py-6 text-xs"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
              <span>{copy.loadingPreview}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="join-group-error"
              className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-snug"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}

          {statusNotice && (
            <div
              role="status"
              data-testid="join-group-status"
              className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-snug"
              style={
                statusNotice.tone === "warn"
                  ? {
                      background: "rgba(245, 158, 11, 0.14)",
                      color: "var(--status-warn-text)",
                      border: "1px solid rgba(245, 158, 11, 0.3)",
                    }
                  : {
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }
              }
            >
              {statusNotice.tone === "warn" ? (
                <Clock className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <Check className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span className="min-w-0 flex-1 break-words">{statusNotice.text}</span>
            </div>
          )}

          {!loadingPreview && preview && (
            <div
              data-testid="join-group-preview-card"
              className="space-y-3 rounded-2xl p-4"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-start gap-3">
                <ThreadAvatar
                  avatar={preview.avatar || ""}
                  title={preview.name || preview.group_id}
                  kind="group"
                  size="lg"
                />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-[15px] font-bold leading-snug">
                    {preview.name || preview.group_id}
                  </h3>
                  <div
                    className="mt-1 flex items-center gap-1.5 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Users className="h-3.5 w-3.5 shrink-0" />
                    <span>{copy.membersCount(preview.total_members, preview.has_more_members)}</span>
                  </div>
                  <p
                    className="mt-1.5 line-clamp-3 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {preview.desc?.trim() || copy.noDesc}
                  </p>
                </div>
              </div>

              {preview.is_member && !statusNotice && (
                <div
                  className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>{copy.alreadyMemberBadge}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                {preview.is_member && preview.group_id && onOpenGroup ? (
                  <button
                    type="button"
                    data-testid="join-group-open-btn"
                    onClick={() => handleOpenGroup(preview.group_id)}
                    className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>{copy.openGroupBtn}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="join-group-submit-btn"
                    disabled={joining || isLocked}
                    onClick={() => void handleJoinGroup()}
                    className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    {joining && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{joining ? copy.joiningBtn : copy.joinBtn}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end gap-2 px-5 py-3"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            disabled={joining}
            onClick={onClose}
            className="hover-menu rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-50"
            style={{ background: "var(--bg-surface)" }}
          >
            {copy.closeBtn}
          </button>
        </div>
      </div>
    </div>
  );
}

export default JoinGroupByLinkModal;
