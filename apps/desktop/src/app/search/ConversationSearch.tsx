import { AlertCircle, ChevronDown, ChevronUp, Loader2, Search, X } from "lucide-react";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { MessageQueryModel } from "./useMessageQuery";
import type { SearchConversationModel } from "./useSearchConversation";
import type { PermissionsModel } from "../groups/usePermissions";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  messageQuery: Pick<MessageQueryModel,
    | "inChatSearchOpen" | "setInChatSearchOpen" | "inChatSearchQuery" | "setInChatSearchQuery"
    | "inChatSearchSender" | "setInChatSearchSender" | "inChatSearchFromDate"
    | "setInChatSearchFromDate" | "inChatSearchToDate" | "setInChatSearchToDate"
    | "inChatSearchUrgentOnly" | "setInChatSearchUrgentOnly" | "inChatComposing"
    | "setInChatComposing" | "inChatSearchInputRef"
  >;
  searchConversation: Pick<SearchConversationModel,
    | "inChatRequest" | "inChatSearchBusy" | "inChatMatches" | "inChatMatchIdx" | "stepInChat"
  >;
  permissions: Pick<PermissionsModel, "inChatSenderOptions">;
}

export function ConversationSearch({
  environment: { t },
  messageQuery: {
    inChatSearchOpen, setInChatSearchOpen, inChatSearchQuery, setInChatSearchQuery,
    inChatSearchSender, setInChatSearchSender, inChatSearchFromDate, setInChatSearchFromDate,
    inChatSearchToDate, setInChatSearchToDate, inChatSearchUrgentOnly, setInChatSearchUrgentOnly,
    inChatComposing, setInChatComposing, inChatSearchInputRef,
  },
  searchConversation: {
    inChatRequest, inChatSearchBusy, inChatMatches, inChatMatchIdx, stepInChat,
  },
  permissions: { inChatSenderOptions },
}: Inputs) {
  return (
    <>
      {inChatSearchOpen && (
        <div
          className="flex shrink-0 flex-col gap-1.5 px-4 py-2 text-[13.5px]"
          style={{
            background: "var(--bg-surface)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
            <input
              ref={inChatSearchInputRef}
              value={inChatSearchQuery}
              onChange={(e) => setInChatSearchQuery(e.target.value)}
              onCompositionStart={() => setInChatComposing(true)}
              onCompositionEnd={(e) => {
                setInChatSearchQuery(e.currentTarget.value);
                setInChatComposing(false);
              }}
              onKeyDown={(e) => {
                if (inChatComposing || isImeComposingEvent(e)) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  setInChatSearchOpen(false);
                  setInChatSearchQuery("");
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  stepInChat(e.shiftKey ? -1 : 1);
                }
              }}
              placeholder={t("searchInChatPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-[14px] outline-none"
            />
            {inChatSearchBusy && (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-70" />
            )}
            {inChatRequest && (
              <span className="shrink-0 text-xs font-mono" style={{ color: "var(--text-secondary)" }}>
                {inChatMatchIdx >= 0
                  ? `${inChatMatchIdx + 1}/${inChatMatches.length}`
                  : t("searchResultsCount", { count: inChatMatches.length })}
              </span>
            )}
            <button
              type="button"
              disabled={inChatMatches.length === 0}
              onClick={() => stepInChat(-1)}
              title="Kết quả trước"
              className="hover-menu rounded p-1 disabled:opacity-35"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={inChatMatches.length === 0}
              onClick={() => stepInChat(1)}
              title="Kết quả sau"
              className="hover-menu rounded p-1 disabled:opacity-35"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setInChatSearchOpen(false)}
              title="Đóng tìm kiếm (Esc)"
              className="hover-menu rounded p-1"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <select
              value={inChatSearchSender}
              onChange={(e) => setInChatSearchSender(e.target.value)}
              className="max-w-[160px] rounded-md px-2 py-1 text-xs outline-none"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">{t("searchFilterAllSenders")}</option>
              {inChatSenderOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={inChatSearchFromDate}
              onChange={(e) => setInChatSearchFromDate(e.target.value)}
              title={t("searchFilterFromDate")}
              aria-label={t("searchFilterFromDate")}
              className="rounded-md px-1.5 py-0.5 text-xs outline-none"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <span className="opacity-50">–</span>
            <input
              type="date"
              value={inChatSearchToDate}
              onChange={(e) => setInChatSearchToDate(e.target.value)}
              title={t("searchFilterToDate")}
              aria-label={t("searchFilterToDate")}
              className="rounded-md px-1.5 py-0.5 text-xs outline-none"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="button"
              onClick={() => setInChatSearchUrgentOnly((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition"
              style={{
                background: inChatSearchUrgentOnly
                  ? "rgba(239,68,68,0.16)"
                  : "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: inChatSearchUrgentOnly ? "#ef4444" : "var(--text-secondary)",
              }}
            >
              <AlertCircle className="h-3 w-3" />
              <span>{t("searchFilterUrgentOnly")}</span>
            </button>
            {(inChatSearchSender ||
              inChatSearchFromDate ||
              inChatSearchToDate ||
              inChatSearchUrgentOnly) && (
              <button
                type="button"
                onClick={() => {
                  setInChatSearchSender("");
                  setInChatSearchFromDate("");
                  setInChatSearchToDate("");
                  setInChatSearchUrgentOnly(false);
                }}
                className="rounded-md px-2 py-1 text-xs font-medium hover:underline"
                style={{ color: "var(--accent)" }}
              >
                {t("searchFilterClear")}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
