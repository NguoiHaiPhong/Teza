import { useCallback } from "react";
import { bridge } from "../../bridge";
import { compareThreads } from "../../utils/threadState";
import type { ThreadDto, UserProfileDto } from "../../types";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { PeopleModel } from "./usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { OpenThreadModel } from "../conversation/useOpenThread";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setThreads" | "threadsRef">;
  people: Pick<PeopleModel, "setFindUserInitialPhone" | "setFriendRequestsOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
}

export function useDirectChat({
  feedback: { showError },
  inbox: { setThreads, threadsRef },
  people: { setFindUserInitialPhone, setFriendRequestsOpen },
  layoutState: { setMobilePane },
  responsiveLayout: { leaveWebApps },
  openThread: { selectAndRevealThread },
}: Inputs) {
  const openDirectChatThread = useCallback(
    (rawUid: string, rawTitle: string, rawAvatar: string) => {
      const uid = rawUid.trim();
      if (!uid) return;
      const title = rawTitle.trim() || uid;
      const avatar = rawAvatar.trim();
      const existing = threadsRef.current.find((t) => t.id === uid);
      const fallbackEntry: ThreadDto = existing
        ? {
            ...existing,
            title: existing.title && existing.title !== existing.id ? existing.title : title,
            avatar: existing.avatar || avatar,
          }
        : {
            id: uid,
            title,
            avatar,
            kind: "direct",
            last_preview: "",
            last_ts: 0,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
          };
      const nextList = existing
        ? threadsRef.current.map((t) => (t.id === uid ? fallbackEntry : t))
        : [fallbackEntry, ...threadsRef.current].sort(compareThreads);
      threadsRef.current = nextList;
      setThreads((prev) => {
        const idx = prev.findIndex((t) => t.id === uid);
        if (idx >= 0) {
          const cur = prev[idx];
          const nextTitle = cur.title && cur.title !== cur.id ? cur.title : title;
          const nextAvatar = cur.avatar || avatar;
          if (nextTitle === cur.title && nextAvatar === cur.avatar) return prev;
          return prev.map((t, i) =>
            i === idx ? { ...t, title: nextTitle, avatar: nextAvatar } : t,
          );
        }
        return [fallbackEntry, ...prev].sort(compareThreads);
      });
      selectAndRevealThread(uid, { forceScroll: true, listOverride: nextList });
      setMobilePane("chat");
      void bridge
        .ensureDirectThread(uid, title, avatar)
        .then((ensured) => {
          setThreads((prev) => {
            const idx = prev.findIndex((t) => t.id === ensured.id);
            if (idx >= 0) {
              const cur = prev[idx];
              const merged: ThreadDto =
                cur.last_ts > ensured.last_ts
                  ? {
                      ...ensured,
                      last_ts: cur.last_ts,
                      last_preview: cur.last_preview || ensured.last_preview,
                      unread_count: cur.unread_count,
                    }
                  : ensured;
              return prev.map((t, i) => (i === idx ? merged : t)).sort(compareThreads);
            }
            return [ensured, ...prev].sort(compareThreads);
          });
        })
        .catch(showError);
    },
    [selectAndRevealThread, showError],
  );

  const handleStartChatFromProfile = useCallback(
    (profile: UserProfileDto) => {
      leaveWebApps();
      setFindUserInitialPhone("");
      openDirectChatThread(profile.uid, profile.display_name || profile.uid, profile.avatar || "");
    },
    [leaveWebApps, openDirectChatThread],
  );

  const handleStartChatFromFriendRequest = useCallback(
    (uid: string, name: string, avatar: string) => {
      setFriendRequestsOpen(false);
      leaveWebApps();
      openDirectChatThread(uid, name || uid, avatar || "");
    },
    [leaveWebApps, openDirectChatThread],
  );

  const handleOpenContactCardChat = useCallback(
    (contact: { userId: string; displayName: string; avatar?: string }) => {
      const uid = contact.userId.trim();
      if (!uid) return;
      leaveWebApps();
      openDirectChatThread(uid, contact.displayName || uid, contact.avatar || "");
    },
    [leaveWebApps, openDirectChatThread],
  );

  return {
    openDirectChatThread, handleStartChatFromProfile, handleStartChatFromFriendRequest,
    handleOpenContactCardChat,
  };
}

export type DirectChatModel = ReturnType<typeof useDirectChat>;
