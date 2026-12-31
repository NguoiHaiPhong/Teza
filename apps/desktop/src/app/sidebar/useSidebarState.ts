import { useRef, useState } from "react";
import type { ThreadDto } from "../../types";

export function useSidebarState() {
  const [filterText, setFilterText] = useState("");

  const [quickSearchOpen, setQuickSearchOpen] = useState(false);

  const [threadMenu, setThreadMenu] = useState<{ thread: ThreadDto; x: number; y: number } | null>(
    null,
  );
  const [threadMenuTop, setThreadMenuTop] = useState<number | null>(null);

  const [sidebarMutualGroupsByUid, setSidebarMutualGroupsByUid] = useState<
    Record<string, string[]>
  >({});
  const [sidebarMutualEpoch, setSidebarMutualEpoch] = useState(0);

  const [threadBatchSelectActive, setThreadBatchSelectActive] = useState(false);
  const [threadBatchSelectSeed, setThreadBatchSelectSeed] = useState<{
    threadId: string;
    seq: number;
  } | null>(null);

  const [muteTickNow, setMuteTickNow] = useState(() => Date.now());

  const [threadMenuFoldersExpanded, setThreadMenuFoldersExpanded] = useState(false);
  const [threadMenuTtlExpanded, setThreadMenuTtlExpanded] = useState(false);

  const [threadTtlSavingId, setThreadTtlSavingId] = useState<string | null>(null);

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem("litechat.sidebarWidth"));
    return Number.isFinite(raw) && raw >= 240 && raw <= 440 ? raw : 308;
  });

  const filterTextRef = useRef<string>(filterText);

  const visibleThreadsRef = useRef<ThreadDto[]>([]);
  const sidebarListRef = useRef<HTMLDivElement | null>(null);
  const sidebarSearchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingSidebarScrollIdRef = useRef<string | null>(null);

  const quickSearchOpenRef = useRef(false);

  const threadMenuRef = useRef<HTMLDivElement | null>(null);

  const sidebarMutualCacheRef = useRef<Map<string, Record<string, string[]>>>(new Map());

  const sidebarDragCleanupRef = useRef<(() => void) | null>(null);

  filterTextRef.current = filterText;

  quickSearchOpenRef.current = quickSearchOpen;

  return {
    filterText, setFilterText, quickSearchOpen, setQuickSearchOpen, setThreadMenu, threadMenu,
    setThreadMenuTop, threadMenuTop, setSidebarMutualGroupsByUid, sidebarMutualGroupsByUid,
    setSidebarMutualEpoch, sidebarMutualEpoch, setThreadBatchSelectActive, threadBatchSelectActive,
    setThreadBatchSelectSeed, threadBatchSelectSeed, muteTickNow, setMuteTickNow,
    setThreadMenuFoldersExpanded, threadMenuFoldersExpanded, setThreadMenuTtlExpanded,
    threadMenuTtlExpanded, setThreadTtlSavingId, threadTtlSavingId, setSidebarWidth, sidebarWidth,
    filterTextRef, visibleThreadsRef, sidebarListRef, sidebarSearchInputRef,
    pendingSidebarScrollIdRef, quickSearchOpenRef, threadMenuRef, sidebarMutualCacheRef,
    sidebarDragCleanupRef,
  };
}

export type SidebarStateModel = ReturnType<typeof useSidebarState>;
