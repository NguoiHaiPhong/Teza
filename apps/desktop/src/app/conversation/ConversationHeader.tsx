import {
  ArrowLeft, Blocks, ExternalLink, EyeOff, Info, Languages, MessageSquare, Pencil, Phone, Pin,
  PinOff, Search, Timer, Video,
} from "lucide-react";
import { bridge, isTauri } from "../../bridge";
import { formatTtlLabel } from "../../utils/ttl";
import { formatDisplayNameWithOriginal, formatOnlinePresence } from "../../utils/contactsHelpers";
import { AiSummaryHeaderButton } from "../../components/AiSummarySlot";
import { ThreadAvatar } from "../../components/ThreadAvatar";
import { shouldCloseMiniAppSessionOnThreadChange } from "../../utils/miniAppBridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { RepliesModel } from "./useReplies";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { PinsModel } from "./usePins";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "./useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { RelayStateModel } from "../session/useRelayState";
import type { CallStateModel } from "../calls/useCallState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { CallActionsModel } from "../calls/useCallActions";
import type { AssistantTasksModel } from "../ai/useAssistantTasks";
import type { QuickInsertModel } from "../composer/useQuickInsert";
import type { PopoutModel } from "./usePopout";
import type { ConversationStatusModel } from "./useConversationStatus";
import type { MiniDirectoryModel } from "../miniapps/useMiniDirectory";
import type { LaunchMiniAppModel } from "../miniapps/useLaunchMiniApp";
import type { HiddenChatsModel } from "../security/useHiddenChats";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";
import type { ContactAliasesModel } from "../contacts/useContactAliases";
import type { PermissionsModel } from "../groups/usePermissions";
import type { SharingModel } from "../composer/useSharing";
import type { MentionsModel } from "./useMentions";

interface Inputs {
  environment: Pick<EnvironmentModel,
    | "isPopoutMode" | "popoutAlwaysOnTop" | "lang" | "t" | "translateCode"
  >;
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "activeThread">;
  replies: Pick<RepliesModel, "activeThreadRootId" | "setActiveThreadRootId">;
  details: Pick<DetailsModel, "drawerOpen" | "setDrawerOpen" | "groupMembersCache">;
  people: Pick<PeopleModel,
    | "setAliasModalTarget" | "setGroupRenameModalTarget" | "setProfileUid" | "presenceTickNow"
  >;
  pins: Pick<PinsModel, "pinnedMessages" | "setDismissedPinBannerByThread">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  viewport: Pick<ViewportModel, "unreadDividerCount">;
  assistant: Pick<AssistantModel, "aiConfig">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppSidePanelOpen" | "setMiniAppSidePanelOpen" | "miniAppFullMode"
    | "setMiniAppFullMode" | "activeMiniAppSession" | "setActiveMiniAppSession"
    | "activeMiniAppSessionRef"
  >;
  messageQuery: Pick<MessageQueryModel,
    | "inChatSearchOpen" | "setInChatSearchOpen" | "inChatSearchInputRef"
  >;
  relayState: Pick<RelayStateModel, "relayCfg">;
  callState: Pick<CallStateModel, "callActionBusy">;
  languageTools: Pick<LanguageToolsModel, "activeThreadLang" | "handleToggleThreadTranslate">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  tezaPeers: Pick<TezaPeersModel, "getTezaPeerStatus">;
  callActions: Pick<CallActionsModel, "handleStartVoiceCall" | "handleStartVideoCall">;
  assistantTasks: Pick<AssistantTasksModel, "handleSummarizeUnread">;
  quickInsert: Pick<QuickInsertModel, "handleJumpToDrawerTtl">;
  popout: PopoutModel;
  conversationStatus: Pick<ConversationStatusModel, "activeCallCheck">;
  miniDirectory: Pick<MiniDirectoryModel, "activeGroupApprovedMiniApps">;
  launchMiniApp: Pick<LaunchMiniAppModel,
    | "openMiniAppWithPermissionCheck" | "handleCloseMiniAppSidePanel"
  >;
  hiddenChats: Pick<HiddenChatsModel, "handleToggleHidden">;
  storageCleanup: Pick<StorageCleanupModel, "activeThreadDetails">;
  contactAliases: Pick<ContactAliasesModel, "formatTypingForThread">;
  permissions: Pick<PermissionsModel, "effectiveOnlineByUid">;
  sharing: Pick<SharingModel, "canQuickEditActiveGroupInfo">;
  mentions: Pick<MentionsModel, "isPinBannerDismissed">;
}

export function ConversationHeader({
  environment: { isPopoutMode, popoutAlwaysOnTop, lang, t, translateCode },
  account: { myProfile },
  inbox: { activeThread },
  replies: { activeThreadRootId, setActiveThreadRootId },
  details: { drawerOpen, setDrawerOpen, groupMembersCache },
  people: { setAliasModalTarget, setGroupRenameModalTarget, setProfileUid, presenceTickNow },
  pins: { pinnedMessages, setDismissedPinBannerByThread },
  layoutState: { setMobilePane },
  viewport: { unreadDividerCount },
  assistant: { aiConfig },
  miniSessions: {
    miniAppSidePanelOpen, setMiniAppSidePanelOpen, miniAppFullMode, setMiniAppFullMode,
    activeMiniAppSession, setActiveMiniAppSession, activeMiniAppSessionRef,
  },
  messageQuery: { inChatSearchOpen, setInChatSearchOpen, inChatSearchInputRef },
  relayState: { relayCfg },
  callState: { callActionBusy },
  languageTools: { activeThreadLang, handleToggleThreadTranslate },
  responsiveLayout: { layout },
  tezaPeers: { getTezaPeerStatus },
  callActions: { handleStartVoiceCall, handleStartVideoCall },
  assistantTasks: { handleSummarizeUnread },
  quickInsert: { handleJumpToDrawerTtl },
  popout: { handleOpenChatPopout, handleTogglePopoutAlwaysOnTop, handleFocusPopoutInMain },
  conversationStatus: { activeCallCheck },
  miniDirectory: { activeGroupApprovedMiniApps },
  launchMiniApp: { openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel },
  hiddenChats: { handleToggleHidden },
  storageCleanup: { activeThreadDetails },
  contactAliases: { formatTypingForThread },
  permissions: { effectiveOnlineByUid },
  sharing: { canQuickEditActiveGroupInfo },
  mentions: { isPinBannerDismissed },
}: Inputs) {
  if (!activeThread) return null;
  return (
      <header
      className="@container flex h-14 shrink-0 items-center justify-between gap-2 px-4"
      style={{
        background: "var(--bg-sidebar)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {!isPopoutMode && layout.mode === "single" && (
          <button
            type="button"
            onClick={() => setMobilePane("list")}
            title={t("backToConversationList")}
            className="hover-menu -ml-1.5 shrink-0 rounded-lg p-1.5 transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        )}
        {(() => {
          const activePresence =
            activeThread.kind === "direct"
              ? effectiveOnlineByUid[activeThread.id]
              : undefined;
          const activeIsOnline = Boolean(activePresence?.is_online);
          const activePresenceLabel = activePresence
            ? formatOnlinePresence(
                activePresence.is_online,
                activePresence.last_online_ts,
                lang,
                presenceTickNow,
              )
            : "";
          const { primary: headerPrimaryTitle, secondary: headerOriginalTitle } =
            formatDisplayNameWithOriginal(
              activeThread.title,
              activeThread.alias,
              activeThread.original_name,
            );
          const activeTypingLabel = formatTypingForThread(activeThread);

          return (
            <>
              {activeThread.kind === "direct" ? (
                <button
                  type="button"
                  onClick={() => setProfileUid(activeThread.id)}
                  title={t("lookupProfile")}
                  className="relative shrink-0 rounded-full transition hover:opacity-85"
                >
                  <ThreadAvatar
                    avatar={activeThread.avatar}
                    title={headerPrimaryTitle || activeThread.title}
                    kind={activeThread.kind}
                    size="sm"
                    userId={activeThread.id}
                  />
                  {activeIsOnline && (
                    <span
                      title={activePresenceLabel}
                      className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2"
                      style={{ ["--tw-ring-color" as string]: "var(--bg-sidebar)" }}
                    />
                  )}
                </button>
              ) : activeThread.kind === "group" ? (
                <button
                  type="button"
                  onClick={() => setDrawerOpen((v) => !v)}
                  title={t("threadInfoTitle")}
                  className="shrink-0 rounded-full transition hover:opacity-85"
                >
                  <ThreadAvatar
                    avatar={activeThread.avatar}
                    title={headerPrimaryTitle || activeThread.title}
                    kind={activeThread.kind}
                    size="sm"
                  />
                </button>
              ) : (
                <ThreadAvatar
                  avatar={activeThread.avatar}
                  title={headerPrimaryTitle || activeThread.title}
                  kind={activeThread.kind}
                  size="sm"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <h2 className="chat-header-title min-w-0 truncate font-semibold">
                    {headerPrimaryTitle || activeThread.title}
                  </h2>
                  {headerOriginalTitle && (
                    <span
                      className="truncate text-[12.5px] font-normal"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      ({headerOriginalTitle})
                    </span>
                  )}
                  {activeThread.kind === "direct" && (
                    <button
                      type="button"
                      data-testid="chat-header-alias-btn"
                      onClick={() =>
                        setAliasModalTarget({
                          uid: activeThread.id,
                          title: activeThread.title,
                          alias: activeThread.alias,
                          originalName: activeThread.original_name,
                          avatar: activeThread.avatar,
                        })
                      }
                      title={t("contactAliasEditBtn")}
                      aria-label={t("contactAliasEditBtn")}
                      className="hover-menu shrink-0 rounded-md p-1 opacity-60 transition hover:opacity-100"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {activeThread.kind === "group" && canQuickEditActiveGroupInfo && (
                    <button
                      type="button"
                      data-testid="chat-header-group-rename-btn"
                      onClick={() =>
                        setGroupRenameModalTarget({
                          groupId: activeThread.id,
                          title: activeThread.title,
                          avatar: activeThread.avatar,
                        })
                      }
                      title={t("groupAdminRenameBtn")}
                      aria-label={t("groupAdminRenameBtn")}
                      className="hover-menu shrink-0 rounded-md p-1 opacity-60 transition hover:opacity-100"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {activeThread.is_hidden && (
                    <button
                      type="button"
                      onClick={() => void handleToggleHidden(activeThread, false)}
                      title={t("unhideThread")}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      <EyeOff className="h-3 w-3" />
                      <span>{t("hiddenBadge")}</span>
                    </button>
                  )}
                  {activeThread.kind !== "cloud" && (activeThread.ttl_ms ?? 0) > 0 && (
                    <button
                      type="button"
                      data-testid="chat-header-ttl-badge"
                      onClick={handleJumpToDrawerTtl}
                      title={t("ttlHeaderBadgeTitle", {
                        duration: formatTtlLabel(activeThread.ttl_ms!, lang),
                      })}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      <Timer className="h-3 w-3 shrink-0" />
                      <span>{formatTtlLabel(activeThread.ttl_ms!, lang, true)}</span>
                    </button>
                  )}
                </div>
                <p
                  className={`flex items-center gap-1.5 text-[13px] ${activeTypingLabel ? "font-medium italic" : ""}`}
                  style={{
                    color: activeTypingLabel
                      ? "var(--accent)"
                      : activeThread.kind === "direct" && activeIsOnline
                        ? "var(--status-success-text)"
                        : "var(--text-secondary)",
                  }}
                >
                  {activeTypingLabel ? (
                    activeTypingLabel
                  ) : activeThread.kind === "group" ? (
                    (() => {
                      const members =
                        activeThreadDetails?.members ??
                        groupMembersCache[activeThread.id] ??
                        [];
                      const cnt = activeThreadDetails?.total_members || members.length || 0;
                      let tezaPeerCnt = 0;
                      let tezaLanCnt = 0;
                      for (const m of members) {
                        const st = getTezaPeerStatus(m.id);
                        if (st) {
                          tezaPeerCnt += 1;
                          if (st.mode === "lan_online") tezaLanCnt += 1;
                        }
                      }
                      return (
                        <>
                          <span>
                            {cnt > 0
                              ? t("groupMembersLine", { count: cnt })
                              : t("groupChatLabel")}
                          </span>
                          {tezaPeerCnt > 0 && (
                            <span
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10.5px] font-semibold"
                              style={
                                tezaLanCnt > 0
                                  ? {
                                      background: "rgba(16, 185, 129, 0.14)",
                                      color: "var(--status-success-text)",
                                    }
                                  : {
                                      background: "rgba(14, 165, 233, 0.14)",
                                      color: "var(--status-info-text)",
                                    }
                              }
                            >
                              <span
                                className={`inline-block h-1.5 w-1.5 rounded-full ${
                                  tezaLanCnt > 0 ? "bg-emerald-500" : "bg-sky-500"
                                }`}
                              />
                              <span>{t("tezaMembersSummary", { count: tezaPeerCnt })}</span>
                            </span>
                          )}
                        </>
                      );
                    })()
                  ) : activeThread.kind === "cloud" ? (
                    t("myCloudShort")
                  ) : activePresenceLabel ? (
                    <>
                      {activeIsOnline && (
                        <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                      )}
                      <span className="truncate">{activePresenceLabel}</span>
                    </>
                  ) : (
                    t("directChatLabel")
                  )}
                </p>
              </div>
            </>
          );
        })()}
      </div>
      <div data-tour="chat-header-actions" className="flex shrink-0 items-center gap-0.5 @[560px]:gap-1 @[700px]:gap-1.5">
        {pinnedMessages.length > 0 && isPinBannerDismissed && (
          <button
            type="button"
            data-testid="restore-pinned-banner-btn"
            onClick={() => {
              const tid = activeThread.id;
              setDismissedPinBannerByThread((prev) => {
                if (!prev[tid]) return prev;
                const next = { ...prev };
                delete next[tid];
                return next;
              });
            }}
            title={t("showPinnedMessagesCount", { count: pinnedMessages.length })}
            aria-label={t("showPinnedMessagesCount", { count: pinnedMessages.length })}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold transition hover:opacity-85"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <Pin className="h-3.5 w-3.5 shrink-0 rotate-45" />
            <span className="tabular-nums">{pinnedMessages.length}</span>
          </button>
        )}
        {activeThread.kind === "direct" &&
          activeThread.id !== "cloud-me" &&
          activeThread.id !== myProfile?.uid && (
            <>
              <button
                type="button"
                disabled={!activeCallCheck.allowed || callActionBusy}
                onClick={() => void handleStartVoiceCall(activeThread.id, activeThread.title)}
                title={
                  activeCallCheck.disabledReason === "relay_enabled"
                    ? t("callDisabledRelayTooltip")
                    : activeCallCheck.disabledReason === "busy"
                      ? t("callAlreadyActiveTooltip")
                      : t("callVoiceTitle")
                }
                className="shrink-0 rounded-lg p-2 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                style={{
                  color: activeCallCheck.allowed
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                  background: activeCallCheck.allowed
                    ? "var(--accent-soft)"
                    : "transparent",
                }}
              >
                <Phone className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={!activeCallCheck.allowed || callActionBusy}
                onClick={() => void handleStartVideoCall(activeThread.id, activeThread.title)}
                title={
                  activeCallCheck.disabledReason === "relay_enabled"
                    ? t("callDisabledRelayTooltip")
                    : activeCallCheck.disabledReason === "busy"
                      ? t("callAlreadyActiveTooltip")
                      : t("callVideoTitle")
                }
                aria-label={t("callVideoTitle")}
                className="shrink-0 rounded-lg p-2 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                style={{
                  color: activeCallCheck.allowed
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                  background: activeCallCheck.allowed
                    ? "var(--accent-soft)"
                    : "transparent",
                }}
              >
                <Video className="h-4 w-4" />
              </button>
            </>
          )}
        {activeThread.kind === "group" &&
          activeGroupApprovedMiniApps.slice(0, 2).map((binding) => {
            const isActivePill =
              miniAppSidePanelOpen &&
              activeMiniAppSession?.app_id === binding.app_id &&
              activeMiniAppSession?.group_id === binding.group_id;
            return (
              <button
                key={`hdr-ma-${binding.app_id}-${binding.version}`}
                type="button"
                data-testid={`chat-header-group-miniapp-${binding.app_id}`}
                onClick={() => {
                  if (isActivePill) {
                    handleCloseMiniAppSidePanel();
                  } else {
                    void openMiniAppWithPermissionCheck({
                      appId: binding.app_id,
                      mode: "side-panel",
                      groupId: binding.group_id,
                      manifestHint: binding.manifest,
                      sha256Hint: binding.sha256,
                    });
                  }
                }}
                title={binding.manifest.name}
                className="hidden shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-85 @[760px]:inline-flex"
                style={{
                  background: isActivePill ? "var(--accent)" : "var(--accent-soft)",
                  color: isActivePill ? "var(--text-on-accent)" : "var(--accent)",
                }}
              >
                <Blocks className="h-3 w-3 shrink-0" />
                <span className="max-w-[120px] truncate">{binding.manifest.name}</span>
              </button>
            );
          })}
        <button
          type="button"
          data-testid="chat-header-miniapps-toggle"
          onClick={() => {
            if (miniAppSidePanelOpen && !miniAppFullMode) {
              handleCloseMiniAppSidePanel();
            } else {
              setMiniAppFullMode(false);
              if (layout.autoCompactDrawer) setDrawerOpen(false);
              const curSess = activeMiniAppSessionRef.current;
              const staleGroupSession = shouldCloseMiniAppSessionOnThreadChange(
                curSess,
                activeThread,
              );
              if (staleGroupSession && curSess) {
                void bridge.miniappCloseSession(curSess.session_id).catch(() => undefined);
                setActiveMiniAppSession(null);
              }
              if (!curSess || staleGroupSession) {
                const groupFirst = activeGroupApprovedMiniApps[0];
                if (groupFirst) {
                  void openMiniAppWithPermissionCheck({
                    appId: groupFirst.app_id,
                    mode: "side-panel",
                    groupId: groupFirst.group_id,
                    manifestHint: groupFirst.manifest,
                    sha256Hint: groupFirst.sha256,
                  });
                } else {
                  setMiniAppSidePanelOpen(true);
                }
              } else {
                setMiniAppSidePanelOpen(true);
              }
            }
          }}
          title={t("miniAppSidePanelToggleTitle")}
          aria-label={t("miniAppSidePanelToggleTitle")}
          className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
          style={{
            color:
              miniAppSidePanelOpen && !miniAppFullMode
                ? "var(--accent)"
                : "var(--text-secondary)",
            background:
              miniAppSidePanelOpen && !miniAppFullMode
                ? "var(--accent-soft)"
                : "transparent",
          }}
        >
          <Blocks className="h-4 w-4" />
        </button>
        {aiConfig?.enabled && !relayCfg?.enabled && (
          <AiSummaryHeaderButton
            threadId={activeThread.id}
            unreadDividerCount={unreadDividerCount}
            onSummarize={(tid) => void handleSummarizeUnread(tid)}
          />
        )}
        <button
          onClick={handleToggleThreadTranslate}
          title={
            activeThreadLang
              ? t("autoTranslateOn", { lang: activeThreadLang })
              : t("autoTranslateOff", { lang: translateCode })
          }
          className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
          style={{
            color: activeThreadLang ? "var(--accent)" : "var(--text-secondary)",
            background: activeThreadLang ? "var(--accent-soft)" : "transparent",
          }}
        >
          <Languages className="h-4 w-4" />
        </button>
        <button
          onClick={() => {
            setInChatSearchOpen((v) => {
              const next = !v;
              if (next) setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
              return next;
            });
          }}
          title={t("searchInChatTitle")}
          className="shrink-0 rounded-lg p-2 hover:opacity-80"
          style={{
            color: inChatSearchOpen ? "var(--accent)" : "var(--text-secondary)",
            background: inChatSearchOpen ? "var(--accent-soft)" : "transparent",
          }}
        >
          <Search className="h-4 w-4" />
        </button>
        {isPopoutMode ? (
          <>
            <button
              type="button"
              data-testid="popout-always-on-top-btn"
              onClick={handleTogglePopoutAlwaysOnTop}
              title={
                popoutAlwaysOnTop
                  ? t("popoutUnpinOnTopTitle")
                  : t("popoutPinOnTopTitle")
              }
              aria-label={
                popoutAlwaysOnTop
                  ? t("popoutUnpinOnTopTitle")
                  : t("popoutPinOnTopTitle")
              }
              aria-pressed={popoutAlwaysOnTop}
              className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
              style={{
                color: popoutAlwaysOnTop ? "var(--accent)" : "var(--text-secondary)",
                background: popoutAlwaysOnTop ? "var(--accent-soft)" : "transparent",
              }}
            >
              {popoutAlwaysOnTop ? (
                <PinOff className="h-4 w-4" />
              ) : (
                <Pin className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              data-testid="popout-open-in-main-btn"
              onClick={handleFocusPopoutInMain}
              title={t("popoutOpenInMainTitle")}
              aria-label={t("popoutOpenInMainTitle")}
              className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
            >
              <MessageSquare className="h-4 w-4" />
            </button>
          </>
        ) : (
          isTauri() && (
            <button
              type="button"
              data-testid="chat-header-popout-btn"
              onClick={() => handleOpenChatPopout(activeThread)}
              title={t("openInNewWindowTitle")}
              aria-label={t("openInNewWindowTitle")}
              className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
            >
              <ExternalLink className="h-4 w-4" />
            </button>
          )
        )}
        <button
          onClick={() => {
            if (activeThreadRootId) {
              setActiveThreadRootId(null);
              setDrawerOpen(true);
            } else {
              setDrawerOpen((v) => !v);
            }
          }}
          title={t("threadInfoTitle")}
          className="shrink-0 rounded-lg p-2 hover:opacity-80"
          style={{
            color: drawerOpen && !activeThreadRootId ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <Info className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
