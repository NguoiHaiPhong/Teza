import { useRef, useState } from "react";
import type {
  MiniAppChatPostSummaryEvent, MiniAppGroupOverviewDto, MiniAppInstallDto, MiniAppManifestDto,
  MiniAppPermissionDto, MiniAppSessionDto,
} from "../../types";
import type { MiniAppForwardedEvent, MiniAppGroupDbPushEvent } from "../../components/MiniAppFrame";
import type { PeopleModel } from "../contacts/usePeople";
import type { WebWindowsModel } from "../webapps/useWebWindows";

interface Inputs {
  people: Pick<PeopleModel, "contactsOpen">;
  webWindows: Pick<WebWindowsModel, "webAppHubOpen" | "webAppHubOpenRef">;
}

export function useMiniSessions({
  people: { contactsOpen },
  webWindows: { webAppHubOpen, webAppHubOpenRef },
}: Inputs) {
  const [miniApps, setMiniApps] = useState<MiniAppInstallDto[]>([]);
  const [miniAppsLoading, setMiniAppsLoading] = useState<boolean>(false);
  const [miniAppSidePanelOpen, setMiniAppSidePanelOpen] = useState<boolean>(false);
  const [miniAppFullMode, setMiniAppFullMode] = useState<boolean>(false);
  const [activeMiniAppSession, setActiveMiniAppSession] = useState<MiniAppSessionDto | null>(null);
  const [miniAppSessionLoading, setMiniAppSessionLoading] = useState<boolean>(false);
  const [miniAppSessionError, setMiniAppSessionError] = useState<string | null>(null);
  const [activeMiniAppPermissions, setActiveMiniAppPermissions] = useState<MiniAppPermissionDto[]>(
    [],
  );
  const [groupMiniAppOverview, setGroupMiniAppOverview] =
    useState<MiniAppGroupOverviewDto | null>(null);
  const [groupMiniAppsLoading, setGroupMiniAppsLoading] = useState<boolean>(false);
  const [forwardedToMiniApp, setForwardedToMiniApp] = useState<MiniAppForwardedEvent | null>(null);
  const forwardedMiniAppSeqRef = useRef(0);
  const [groupDbUpdateForMiniApp, setGroupDbUpdateForMiniApp] =
    useState<MiniAppGroupDbPushEvent | null>(null);
  const groupDbUpdateSeqRef = useRef(0);
  const [miniAppQuickBuilderCtx, setMiniAppQuickBuilderCtx] = useState<{
    open: boolean;
    groupId: string | null;
    groupTitle: string | null;
  }>({ open: false, groupId: null, groupTitle: null });
  const activeMiniAppSessionRef = useRef<MiniAppSessionDto | null>(null);
  activeMiniAppSessionRef.current = activeMiniAppSession;
  const miniAppsRef = useRef<MiniAppInstallDto[]>([]);
  miniAppsRef.current = miniApps;
  const groupMiniAppOverviewRef = useRef<MiniAppGroupOverviewDto | null>(null);
  groupMiniAppOverviewRef.current = groupMiniAppOverview;
  const [miniAppPermModal, setMiniAppPermModal] = useState<{
    manifest: MiniAppManifestDto;
    requestedPermissions: string[];
    sha256?: string;
    threadId?: string | null;
    threadTitle?: string | null;
    onResolved?: (allowed: boolean) => void;
  } | null>(null);
  const [miniAppPermModalBusy, setMiniAppPermModalBusy] = useState(false);
  const [miniAppPostSummaryReq, setMiniAppPostSummaryReq] =
    useState<MiniAppChatPostSummaryEvent | null>(null);
  const [miniAppPostSummarySending, setMiniAppPostSummarySending] = useState(false);
  const [pendingAiMiniAppBuild, setPendingAiMiniAppBuild] = useState<{
    groupId?: string;
    groupTitle?: string;
    customPrompt?: string;
  } | null>(null);
  const [enablingMiniAppBuilder, setEnablingMiniAppBuilder] = useState(false);

  webAppHubOpenRef.current = Boolean(
    webAppHubOpen || contactsOpen || (miniAppSidePanelOpen && miniAppFullMode),
  );

  return {
    miniApps, setMiniApps, miniAppsLoading, setMiniAppsLoading, miniAppSidePanelOpen,
    setMiniAppSidePanelOpen, miniAppFullMode, setMiniAppFullMode, activeMiniAppSession,
    setActiveMiniAppSession, miniAppSessionLoading, setMiniAppSessionLoading, miniAppSessionError,
    setMiniAppSessionError, activeMiniAppPermissions, setActiveMiniAppPermissions,
    groupMiniAppOverview, setGroupMiniAppOverview, groupMiniAppsLoading, setGroupMiniAppsLoading,
    forwardedToMiniApp, setForwardedToMiniApp, forwardedMiniAppSeqRef, groupDbUpdateForMiniApp,
    setGroupDbUpdateForMiniApp, groupDbUpdateSeqRef, miniAppQuickBuilderCtx,
    setMiniAppQuickBuilderCtx, activeMiniAppSessionRef, miniAppsRef, groupMiniAppOverviewRef,
    miniAppPermModal, setMiniAppPermModal, miniAppPermModalBusy, setMiniAppPermModalBusy,
    miniAppPostSummaryReq, setMiniAppPostSummaryReq, miniAppPostSummarySending,
    setMiniAppPostSummarySending, pendingAiMiniAppBuild, setPendingAiMiniAppBuild,
    enablingMiniAppBuilder, setEnablingMiniAppBuilder,
  };
}

export type MiniSessionsModel = ReturnType<typeof useMiniSessions>;
