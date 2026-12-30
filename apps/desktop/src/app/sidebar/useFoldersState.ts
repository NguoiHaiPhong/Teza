import { useRef, useState } from "react";
import type {
  BuiltInRailFolderId, ChatFolderDto, FolderFilter, MessageDto, RailDisplayMode,
} from "../../types";

export function useFoldersState() {
  const [folder, setFolder] = useState<string>("priority");
  const [folderUnreadOnly, setFolderUnreadOnly] = useState<boolean>(false);
  const folderUnreadOnlyRef = useRef<boolean>(false);
  folderUnreadOnlyRef.current = folderUnreadOnly;
  const [unreadFilterPreservedId, setUnreadFilterPreservedId] = useState<string | null>(null);
  const [deleteForEveryoneTarget, setDeleteForEveryoneTarget] = useState<{
    threadId: string;
    msg: MessageDto;
  } | null>(null);

  const [customFolders, setCustomFolders] = useState<ChatFolderDto[]>([]);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<ChatFolderDto | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ folder: ChatFolderDto; x: number; y: number } | null>(
    null,
  );
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false);
  const lastBuiltInFolderRef = useRef<FolderFilter>("priority");

  const [folderMenuConfirmDelete, setFolderMenuConfirmDelete] = useState(false);

  const [hiddenBuiltInFolders, setHiddenBuiltInFolders] = useState<BuiltInRailFolderId[]>(() => {
    try {
      const raw = localStorage.getItem("litechat.hiddenBuiltInFolders");
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (x): x is BuiltInRailFolderId =>
          x === "low_priority" || x === "all" || x === "cloud",
      );
    } catch {
      return [];
    }
  });

  const [railDisplayMode, setRailDisplayMode] = useState<RailDisplayMode>(() => {
    const raw = localStorage.getItem("teza.railDisplayMode");
    return raw === "icon-only" || raw === "text-only" ? raw : "icon-text";
  });

  const folderRef = useRef<string>(folder);

  const folderMenuRef = useRef<HTMLDivElement | null>(null);

  const customFoldersRef = useRef<ChatFolderDto[]>(customFolders);
  const hiddenBuiltInFoldersRef = useRef<BuiltInRailFolderId[]>(hiddenBuiltInFolders);

  folderRef.current = folder;
  if (
    folder === "priority" ||
    folder === "low_priority" ||
    folder === "all"
  ) {
    lastBuiltInFolderRef.current = folder;
  }

  customFoldersRef.current = customFolders;
  hiddenBuiltInFoldersRef.current = hiddenBuiltInFolders;

  return {
    folder, setFolder, folderUnreadOnly, setFolderUnreadOnly, folderUnreadOnlyRef,
    setUnreadFilterPreservedId, unreadFilterPreservedId, deleteForEveryoneTarget,
    setDeleteForEveryoneTarget, customFolders, setCustomFolders, folderModalOpen, setFolderModalOpen,
    editingFolder, setEditingFolder, folderMenu, setFolderMenu, categoryDropdownOpen,
    setCategoryDropdownOpen, lastBuiltInFolderRef, folderMenuConfirmDelete,
    setFolderMenuConfirmDelete, hiddenBuiltInFolders, setHiddenBuiltInFolders, railDisplayMode,
    setRailDisplayMode, folderRef, folderMenuRef, customFoldersRef, hiddenBuiltInFoldersRef,
  };
}

export type FoldersStateModel = ReturnType<typeof useFoldersState>;
