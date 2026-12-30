import { useMemo } from "react";
import { isPlaceholderMemberName } from "../../utils/mentions";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { PinsModel } from "./usePins";
import type { DraftsModel } from "../composer/useDrafts";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { PermissionsModel } from "../groups/usePermissions";

interface Inputs {
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  pins: Pick<PinsModel, "pinnedMessages" | "pinnedIdx" | "dismissedPinBannerByThread">;
  drafts: Pick<DraftsModel, "prevMessageMentionCandidatesRef">;
  contactActions: Pick<ContactActionsModel, "directDirectory">;
  permissions: Pick<PermissionsModel, "activeMentionMembers">;
}

export function useMentions({
  account: { myProfile },
  inbox: { messages, activeThread },
  pins: { pinnedMessages, pinnedIdx, dismissedPinBannerByThread },
  drafts: { prevMessageMentionCandidatesRef },
  contactActions: { directDirectory },
  permissions: { activeMentionMembers },
}: Inputs) {
  const messageMentionCandidates = useMemo(() => {
    const byId = new Map<string, { id: string; name: string }>();
    const add = (id: string | undefined, name: string | undefined) => {
      const uid = (id || "").trim();
      if (!uid) return;
      let nm = (name || "").normalize("NFC").trim();
      const dirEntry = directDirectory.get(uid);
      if (
        isPlaceholderMemberName(nm) &&
        dirEntry?.name &&
        !isPlaceholderMemberName(dirEntry.name)
      ) {
        nm = dirEntry.name.normalize("NFC").trim();
      }
      if (!nm || isPlaceholderMemberName(nm)) return;
      const existing = byId.get(uid);
      if (!existing || nm.length > existing.name.length) {
        byId.set(uid, { id: uid, name: nm });
      }
    };
    for (const m of activeMentionMembers) {
      add(m.id, m.name);
    }
    for (const msg of messages) {
      add(msg.sender_id, msg.sender_name);
    }
    if (myProfile) {
      add(myProfile.uid, myProfile.display_name);
    }
    if (activeThread && activeThread.kind === "direct") {
      add(activeThread.id, activeThread.title);
    }
    const nextList = Array.from(byId.values());
    const prevList = prevMessageMentionCandidatesRef.current;
    if (
      prevList.length === nextList.length &&
      prevList.every((item, idx) => item.id === nextList[idx].id && item.name === nextList[idx].name)
    ) {
      return prevList;
    }
    prevMessageMentionCandidatesRef.current = nextList;
    return nextList;
  }, [activeMentionMembers, messages, myProfile, activeThread, directDirectory]);

  const activePinnedIdx =
    pinnedMessages.length > 0 ? pinnedIdx % pinnedMessages.length : 0;
  const currentPinned =
    pinnedMessages.length > 0 ? pinnedMessages[activePinnedIdx] : null;
  const isPinBannerDismissed = useMemo(() => {
    if (!activeThread || pinnedMessages.length === 0) return false;
    const dismissedIds = dismissedPinBannerByThread[activeThread.id];
    if (!dismissedIds || dismissedIds.length === 0) return false;
    const dismissedSet = new Set(dismissedIds);
    return pinnedMessages.every((pm) => dismissedSet.has(pm.msg_id));
  }, [activeThread, pinnedMessages, dismissedPinBannerByThread]);

  return {
    messageMentionCandidates, activePinnedIdx, currentPinned, isPinBannerDismissed,
  };
}

export type MentionsModel = ReturnType<typeof useMentions>;
