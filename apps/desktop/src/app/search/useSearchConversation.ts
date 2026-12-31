import { useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import {
  isExcludedThreadHit, loadedThreadHits, nextThreadHit, type ThreadSearchRequest,
} from "../../utils/inChatSearch";
import { parseLocalDateToStartMs } from "../../utils/chatNavigation";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { MessageQueryModel } from "./useMessageQuery";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { MessageNavigationModel } from "../conversation/useMessageNavigation";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "selectedId" | "messages">;
  details: Pick<DetailsModel,
    | "setDrawerMediaQuery" | "setDrawerSenderFilter" | "setDrawerFileSubFilter"
    | "setDrawerContextMenu" | "setThreadCleanupOpen"
  >;
  people: Pick<PeopleModel,
    | "setAliasEditing" | "setAliasDraft" | "setAliasModalTarget" | "setGroupRenameModalTarget"
  >;
  messageQuery: Pick<MessageQueryModel,
    | "inChatSearchOpen" | "inChatSearchQuery" | "inChatSearchSender" | "setInChatSearchSender"
    | "inChatSearchFromDate" | "setInChatSearchFromDate" | "inChatSearchToDate"
    | "setInChatSearchToDate" | "inChatSearchUrgentOnly" | "setInChatSearchUrgentOnly"
    | "inChatComposing" | "setInChatComposing" | "inChatSearchRevision" | "inChatQueue"
    | "inChatDeepResults" | "setInChatDeepResults" | "inChatSelection" | "setInChatSelection"
    | "pendingInChatStep"
  >;
  tezaPeers: Pick<TezaPeersModel, "myAccountUid">;
  messageNavigation: Pick<MessageNavigationModel, "cancelSearchJump" | "jumpToMsg">;
}

export function useSearchConversation({
  account: { authed },
  lockState: { effectiveLocked },
  inbox: { selectedId, messages },
  details: {
    setDrawerMediaQuery, setDrawerSenderFilter, setDrawerFileSubFilter, setDrawerContextMenu,
    setThreadCleanupOpen,
  },
  people: { setAliasEditing, setAliasDraft, setAliasModalTarget, setGroupRenameModalTarget },
  messageQuery: {
    inChatSearchOpen, inChatSearchQuery, inChatSearchSender, setInChatSearchSender,
    inChatSearchFromDate, setInChatSearchFromDate, inChatSearchToDate, setInChatSearchToDate,
    inChatSearchUrgentOnly, setInChatSearchUrgentOnly, inChatComposing, setInChatComposing,
    inChatSearchRevision, inChatQueue, inChatDeepResults, setInChatDeepResults, inChatSelection,
    setInChatSelection, pendingInChatStep,
  },
  tezaPeers: { myAccountUid },
  messageNavigation: { cancelSearchJump, jumpToMsg },
}: Inputs) {
  const hasInChatSearchCriteria =
    inChatSearchQuery.trim().length > 0 ||
    Boolean(inChatSearchSender) ||
    Boolean(inChatSearchFromDate) ||
    Boolean(inChatSearchToDate) ||
    inChatSearchUrgentOnly;

  useEffect(() => {
    setAliasEditing(false);
    setAliasDraft("");
    setAliasModalTarget(null);
    setGroupRenameModalTarget(null);
    setDrawerMediaQuery("");
    setDrawerSenderFilter("");
    setDrawerFileSubFilter("all");
    setDrawerContextMenu(null);
    setThreadCleanupOpen(false);
    setInChatSearchSender("");
    setInChatSearchFromDate("");
    setInChatSearchToDate("");
    setInChatSearchUrgentOnly(false);
    setInChatDeepResults(null);
  }, [selectedId]);

  const inChatRequest = useMemo<ThreadSearchRequest | null>(() => {
    if (!inChatSearchOpen || !selectedId || !hasInChatSearchCriteria ||
        !authed || effectiveLocked || inChatComposing) return null;
    const toStart = parseLocalDateToStartMs(inChatSearchToDate);
    const toEnd = toStart === null ? null : new Date(toStart);
    return {
      threadId: selectedId,
      query: inChatSearchQuery.trim(),
      senderId: inChatSearchSender || null,
      fromTs: parseLocalDateToStartMs(inChatSearchFromDate),
      toTs: toEnd?.setHours(23, 59, 59, 999) ?? null,
      minUrgency: inChatSearchUrgentOnly ? 1 : null,
      limit: 120,
    };
  }, [
    inChatSearchOpen, selectedId, hasInChatSearchCriteria, authed, effectiveLocked,
    myAccountUid, inChatComposing, inChatSearchRevision, inChatSearchQuery, inChatSearchSender,
    inChatSearchFromDate, inChatSearchToDate, inChatSearchUrgentOnly,
  ]);

  useLayoutEffect(() => {
    if (!inChatRequest) {
      setInChatDeepResults(null);
      setInChatSelection(null);
      if (!inChatSearchOpen) setInChatComposing(false);
      return;
    }
    const cancel = inChatQueue.schedule(async (signal) => {
      const hits = await bridge.searchThreadMessages(inChatRequest).catch(() => null);
      if (!signal.aborted) setInChatDeepResults({ request: inChatRequest, hits });
    }, inChatRequest.query);
    return () => {
      cancel();
      pendingInChatStep.current = null;
      cancelSearchJump();
    };
  }, [inChatRequest, inChatQueue, inChatSearchOpen, cancelSearchJump]);

  const inChatSearchBusy = !!inChatRequest && inChatDeepResults?.request !== inChatRequest;
  const inChatMatches = useMemo(() => {
    if (!inChatRequest) return [];
    if (inChatDeepResults?.request !== inChatRequest || !inChatDeepResults.hits) {
      return loadedThreadHits(messages, inChatRequest);
    }
    const now = Date.now();
    const excluded = new Set(messages
      .filter((m) => m.thread_id === inChatRequest.threadId && isExcludedThreadHit(m, now))
      .map((m) => m.msg_id));
    return inChatDeepResults.hits.filter((hit) => !excluded.has(hit.msg_id));
  }, [inChatRequest, inChatDeepResults, messages]);

  const inChatMatchIdx = inChatSelection?.request === inChatRequest
    ? inChatMatches.findIndex((hit) => hit.msg_id === inChatSelection.id)
    : -1;
  const inChatActiveMatchId = inChatMatches[inChatMatchIdx]?.msg_id ?? null;
  const stepInChat = useCallback((direction: 1 | -1) => {
    if (!inChatRequest) return;
    const hit = nextThreadHit(inChatMatches, inChatMatchIdx, direction);
    pendingInChatStep.current = null;
    if (!hit) {
      if (inChatSearchBusy) {
        pendingInChatStep.current = direction;
        inChatQueue.flush();
      }
      return;
    }
    if (hit.msg_id === inChatActiveMatchId) return;
    setInChatSelection({ request: inChatRequest, id: hit.msg_id });
    void jumpToMsg(hit.msg_id, true);
  }, [inChatRequest, inChatMatches, inChatMatchIdx, inChatActiveMatchId,
    inChatSearchBusy, inChatQueue, jumpToMsg]);

  useEffect(() => {
    if (!inChatSearchBusy && pendingInChatStep.current) stepInChat(pendingInChatStep.current);
  }, [inChatSearchBusy, stepInChat]);

  return {
    inChatRequest, inChatSearchBusy, inChatMatches, inChatMatchIdx, inChatActiveMatchId, stepInChat,
  };
}

export type SearchConversationModel = ReturnType<typeof useSearchConversation>;
