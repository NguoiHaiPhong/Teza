import { useEffect, useRef } from "react";
import { supportsFolderKeyUnreadFilter } from "../../utils/folderUnreadFilter";
import type { FoldersStateModel } from "./useFoldersState";
import type { SidebarStateModel } from "./useSidebarState";

interface Inputs {
  foldersState: Pick<FoldersStateModel,
    | "folder" | "folderUnreadOnly" | "setFolderUnreadOnly" | "setUnreadFilterPreservedId"
  >;
  sidebarState: Pick<SidebarStateModel, "filterText">;
}

export function useFolderSelection({
  foldersState: { folder, folderUnreadOnly, setFolderUnreadOnly, setUnreadFilterPreservedId },
  sidebarState: { filterText },
}: Inputs) {
  const prevFolderKeyRef = useRef(folder);
  useEffect(() => {
    if (prevFolderKeyRef.current !== folder) {
      prevFolderKeyRef.current = folder;
      setFolderUnreadOnly(false);
      setUnreadFilterPreservedId(null);
    } else if (!supportsFolderKeyUnreadFilter(folder)) {
      setFolderUnreadOnly(false);
      setUnreadFilterPreservedId(null);
    }
  }, [folder]);

  useEffect(() => {
    if (!folderUnreadOnly) {
      setUnreadFilterPreservedId(null);
    }
  }, [folderUnreadOnly]);

  useEffect(() => {
    if (filterText.trim().length > 0 && folderUnreadOnly) {
      setFolderUnreadOnly(false);
      setUnreadFilterPreservedId(null);
    }
  }, [filterText, folderUnreadOnly]);

  return {
    prevFolderKeyRef,
  };
}

export type FolderSelectionModel = ReturnType<typeof useFolderSelection>;
