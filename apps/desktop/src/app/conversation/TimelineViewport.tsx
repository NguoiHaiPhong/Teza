import { AtSign, ChevronDown, RefreshCw } from "lucide-react";
import { extractCleanSelectionText } from "../../utils/clipboard";
import { FloatingDatePill } from "../../components/FloatingDatePill";
import { VirtualizedTimelineRows } from "../../components/VirtualizedTimelineRows";
import { resolveStickyBottomOnScroll } from "../../utils/virtualTimeline";
import { formatCornerBadgeCount } from "../../utils/chatNavigation";
import { DirectHistoryRestoreBanner } from "../../components/DirectHistoryRestoreBanner";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "./useInbox";
import type { BackupStateModel } from "../sync/useBackupState";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { ViewportModel } from "./useViewport";
import type { PreferenceSyncModel } from "../settings/usePreferenceSync";
import type { ScrollControlsModel } from "./useScrollControls";
import type { ReadReceiptsModel } from "./useReadReceipts";
import type { ReloadHistoryModel } from "./useReloadHistory";
import type { RestoreCloudModel } from "../sync/useRestoreCloud";
import type { WindowEventsModel } from "./useWindowEvents";
import type { ConversationStatusModel } from "./useConversationStatus";
import type { VisibleHistoryModel } from "./useVisibleHistory";
import type { DateNavigationModel } from "./useDateNavigation";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { TimelineLayoutModel } from "./useTimelineLayout";
import type { TimelineSelectionModel } from "./useTimelineSelection";
import type { TimelineRendererModel } from "./useTimelineRenderer";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  inbox: Pick<InboxModel,
    | "selectedId" | "messages" | "hasMoreHistory" | "hasNewerHistory" | "hasNewerHistoryRef"
  >;
  backupState: Pick<BackupStateModel,
    | "setDismissedRestoreBannerIds" | "gdriveRestoreBusy" | "setLocalBackupModalState"
  >;
  actionsState: Pick<ActionsStateModel, "selectMode">;
  viewport: Pick<ViewportModel,
    | "loadingMessages" | "setShowScrollDown" | "showScrollDown" | "setUnreadBelow"
    | "unreadBelow" | "datePickerOpen" | "datePickerValue" | "setDatePickerValue"
    | "dateJumpBusy" | "setLiveUnreadMentionIds" | "virtualTimelineRef" | "floatingDatePillRef"
    | "scrollRafRef" | "showScrollDownRef" | "bottomRef" | "scrollContainerRef"
    | "messagesContentRef" | "stickToBottomRef" | "initialScrollReadyRef"
    | "lastProgrammaticScrollAtRef" | "restoringChatStageScrollRef" | "chatStageVisibleRef"
    | "savedThreadScrollRef" | "visibleMessagesRef" | "lastUserScrollIntentAtRef"
    | "threadSwitchAtRef" | "lastObservedScrollTopRef" | "lastObservedScrollHeightRef"
  >;
  preferenceSync: PreferenceSyncModel;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  readReceipts: ReadReceiptsModel;
  reloadHistory: ReloadHistoryModel;
  restoreCloud: RestoreCloudModel;
  windowEvents: Pick<WindowEventsModel, "loadOlderMessages" | "loadingOlder">;
  conversationStatus: Pick<ConversationStatusModel, "showDirectHistoryRestoreBanner">;
  visibleHistory: Pick<VisibleHistoryModel,
    | "visibleMessages" | "hiddenRecalledCountInActiveChat" | "availableMessageDays"
    | "unreadMentionIds"
  >;
  dateNavigation: DateNavigationModel;
  contactActions: Pick<ContactActionsModel, "handleJumpToMsgVoid">;
  timelineLayout: Pick<TimelineLayoutModel,
    | "msgIdToEntryIndex" | "timelineEstimates" | "timelineKeys" | "timelineMeta"
  >;
  timelineSelection: Pick<TimelineSelectionModel,
    | "handleTimelineClickCapture" | "handleTimelineMouseDown"
  >;
  timelineRenderer: TimelineRendererModel;
}

export function TimelineViewport({
  environment: { t },
  inbox: { selectedId, messages, hasMoreHistory, hasNewerHistory, hasNewerHistoryRef },
  backupState: { setDismissedRestoreBannerIds, gdriveRestoreBusy, setLocalBackupModalState },
  actionsState: { selectMode },
  viewport: {
    loadingMessages, setShowScrollDown, showScrollDown, setUnreadBelow, unreadBelow, datePickerOpen,
    datePickerValue, setDatePickerValue, dateJumpBusy, setLiveUnreadMentionIds, virtualTimelineRef,
    floatingDatePillRef, scrollRafRef, showScrollDownRef, bottomRef, scrollContainerRef,
    messagesContentRef, stickToBottomRef, initialScrollReadyRef, lastProgrammaticScrollAtRef,
    restoringChatStageScrollRef, chatStageVisibleRef, savedThreadScrollRef, visibleMessagesRef,
    lastUserScrollIntentAtRef, threadSwitchAtRef, lastObservedScrollTopRef,
    lastObservedScrollHeightRef,
  },
  preferenceSync: { handleRecalledDisplayModeChange },
  scrollControls: { snapScrollToBottom },
  readReceipts: {
    isLatestMessageVisibleInViewport, completeMarkReadForThread, tryAutoMarkReadActiveThread,
  },
  reloadHistory: { reloadLatestMessages },
  restoreCloud: { handleRestoreHistoryFromGoogleDrive },
  windowEvents: { loadOlderMessages, loadingOlder },
  conversationStatus: { showDirectHistoryRestoreBanner },
  visibleHistory: {
    visibleMessages, hiddenRecalledCountInActiveChat, availableMessageDays, unreadMentionIds,
  },
  dateNavigation: {
    updateFloatingDateFromScroll, openDatePickerForTs, handleCloseDatePicker, handleJumpToDate,
    handleJumpToNextUnreadMention,
  },
  contactActions: { handleJumpToMsgVoid },
  timelineLayout: { msgIdToEntryIndex, timelineEstimates, timelineKeys, timelineMeta },
  timelineSelection: { handleTimelineClickCapture, handleTimelineMouseDown },
  timelineRenderer: { renderTimelineEntry },
}: Inputs) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <FloatingDatePill
        ref={floatingDatePillRef}
        datePickerOpen={datePickerOpen}
        datePickerValue={datePickerValue}
        dateJumpBusy={dateJumpBusy}
        availableMessageDays={availableMessageDays}
        onToggleDatePicker={openDatePickerForTs}
        onCloseDatePicker={handleCloseDatePicker}
        onDatePickerValueChange={setDatePickerValue}
        onSubmitDateJump={handleJumpToDate}
        onJumpToRecentDay={handleJumpToMsgVoid}
      />

      <div
        ref={scrollContainerRef}
        data-tour="chat-timeline"
        style={{ overflowAnchor: "none" }}
        onMouseDown={handleTimelineMouseDown}
        onClickCapture={handleTimelineClickCapture}
        onWheel={(e) => {
          lastUserScrollIntentAtRef.current = performance.now();
          if (e.deltaY < 0) stickToBottomRef.current = false;
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) {
            lastUserScrollIntentAtRef.current = performance.now();
            stickToBottomRef.current = false;
          }
        }}
        onScroll={() => {
          if (restoringChatStageScrollRef.current) return;
          if (scrollRafRef.current !== null) return;
          scrollRafRef.current = window.requestAnimationFrame(() => {
            scrollRafRef.current = null;
            const el = scrollContainerRef.current;
            if (!el || restoringChatStageScrollRef.current) return;
            const nowMs = performance.now();
            const contentTopOffset = messagesContentRef.current?.offsetTop ?? 0;
            const relScrollTop = Math.max(0, el.scrollTop - contentTopOffset);
            virtualTimelineRef.current?.handleScroll(relScrollTop, el.clientHeight || 720);
            updateFloatingDateFromScroll(el);
            const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            if (hasNewerHistoryRef.current && distFromBottom < 40 && selectedId) {
              void reloadLatestMessages(selectedId);
              return;
            }
            const stickyDecision = resolveStickyBottomOnScroll({
              currentlySticky: stickToBottomRef.current,
              prevScrollTop: lastObservedScrollTopRef.current,
              prevScrollHeight: lastObservedScrollHeightRef.current,
              nextScrollTop: el.scrollTop,
              nextScrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight,
              msSinceProgrammaticScroll: nowMs - lastProgrammaticScrollAtRef.current,
              msSinceUserScrollIntent: nowMs - lastUserScrollIntentAtRef.current,
            });
            if (stickyDecision.shouldSnapToBottom) {
              snapScrollToBottom();
              return;
            }
            stickToBottomRef.current = stickyDecision.nextSticky;
            lastObservedScrollTopRef.current = el.scrollTop;
            lastObservedScrollHeightRef.current = el.scrollHeight;
            if (
              initialScrollReadyRef.current &&
              !stickToBottomRef.current &&
              nowMs - threadSwitchAtRef.current > 300 &&
              nowMs - lastProgrammaticScrollAtRef.current > 180 &&
              el.scrollTop < 480 &&
              hasMoreHistory
            ) {
              void loadOlderMessages();
            }
            if (nowMs - lastProgrammaticScrollAtRef.current > 180) {
              if (initialScrollReadyRef.current && selectedId && chatStageVisibleRef.current) {
                savedThreadScrollRef.current.set(selectedId, {
                  atBottom: stickToBottomRef.current,
                  distFromBottom: Math.max(0, distFromBottom),
                });
              }
            }
            const farUp = distFromBottom > 220 || hasNewerHistoryRef.current;
            if (farUp !== showScrollDownRef.current) {
              setShowScrollDown(farUp);
            }
            if (!farUp) {
              setUnreadBelow((prev) => (prev > 0 ? 0 : prev));
              setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
            }
            const latestVisible =
              !hasNewerHistoryRef.current &&
              isLatestMessageVisibleInViewport(el, visibleMessagesRef.current);
            if ((distFromBottom < 180 || latestVisible) && selectedId && !hasNewerHistoryRef.current) {
              tryAutoMarkReadActiveThread({
                fromUserScroll: nowMs - lastUserScrollIntentAtRef.current < 600,
              });
            }
          });
        }}
        onCopy={(e) => {
          const target = e.target as HTMLElement | null;
          if (
            target &&
            (target.tagName === "INPUT" ||
              target.tagName === "TEXTAREA" ||
              target.isContentEditable)
          ) {
            return;
          }
          const cleanText = extractCleanSelectionText(window.getSelection());
          if (cleanText !== null) {
            e.preventDefault();
            e.clipboardData.setData("text/plain", cleanText);
          }
        }}
        className={`relative flex-1 overflow-y-auto px-5 py-2.5 ${
          selectMode ? "teza-select-mode" : ""
        }`}
      >
      {loadingMessages && messages.length === 0 && (
        <div className="flex h-full items-center justify-center gap-2 text-[14px]" style={{ color: "var(--text-secondary)" }}>
          <RefreshCw className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("loadingMessages")}</span>
        </div>
      )}
      {showDirectHistoryRestoreBanner && selectedId && (
        <DirectHistoryRestoreBanner
          gdriveBusy={gdriveRestoreBusy}
          onRestoreGoogleDrive={() => void handleRestoreHistoryFromGoogleDrive()}
          onImportLocalBackup={() =>
            setLocalBackupModalState({ open: true, tab: "import" })
          }
          onDismiss={() => {
            const tid = selectedId;
            setDismissedRestoreBannerIds((prev) => {
              const next = new Set(prev);
              next.add(tid);
              return next;
            });
          }}
        />
      )}
      {!loadingMessages && messages.length === 0 && (
        <div
          className={`flex items-center justify-center text-[14px] ${
            showDirectHistoryRestoreBanner ? "py-10" : "h-full"
          }`}
          style={{ color: "var(--text-secondary)" }}
        >
          {t("noMessagesYet")}
        </div>
      )}
      {!loadingMessages &&
        messages.length > 0 &&
        visibleMessages.length === 0 &&
        hiddenRecalledCountInActiveChat > 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 text-center text-[13.5px]">
            <span style={{ color: "var(--text-secondary)" }}>
              {t("recalledHiddenEmptyNotice", {
                count: hiddenRecalledCountInActiveChat,
              })}
            </span>
            <button
              type="button"
              onClick={() => handleRecalledDisplayModeChange("show")}
              className="rounded-full px-3.5 py-1 text-xs font-semibold transition hover:opacity-85"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {t("recalledShowAgainBtn")}
            </button>
          </div>
        )}
      {hasMoreHistory && (
        <div className="mb-3 flex justify-center">
          <button
            type="button"
            disabled={loadingOlder}
            onClick={() => void loadOlderMessages()}
            className="rounded-full px-3.5 py-1 text-[13px] font-medium shadow-xs transition hover:opacity-85 disabled:opacity-60"
            style={{ background: "var(--pill-bg)", color: "var(--pill-text)" }}
          >
            {loadingOlder ? t("loadingOlderMessages") : t("loadOlderMessages")}
          </button>
        </div>
      )}
      <VirtualizedTimelineRows
        ref={virtualTimelineRef}
        threadId={selectedId}
        timelineMeta={timelineMeta}
        timelineKeys={timelineKeys}
        timelineEstimates={timelineEstimates}
        msgIdToEntryIndex={msgIdToEntryIndex}
        scrollContainerRef={scrollContainerRef}
        messagesContentRef={messagesContentRef}
        bottomRef={bottomRef}
        stickToBottomRef={stickToBottomRef}
        lastProgrammaticScrollAtRef={lastProgrammaticScrollAtRef}
        renderEntry={renderTimelineEntry}
      />
      </div>

      {(unreadMentionIds.length > 0 || showScrollDown || hasNewerHistory) && (
        <div className="pointer-events-none absolute bottom-3.5 right-5 z-20 flex flex-col items-end gap-2.5">
          {unreadMentionIds.length > 0 && (
            <button
              type="button"
              onClick={handleJumpToNextUnreadMention}
              title={t("unreadMentionsCornerTitle", { count: unreadMentionIds.length })}
              aria-label={t("unreadMentionsCornerTitle", {
                count: unreadMentionIds.length,
              })}
              className="teza-anim-float-in pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full shadow-lg transition hover:-translate-y-0.5 hover:opacity-95"
              style={{
                background: "var(--bg-panel-solid)",
                color: "var(--accent)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <AtSign className="h-4 w-4" />
              <span
                className="absolute -right-1 -top-1.5 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none shadow-sm"
                style={{
                  background: "var(--accent)",
                  color: "var(--text-on-accent)",
                }}
              >
                {formatCornerBadgeCount(unreadMentionIds.length)}
              </span>
            </button>
          )}

          {(showScrollDown || hasNewerHistory) && (
            <button
              type="button"
              onClick={() => {
                if (hasNewerHistory && selectedId) {
                  void reloadLatestMessages(selectedId);
                  return;
                }
                stickToBottomRef.current = true;
                snapScrollToBottom();
                window.requestAnimationFrame(() => {
                  if (stickToBottomRef.current) {
                    snapScrollToBottom();
                  }
                });
                setUnreadBelow(0);
                setShowScrollDown(false);
                setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
                if (selectedId) completeMarkReadForThread(selectedId);
              }}
              title={t("scrollToBottomTitle")}
              aria-label={t("scrollToBottomTitle")}
              className={`teza-anim-float-in pointer-events-auto relative flex h-10 items-center justify-center rounded-full shadow-lg transition hover:-translate-y-0.5 hover:opacity-95 ${
                unreadBelow > 0 ? "gap-1.5 px-3.5 text-xs font-bold" : "w-10"
              }`}
              style={
                unreadBelow > 0
                  ? {
                      background: "var(--unread-pill-bg)",
                      color: "var(--unread-pill-text)",
                      border: "1px solid var(--unread-pill-border)",
                    }
                  : {
                      background: "var(--bg-panel-solid)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-subtle)",
                    }
              }
            >
              <ChevronDown
                className={unreadBelow > 0 ? "h-4 w-4 shrink-0" : "h-5 w-5"}
                style={{ color: unreadBelow > 0 ? "currentColor" : "var(--accent)" }}
              />
              {unreadBelow > 0 && (
                <span>
                  {t("unreadNewBelowPill", { count: formatCornerBadgeCount(unreadBelow) })}
                </span>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
