import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Ban,
  Calendar,
  Camera,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  MessageSquare,
  Pencil,
  Phone,
  RefreshCw,
  Send,
  ShieldCheck,
  Undo2,
  User,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { MutualGroupDto, UserProfileDto } from "../types";
import { formatBirthdayDayMonth, parseBirthdayMonthDay } from "../utils/birthdays";
import { copyTextReliable } from "../utils/clipboard";
import { isValidIsoDate, parseSdobToIsoDate } from "../utils/profileDate";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { formatThreadTime } from "../utils/threadState";
import type { TezaPeerDisplayStatus } from "../utils/tezaPresence";
import { RelayImage } from "./RelayImage";
import { TezaPeerBadge } from "./TezaPeerBadge";
import { ThreadAvatar } from "./ThreadAvatar";

export interface UserProfileModalProps {
  userId: string | null;
  isLocked?: boolean;
  initialProfile?: UserProfileDto | null;
  tezaStatus?: TezaPeerDisplayStatus | null;
  variant?: "modal" | "drawer";
  onCloseDrawer?: () => void;
  onOpenMutualGroups?: (userId: string, displayName: string, groups: MutualGroupDto[]) => void;
  onClose: () => void;
  onStartChat: (profile: UserProfileDto) => void;
  onOpenGroup?: (group: { id: string; title: string; avatar: string }) => void;
  onOpenImage: (url: string, title: string) => void;
  onRelationshipChanged?: () => void;
  onProfileUpdated?: (profile: UserProfileDto) => void;
  onAliasUpdated?: (uid: string, nextAlias: string) => void;
}

type PendingRequestState = { kind: "received" | "sent"; message: string } | null;
type ConfirmAction = "unfriend" | "block" | null;
type BusyActionKind =
  | "send"
  | "accept"
  | "reject"
  | "undo"
  | "unfriend"
  | "block"
  | "unblock"
  | "profile_save"
  | "avatar_upload"
  | "alias_save"
  | null;

function cleanError(err: unknown): string {
  return String(err).replace(/^Error:\s*/i, "").trim() || String(err);
}

export function UserProfileModal({
  userId,
  isLocked = false,
  initialProfile = null,
  tezaStatus = null,
  variant = "modal",
  onCloseDrawer,
  onOpenMutualGroups,
  onClose,
  onStartChat,
  onOpenGroup,
  onOpenImage,
  onRelationshipChanged,
  onProfileUpdated,
  onAliasUpdated,
}: UserProfileModalProps) {
  const { lang, t } = useI18n();
  const [profile, setProfile] = useState<UserProfileDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<PendingRequestState>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [greetingText, setGreetingText] = useState("");
  const [selfEditing, setSelfEditing] = useState(false);
  const [aliasEditing, setAliasEditing] = useState(false);
  const [aliasDraft, setAliasDraft] = useState("");
  const [editName, setEditName] = useState("");
  const [editGender, setEditGender] = useState<0 | 1>(0);
  const [editDob, setEditDob] = useState("");
  const [editStatus, setEditStatus] = useState("");
  const [actionBusyKind, setActionBusyKind] = useState<BusyActionKind>(null);
  const actionBusy = actionBusyKind !== null;
  const [birthdayNoteEditing, setBirthdayNoteEditing] = useState(false);
  const [birthdayNoteDraft, setBirthdayNoteDraft] = useState("");
  const [birthdayNoteSaved, setBirthdayNoteSaved] = useState("");
  const [birthdayNoteSaving, setBirthdayNoteSaving] = useState(false);

  useEffect(() => {
    setBirthdayNoteEditing(false);
    if (!profile || profile.is_self) {
      setBirthdayNoteSaved("");
      return;
    }
    let cancelled = false;
    void bridge
      .birthdayListNotes()
      .then((notes) => {
        if (cancelled) return;
        const found = notes.find((n) => n.thread_id === profile.uid);
        setBirthdayNoteSaved(found?.birthday_md ?? "");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [profile?.uid, profile?.is_self]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const copiedPhoneTimerRef = useRef<number | null>(null);
  const relationshipMutatedRef = useRef(false);
  const mountedRef = useRef(true);
  const activeUserIdRef = useRef<string | null>(userId);
  activeUserIdRef.current = userId;
  const onProfileUpdatedRef = useRef(onProfileUpdated);
  onProfileUpdatedRef.current = onProfileUpdated;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      if (copiedPhoneTimerRef.current !== null) {
        window.clearTimeout(copiedPhoneTimerRef.current);
        copiedPhoneTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!userId || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        if (document.querySelector("[data-teza-lightbox]")) return;
        if (variant === "drawer" && document.querySelector("[data-teza-floating-popup]")) return;
        e.preventDefault();
        e.stopPropagation();
        if (actionBusy) return;
        if (confirmAction !== null) {
          setConfirmAction(null);
        } else if (addFormOpen) {
          setAddFormOpen(false);
        } else if (aliasEditing) {
          setAliasEditing(false);
          setActionError(null);
        } else if (selfEditing) {
          setSelfEditing(false);
          setActionError(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    userId,
    isLocked,
    variant,
    actionBusy,
    confirmAction,
    addFormOpen,
    aliasEditing,
    selfEditing,
    onClose,
  ]);

  useEffect(() => {
    if (!userId) {
      setProfile(null);
      setError(null);
      setPendingRequest(null);
      setConfirmAction(null);
      setAddFormOpen(false);
      setSelfEditing(false);
      setAliasEditing(false);
      setAliasDraft("");
      setGreetingText("");
      setActionBusyKind(null);
      setActionError(null);
      setActionNotice(null);
      relationshipMutatedRef.current = false;
      return;
    }

    let cancelled = false;
    relationshipMutatedRef.current = false;
    setError(null);
    setCopied(false);
    setCopiedPhone(false);
    setPendingRequest(null);
    setConfirmAction(null);
    setAddFormOpen(false);
    setSelfEditing(false);
    setAliasEditing(false);
    setAliasDraft("");
    setGreetingText("");
    setActionBusyKind(null);
    setActionError(null);
    setActionNotice(null);

    const hasInitial = Boolean(initialProfile && initialProfile.uid === userId);
    if (hasInitial && initialProfile) {
      setProfile(initialProfile);
      setLoading(false);
    } else {
      setProfile(null);
      setLoading(true);
    }

    void bridge
      .getUserProfile(userId)
      .then((res) => {
        if (cancelled) return;
        setProfile((prev) => {
          if (relationshipMutatedRef.current && prev && prev.uid === res.uid) {
            return {
              ...res,
              is_friend: prev.is_friend,
              is_blocked: prev.is_blocked,
            };
          }
          return res;
        });
        if (res.is_self) {
          onProfileUpdatedRef.current?.(res);
        }
      })
      .catch((err) => {
        if (!cancelled && !hasInitial) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    if (!(hasInitial && initialProfile?.is_self)) {
      void bridge
        .friendListRequests()
        .then((list) => {
          if (cancelled || relationshipMutatedRef.current) return;
          const incoming = list.received.find((r) => r.user_id === userId);
          if (incoming) {
            setPendingRequest({ kind: "received", message: incoming.message || "" });
            return;
          }
          const outgoing = list.sent.find((r) => r.user_id === userId);
          if (outgoing) {
            setPendingRequest({ kind: "sent", message: outgoing.message || "" });
            return;
          }
          setPendingRequest(null);
        })
        .catch(() => {
        });
    }

    return () => {
      cancelled = true;
    };
  }, [userId, initialProfile]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void bridge
      .onProfileUpdated((updated) => {
        if (cancelled || !mountedRef.current) return;
        setProfile((prev) => {
          if (!prev || (!prev.is_self && prev.uid !== updated.uid)) return prev;
          return {
            ...prev,
            ...updated,
            display_name: updated.display_name || prev.display_name,
            account_name: updated.account_name || prev.account_name,
            avatar: updated.avatar || prev.avatar,
            cover: updated.cover || prev.cover,
            status: updated.status || prev.status,
            sdob: updated.sdob || prev.sdob,
            phone_number: updated.phone_number || prev.phone_number,
            is_self: prev.is_self || updated.is_self,
          };
        });
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [userId]);

  if (!userId) return null;

  const genderLabel =
    profile?.gender === 0 ? t("genderMale") : profile?.gender === 1 ? t("genderFemale") : null;

  const handleCopyUid = () => {
    const uid = profile?.uid || userId;
    void copyTextReliable(uid).catch(() => undefined);
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1500);
  };

  const handleCopyPhone = (phone: string) => {
    void copyTextReliable(phone).catch(() => undefined);
    setCopiedPhone(true);
    if (copiedPhoneTimerRef.current !== null) {
      window.clearTimeout(copiedPhoneTimerRef.current);
    }
    copiedPhoneTimerRef.current = window.setTimeout(() => {
      copiedPhoneTimerRef.current = null;
      setCopiedPhone(false);
    }, 1500);
  };

  const mutualGroups = profile?.mutual_groups ?? [];
  const msgCount = profile?.local_message_count ?? 0;
  const mediaCount = profile?.local_media_count ?? 0;
  const lastInteractionTs = profile?.last_interaction_ts ?? 0;

  const handleSendFriendRequest = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    const msg = greetingText.trim() || t("friendRequestDefaultGreeting");
    setActionBusyKind("send");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendSendRequest(targetUid, msg);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendRequestSendBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setAddFormOpen(false);
      if (res.already_friends) {
        setProfile((prev) => (prev && prev.uid === targetUid ? { ...prev, is_friend: true } : prev));
        setPendingRequest(null);
        setActionNotice(t("friendAlreadyFriends"));
      } else if (res.auto_accepted) {
        setProfile((prev) => (prev && prev.uid === targetUid ? { ...prev, is_friend: true } : prev));
        setPendingRequest(null);
        setActionNotice(t("friendRequestAutoAccepted"));
      } else {
        setPendingRequest({ kind: "sent", message: msg });
        setActionNotice(t("friendRequestSentSuccess"));
      }
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleAcceptRequest = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    const targetName = profile.display_name;
    setActionBusyKind("accept");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendAcceptRequest(targetUid);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendRequestAcceptBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setProfile((prev) => (prev && prev.uid === targetUid ? { ...prev, is_friend: true } : prev));
      setPendingRequest(null);
      setActionNotice(t("friendAcceptedSuccess", { name: targetName }));
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleRejectRequest = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    setActionBusyKind("reject");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendRejectRequest(targetUid);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendRequestRejectBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setPendingRequest(null);
      setActionNotice(t("friendRejectedSuccess"));
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleUndoRequest = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    setActionBusyKind("undo");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendUndoRequest(targetUid);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendRequestUndoBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setPendingRequest(null);
      setActionNotice(t("friendUndoneSuccess"));
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleConfirmUnfriend = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    const targetName = profile.display_name;
    setActionBusyKind("unfriend");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendRemove(targetUid);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendUnfriendBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setProfile((prev) => (prev && prev.uid === targetUid ? { ...prev, is_friend: false } : prev));
      setPendingRequest(null);
      setConfirmAction(null);
      setActionNotice(t("friendUnfriendSuccess", { name: targetName }));
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleConfirmBlock = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    const targetName = profile.display_name;
    setActionBusyKind("block");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendBlockUser(targetUid);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendBlockBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setProfile((prev) => (prev && prev.uid === targetUid ? { ...prev, is_blocked: true } : prev));
      setConfirmAction(null);
      setActionNotice(t("friendBlockedSuccess", { name: targetName }));
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleUnblock = async () => {
    if (!profile || profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    const targetName = profile.display_name;
    setActionBusyKind("unblock");
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await bridge.friendUnblockUser(targetUid);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      if (!res.ok) {
        setActionError(res.message || t("friendUnblockBtn"));
        return;
      }
      relationshipMutatedRef.current = true;
      setProfile((prev) => (prev && prev.uid === targetUid ? { ...prev, is_blocked: false } : prev));
      setConfirmAction(null);
      setActionNotice(t("friendUnblockedSuccess", { name: targetName }));
      onRelationshipChanged?.();
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const openSelfEdit = () => {
    if (!profile || !profile.is_self || actionBusy) return;
    setEditName(profile.display_name || "");
    setEditGender(profile.gender === 1 ? 1 : 0);
    setEditDob(parseSdobToIsoDate(profile.sdob));
    setEditStatus(profile.status || "");
    setActionError(null);
    setActionNotice(null);
    setSelfEditing(true);
  };

  const handleUploadSelfAvatar = async () => {
    if (!profile || !profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    setActionError(null);
    setActionNotice(null);
    try {
      const picked = await bridge.pickImageFile(t("profileEditChangeAvatarTitle"));
      if (!picked || !mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionBusyKind("avatar_upload");
      const updated = await bridge.profileUploadAvatar(picked);
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      const merged: UserProfileDto = { ...profile, ...updated, is_self: true };
      setProfile(merged);
      setActionNotice(t("profileEditAvatarSavedSuccess"));
      onProfileUpdated?.(merged);
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleSaveSelfProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !profile.is_self || actionBusy) return;
    const targetUid = profile.uid;
    const cleanName = editName.trim();
    const cleanDob = editDob.trim();
    const cleanStatus = editStatus.trim();
    const initialDob = parseSdobToIsoDate(profile.sdob);
    const initialGender: 0 | 1 = profile.gender === 1 ? 1 : 0;

    if (!cleanName) {
      setActionError(t("profileEditErrEmptyName"));
      return;
    }

    const coreChanged =
      cleanName !== (profile.display_name || "").trim() ||
      editGender !== initialGender ||
      cleanDob !== initialDob;
    const statusChanged = cleanStatus !== (profile.status || "").trim();

    if ((coreChanged || !statusChanged) && !isValidIsoDate(cleanDob)) {
      setActionError(t("profileEditErrInvalidDob"));
      return;
    }

    setActionBusyKind("profile_save");
    setActionError(null);
    setActionNotice(null);
    try {
      let latest: UserProfileDto = profile;
      if (coreChanged || !statusChanged) {
        const res = await bridge.profileUpdate(cleanName, editGender, cleanDob);
        if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
        latest = { ...latest, ...res, is_self: true };
      }
      if (statusChanged) {
        const resStatus = await bridge.profileUpdateStatus(cleanStatus);
        if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
        latest = { ...latest, ...resStatus, is_self: true };
      }
      setProfile(latest);
      setSelfEditing(false);
      setActionNotice(t("profileEditSavedSuccess"));
      onProfileUpdated?.(latest);
    } catch (err) {
      if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
      setActionError(cleanError(err));
    } finally {
      if (mountedRef.current && activeUserIdRef.current === targetUid) {
        setActionBusyKind(null);
      }
    }
  };

  const handleRequestClose = () => {
    if (actionBusy) return;
    onClose();
  };

  const isDrawer = variant === "drawer";

  const bodyContent = (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={`relative z-0 w-full overflow-hidden ${isDrawer ? "h-24 rounded-xl" : "h-32"}`}
        style={{
          background: "linear-gradient(135deg, rgba(56,189,248,0.35), rgba(99,102,241,0.35))",
        }}
      >
            {profile?.cover && /^https?:\/\//i.test(profile.cover) && (
              <button
                type="button"
                onClick={() => onOpenImage(profile.cover, profile.display_name)}
                title={t("viewCoverTitle")}
                className="block h-full w-full"
              >
                <RelayImage
                  src={profile.cover}
                  alt={t("viewCoverTitle")}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover transition hover:brightness-95"
                />
              </button>
            )}
          </div>

          <div className={isDrawer ? "px-1 pb-4" : "px-5 pb-5"}>
            <div className="relative z-10 -mt-10 flex items-end justify-between">
            <div className="relative z-10">
              <button
                type="button"
                disabled={!profile?.avatar || !/^(?:https?:\/\/|data:image\/)/i.test(profile.avatar)}
                onClick={() => {
                  if (profile?.avatar && /^(?:https?:\/\/|data:image\/)/i.test(profile.avatar)) {
                    onOpenImage(profile.avatar, profile.display_name);
                  }
                }}
                className="relative block rounded-full p-0.5 ring-4 shadow-md"
                style={{
                  background: "var(--bg-panel-solid)",
                  ["--tw-ring-color" as string]: "var(--bg-panel-solid)",
                }}
                title={profile?.avatar ? t("viewAvatarTitle") : undefined}
              >
                <ThreadAvatar
                  avatar={profile?.avatar || ""}
                  title={profile?.display_name || userId}
                  kind="direct"
                  size="xl"
                  userId={!profile?.is_self ? userId : undefined}
                  tezaStatus={!profile?.is_self ? tezaStatus : null}
                />
                {actionBusyKind === "avatar_upload" && (
                  <span
                    className="absolute inset-0 flex items-center justify-center rounded-full bg-black/55 text-white"
                    title={t("profileEditAvatarUploading")}
                  >
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </span>
                )}
              </button>
              {profile?.is_self && (
                <button
                  type="button"
                  data-testid="self-profile-avatar-upload-btn"
                  disabled={actionBusy}
                  onClick={() => void handleUploadSelfAvatar()}
                  title={t("profileEditChangeAvatarTitle")}
                  aria-label={t("profileEditChangeAvatarTitle")}
                  className="absolute -bottom-0.5 -right-0.5 z-20 flex h-7 w-7 items-center justify-center rounded-full shadow-md transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-50"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                    border: "2px solid var(--bg-panel-solid)",
                  }}
                >
                  {actionBusyKind === "avatar_upload" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
            </div>

            {profile && (
              <div className="relative z-10 mb-1 flex flex-wrap items-center justify-end gap-1.5">
                {profile.is_self && (
                  <button
                    type="button"
                    data-testid="self-profile-edit-toggle-btn"
                    disabled={actionBusy}
                    onClick={() => {
                      if (selfEditing) {
                        setSelfEditing(false);
                        setActionError(null);
                      } else {
                        openSelfEdit();
                      }
                    }}
                    className="hover-menu inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50"
                    style={{
                      background: selfEditing ? "var(--accent)" : "var(--accent-soft)",
                      color: selfEditing ? "var(--text-on-accent)" : "var(--accent)",
                    }}
                  >
                    <Pencil className="h-3 w-3" />
                    <span>{selfEditing ? t("profileEditCancelBtn") : t("profileEditBtn")}</span>
                  </button>
                )}
                {!profile.is_self && profile.is_blocked === true && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                    }}
                  >
                    <Ban className="h-3 w-3" />
                    <span>{t("friendBlockedBadge")}</span>
                  </span>
                )}
                {!profile.is_self && !profile.is_friend && pendingRequest?.kind === "received" && (
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    {t("friendRequestReceivedBadge")}
                  </span>
                )}
                {!profile.is_self && !profile.is_friend && pendingRequest?.kind === "sent" && (
                  <span
                    className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium"
                    style={{ color: "var(--status-success-text)" }}
                  >
                    {t("friendRequestSentBadge")}
                  </span>
                )}
                <span
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    color: profile.is_self
                      ? "var(--accent)"
                      : profile.is_friend
                        ? "var(--status-success-text)"
                        : "var(--text-secondary)",
                  }}
                >
                  {profile.is_self
                    ? t("badgeSelfAccount")
                    : profile.is_friend === true
                      ? t("badgeFriend")
                      : profile.is_friend === false
                        ? t("badgeStranger")
                        : t("badgeAccount")}
                </span>
                {!profile.is_self && tezaStatus && (
                  <TezaPeerBadge status={tezaStatus} size="sm" />
                )}
              </div>
            )}
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-[13px]" style={{ color: "var(--text-secondary)" }}>
              <RefreshCw className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
              <span>{t("lookingUpProfile")}</span>
            </div>
          ) : error ? (
            <div
              className="mt-4 rounded-xl p-3 text-[13px]"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              {error}
            </div>
          ) : (
            profile && (
              <>
                {profile.is_self && actionError && (
                  <div
                    role="alert"
                    className="mt-3 rounded-xl px-3 py-2 text-xs"
                    style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                  >
                    {actionError}
                  </div>
                )}
                {profile.is_self && actionNotice && (
                  <div
                    className="mt-3 rounded-xl bg-emerald-500/15 px-3 py-2 text-xs"
                    style={{ color: "var(--status-success-text)" }}
                  >
                    {actionNotice}
                  </div>
                )}

                {profile.is_self && selfEditing ? (
                  <form
                    data-testid="self-profile-edit-form"
                    onSubmit={(e) => void handleSaveSelfProfile(e)}
                    className="mt-3 space-y-3 rounded-xl p-3.5"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div>
                      <label
                        className="mb-1 block text-xs font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("profileEditDisplayNameLabel")}
                      </label>
                      <input
                        type="text"
                        data-testid="self-profile-name-input"
                        value={editName}
                        maxLength={60}
                        disabled={actionBusy}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder={t("profileEditDisplayNamePlaceholder")}
                        className="w-full rounded-xl px-3 py-2 text-[13.5px] outline-none"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label
                          className="mb-1 block text-xs font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("profileEditGenderLabel")}
                        </label>
                        <div
                          className="grid grid-cols-2 gap-1 rounded-xl p-1"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          {(
                            [
                              { value: 0 as const, label: t("genderMale") },
                              { value: 1 as const, label: t("genderFemale") },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={actionBusy}
                              onClick={() => setEditGender(opt.value)}
                              className="rounded-lg py-1.5 text-xs font-semibold transition"
                              style={{
                                background:
                                  editGender === opt.value ? "var(--accent)" : "transparent",
                                color:
                                  editGender === opt.value
                                    ? "var(--text-on-accent)"
                                    : "var(--text-secondary)",
                              }}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label
                          className="mb-1 block text-xs font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("profileEditDobLabel")}
                        </label>
                        <input
                          type="date"
                          data-testid="self-profile-dob-input"
                          value={editDob}
                          disabled={actionBusy}
                          onChange={(e) => setEditDob(e.target.value)}
                          className="w-full rounded-xl px-2.5 py-2 text-xs outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        className="mb-1 block text-xs font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("profileEditStatusLabel")}
                      </label>
                      <textarea
                        rows={2}
                        maxLength={200}
                        data-testid="self-profile-status-input"
                        value={editStatus}
                        disabled={actionBusy}
                        onChange={(e) => setEditStatus(e.target.value)}
                        placeholder={t("profileEditStatusPlaceholder")}
                        className="w-full resize-none rounded-xl px-3 py-2 text-xs leading-relaxed outline-none"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => {
                          setSelfEditing(false);
                          setActionError(null);
                        }}
                        className="hover-menu rounded-xl px-3.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {t("profileEditCancelBtn")}
                      </button>
                      <button
                        type="submit"
                        data-testid="self-profile-save-btn"
                        disabled={actionBusy}
                        className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        {actionBusyKind === "profile_save" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {actionBusyKind === "profile_save"
                            ? t("profileEditSavingBtn")
                            : t("profileEditSaveBtn")}
                        </span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="mt-3">
                    {aliasEditing && !profile.is_self ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (actionBusy) return;
                          const targetUid = profile.uid;
                          const nextAlias = aliasDraft.trim();
                          setActionBusyKind("alias_save");
                          setActionError(null);
                          setActionNotice(null);
                          void bridge
                            .setContactAlias(targetUid, nextAlias)
                            .then(() => {
                              if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
                              setAliasEditing(false);
                              setProfile((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      display_name: nextAlias || prev.account_name || prev.display_name,
                                    }
                                  : prev,
                              );
                              setActionNotice(
                                nextAlias ? t("contactAliasSaved") : t("contactAliasCleared"),
                              );
                              onAliasUpdated?.(targetUid, nextAlias);
                            })
                            .catch((err) => {
                              if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
                              setActionError(cleanError(err));
                            })
                            .finally(() => {
                              if (mountedRef.current && activeUserIdRef.current === targetUid) {
                                setActionBusyKind(null);
                              }
                            });
                        }}
                        className="space-y-2 rounded-xl p-2.5"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="text-[11.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                          {t("contactAliasEditBtn")}
                        </div>
                        <input
                          type="text"
                          autoFocus
                          maxLength={60}
                          disabled={actionBusy}
                          value={aliasDraft}
                          onChange={(e) => setAliasDraft(e.target.value)}
                          placeholder={t("contactAliasPlaceholder")}
                          data-testid="profile-alias-input"
                          className="w-full rounded-lg px-2.5 py-1.5 text-[13px] outline-none"
                          style={{
                            background: "var(--bg-panel-solid)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          {profile.account_name && profile.display_name !== profile.account_name && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => {
                                if (actionBusy) return;
                                const targetUid = profile.uid;
                                setActionBusyKind("alias_save");
                                setActionError(null);
                                void bridge
                                  .setContactAlias(targetUid, "")
                                  .then(() => {
                                    if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
                                    setAliasEditing(false);
                                    setAliasDraft("");
                                    setProfile((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            display_name: prev.account_name || prev.display_name,
                                          }
                                        : prev,
                                    );
                                    setActionNotice(t("contactAliasCleared"));
                                    onAliasUpdated?.(targetUid, "");
                                  })
                                  .catch((err) => {
                                    if (!mountedRef.current || activeUserIdRef.current !== targetUid) return;
                                    setActionError(cleanError(err));
                                  })
                                  .finally(() => {
                                    if (mountedRef.current && activeUserIdRef.current === targetUid) {
                                      setActionBusyKind(null);
                                    }
                                  });
                              }}
                              className="hover-menu mr-auto rounded-lg px-2 py-1 text-[11.5px] font-medium"
                              style={{ color: "var(--danger-text)" }}
                            >
                              {t("contactAliasClearBtn")}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => {
                              setAliasEditing(false);
                              setActionError(null);
                            }}
                            className="hover-menu rounded-lg px-2.5 py-1 text-[11.5px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {t("cancel")}
                          </button>
                          <button
                            type="submit"
                            disabled={actionBusy}
                            data-testid="profile-alias-save-btn"
                            className="tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold disabled:opacity-50"
                          >
                            {t("save")}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <h3 className="selectable-text min-w-0 truncate text-[17px] font-bold">
                          {profile.display_name}
                        </h3>
                        {!profile.is_self && (
                          <button
                            type="button"
                            data-testid="profile-alias-edit-btn"
                            title={t("contactAliasEditBtn")}
                            aria-label={t("contactAliasEditBtn")}
                            onClick={() => {
                              setAliasDraft(
                                profile.account_name && profile.display_name !== profile.account_name
                                  ? profile.display_name
                                  : "",
                              );
                              setAliasEditing(true);
                              setActionError(null);
                              setActionNotice(null);
                            }}
                            className="hover-menu shrink-0 rounded-lg p-1 transition opacity-75 hover:opacity-100"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                    {profile.account_name && profile.account_name !== profile.display_name && (
                      <div className="selectable-text text-[13px]" style={{ color: "var(--text-secondary)" }}>
                        {t("originalNameLabel", { name: profile.account_name })}
                      </div>
                    )}
                    {profile.status && (
                      <p
                        className="selectable-text mt-2 rounded-xl px-3 py-2 text-[13px] italic"
                        style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                      >
                        "{profile.status}"
                      </p>
                    )}
                  </div>
                )}

                <div
                  className="selectable-text mt-4 space-y-2 rounded-xl p-3 text-[13px]"
                  style={{ background: "var(--bg-surface)" }}
                >
                  {genderLabel && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                        <User className="h-3.5 w-3.5" /> {t("genderLabel")}
                      </span>
                      <span className="font-medium">{genderLabel}</span>
                    </div>
                  )}
                  {profile.sdob && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                        <Calendar className="h-3.5 w-3.5" /> {t("dobLabel")}
                      </span>
                      <span className="font-medium">{profile.sdob}</span>
                    </div>
                  )}
                  {!profile.is_self && (
                    <div className="space-y-1.5 border-t pt-2" style={{ borderColor: "var(--border-subtle)" }}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                          <Calendar className="h-3.5 w-3.5" />
                          {lang === "en" ? "Birthday reminder" : lang === "ko" ? "생일 알림" : "Ghi chú sinh nhật"}
                        </span>
                        {!birthdayNoteEditing ? (
                          <button
                            type="button"
                            onClick={() => {
                              setBirthdayNoteDraft(birthdayNoteSaved || profile.sdob || "");
                              setBirthdayNoteEditing(true);
                            }}
                            className="text-xs font-medium hover:underline"
                            style={{ color: "var(--accent)" }}
                          >
                            {birthdayNoteSaved
                              ? birthdayNoteSaved
                              : lang === "en"
                                ? "Set DD/MM"
                                : lang === "ko"
                                  ? "월/일 설정"
                                  : "Thêm ngày/tháng"}
                          </button>
                        ) : (
                          <div className="flex items-center gap-1">
                            <input
                              value={birthdayNoteDraft}
                              onChange={(e) => setBirthdayNoteDraft(e.target.value)}
                              placeholder="DD/MM"
                              className="w-20 rounded-lg px-2 py-0.5 text-xs outline-none"
                              style={{
                                background: "var(--bg-stage)",
                                border: "1px solid var(--border-subtle)",
                              }}
                            />
                            <button
                              type="button"
                              disabled={birthdayNoteSaving}
                              onClick={() => {
                                const clean = birthdayNoteDraft.trim();
                                let normalized = "";
                                if (clean) {
                                  const parsed = parseBirthdayMonthDay(clean);
                                  if (!parsed) {
                                    setActionError(
                                      lang === "en"
                                        ? "Please enter a valid date (DD/MM, e.g. 15/05)."
                                        : lang === "ko"
                                          ? "올바른 날짜 형식으로 입력하세요 (DD/MM, 예: 15/05)."
                                          : "Nhập đúng định dạng DD/MM (ví dụ 15/05).",
                                    );
                                    return;
                                  }
                                  normalized = formatBirthdayDayMonth(parsed);
                                }
                                setActionError("");
                                setBirthdayNoteSaving(true);
                                void bridge
                                  .birthdaySetNote(profile.uid, normalized, "")
                                  .then(() => {
                                    setBirthdayNoteSaved(normalized);
                                    setBirthdayNoteEditing(false);
                                    window.dispatchEvent(new Event("teza:birthdays-changed"));
                                    setActionNotice(
                                      normalized
                                        ? lang === "en"
                                          ? "Saved birthday reminder."
                                          : lang === "ko"
                                            ? "생일 알림이 저장되었습니다."
                                            : "Đã lưu ghi chú sinh nhật."
                                        : lang === "en"
                                          ? "Removed birthday reminder."
                                          : lang === "ko"
                                            ? "생일 알림이 삭제되었습니다."
                                            : "Đã xóa ghi chú sinh nhật.",
                                    );
                                  })
                                  .catch((err) => setActionError(String(err)))
                                  .finally(() => setBirthdayNoteSaving(false));
                              }}
                              className="rounded-lg px-2 py-0.5 text-xs font-semibold"
                              style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
                            >
                              {t("save")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setBirthdayNoteEditing(false)}
                              className="rounded-lg px-1.5 py-0.5 text-xs"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("cancel")}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {profile.phone_number && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                        <Phone className="h-3.5 w-3.5" /> {t("phoneLabel")}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyPhone(profile.phone_number)}
                        title={t("copyPhoneTitle")}
                        className="flex items-center gap-1 font-medium hover:opacity-80"
                      >
                        <span>{profile.phone_number}</span>
                        {copiedPhone ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 opacity-60" />
                        )}
                      </button>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <span style={{ color: "var(--text-secondary)" }}>UID</span>
                    <button
                      type="button"
                      onClick={handleCopyUid}
                      className="flex items-center gap-1 font-mono text-xs hover:opacity-80"
                      title={t("copyUidTitle")}
                    >
                      <span>{profile.uid}</span>
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 opacity-70" />
                      )}
                    </button>
                  </div>
                </div>

                {!profile.is_self && (msgCount > 0 || mediaCount > 0 || lastInteractionTs > 0) && (
                  <div
                    className="mt-3 grid grid-cols-3 gap-2 rounded-xl p-2.5 text-center text-xs"
                    style={{ background: "var(--bg-surface)" }}
                  >
                    <div>
                      <div className="flex items-center justify-center gap-1 font-semibold" style={{ color: "var(--accent)" }}>
                        <MessageCircle className="h-3.5 w-3.5" />
                        <span>{msgCount}</span>
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {t("statsSavedMsgs")}
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-center gap-1 font-semibold" style={{ color: "var(--accent)" }}>
                        <ImageIcon className="h-3.5 w-3.5" />
                        <span>{mediaCount}</span>
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {t("statsMediaFiles")}
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-center gap-1 font-semibold" style={{ color: "var(--accent)" }}>
                        <Clock className="h-3.5 w-3.5" />
                        <span className="truncate">
                          {lastInteractionTs > 0 ? formatThreadTime(lastInteractionTs, lang) : "—"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {t("statsRecent")}
                      </div>
                    </div>
                  </div>
                )}

                {!profile.is_self && (
                  <div
                    className="mt-3 rounded-xl p-3"
                    style={{ background: "var(--bg-surface)" }}
                  >
                    <div
                      className="mb-2 flex items-center justify-between gap-1.5 text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span className="flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5" />
                        <span>{t("mutualGroupsLabel", { count: mutualGroups.length })}</span>
                      </span>
                      {onOpenMutualGroups && mutualGroups.length > 0 && (
                        <button
                          type="button"
                          data-testid="drawer-open-mutual-groups-btn"
                          onClick={() =>
                            onOpenMutualGroups(
                              profile.uid,
                              profile.display_name || userId,
                              mutualGroups,
                            )
                          }
                          className="inline-flex items-center gap-0.5 text-[11px] font-medium hover:underline"
                          style={{ color: "var(--accent)" }}
                        >
                          <span>{t("drawerViewAllMutualGroups")}</span>
                          <ChevronRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {mutualGroups.length === 0 ? (
                      <div className="text-xs opacity-65">{t("noMutualGroups")}</div>
                    ) : (
                      <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
                        {mutualGroups.map((g) => (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() => {
                              if (onOpenGroup) {
                                onOpenGroup({ id: g.id, title: g.title, avatar: g.avatar });
                                onClose();
                              }
                            }}
                            className="hover-menu flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition"
                          >
                            <ThreadAvatar avatar={g.avatar} title={g.title} kind="group" size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium">{g.title}</div>
                              {g.total_members !== null && (
                                <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                                  {t("groupMembersCount", { count: g.total_members })}
                                </div>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {!profile.is_self && (
                  <div className="mt-4 space-y-2.5">
                    {actionError && (
                      <div
                        role="alert"
                        className="rounded-xl px-3 py-2 text-xs"
                        style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                      >
                        {actionError}
                      </div>
                    )}

                    {actionNotice && (
                      <div
                        className="rounded-xl bg-emerald-500/15 px-3 py-2 text-xs"
                        style={{ color: "var(--status-success-text)" }}
                      >
                        {actionNotice}
                      </div>
                    )}

                    {!profile.is_friend && pendingRequest?.kind === "received" && (
                      <div
                        className="space-y-2 rounded-xl p-3"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="text-xs font-semibold" style={{ color: "var(--accent)" }}>
                          {t("friendRequestReceivedBadge")}
                        </div>
                        {pendingRequest.message.trim() && (
                          <p
                            className="selectable-text wrap-anywhere rounded-lg px-2.5 py-1.5 text-xs"
                            style={{
                              background: "var(--bg-sidebar)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {pendingRequest.message.trim()}
                          </p>
                        )}
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleAcceptRequest()}
                            className="tf-btn flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
                          >
                            {actionBusyKind === "accept" ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            <span>{t("friendRequestAcceptBtn")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleRejectRequest()}
                            className="hover-menu flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition disabled:opacity-50"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--danger-text)",
                            }}
                          >
                            {actionBusyKind === "reject" ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <X className="h-3.5 w-3.5" />
                            )}
                            <span>{t("friendRequestRejectBtn")}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        onStartChat(profile);
                        onClose();
                      }}
                      className="tf-btn flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-semibold"
                    >
                      <MessageSquare className="h-4 w-4" /> {t("startChatNowBtn")}
                    </button>

                    <div
                      className={
                        !profile.is_friend && pendingRequest?.kind === "received"
                          ? "grid grid-cols-1 gap-2"
                          : "grid grid-cols-2 gap-2"
                      }
                    >
                      {profile.is_friend === true ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => {
                            setAddFormOpen(false);
                            setActionError(null);
                            setConfirmAction((prev) => (prev === "unfriend" ? null : "unfriend"));
                          }}
                          className="hover-menu flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                          style={{
                            background:
                              confirmAction === "unfriend"
                                ? "var(--danger-bg)"
                                : "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--danger-text)",
                          }}
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                          <span>{t("friendUnfriendBtn")}</span>
                        </button>
                      ) : pendingRequest?.kind === "sent" ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleUndoRequest()}
                          className="hover-menu flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {actionBusyKind === "undo" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Undo2 className="h-3.5 w-3.5" />
                          )}
                          <span>{t("friendRequestUndoBtn")}</span>
                        </button>
                      ) : pendingRequest?.kind === "received" ? null : (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => {
                            setConfirmAction(null);
                            setActionError(null);
                            setAddFormOpen((prev) => {
                              const next = !prev;
                              if (next && !greetingText.trim()) {
                                setGreetingText(t("friendRequestDefaultGreeting"));
                              }
                              return next;
                            });
                          }}
                          className="hover-menu flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                          style={{
                            background: addFormOpen ? "var(--accent-soft)" : "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--accent)",
                          }}
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>{t("friendAddBtn")}</span>
                        </button>
                      )}

                      {profile.is_blocked === true ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleUnblock()}
                          className="hover-menu flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--status-success-text)",
                          }}
                        >
                          {actionBusyKind === "unblock" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          )}
                          <span>{t("friendUnblockBtn")}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => {
                            setAddFormOpen(false);
                            setActionError(null);
                            setConfirmAction((prev) => (prev === "block" ? null : "block"));
                          }}
                          className="hover-menu flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                          style={{
                            background:
                              confirmAction === "block"
                                ? "var(--danger-bg)"
                                : "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--danger-text)",
                          }}
                        >
                          <Ban className="h-3.5 w-3.5" />
                          <span>{t("friendBlockBtn")}</span>
                        </button>
                      )}
                    </div>

                    {addFormOpen && !profile.is_friend && (
                      <div
                        className="space-y-2 rounded-xl p-3"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <textarea
                          rows={2}
                          maxLength={150}
                          value={greetingText}
                          onChange={(e) => setGreetingText(e.target.value)}
                          placeholder={t("friendRequestMessagePlaceholder")}
                          className="w-full resize-none rounded-xl px-3 py-2 text-xs outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => setAddFormOpen(false)}
                            className="hover-menu rounded-xl px-3 py-1.5 text-xs font-medium"
                            style={{ background: "var(--bg-sidebar)" }}
                          >
                            {t("socialCancelBtn")}
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleSendFriendRequest()}
                            className="tf-btn flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                          >
                            {actionBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            <span>{t("friendRequestSendBtn")}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {confirmAction && (
                      <div
                        className="space-y-2.5 rounded-xl p-3"
                        style={{
                          background: "var(--danger-bg)",
                          border: "1px solid rgba(239, 68, 68, 0.35)",
                        }}
                      >
                        <div
                          className="text-xs font-semibold"
                          style={{ color: "var(--danger-text)" }}
                        >
                          {confirmAction === "unfriend"
                            ? t("friendUnfriendConfirmTitle")
                            : t("friendBlockConfirmTitle")}
                        </div>
                        <p className="text-xs leading-relaxed" style={{ color: "var(--text-primary)" }}>
                          {confirmAction === "unfriend"
                            ? t("friendUnfriendConfirmDesc", { name: profile.display_name })
                            : t("friendBlockConfirmDesc", { name: profile.display_name })}
                        </p>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => setConfirmAction(null)}
                            className="hover-menu rounded-xl px-3 py-1.5 text-xs font-medium"
                            style={{
                              background: "var(--bg-sidebar)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {t("socialCancelBtn")}
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              void (confirmAction === "unfriend"
                                ? handleConfirmUnfriend()
                                : handleConfirmBlock())
                            }
                            className="flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                          >
                            {actionBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{t("socialConfirmActionBtn")}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )
          )}
          </div>
        </div>
  );

  if (isDrawer) {
    return (
      <div
        data-testid="drawer-profile-view"
        className="teza-anim-slide-right flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div
          className="mb-3 flex shrink-0 items-center justify-between gap-2 pb-2.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            data-testid="drawer-stack-back-btn"
            disabled={actionBusy}
            onClick={handleRequestClose}
            className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold transition disabled:opacity-45"
            style={{ color: "var(--text-primary)" }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t("drawerBackBtn")}</span>
          </button>
          <span
            className="truncate text-[12px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("drawerProfileHeader")}
          </span>
          {onCloseDrawer ? (
            <button
              type="button"
              onClick={onCloseDrawer}
              className="rounded-lg p-1 hover:bg-white/10"
              style={{ color: "var(--text-secondary)" }}
              title={t("close")}
            >
              <X className="h-4 w-4" />
            </button>
          ) : (
            <span className="w-6" />
          )}
        </div>
        {bodyContent}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={handleRequestClose}
    >
      <div
        className="relative flex max-h-[86vh] w-full max-w-md flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{ background: "var(--bg-panel-solid)", border: "1px solid var(--border-subtle)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          disabled={actionBusy}
          onClick={handleRequestClose}
          title={t("close")}
          className="absolute right-3 top-3 z-30 rounded-full bg-black/45 p-1.5 text-white transition hover:bg-black/65 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <X className="h-4 w-4" />
        </button>

        {bodyContent}
      </div>
    </div>
  );
}
