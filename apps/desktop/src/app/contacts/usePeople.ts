import { createDesktopPresence } from "../../utils/desktopPresence";
import { useRef, useState } from "react";
import { type EditAliasTarget } from "../../components/EditAliasModal";
import { type EditGroupNameTarget } from "../../components/EditGroupNameModal";
import type { ContactBirthdayNoteDto, FriendOnlineStatusDto, UserProfileDto } from "../../types";

export function usePeople() {
  const [aliasEditing, setAliasEditing] = useState(false);
  const [aliasDraft, setAliasDraft] = useState("");
  const [aliasSaving, setAliasSaving] = useState(false);
  const [aliasModalTarget, setAliasModalTarget] = useState<EditAliasTarget | null>(null);
  const [groupRenameModalSaving, setGroupRenameModalSaving] = useState(false);
  const [groupRenameModalTarget, setGroupRenameModalTarget] =
    useState<EditGroupNameTarget | null>(null);

  const [profileUid, setProfileUid] = useState<string | null>(null);
  const [profileInitial, setProfileInitial] = useState<UserProfileDto | null>(null);
  const [findUserOpen, setFindUserOpen] = useState(false);
  const [findUserInitialPhone, setFindUserInitialPhone] = useState("");
  const [friendRequestsOpen, setFriendRequestsOpen] = useState(false);
  const [pendingFriendRequestsCount, setPendingFriendRequestsCount] = useState(0);
  const [pendingGroupInvitesCount, setPendingGroupInvitesCount] = useState(0);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [onlineByUid, setOnlineByUid] = useState<Record<string, FriendOnlineStatusDto>>({});
  const [presenceTickNow, setPresenceTickNow] = useState<number>(() => Date.now());
  const desktopPresenceRef = useRef<ReturnType<typeof createDesktopPresence> | null>(null);
  const nativeWindowFocusedRef = useRef<boolean | null>(null);
  const lastOnlineStatusesFetchAtRef = useRef<number>(0);

  const [birthdayNotes, setBirthdayNotes] = useState<ContactBirthdayNoteDto[]>([]);
  const [showBirthdayReminders, setShowBirthdayReminders] = useState<boolean>(
    () => localStorage.getItem("teza.showBirthdayReminders") !== "0",
  );

  const pendingFriendRequestsCountRef = useRef<number>(pendingFriendRequestsCount);

  const contactsOpenRef = useRef(contactsOpen);

  pendingFriendRequestsCountRef.current = pendingFriendRequestsCount;

  contactsOpenRef.current = contactsOpen;

  return {
    aliasEditing, setAliasEditing, aliasDraft, setAliasDraft, aliasSaving, setAliasSaving,
    aliasModalTarget, setAliasModalTarget, groupRenameModalSaving, setGroupRenameModalSaving,
    groupRenameModalTarget, setGroupRenameModalTarget, profileUid, setProfileUid, profileInitial,
    setProfileInitial, findUserOpen, setFindUserOpen, findUserInitialPhone, setFindUserInitialPhone,
    friendRequestsOpen, setFriendRequestsOpen, pendingFriendRequestsCount,
    setPendingFriendRequestsCount, pendingGroupInvitesCount, setPendingGroupInvitesCount,
    contactsOpen, setContactsOpen, onlineByUid, setOnlineByUid, presenceTickNow, setPresenceTickNow,
    desktopPresenceRef, nativeWindowFocusedRef, lastOnlineStatusesFetchAtRef, birthdayNotes,
    setBirthdayNotes, setShowBirthdayReminders, showBirthdayReminders, pendingFriendRequestsCountRef,
    contactsOpenRef,
  };
}

export type PeopleModel = ReturnType<typeof usePeople>;
