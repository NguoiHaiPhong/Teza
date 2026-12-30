import { useCallback, useMemo } from "react";
import { isThreadCurrentlyMuted } from "../../utils/notifyPrefs";
import { compareThreads } from "../../utils/threadState";
import type { BuiltInRailFolderId } from "../../types";
import { FOLDERS } from "./folders";
import type { FoldersStateModel } from "./useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";

interface Inputs {
  foldersState: Pick<FoldersStateModel,
    | "setFolder" | "hiddenBuiltInFolders" | "setHiddenBuiltInFolders" | "folderRef"
  >;
  inbox: Pick<InboxModel, "threads">;
  sidebarState: Pick<SidebarStateModel, "muteTickNow">;
}

export function useFolderActions({
  foldersState: { setFolder, hiddenBuiltInFolders, setHiddenBuiltInFolders, folderRef },
  inbox: { threads },
  sidebarState: { muteTickNow },
}: Inputs) {
  const archivedThreads = useMemo(
    () => threads.filter((t) => Boolean(t.is_archived) && !t.is_hidden).sort(compareThreads),
    [threads],
  );

  const archivedUnread = useMemo(
    () =>
      archivedThreads.reduce(
        (acc, t) => acc + (isThreadCurrentlyMuted(t, muteTickNow) ? 0 : t.unread_count),
        0,
      ),
    [archivedThreads, muteTickNow],
  );

  const visibleBuiltInFolders = useMemo(
    () => FOLDERS.filter((item) => item.id === "priority" || !hiddenBuiltInFolders.includes(item.id)),
    [hiddenBuiltInFolders],
  );

  const handleToggleBuiltInFolder = useCallback(
    (id: BuiltInRailFolderId) => {
      setHiddenBuiltInFolders((prev) => {
        const exists = prev.includes(id);
        const next = exists ? prev.filter((x) => x !== id) : [...prev, id];
        try {
          localStorage.setItem("litechat.hiddenBuiltInFolders", JSON.stringify(next));
        } catch {
        }
        return next;
      });
      if (folderRef.current === id) {
        setFolder("priority");
      }
    },
    [],
  );

  return {
    archivedThreads, archivedUnread, visibleBuiltInFolders, handleToggleBuiltInFolder,
  };
}

export type FolderActionsModel = ReturnType<typeof useFolderActions>;
