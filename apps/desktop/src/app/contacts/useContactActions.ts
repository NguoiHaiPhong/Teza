import { useSenderDirectory, useOrderedContacts } from "../../features/conversation";
import { useCallback } from "react";
import { type QuoteJumpHint } from "../../utils/quoteJump.ts";
import { pushDrawerFrame } from "../../utils/drawerStack";
import type { MessageDto, UserProfileDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "./usePeople";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { AssistantModel } from "../ai/useAssistant";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { MessageNavigationModel } from "../conversation/useMessageNavigation";

interface Inputs {
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "threads" | "selectedId">;
  replies: Pick<RepliesModel, "setReplyTo" | "setReplyFocusSeq" | "setLocalThreadLinks">;
  details: Pick<DetailsModel,
    | "setDrawerOpen" | "setDrawerStack" | "threadDetails" | "groupMembersCache"
    | "drawerOpenRef"
  >;
  people: Pick<PeopleModel, "setProfileUid" | "setFindUserOpen" | "setFindUserInitialPhone">;
  shareDialogs: Pick<ShareDialogsModel, "sendContactCardOpen" | "setForwardMessages">;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  languageTools: Pick<LanguageToolsModel, "setTranslationsByMsg">;
  messageNavigation: Pick<MessageNavigationModel, "jumpToMsg">;
}

export function useContactActions({
  account: { myProfile },
  inbox: { threads, selectedId },
  replies: { setReplyTo, setReplyFocusSeq, setLocalThreadLinks },
  details: { setDrawerOpen, setDrawerStack, threadDetails, groupMembersCache, drawerOpenRef },
  people: { setProfileUid, setFindUserOpen, setFindUserInitialPhone },
  shareDialogs: { sendContactCardOpen, setForwardMessages },
  assistant: { aiChatOpenRef },
  languageTools: { setTranslationsByMsg },
  messageNavigation: { jumpToMsg },
}: Inputs) {
  const handleReplyMessage = useCallback((target: MessageDto) => {
    setReplyTo(target);
    setReplyFocusSeq((n) => n + 1);
  }, []);

  const handleJumpToMsgVoid = useCallback(
    (msgId: string, hint?: QuoteJumpHint) => {
      void jumpToMsg(msgId, false, hint);
    },
    [jumpToMsg],
  );

  const pushDrawerProfile = useCallback(
    (userId: string, initialProfile?: UserProfileDto | null) => {
      setDrawerOpen(true);
      setDrawerStack((prev) =>
        pushDrawerFrame(prev, {
          kind: "profile",
          userId,
          initialProfile: initialProfile ?? null,
        }),
      );
    },
    [],
  );

  const handleOpenProfileModal = useCallback(
    (uid: string) => {
      if (drawerOpenRef.current && !aiChatOpenRef.current) {
        pushDrawerProfile(uid);
        return;
      }
      setProfileUid(uid);
    },
    [pushDrawerProfile],
  );

  const handleLookupContactCardPhone = useCallback((phone: string) => {
    const clean = phone.trim();
    if (!clean) return;
    setFindUserInitialPhone(clean);
    setFindUserOpen(true);
  }, []);

  const { contactCardCandidates, avatarByUserId, aliasByUid, directDirectory } = useSenderDirectory({
    selectedId, myProfile, groupMembersCache, threadDetails,
  });
  const orderedContacts = useOrderedContacts(sendContactCardOpen, threads, myProfile, groupMembersCache);

  const handleForwardSingle = useCallback((target: MessageDto) => {
    setForwardMessages([target]);
  }, []);

  const handleHideTranslation = useCallback((msgId: string) => {
    setTranslationsByMsg((prev) => {
      const next = { ...prev };
      delete next[msgId];
      return next;
    });
  }, []);

  const removeLocalThreadLink = useCallback((msgId: string) => {
    setLocalThreadLinks((prev) => {
      if (!(msgId in prev)) return prev;
      const next = { ...prev };
      delete next[msgId];
      try {
        localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
      } catch {
      }
      return next;
    });
  }, []);

  return {
    handleReplyMessage, handleJumpToMsgVoid, pushDrawerProfile, handleOpenProfileModal,
    handleLookupContactCardPhone, aliasByUid, avatarByUserId, contactCardCandidates, directDirectory,
    orderedContacts, handleForwardSingle, handleHideTranslation, removeLocalThreadLink,
  };
}

export type ContactActionsModel = ReturnType<typeof useContactActions>;
