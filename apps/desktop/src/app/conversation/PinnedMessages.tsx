import { ChevronDown, ChevronUp, Pin, PinOff, Search, X } from "lucide-react";
import { formatThreadTime } from "../../utils/threadState";
import { matchesSearchQuery } from "../../utils/searchNormalize";
import { formatTezaAppPreview } from "../../utils/tezaAppMessage";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "./useInbox";
import type { PinsModel } from "./usePins";
import type { PinnedMessagesModel } from "./usePinnedMessages";
import type { MessageNavigationModel } from "./useMessageNavigation";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { MessageActionsModel } from "../messages/useMessageActions";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "t">;
  inbox: Pick<InboxModel, "activeThread">;
  pins: Pick<PinsModel,
    | "pinnedMessages" | "setPinnedIdx" | "pinnedListOpen" | "setPinnedListOpen"
    | "setDismissedPinBannerByThread" | "confirmUnpinId" | "setConfirmUnpinId"
    | "pinnedFilterQuery" | "setPinnedFilterQuery" | "pinnedBarRef"
  >;
  pinnedMessages: Pick<PinnedMessagesModel,
    | "activePinnedIdx" | "currentPinned" | "isPinBannerDismissed"
  >;
  messageNavigation: Pick<MessageNavigationModel, "jumpToMsg">;
  contactActions: Pick<ContactActionsModel, "aliasByUid">;
  messageActions: Pick<MessageActionsModel, "handleTogglePinMessage">;
}

export function PinnedMessages({
  environment: { lang, t },
  inbox: { activeThread },
  pins: {
    pinnedMessages, setPinnedIdx, pinnedListOpen, setPinnedListOpen, setDismissedPinBannerByThread,
    confirmUnpinId, setConfirmUnpinId, pinnedFilterQuery, setPinnedFilterQuery, pinnedBarRef,
  },
  pinnedMessages: { activePinnedIdx, currentPinned, isPinBannerDismissed },
  messageNavigation: { jumpToMsg },
  contactActions: { aliasByUid },
  messageActions: { handleTogglePinMessage },
}: Inputs) {
  if (!activeThread) return null;
  return (
    <>
      {currentPinned && !isPinBannerDismissed && (
        <div
          ref={pinnedBarRef}
          className="relative shrink-0 text-[13px]"
          style={{
            background: "var(--bg-surface)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between gap-2 px-4 py-2">
            <button
              type="button"
              onClick={() => void jumpToMsg(currentPinned.msg_id)}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition hover:opacity-85"
            >
              <Pin
                className="h-4 w-4 shrink-0 rotate-45"
                style={{ color: "var(--accent)" }}
              />
              <div
                className="min-w-0 flex-1 border-l-2 pl-2"
                style={{ borderColor: "var(--accent)" }}
              >
                <div
                  className="flex items-center gap-1.5 text-xs font-semibold"
                  style={{ color: "var(--accent)" }}
                >
                  <span>{t("pinnedBadgeTitle")}</span>
                  {pinnedMessages.length > 1 && (
                    <span className="tabular-nums">
                      ({activePinnedIdx + 1}/{pinnedMessages.length})
                    </span>
                  )}
                </div>
                <div className="truncate" style={{ color: "var(--text-primary)" }}>
                  {(() => {
                    const pSender =
                      (!currentPinned.is_outgoing && currentPinned.sender_id
                        ? aliasByUid.get(currentPinned.sender_id)
                        : undefined) || currentPinned.sender_name;
                    return pSender ? `${pSender}: ` : "";
                  })()}
                  {formatTezaAppPreview(currentPinned.text) ||
                    currentPinned.attachment_name ||
                    t("attachmentFallbackLabel")}
                </div>
              </div>
            </button>
            <div className="flex shrink-0 items-center gap-0.5">
              {pinnedMessages.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setPinnedIdx(
                        (i) => (i - 1 + pinnedMessages.length) % pinnedMessages.length,
                      )
                    }
                    title={
                      lang === "en"
                        ? "Previous pinned message"
                        : lang === "ko"
                          ? "이전 고정 메시지"
                          : "Tin ghim trước"
                    }
                    aria-label={
                      lang === "en"
                        ? "Previous pinned message"
                        : lang === "ko"
                          ? "이전 고정 메시지"
                          : "Tin ghim trước"
                    }
                    className="hover-menu rounded-lg p-1.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPinnedIdx((i) => (i + 1) % pinnedMessages.length)}
                    title={t("pinnedNextTitle")}
                    aria-label={t("pinnedNextTitle")}
                    className="hover-menu rounded-lg p-1.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setPinnedListOpen((v) => !v)}
                title={
                  pinnedListOpen
                    ? t("close")
                    : `${t("folderAll")} (${pinnedMessages.length})`
                }
                className="hover-menu rounded-lg px-2 py-1 text-xs font-medium"
                style={{ color: "var(--accent)" }}
              >
                {pinnedListOpen ? t("close") : `${t("folderAll")} (${pinnedMessages.length})`}
              </button>
              <button
                type="button"
                data-testid="dismiss-pinned-banner-btn"
                onClick={() => {
                  setPinnedListOpen(false);
                  setDismissedPinBannerByThread((prev) => ({
                    ...prev,
                    [activeThread.id]: pinnedMessages.map((pm) => pm.msg_id),
                  }));
                }}
                title={
                  lang === "en"
                    ? "Hide pinned banner"
                    : lang === "ko"
                      ? "고정 배너 숨기기"
                      : "Ẩn thanh tin ghim"
                }
                aria-label={
                  lang === "en"
                    ? "Hide pinned banner"
                    : lang === "ko"
                      ? "고정 배너 숨기기"
                      : "Ẩn thanh tin ghim"
                }
                className="hover-menu rounded-lg p-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {pinnedListOpen && (
            <div
              data-teza-floating-popup="true"
              className="absolute inset-x-0 top-full z-30 flex max-h-[min(420px,60vh)] flex-col overflow-hidden shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <div className="shrink-0 space-y-2 px-3 pt-2 pb-1.5">
                <div
                  className="flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>{t("pinnedListHeader", { count: pinnedMessages.length })}</span>
                  <span className="tabular-nums opacity-75">
                    {activePinnedIdx + 1}/{pinnedMessages.length}
                  </span>
                </div>
                {pinnedMessages.length > 5 && (
                  <div
                    className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <Search
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                    />
                    <input
                      value={pinnedFilterQuery}
                      onChange={(e) => setPinnedFilterQuery(e.target.value)}
                      placeholder={
                        lang === "en"
                          ? "Filter pinned messages..."
                          : lang === "ko"
                            ? "고정 메시지 필터..."
                            : "Lọc nhanh tin đã ghim..."
                      }
                      className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    />
                    {pinnedFilterQuery && (
                      <button
                        type="button"
                        onClick={() => setPinnedFilterQuery("")}
                        title={t("clearSearchTitle")}
                        className="hover-menu rounded p-0.5"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-2.5">
                {(() => {
                  const fq = pinnedFilterQuery.trim();
                  const indexed = pinnedMessages.map((pm, origIdx) => ({ pm, origIdx }));
                  const filteredPins = fq
                    ? indexed.filter(({ pm }) => {
                        const senderAlias =
                          !pm.is_outgoing && pm.sender_id
                            ? aliasByUid.get(pm.sender_id) || ""
                            : "";
                        return matchesSearchQuery(
                          `${senderAlias}\n${pm.sender_name || ""}\n${formatTezaAppPreview(pm.text) || ""}\n${pm.attachment_name || ""}`,
                          fq,
                        );
                      })
                    : indexed;
                  if (filteredPins.length === 0) {
                    return (
                      <div
                        className="py-4 text-center text-xs"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("emptySearch")}
                      </div>
                    );
                  }
                  return filteredPins.map(({ pm, origIdx }) => {
                    const isCurrentPin = origIdx === activePinnedIdx;
                    const isConfirmingUnpin = confirmUnpinId === pm.msg_id;
                    return (
                      <div
                        key={pm.msg_id}
                        className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 transition"
                        style={{
                          background: isCurrentPin
                            ? "var(--accent-soft)"
                            : "var(--bg-surface)",
                          border: isCurrentPin
                            ? "1px solid var(--accent)"
                            : "1px solid transparent",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setPinnedIdx(origIdx);
                            setPinnedListOpen(false);
                            void jumpToMsg(pm.msg_id);
                          }}
                          className="min-w-0 flex-1 text-left transition hover:opacity-85"
                        >
                          <div
                            className="flex items-center gap-1.5 truncate text-xs font-semibold"
                            style={{ color: "var(--accent)" }}
                          >
                            <span className="shrink-0 tabular-nums opacity-80">
                              #{origIdx + 1}
                            </span>
                            <span className="truncate">
                              {((!pm.is_outgoing && pm.sender_id
                                ? aliasByUid.get(pm.sender_id)
                                : undefined) ||
                                pm.sender_name ||
                                t("msgFallbackLabel"))}{" "}
                              · {pm.ts > 0 ? formatThreadTime(pm.ts, lang) : ""}
                            </span>
                          </div>
                          <div
                            className="truncate text-[13px]"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {formatTezaAppPreview(pm.text) ||
                              pm.attachment_name ||
                              t("attachmentFallbackLabel")}
                          </div>
                        </button>
                        {isConfirmingUnpin ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmUnpinId(null);
                                handleTogglePinMessage(pm);
                              }}
                              className="rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-90"
                              style={{
                                background: "var(--danger-bg)",
                                color: "var(--danger-text)",
                              }}
                            >
                              {lang === "en"
                                ? "Confirm"
                                : lang === "ko"
                                  ? "확인"
                                  : "Xác nhận"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmUnpinId(null)}
                              className="hover-menu rounded-lg px-1.5 py-1 text-[11px] font-medium"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("cancel")}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmUnpinId(pm.msg_id)}
                            title={t("unpinThisMsg")}
                            className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <PinOff className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              {lang === "en"
                                ? "Unpin"
                                : lang === "ko"
                                  ? "고정 해제"
                                  : "Bỏ ghim"}
                            </span>
                          </button>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
