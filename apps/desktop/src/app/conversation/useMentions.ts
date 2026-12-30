import { useMemo } from "react";
import { buildComposerMentionMembers, isPlaceholderMemberName } from "../../utils/mentions";
import type { ThreadMemberDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { DraftsModel } from "../composer/useDrafts";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { PermissionsModel } from "../groups/usePermissions";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang">;
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  drafts: Pick<DraftsModel, "prevMessageMentionCandidatesRef">;
  contactActions: Pick<ContactActionsModel, "directDirectory">;
  permissions: Pick<PermissionsModel, "activeMentionMembers">;
}

export function useMentions({
  environment: { lang },
  account: { myProfile },
  inbox: { messages, activeThread },
  drafts: { prevMessageMentionCandidatesRef },
  contactActions: { directDirectory },
  permissions: { activeMentionMembers },
}: Inputs) {
  const composerMentionMembers = useMemo<ThreadMemberDto[]>(
    () =>
      buildComposerMentionMembers({
        thread: activeThread,
        groupMembers: activeMentionMembers,
        messages,
        selfUid: myProfile?.uid,
        directDirectory,
        mentionAllRole: lang === "vi" ? "Mọi người" : lang === "ko" ? "모두" : "Everyone",
      }),
    [activeThread, activeMentionMembers, messages, myProfile?.uid, directDirectory, lang],
  );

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

  return {
    composerMentionMembers, messageMentionCandidates,
  };
}

export type MentionsModel = ReturnType<typeof useMentions>;
