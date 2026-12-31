import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import type { ScheduleStateModel } from "./useScheduleState";

interface Inputs {
  scheduleState: Pick<ScheduleStateModel,
    | "schedules" | "setSchedules" | "setSchedulesLoading" | "scheduleRefreshSeqRef"
  >;
}

export function useScheduledItems({
  scheduleState: { schedules, setSchedules, setSchedulesLoading, scheduleRefreshSeqRef },
}: Inputs) {
  const pendingSchedulesCount = useMemo(
    () => schedules.filter((s) => s.status === "pending" || s.status === "sending").length,
    [schedules],
  );

  const attentionScheduleCount = useMemo(
    () => schedules.filter((s) => s.status === "missed" || s.status === "failed").length,
    [schedules],
  );

  const refreshSchedules = useCallback(async () => {
    const seq = ++scheduleRefreshSeqRef.current;
    setSchedulesLoading(true);
    try {
      const list = await bridge.scheduleList("all", 200);
      if (seq === scheduleRefreshSeqRef.current) {
        setSchedules(list);
      }
    } catch {
    } finally {
      if (seq === scheduleRefreshSeqRef.current) {
        setSchedulesLoading(false);
      }
    }
  }, []);

  return {
    pendingSchedulesCount, attentionScheduleCount, refreshSchedules,
  };
}

export type ScheduledItemsModel = ReturnType<typeof useScheduledItems>;
