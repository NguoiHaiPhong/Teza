import { useRef, useState } from "react";
import type { ScheduledMessageDto } from "../../types";

export function useScheduleState() {
  const [scheduledInitialSendAtTs, setScheduledInitialSendAtTs] = useState<number | null>(null);
  const [scheduledInitialPromptContext, setScheduledInitialPromptContext] = useState<{
    recipientName?: string;
    preset?: string;
  } | null>(null);

  const [schedules, setSchedules] = useState<ScheduledMessageDto[]>([]);
  const [schedulesLoading, setSchedulesLoading] = useState(false);
  const [scheduledModalOpen, setScheduledModalOpen] = useState(false);
  const [scheduledInitialThreadId, setScheduledInitialThreadId] = useState<string | null>(null);
  const [scheduleAlertNotice, setScheduleAlertNotice] = useState<{
    text: string;
    tone: "warn" | "error";
  } | null>(null);

  const scheduleAlertTimerRef = useRef<number | null>(null);
  const scheduleRefreshSeqRef = useRef(0);

  return {
    scheduledInitialSendAtTs, setScheduledInitialSendAtTs, scheduledInitialPromptContext,
    setScheduledInitialPromptContext, schedules, setSchedules, schedulesLoading, setSchedulesLoading,
    scheduledModalOpen, setScheduledModalOpen, scheduledInitialThreadId, setScheduledInitialThreadId,
    scheduleAlertNotice, setScheduleAlertNotice, scheduleAlertTimerRef, scheduleRefreshSeqRef,
  };
}

export type ScheduleStateModel = ReturnType<typeof useScheduleState>;
