import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "./usePeople";
import type { TypingModel } from "../conversation/useTyping";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { ContactActionsModel } from "./useContactActions";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";

interface Inputs {
  environment: Pick<EnvironmentModel, "t" | "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "threads" | "typingByThread" | "activeThread">;
  details: Pick<DetailsModel, "groupMembersCache">;
  people: Pick<PeopleModel,
    | "setAliasEditing" | "aliasDraft" | "aliasSaving" | "setAliasSaving"
    | "setAliasModalTarget"
  >;
  typing: Pick<TypingModel, "showTyping">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
  contactActions: Pick<ContactActionsModel, "aliasByUid">;
  storageCleanup: Pick<StorageCleanupModel, "activeThreadDetails">;
}

export function useContactAliases({
  environment: { t, tRef },
  feedback: { showError },
  inbox: { threads, typingByThread, activeThread },
  details: { groupMembersCache },
  people: { setAliasEditing, aliasDraft, aliasSaving, setAliasSaving, setAliasModalTarget },
  typing: { showTyping },
  alerts: { showSocialNotice },
  threadSync: { scheduleRefreshLocalThreads },
  contactActions: { aliasByUid },
  storageCleanup: { activeThreadDetails },
}: Inputs) {
  const formatTypingForThread = useCallback(
    (thread: ThreadDto): string | null => {
      if (!showTyping) return null;
      const typers = typingByThread[thread.id];
      if (!typers || typers.length === 0) return null;
      if (thread.kind === "direct") {
        return t("typingDirect");
      }
      if (typers.length === 1) {
        const sid = typers[0].senderId;
        const memberName =
          groupMembersCache[thread.id]?.find((m) => m.id === sid)?.name ||
          (activeThreadDetails?.thread_id === thread.id
            ? activeThreadDetails.members.find((m) => m.id === sid)?.name
            : undefined) ||
          threads.find((th) => th.id === sid)?.title ||
          "";
        return memberName ? t("typingSingle", { name: memberName }) : t("typingDirect");
      }
      return t("typingMany", { count: typers.length });
    },
    [showTyping, typingByThread, groupMembersCache, activeThreadDetails, threads, t],
  );

  const handleSaveAliasForUid = useCallback(
    async (uid: string, rawAlias: string) => {
      if (!uid || aliasSaving) return;
      const nextAlias = rawAlias.trim();
      setAliasSaving(true);
      try {
        await bridge.setContactAlias(uid, nextAlias);
        setAliasEditing(false);
        setAliasModalTarget(null);
        scheduleRefreshLocalThreads();
        showSocialNotice(
          nextAlias ? tRef.current("contactAliasSaved") : tRef.current("contactAliasCleared"),
          "success",
        );
      } catch (err) {
        showError(err);
      } finally {
        setAliasSaving(false);
      }
    },
    [aliasSaving, scheduleRefreshLocalThreads, showSocialNotice, showError],
  );

  const handleSaveAlias = useCallback(async () => {
    if (!activeThread || activeThread.kind !== "direct") return;
    await handleSaveAliasForUid(activeThread.id, aliasDraft);
  }, [activeThread, aliasDraft, handleSaveAliasForUid]);

  const handleAliasUpdatedExternal = useCallback(
    (_uid: string, nextAlias: string) => {
      scheduleRefreshLocalThreads();
      showSocialNotice(
        nextAlias ? tRef.current("contactAliasSaved") : tRef.current("contactAliasCleared"),
        "success",
      );
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  const displayActiveThreadDetails = useMemo(() => {
    if (!activeThreadDetails || aliasByUid.size === 0 || activeThreadDetails.members.length === 0) {
      return activeThreadDetails;
    }
    let changed = false;
    const nextMembers = activeThreadDetails.members.map((m) => {
      const aliased = aliasByUid.get(m.id);
      if (aliased && aliased !== m.name) {
        changed = true;
        return { ...m, name: aliased };
      }
      return m;
    });
    return changed ? { ...activeThreadDetails, members: nextMembers } : activeThreadDetails;
  }, [activeThreadDetails, aliasByUid]);

  return {
    formatTypingForThread, handleSaveAliasForUid, handleSaveAlias, handleAliasUpdatedExternal,
    displayActiveThreadDetails,
  };
}

export type ContactAliasesModel = ReturnType<typeof useContactAliases>;
