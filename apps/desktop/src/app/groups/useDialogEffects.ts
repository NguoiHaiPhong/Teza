import { useEffect } from "react";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { MembershipModel } from "./useMembership";
import type { ActionsStateModel } from "../messages/useActionsState";

interface Inputs {
  foldersState: Pick<FoldersStateModel,
    | "deleteForEveryoneTarget" | "setDeleteForEveryoneTarget" | "folderMenu" | "setFolderMenu"
    | "folderMenuRef"
  >;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "selectedId">;
  details: Pick<DetailsModel,
    | "drawerOpen" | "setDrawerMembersOpen" | "setDrawerSettingsOpen" | "setDrawerIdCopied"
    | "drawerIdCopiedTimerRef"
  >;
  membership: Pick<MembershipModel,
    | "leaveGroupTarget" | "setLeaveGroupTarget" | "leaveGroupBusy" | "setLeaveGroupError"
    | "deleteThreadTarget" | "setDeleteThreadTarget" | "deleteThreadBusy"
    | "setDeleteThreadError" | "setKickTarget" | "setKickError" | "setKickBlockRejoin"
  >;
  actionsState: Pick<ActionsStateModel, "deleteForEveryoneBusy">;
}

export function useDialogEffects({
  foldersState: {
    deleteForEveryoneTarget, setDeleteForEveryoneTarget, folderMenu, setFolderMenu, folderMenuRef,
  },
  lockState: { effectiveLocked },
  inbox: { selectedId },
  details: {
    drawerOpen, setDrawerMembersOpen, setDrawerSettingsOpen, setDrawerIdCopied,
    drawerIdCopiedTimerRef,
  },
  membership: {
    leaveGroupTarget, setLeaveGroupTarget, leaveGroupBusy, setLeaveGroupError, deleteThreadTarget,
    setDeleteThreadTarget, deleteThreadBusy, setDeleteThreadError, setKickTarget, setKickError,
    setKickBlockRejoin,
  },
  actionsState: { deleteForEveryoneBusy },
}: Inputs) {
  useEffect(() => {
    if (!leaveGroupTarget || effectiveLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !leaveGroupBusy) {
        e.preventDefault();
        e.stopPropagation();
        setLeaveGroupTarget(null);
        setLeaveGroupError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [leaveGroupTarget, leaveGroupBusy, effectiveLocked]);

  useEffect(() => {
    if (!deleteThreadTarget || effectiveLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !deleteThreadBusy) {
        e.preventDefault();
        e.stopPropagation();
        setDeleteThreadTarget(null);
        setDeleteThreadError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteThreadTarget, deleteThreadBusy, effectiveLocked]);

  useEffect(() => {
    if (!deleteForEveryoneTarget || effectiveLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !deleteForEveryoneBusy) {
        e.preventDefault();
        e.stopPropagation();
        setDeleteForEveryoneTarget(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteForEveryoneTarget, deleteForEveryoneBusy, effectiveLocked]);

  useEffect(() => {
    setKickTarget(null);
    setKickError(null);
    setKickBlockRejoin(false);
  }, [selectedId, drawerOpen]);

  useEffect(() => {
    setDrawerMembersOpen(false);
    setDrawerSettingsOpen(false);
    setDrawerIdCopied(false);
    if (drawerIdCopiedTimerRef.current !== null) {
      window.clearTimeout(drawerIdCopiedTimerRef.current);
      drawerIdCopiedTimerRef.current = null;
    }
  }, [selectedId]);

  useEffect(() => {
    if (!folderMenu) return;
    const close = () => setFolderMenu(null);
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && folderMenuRef.current?.contains(target)) return;
      setFolderMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [folderMenu]);
}
