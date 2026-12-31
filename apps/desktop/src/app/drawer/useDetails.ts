import { useDrawerMedia } from "../../features/drawer";
import { useRef, useState } from "react";
import {
  clampDrawerWidth, DRAWER_DEFAULT_WIDTH, DRAWER_WIDTH_STORAGE_KEY, topDrawerFrame,
  type DrawerStackFrame,
} from "../../utils/drawerStack";
import type {
  LocalThreadStorageUsageDto, MessageDto, ThreadDetailsDto, ThreadMemberDto,
} from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";

interface Inputs {
  account: Pick<AccountModel, "authed" | "myProfile">;
  inbox: Pick<InboxModel, "activeThread">;
}

export function useDetails({
  account: { authed, myProfile },
  inbox: { activeThread },
}: Inputs) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerStack, setDrawerStack] = useState<DrawerStackFrame[]>([]);
  const activeDrawerFrame = topDrawerFrame(drawerStack);

  const [threadDetails, setThreadDetails] = useState<ThreadDetailsDto | null>(null);
  const [groupMembersCache, setGroupMembersCache] = useState<Record<string, ThreadMemberDto[]>>(
    {},
  );
  const detailsFetchKeyRef = useRef<string | null>(null);
  const detailsInFlightRef = useRef<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsTab, setDetailsTab] = useState<"media" | "files" | "links">("media");
  const [drawerLimits, setDrawerLimits] = useState({ media: 18, files: 20, links: 25 });
  const [drawerMemberQuery, setDrawerMemberQuery] = useState("");
  const [drawerMediaQuery, setDrawerMediaQuery] = useState("");
  const [drawerSenderFilter, setDrawerSenderFilter] = useState("");
  const [drawerFileSubFilter, setDrawerFileSubFilter] = useState<"all" | "doc" | "archive">("all");
  const [drawerContextMenu, setDrawerContextMenu] = useState<{
    x: number;
    y: number;
    item: MessageDto;
    tab: "media" | "files" | "links";
  } | null>(null);
  const [activeThreadStorageUsage, setActiveThreadStorageUsage] =
    useState<LocalThreadStorageUsageDto | null>(null);
  const [threadCleanupOpen, setThreadCleanupOpen] = useState(false);
  const [threadCleanupDeleteMsgs, setThreadCleanupDeleteMsgs] = useState(false);
  const [threadCleanupIncludePinned, setThreadCleanupIncludePinned] = useState(false);
  const [threadCleanupKinds, setThreadCleanupKinds] = useState({
    photo: true,
    video: true,
    file: true,
    voice: true,
  });
  const [threadCleanupBusy, setThreadCleanupBusy] = useState(false);

  const {
    resetDrawerCache, trimDrawerCache, invalidateDrawerThread, visitDrawerUrls,
    activeMediaStoreMediaEntry, activeMediaStoreFilesEntry, activeMediaStoreLinksEntry,
    currentMediaStoreEntry, handleLoadMoreMediaStore, refreshDrawerMedia,
  } = useDrawerMedia({ activeThread, drawerOpen, authed, accountId: myProfile?.uid, detailsTab });

  const [detailsRefreshTick, setDetailsRefreshTick] = useState(0);

  const [drawerMuteOpen, setDrawerMuteOpen] = useState(false);

  const drawerTtlSectionRef = useRef<HTMLDivElement | null>(null);

  const [drawerWidth, setDrawerWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0
      ? clampDrawerWidth(raw, window.innerWidth, false)
      : DRAWER_DEFAULT_WIDTH;
  });
  const [drawerMembersOpen, setDrawerMembersOpen] = useState(false);
  const [drawerSettingsOpen, setDrawerSettingsOpen] = useState(false);
  const [drawerIdCopied, setDrawerIdCopied] = useState(false);

  const groupMembersCacheRef = useRef<Record<string, ThreadMemberDto[]>>(groupMembersCache);

  const drawerOpenRef = useRef(drawerOpen);

  const drawerDragCleanupRef = useRef<(() => void) | null>(null);
  const drawerIdCopiedTimerRef = useRef<number | null>(null);

  groupMembersCacheRef.current = groupMembersCache;

  drawerOpenRef.current = drawerOpen;

  return {
    drawerOpen, setDrawerOpen, drawerStack, setDrawerStack, activeDrawerFrame, setThreadDetails,
    threadDetails, groupMembersCache, setGroupMembersCache, detailsFetchKeyRef, detailsInFlightRef,
    detailsLoading, setDetailsLoading, detailsTab, setDetailsTab, drawerLimits, setDrawerLimits,
    drawerMemberQuery, setDrawerMemberQuery, drawerMediaQuery, setDrawerMediaQuery,
    drawerSenderFilter, setDrawerSenderFilter, drawerFileSubFilter, setDrawerFileSubFilter,
    drawerContextMenu, setDrawerContextMenu, activeThreadStorageUsage, setActiveThreadStorageUsage,
    setThreadCleanupOpen, threadCleanupOpen, setThreadCleanupDeleteMsgs, threadCleanupDeleteMsgs,
    setThreadCleanupIncludePinned, threadCleanupIncludePinned, setThreadCleanupKinds,
    threadCleanupKinds, setThreadCleanupBusy, threadCleanupBusy, activeMediaStoreFilesEntry,
    activeMediaStoreLinksEntry, activeMediaStoreMediaEntry, currentMediaStoreEntry,
    handleLoadMoreMediaStore, invalidateDrawerThread, refreshDrawerMedia, resetDrawerCache,
    trimDrawerCache, visitDrawerUrls, detailsRefreshTick, setDetailsRefreshTick, drawerMuteOpen,
    setDrawerMuteOpen, drawerTtlSectionRef, drawerWidth, setDrawerWidth, drawerMembersOpen,
    setDrawerMembersOpen, drawerSettingsOpen, setDrawerSettingsOpen, drawerIdCopied,
    setDrawerIdCopied, groupMembersCacheRef, drawerOpenRef, drawerDragCleanupRef,
    drawerIdCopiedTimerRef,
  };
}

export type DetailsModel = ReturnType<typeof useDetails>;
