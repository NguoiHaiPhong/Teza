import { useCallback } from "react";
import { bridge } from "../../bridge";
import { formatTtlLabel } from "../../utils/ttl";
import { chatStore } from "../../stores/chatStore";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { DetailsModel } from "../drawer/useDetails";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "tRef">;
  account: Pick<AccountModel, "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setThreads">;
  sidebarState: Pick<SidebarStateModel, "setThreadTtlSavingId">;
  details: Pick<DetailsModel,
    | "setDrawerOpen" | "setDrawerStack" | "drawerTtlSectionRef" | "setDrawerSettingsOpen"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function useExpiry({
  environment: { lang, tRef },
  account: { authedRef },
  feedback: { showError },
  inbox: { setThreads },
  sidebarState: { setThreadTtlSavingId },
  details: { setDrawerOpen, setDrawerStack, drawerTtlSectionRef, setDrawerSettingsOpen },
  alerts: { showSocialNotice },
}: Inputs) {
  const hydrateThreadTtls = useCallback(async (force = false) => {
    if (!authedRef.current) return;
    try {
      const ttlMap = await bridge.autodeleteGetConvers(force);
      if (!authedRef.current || !ttlMap) return;
      setThreads((prev) => {
        let changed = false;
        const next = prev.map((th) => {
          const nextTtl = ttlMap[th.id] ?? 0;
          if ((th.ttl_ms ?? 0) === nextTtl) return th;
          changed = true;
          return { ...th, ttl_ms: nextTtl };
        });
        return changed ? next : prev;
      });
    } catch {
    }
  }, [setThreads]);

  const handleSetThreadTtl = useCallback(
    async (threadId: string, ttlMs: number) => {
      if (!authedRef.current || !threadId) return;
      setThreadTtlSavingId(threadId);
      try {
        const updated = await bridge.threadSetTtl(threadId, ttlMs);
        const appliedTtl = updated?.ttl_ms ?? ttlMs;
        if (!chatStore.patchThread(threadId, { ttl_ms: appliedTtl })) {
          setThreads((prev) =>
            prev.map((th) => (th.id === threadId ? { ...th, ttl_ms: appliedTtl } : th)),
          );
        }
        showSocialNotice(
          appliedTtl > 0
            ? tRef.current("ttlUpdatedToast", {
                duration: formatTtlLabel(appliedTtl, lang),
              })
            : tRef.current("ttlDisabledToast"),
          "success",
        );
      } catch (err) {
        showError(err);
      } finally {
        setThreadTtlSavingId((cur) => (cur === threadId ? null : cur));
      }
    },
    [lang, setThreads, showError, showSocialNotice],
  );

  const handleJumpToDrawerTtl = useCallback(() => {
    setDrawerStack([]);
    setDrawerSettingsOpen(true);
    setDrawerOpen(true);
    window.setTimeout(() => {
      const target = drawerTtlSectionRef.current;
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("teza-setting-highlight");
      void target.offsetWidth;
      target.classList.add("teza-setting-highlight");
      window.setTimeout(() => {
        target.classList.remove("teza-setting-highlight");
      }, 1800);
    }, 120);
  }, []);

  return {
    hydrateThreadTtls, handleSetThreadTtl, handleJumpToDrawerTtl,
  };
}

export type ExpiryModel = ReturnType<typeof useExpiry>;
