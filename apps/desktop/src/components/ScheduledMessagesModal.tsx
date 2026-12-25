import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  FileText,
  Hash,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Pencil,
  RefreshCw,
  Repeat,
  Search,
  Send,
  Sparkles,
  Tag,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useI18n, type TranslationKey } from "../i18n";
import type {
  AttachmentMeta,
  ChatFolderDto,
  TextStyleSpanDto,
  ThreadDto,
  ThreadKind,
} from "../types";
import { filterThreadsBySearchQuery, isImeComposingEvent } from "../utils/searchNormalize";
import { filterThreadsByFolder } from "../utils/threadState";
import { renderRichTextToHtml } from "../utils/wysiwygModel";
import { fileToBase64 } from "../utils/cardRenderer";
import { MiniRichTextEditor } from "./MiniRichTextEditor";
import { AiComposeModal } from "./AiComposeModal";
import {
  MAX_SCHEDULE_HORIZON_MS,
  extractAttachmentBasename,
  formatLocalDateTime,
  getScheduleStatusTone,
  groupSchedulesIntoCampaigns,
  isImageAttachmentPath,
  toLocalDatetimeInputValue,
  validateScheduleTimestamp,
  type BadgeTone,
  type CreateBatchScheduledMessageInput,
  type CreateScheduledMessageInput,
  type ScheduleMisfirePolicy,
  type ScheduleRecurrence,
  type ScheduleStatus,
  type ScheduleTaskKind,
  type ScheduledMessageDto,
  type UpdateScheduledMessageInput,
} from "../utils/automationHelpers";

export interface ScheduledMessagesModalProps {
  open: boolean;
  threads: ThreadDto[];
  customFolders?: ChatFolderDto[];
  schedules: ScheduledMessageDto[];
  loading?: boolean;
  initialThreadId?: string | null;
  initialSendAtTs?: number | null;
  initialPromptContext?: { recipientName?: string; preset?: string } | null;
  aiSetupOpen?: boolean;
  isLocked?: boolean;
  onClose: () => void;
  onRefresh?: () => Promise<void> | void;
  onPickAttachment?: () => Promise<AttachmentMeta | null>;
  onCreate: (input: CreateScheduledMessageInput) => Promise<ScheduledMessageDto | void>;
  onCreateBatch?: (input: CreateBatchScheduledMessageInput) => Promise<ScheduledMessageDto[] | void>;
  onUpdate: (
    id: string,
    input: UpdateScheduledMessageInput,
  ) => Promise<ScheduledMessageDto | null | void>;
  onCancel: (id: string) => Promise<boolean | void>;
  onCancelBatch?: (batchId: string) => Promise<number | void>;
  onDelete: (id: string) => Promise<boolean | void>;
  onDeleteBatch?: (batchId: string) => Promise<number | void>;
  onSendNow: (id: string) => Promise<ScheduledMessageDto | null | void>;
  onOpenAiSetup?: () => void;
}

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type RecipientMode = "thread" | "tag" | "manual";
type ScheduleFilterTab = "pending" | "sent" | "attention" | "all";

const RECURRENCE_OPTIONS: { value: ScheduleRecurrence; labelKey: TranslationKey }[] = [
  { value: "once", labelKey: "schedRecurrenceOnce" },
  { value: "daily", labelKey: "schedRecurrenceDaily" },
  { value: "weekdays", labelKey: "schedRecurrenceWeekdays" },
  { value: "weekly", labelKey: "schedRecurrenceWeekly" },
  { value: "monthly", labelKey: "schedRecurrenceMonthly" },
];

const MISFIRE_OPTIONS: {
  value: ScheduleMisfirePolicy;
  labelKey: TranslationKey;
  descKey: TranslationKey;
}[] = [
  {
    value: "send_on_resume",
    labelKey: "schedMisfireSendOnResume",
    descKey: "schedMisfireSendOnResumeDesc",
  },
  {
    value: "skip",
    labelKey: "schedMisfireSkip",
    descKey: "schedMisfireSkipDesc",
  },
  {
    value: "ask",
    labelKey: "schedMisfireAsk",
    descKey: "schedMisfireAskDesc",
  },
];

const KIND_OPTIONS: { value: ThreadKind; labelKey: TranslationKey; icon: typeof User }[] = [
  { value: "direct", labelKey: "schedThreadKindDirect", icon: User },
  { value: "group", labelKey: "schedThreadKindGroup", icon: Users },
  { value: "cloud", labelKey: "schedThreadKindCloud", icon: Cloud },
];

function badgeStyle(tone: BadgeTone): React.CSSProperties {
  switch (tone) {
    case "info":
      return {
        background: "var(--accent-soft)",
        color: "var(--accent)",
      };
    case "success":
      return {
        background: "rgba(34, 197, 94, 0.14)",
        color: "var(--status-success-text)",
      };
    case "warn":
      return {
        background: "rgba(245, 158, 11, 0.16)",
        color: "var(--status-warn-text)",
      };
    case "danger":
      return {
        background: "var(--danger-bg)",
        color: "var(--danger-text)",
      };
    case "neutral":
    default:
      return {
        background: "var(--chip-bg)",
        color: "var(--text-secondary)",
      };
  }
}

const MISFIRE_GRACE_OPTIONS: { secs: number; labelKey: "schedGrace5m" | "schedGrace10m" | "schedGrace30m" | "schedGrace1h" | "schedGrace24h" }[] = [
  { secs: 300, labelKey: "schedGrace5m" },
  { secs: 600, labelKey: "schedGrace10m" },
  { secs: 1800, labelKey: "schedGrace30m" },
  { secs: 3600, labelKey: "schedGrace1h" },
  { secs: 86400, labelKey: "schedGrace24h" },
];

export function ScheduledMessagesModal({
  open,
  threads,
  customFolders = [],
  schedules,
  loading = false,
  initialThreadId = null,
  initialSendAtTs = null,
  initialPromptContext = null,
  aiSetupOpen = false,
  isLocked = false,
  onClose,
  onRefresh,
  onPickAttachment,
  onCreate,
  onCreateBatch,
  onUpdate,
  onCancel,
  onCancelBatch,
  onDelete,
  onDeleteBatch,
  onSendNow,
  onOpenAiSetup,
}: ScheduledMessagesModalProps) {
  const { locale, lang, t } = useI18n();
  const [recipientMode, setRecipientMode] = useState<RecipientMode>("thread");
  const [threadSearch, setThreadSearch] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState("");
  const [selectedTagId, setSelectedTagId] = useState("");
  const [selectedTagThreadIds, setSelectedTagThreadIds] = useState<string[]>([]);
  const [manualThreadId, setManualThreadId] = useState("");
  const [manualThreadTitle, setManualThreadTitle] = useState("");
  const [manualKind, setManualKind] = useState<ThreadKind>("direct");

  const [taskKind, setTaskKind] = useState<ScheduleTaskKind>("message");
  const [noTargetForAi, setNoTargetForAi] = useState(false);
  const [text, setText] = useState("");
  const [textStyles, setTextStyles] = useState<TextStyleSpanDto[]>([]);
  const [composeView, setComposeView] = useState<"text" | "card" | null>(null);
  const [expandedBatchIds, setExpandedBatchIds] = useState<Record<string, boolean>>({});
  const [confirmBatchAction, setConfirmBatchAction] = useState<{
    batchId: string;
    kind: "cancel" | "delete";
  } | null>(null);
  const [busyBatchId, setBusyBatchId] = useState<string | null>(null);
  const lastInitializedTagKeyRef = useRef<string>("");
  const [attachmentPath, setAttachmentPath] = useState("");
  const [snapshotAttachment, setSnapshotAttachment] = useState(false);
  const [attachmentSizeBytes, setAttachmentSizeBytes] = useState<number | null>(null);
  const [pickingAttachment, setPickingAttachment] = useState(false);
  const [dateTimeStr, setDateTimeStr] = useState(() =>
    toLocalDatetimeInputValue(Date.now() + 10 * 60_000),
  );
  const [recurrence, setRecurrence] = useState<ScheduleRecurrence>("once");
  const [misfirePolicy, setMisfirePolicy] = useState<ScheduleMisfirePolicy>("send_on_resume");
  const [misfireGraceSecs, setMisfireGraceSecs] = useState<number>(600);

  const [editingItem, setEditingItem] = useState<ScheduledMessageDto | null>(null);
  const [filterTab, setFilterTab] = useState<ScheduleFilterTab>("pending");
  const [confirmRowAction, setConfirmRowAction] = useState<{
    id: string;
    kind: "delete" | "send_now";
  } | null>(null);
  const [confirmCloseDraft, setConfirmCloseDraft] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [timeBumpedNotice, setTimeBumpedNotice] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "warn" | "error";
    text: string;
  } | null>(null);

  const submittingRef = useRef(false);
  const busyRowRef = useRef(false);
  const pickingAttachmentRef = useRef(false);
  const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const firstFolderRef = useRef(customFolders[0]?.id);
  firstFolderRef.current = customFolders[0]?.id;
  const cardRequest = useRef(0);
  useLayoutEffect(() => () => { cardRequest.current++; }, [composeView, isLocked, aiSetupOpen, open]);
  const hasDraftRef = useRef(false);
  hasDraftRef.current = Boolean(text.trim() || attachmentPath.trim());

  const requestCloseModal = () => {
    if (isLocked || submittingRef.current) return;
    if (hasDraftRef.current && !confirmCloseDraft) {
      setConfirmCloseDraft(true);
      return;
    }
    setConfirmCloseDraft(false);
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    setEditingItem(null);
    setFilterTab("pending");
    setTaskKind("message");
    setNoTargetForAi(false);
    setText("");
    setTextStyles([]);
    setAttachmentPath("");
    setSnapshotAttachment(false);
    setAttachmentSizeBytes(null);
    const defaultTs =
      initialSendAtTs && initialSendAtTs > Date.now() + 60_000
        ? initialSendAtTs
        : Date.now() + 10 * 60_000;
    setDateTimeStr(toLocalDatetimeInputValue(defaultTs));
    setSelectedTagId(firstFolderRef.current ?? "");
    setSelectedTagThreadIds([]);
    setComposeView(null);
    setRecurrence("once");
    setMisfirePolicy("send_on_resume");
    setMisfireGraceSecs(600);
    setConfirmRowAction(null);
    setConfirmCloseDraft(false);
    setThreadSearch("");
    setTimeBumpedNotice(null);
    setFeedback(null);

    const currentThreads = threadsRef.current;
    if (initialThreadId) {
      const matched = currentThreads.find((th) => th.id === initialThreadId);
      if (matched) {
        setRecipientMode("thread");
        setSelectedThreadId(matched.id);
      } else {
        setRecipientMode("manual");
        setManualThreadId(initialThreadId);
        setManualThreadTitle("");
        setManualKind("direct");
      }
    } else if (currentThreads.length > 0) {
      setRecipientMode("thread");
      setSelectedThreadId(currentThreads[0].id);
    } else {
      setRecipientMode("manual");
      setSelectedThreadId("");
    }
  }, [open, initialThreadId, initialSendAtTs]);

  useEffect(() => {
    if (!open || isLocked || composeView || aiSetupOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.defaultPrevented || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (submittingRef.current) return;
      if (confirmCloseDraft) {
        setConfirmCloseDraft(false);
        return;
      }
      if (hasDraftRef.current) {
        setConfirmCloseDraft(true);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, composeView, aiSetupOpen, confirmCloseDraft, onClose]);

  const RECIPIENT_THREAD_LIMIT = 60;
  const { filteredThreads, totalMatchingThreads } = useMemo(() => {
    const all = filterThreadsBySearchQuery(threads, threadSearch);
    return {
      filteredThreads: all.slice(0, RECIPIENT_THREAD_LIMIT),
      totalMatchingThreads: all.length,
    };
  }, [threads, threadSearch]);
  const isRecipientListTruncated = totalMatchingThreads > filteredThreads.length;

  const selectedThread = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) ?? null,
    [threads, selectedThreadId],
  );

  const selectedTagFolder = useMemo(
    () => customFolders.find((f) => f.id === selectedTagId) ?? null,
    [customFolders, selectedTagId],
  );

  const tagMatchingThreads = useMemo(() => {
    if (!selectedTagId || !selectedTagFolder) return [];
    return filterThreadsByFolder(threads, `custom:${selectedTagId}`, customFolders, Date.now()).filter(
      (th) => !th.is_hidden,
    );
  }, [threads, selectedTagId, selectedTagFolder, customFolders]);

  useEffect(() => {
    if (!open || recipientMode !== "tag") {
      lastInitializedTagKeyRef.current = "";
      return;
    }
    const validIds = new Set(tagMatchingThreads.map((th) => th.id));
    if (lastInitializedTagKeyRef.current !== selectedTagId) {
      lastInitializedTagKeyRef.current = selectedTagId;
      setSelectedTagThreadIds(tagMatchingThreads.slice(0, 50).map((th) => th.id));
      return;
    }
    setSelectedTagThreadIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [open, recipientMode, selectedTagId, tagMatchingThreads]);

  const tabCounts = useMemo(() => {
    let pending = 0;
    let sent = 0;
    let attention = 0;
    for (const s of schedules) {
      if (s.status === "pending" || s.status === "sending") pending += 1;
      else if (s.status === "sent") sent += 1;
      else attention += 1;
    }
    return { pending, sent, attention, all: schedules.length };
  }, [schedules]);

  const filteredSchedules = useMemo(() => {
    const sorted = [...schedules].sort((a, b) => {
      if (a.status === "pending" && b.status !== "pending") return -1;
      if (b.status === "pending" && a.status !== "pending") return 1;
      if (a.status === "pending" && b.status === "pending") {
        return a.send_at_ts - b.send_at_ts;
      }
      return b.updated_at - a.updated_at;
    });
    return sorted.filter((s) => {
      if (filterTab === "pending") return s.status === "pending" || s.status === "sending";
      if (filterTab === "sent") return s.status === "sent";
      if (filterTab === "attention") {
        return s.status === "failed" || s.status === "missed" || s.status === "cancelled";
      }
      return true;
    });
  }, [schedules, filterTab]);

  const campaignEntries = useMemo(
    () => groupSchedulesIntoCampaigns(filteredSchedules),
    [filteredSchedules],
  );

  if (!open) return null;

  const applyTimePreset = (mode: "10m" | "1h" | "today18" | "tomorrow9") => {
    const now = Date.now();
    setTimeBumpedNotice(null);
    if (mode === "10m") {
      setDateTimeStr(toLocalDatetimeInputValue(now + 10 * 60_000));
      return;
    }
    if (mode === "1h") {
      setDateTimeStr(toLocalDatetimeInputValue(now + 60 * 60_000));
      return;
    }
    if (mode === "today18") {
      const d = new Date();
      d.setHours(18, 0, 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      setDateTimeStr(toLocalDatetimeInputValue(d.getTime()));
      return;
    }
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    setDateTimeStr(toLocalDatetimeInputValue(d.getTime()));
  };

  const resetFormFields = () => {
    setEditingItem(null);
    setTaskKind("message");
    setNoTargetForAi(false);
    setText("");
    setTextStyles([]);
    setAttachmentPath("");
    setSnapshotAttachment(false);
    setAttachmentSizeBytes(null);
    setDateTimeStr(toLocalDatetimeInputValue(Date.now() + 10 * 60_000));
    setRecurrence("once");
    setMisfirePolicy("send_on_resume");
    setMisfireGraceSecs(600);
    setConfirmCloseDraft(false);
    setTimeBumpedNotice(null);
  };

  const resetFormToCreate = () => {
    resetFormFields();
    setFeedback(null);
  };

  const startEditing = (item: ScheduledMessageDto) => {
    const now = Date.now();
    setEditingItem(item);
    setTaskKind(item.task_kind === "ai_prompt" ? "ai_prompt" : "message");
    setNoTargetForAi(item.task_kind === "ai_prompt" && !item.thread_id.trim());
    setText(item.text);
    setTextStyles(item.text_styles ?? []);
    setAttachmentPath(item.attachment_path || "");
    setSnapshotAttachment(Boolean(item.snapshot_attachment));
    setAttachmentSizeBytes(null);
    const wasPast = item.send_at_ts <= now;
    const futureFallback = wasPast ? now + 10 * 60_000 : item.send_at_ts;
    setDateTimeStr(toLocalDatetimeInputValue(futureFallback, now));
    setTimeBumpedNotice(
      wasPast
        ? t("schedPastTimeBumpedNotice", {
            original: formatLocalDateTime(item.send_at_ts, false, locale),
          })
        : null,
    );
    setRecurrence(item.recurrence);
    setMisfirePolicy(item.misfire_policy);
    setMisfireGraceSecs(item.misfire_grace_secs > 0 ? item.misfire_grace_secs : 600);
    setFeedback(null);
  };

  const handlePickAttachment = async () => {
    if (pickingAttachmentRef.current || submittingRef.current) return;
    setFeedback(null);
    if (onPickAttachment || isTauri()) {
      pickingAttachmentRef.current = true;
      setPickingAttachment(true);
      try {
        const meta = onPickAttachment
          ? await onPickAttachment()
          : await bridge.pickAttachmentFile();
        if (meta?.path) {
          setAttachmentPath(meta.path);
          setAttachmentSizeBytes(typeof meta.size_bytes === "number" ? meta.size_bytes : null);
        }
      } catch (err) {
        setFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        pickingAttachmentRef.current = false;
        setPickingAttachment(false);
      }
      return;
    }
    fallbackFileInputRef.current?.click();
  };

  const handleFallbackFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setFeedback(null);
    if (file.size === 0) {
      setFeedback({ tone: "error", text: t("composerAttachmentEmptyError") });
      return;
    }
    setAttachmentPath(file.name);
    setAttachmentSizeBytes(file.size);
  };

  const preventInputEnterSubmit = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingEvent(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
    }
  };

  const getThreadKindLabel = (kind: ThreadKind | string): string => {
    switch (kind) {
      case "group":
        return t("schedThreadKindGroup");
      case "cloud":
        return t("schedThreadKindCloud");
      case "direct":
      default:
        return t("schedThreadKindDirect");
    }
  };

  const getRecurrenceLabel = (rec: ScheduleRecurrence | string): string => {
    switch (rec) {
      case "daily":
        return t("schedRecurrenceDaily");
      case "weekdays":
        return t("schedRecurrenceWeekdays");
      case "weekly":
        return t("schedRecurrenceWeekly");
      case "monthly":
        return t("schedRecurrenceMonthly");
      case "once":
      default:
        return t("schedRecurrenceOnce");
    }
  };

  const getMisfirePolicyLabel = (policy: ScheduleMisfirePolicy | string): string => {
    switch (policy) {
      case "skip":
        return t("schedMisfireSkip");
      case "ask":
        return t("schedMisfireAsk");
      case "send_on_resume":
      default:
        return t("schedMisfireSendOnResume");
    }
  };

  const getStatusLabel = (status: ScheduleStatus | string): string => {
    switch (status) {
      case "pending":
        return t("schedStatusPending");
      case "sending":
        return t("schedStatusSending");
      case "sent":
        return t("schedStatusSent");
      case "failed":
        return t("schedStatusFailed");
      case "cancelled":
        return t("schedStatusCancelled");
      case "missed":
        return t("schedStatusMissed");
      default:
        return status ? String(status) : t("schedStatusUnknown");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setFeedback(null);

    const cleanText = text.trim();
    const cleanAttachment = attachmentPath.trim();
    const isAiPrompt = taskKind === "ai_prompt";
    if (isAiPrompt) {
      if (!cleanText) {
        setFeedback({
          tone: "error",
          text: t("schedAiPromptEmptyError"),
        });
        return;
      }
    } else if (!cleanText && !cleanAttachment) {
      setFeedback({ tone: "error", text: t("schedEmptyContentError") });
      return;
    }
    if (cleanText.length > 4000) {
      setFeedback({ tone: "error", text: t("schedTextTooLongError") });
      return;
    }

    const nowMs = Date.now();
    const parsedMs = new Date(dateTimeStr).getTime();
    const tsCheck = validateScheduleTimestamp(parsedMs, nowMs);
    if (!tsCheck.valid) {
      const tsError =
        !Number.isFinite(parsedMs) || parsedMs <= 0
          ? t("schedTimeInvalidError")
          : parsedMs <= nowMs
            ? t("schedTimeMustBeFutureError")
            : parsedMs - nowMs > MAX_SCHEDULE_HORIZON_MS
              ? t("schedTimeTooFarError")
              : t("schedTimeInvalidError");
      setFeedback({ tone: "error", text: tsError });
      return;
    }

    let targetId = "";
    let targetTitle = "";
    let targetKind: ThreadKind = "direct";

    if (editingItem) {
      targetId = (editingItem.thread_id || "").trim();
      if (!isAiPrompt && !targetId) {
        setFeedback({
          tone: "error",
          text: t("schedTargetRequiredForMessageError"),
        });
        return;
      }
    } else {
      if (!isAiPrompt) {
        if (recipientMode === "thread" && !selectedThread) {
          setFeedback({
            tone: "error",
            text: t("schedSelectThreadError"),
          });
          return;
        }
        if (recipientMode === "manual" && !manualThreadId.trim()) {
          setFeedback({ tone: "error", text: t("schedEnterThreadIdError") });
          return;
        }
        if (recipientMode === "tag" && selectedTagThreadIds.length === 0) {
          setFeedback({
            tone: "error",
            text:
              lang === "en"
                ? "Please select at least 1 conversation from the tag."
                : lang === "ko"
                  ? "태그에서 최소 1개의 대화를 선택해 주세요."
                  : "Vui lòng chọn ít nhất 1 cuộc hội thoại trong thẻ.",
          });
          return;
        }
      }

      if (isAiPrompt && noTargetForAi) {
        targetId = "";
        targetTitle = t("schedAiTaskDefaultTitle");
        targetKind = "direct";
      } else if (recipientMode === "tag") {
        targetId = "batch";
      } else if (recipientMode === "thread") {
        if (selectedThread && selectedThread.id.trim()) {
          targetId = selectedThread.id.trim();
          targetTitle = selectedThread.title;
          targetKind = selectedThread.kind;
        } else if (isAiPrompt) {
          targetId = "";
          targetTitle = t("schedAiTaskDefaultTitle");
          targetKind = "direct";
        }
      } else if (recipientMode === "manual") {
        if (manualThreadId.trim()) {
          targetId = manualThreadId.trim();
          targetTitle = manualThreadTitle.trim() || `ID ${targetId}`;
          targetKind = manualKind;
        } else if (isAiPrompt) {
          targetId = "";
          targetTitle = t("schedAiTaskDefaultTitle");
          targetKind = "direct";
        }
      }

      if (!isAiPrompt && !targetId) {
        setFeedback({
          tone: "error",
          text: t("schedTargetRequiredForMessageError"),
        });
        return;
      }
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (editingItem) {
        const previousStatus = editingItem.status;
        const updated = await onUpdate(editingItem.id, {
          task_kind: taskKind,
          text: cleanText,
          text_styles: taskKind === "message" ? textStyles : [],
          attachment_path: cleanAttachment,
          snapshot_attachment: Boolean(cleanAttachment && snapshotAttachment),
          send_at_ts: parsedMs,
          recurrence,
          misfire_policy: misfirePolicy,
          misfire_grace_secs: misfireGraceSecs,
        });
        if (!updated) {
          setEditingItem(null);
          setFeedback({ tone: "warn", text: t("schedActionStaleNotice") });
          void onRefresh?.();
          return;
        }
        setFeedback({ tone: "ok", text: t("schedUpdatedToast") });
        resetFormFields();
        if (previousStatus !== "pending") {
          setFilterTab("pending");
        }
      } else if (!isAiPrompt && recipientMode === "tag") {
        const pickedTargets = tagMatchingThreads
          .filter((th) => selectedTagThreadIds.includes(th.id))
          .map((th) => ({
            thread_id: th.id,
            thread_title: th.title || th.id,
            thread_kind: th.kind,
          }));
        if (pickedTargets.length === 0) {
          setFeedback({
            tone: "error",
            text:
              lang === "en"
                ? "Please select at least 1 conversation from the tag."
                : lang === "ko"
                  ? "태그에서 최소 1개의 대화를 선택해 주세요."
                  : "Vui lòng chọn ít nhất 1 cuộc hội thoại trong thẻ.",
          });
          return;
        }
        if (pickedTargets.length > 50) {
          setFeedback({
            tone: "error",
            text:
              lang === "en"
                ? "Maximum 50 conversations per batch."
                : lang === "ko"
                  ? "한 번에 최대 50개 대화까지 가능합니다."
                  : "Tối đa 50 cuộc hội thoại mỗi lượt để bảo vệ tài khoản.",
          });
          return;
        }
        const batchLabel = selectedTagFolder?.name || "Gửi theo thẻ";
        if (onCreateBatch) {
          await onCreateBatch({
            targets: pickedTargets,
            batch_label: batchLabel,
            text: cleanText,
            text_styles: textStyles,
            attachment_path: cleanAttachment || undefined,
            snapshot_attachment: Boolean(cleanAttachment && snapshotAttachment),
            send_at_ts: parsedMs,
            recurrence,
            misfire_policy: misfirePolicy,
            misfire_grace_secs: misfireGraceSecs,
            stagger_min_secs: 3,
            stagger_max_secs: 6,
          });
        } else {
          for (let i = 0; i < pickedTargets.length; i += 1) {
            const tgt = pickedTargets[i];
            await onCreate({
              thread_id: tgt.thread_id,
              thread_title: tgt.thread_title,
              thread_kind: tgt.thread_kind,
              task_kind: "message",
              text: cleanText.replace(/\{(?:tên|ten|name)\}/gi, tgt.thread_title),
              text_styles: textStyles,
              attachment_path: cleanAttachment || undefined,
              snapshot_attachment: Boolean(cleanAttachment && snapshotAttachment),
              send_at_ts: parsedMs + i * 4000,
              recurrence,
              misfire_policy: misfirePolicy,
              misfire_grace_secs: misfireGraceSecs,
            });
          }
        }
        setFeedback({
          tone: "ok",
          text:
            lang === "en"
              ? `Scheduled for ${pickedTargets.length} chats (auto-staggered 3–6s).`
              : lang === "ko"
                ? `${pickedTargets.length}개 대화에 예약되었습니다 (3~6초 간격 자동 발송).`
                : `Đã lên lịch cho ${pickedTargets.length} hội thoại (tự giãn cách 3–6 giây).`,
        });
        resetFormFields();
        setFilterTab("pending");
      } else {
        await onCreate({
          thread_id: targetId,
          thread_title: targetTitle,
          thread_kind: targetKind,
          task_kind: taskKind,
          text: cleanText,
          text_styles: taskKind === "message" ? textStyles : [],
          attachment_path: cleanAttachment || undefined,
          snapshot_attachment: Boolean(cleanAttachment && snapshotAttachment),
          send_at_ts: parsedMs,
          recurrence,
          misfire_policy: misfirePolicy,
          misfire_grace_secs: misfireGraceSecs,
        });
        setFeedback({ tone: "ok", text: t("schedCreatedToast") });
        resetFormFields();
        setFilterTab("pending");
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const runRowAction = async (
    id: string,
    fn: () => Promise<boolean | ScheduledMessageDto | null | void>,
    okMsg: string,
    options?: {
      expectTruthy?: boolean;
      onSuccess?: () => void;
    },
  ) => {
    if (busyRowRef.current) return;
    busyRowRef.current = true;
    setBusyRowId(id);
    setFeedback(null);
    try {
      const result = await fn();
      const stale = options?.expectTruthy ? !result : result === false;
      if (stale) {
        if (editingItem?.id === id) {
          resetFormFields();
        }
        setFeedback({ tone: "warn", text: t("schedActionStaleNotice") });
        void onRefresh?.();
        return;
      }
      if (editingItem?.id === id) {
        resetFormFields();
      }
      options?.onSuccess?.();
      setFeedback({ tone: "ok", text: okMsg });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      busyRowRef.current = false;
      setBusyRowId(null);
    }
  };

  const handleRefresh = async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const hasDraftContent =
    taskKind === "ai_prompt"
      ? Boolean(text.trim())
      : Boolean(text.trim() || attachmentPath.trim());
  const selectedAttachmentBasename = extractAttachmentBasename(attachmentPath);
  const editingUntargetedAiItem = Boolean(
    editingItem && !(editingItem.thread_id || "").trim(),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      style={aiSetupOpen ? { display: "none" } : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget && !composeView) requestCloseModal();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("navScheduledMessagesMenu")}
        className="flex h-[88vh] max-h-[820px] w-full max-w-6xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <CalendarClock className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
            <h3 className="truncate text-[16px] font-semibold">{t("navScheduledMessagesMenu")}</h3>
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              {t("schedPendingCountBadge", { count: tabCounts.pending })}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {onRefresh && (
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefresh()}
                className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("friendRequestsRefresh")}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">{t("friendRequestsRefresh")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={requestCloseModal}
              className="hover-menu rounded-lg p-1.5"
              title={`${t("close")} (Esc)`}
            >
              <X className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
            </button>
          </div>
        </div>

        {confirmCloseDraft && (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-2 text-xs"
            style={{
              background: "rgba(245, 158, 11, 0.14)",
              borderBottom: "1px solid rgba(245, 158, 11, 0.35)",
              color: "var(--text-primary)",
            }}
          >
            <span className="font-medium" style={{ color: "var(--status-warn-text)" }}>
              {t("schedUnsavedClosePrompt")}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmCloseDraft(false)}
                className="hover-menu rounded-lg px-2.5 py-1 text-xs font-medium"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("settingsStayBtn")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmCloseDraft(false);
                  onClose();
                }}
                className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-rose-500"
              >
                {t("settingsDiscardLeaveBtn")}
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e) && e.key === "Enter") {
                e.preventDefault();
              }
            }}
            className="flex flex-col gap-3.5 p-4 md:w-[490px] md:shrink-0 md:overflow-y-auto"
            style={{
              background: "var(--bg-stage)",
              borderRight: "1px solid var(--border-subtle)",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between">
              <h4 className="text-[13.5px] font-semibold">
                {editingItem ? t("schedFormEditHeading") : t("schedFormCreateHeading")}
              </h4>
              {editingItem && (
                <button
                  type="button"
                  onClick={resetFormToCreate}
                  className="text-xs font-medium underline hover:opacity-80"
                  style={{ color: "var(--accent)" }}
                >
                  {t("schedCancelEditBtn")}
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <div
                className="grid grid-cols-2 gap-1.5 rounded-xl p-1"
                style={{ background: "var(--bg-surface)" }}
              >
                <button
                  type="button"
                  disabled={editingUntargetedAiItem}
                  title={
                    editingUntargetedAiItem
                      ? t("schedCannotConvertUntargetedAiTooltip")
                      : undefined
                  }
                  onClick={() => {
                    if (editingUntargetedAiItem) return;
                    setTaskKind("message");
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    background: taskKind === "message" ? "var(--bg-active)" : "transparent",
                    color:
                      taskKind === "message" ? "var(--text-on-active)" : "var(--text-secondary)",
                  }}
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{t("schedTaskKindMessage")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTaskKind("ai_prompt")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                  style={{
                    background: taskKind === "ai_prompt" ? "var(--bg-active)" : "transparent",
                    color:
                      taskKind === "ai_prompt" ? "var(--text-on-active)" : "var(--text-secondary)",
                  }}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{t("schedTaskKindAiPrompt")}</span>
                </button>
              </div>
              {taskKind === "ai_prompt" && (
                <div
                  className="rounded-xl px-2.5 py-2 text-[11px] leading-relaxed"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--text-primary)",
                  }}
                >
                  {t("schedAiTaskHelperBanner")}
                </div>
              )}
            </div>

            {editingItem ? (
              <div
                className="rounded-xl p-3 text-xs"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="mb-1 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {taskKind === "ai_prompt"
                    ? t("schedAiTargetThreadLabel")
                    : t("schedRecipientThreadLabel")}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold">
                    {editingItem.thread_title || t("schedAiTaskDefaultTitle")}
                  </span>
                  {editingItem.thread_id && (
                    <span
                      className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                      style={{ background: "var(--chip-bg)", color: "var(--text-secondary)" }}
                    >
                      {getThreadKindLabel(editingItem.thread_kind)}
                    </span>
                  )}
                </div>
                {editingItem.thread_id && (
                  <div
                    className="mt-0.5 font-mono text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    ID: {editingItem.thread_id}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {taskKind === "ai_prompt" && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={noTargetForAi}
                      onChange={(e) => setNoTargetForAi(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span style={{ color: "var(--text-secondary)" }}>
                      {t("schedAiNoTargetLabel")}
                    </span>
                  </label>
                )}
                {!(taskKind === "ai_prompt" && noTargetForAi) && (
                  <>
                <div className="grid grid-cols-3 gap-1.5 rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
                  <button
                    type="button"
                    onClick={() => setRecipientMode("thread")}
                    className="rounded-lg px-2 py-1.5 text-xs font-medium transition"
                    style={{
                      background: recipientMode === "thread" ? "var(--bg-active)" : "transparent",
                      color:
                        recipientMode === "thread"
                          ? "var(--text-on-active)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {t("schedRecipientModeThread")}
                  </button>
                  <button
                    type="button"
                    disabled={taskKind === "ai_prompt"}
                    onClick={() => setRecipientMode("tag")}
                    className="inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition disabled:opacity-45"
                    style={{
                      background: recipientMode === "tag" ? "var(--bg-active)" : "transparent",
                      color:
                        recipientMode === "tag"
                          ? "var(--text-on-active)"
                          : "var(--text-secondary)",
                    }}
                  >
                    <Tag className="h-3 w-3 shrink-0" />
                    <span>{lang === "en" ? "By Tag" : lang === "ko" ? "태그별" : "Theo thẻ"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecipientMode("manual")}
                    className="rounded-lg px-2 py-1.5 text-xs font-medium transition"
                    style={{
                      background: recipientMode === "manual" ? "var(--bg-active)" : "transparent",
                      color:
                        recipientMode === "manual"
                          ? "var(--text-on-active)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {t("schedRecipientModeManual")}
                  </button>
                </div>

                {recipientMode === "tag" ? (
                  <div className="space-y-2">
                    {customFolders.length === 0 ? (
                      <div
                        className="rounded-xl px-3 py-3 text-xs"
                        style={{
                          background: "var(--bg-surface)",
                          color: "var(--text-secondary)",
                          border: "1px dashed var(--border-subtle)",
                        }}
                      >
                        {lang === "en"
                          ? "No chat tags available yet. Create tags in the sidebar first."
                          : lang === "ko"
                            ? "생성된 대화 태그가 없습니다. 사이드바에서 먼저 태그를 추가해 주세요."
                            : "Chưa có thẻ hội thoại nào. Hãy tạo thẻ ở cột trái trước khi gửi hàng loạt."}
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap gap-1.5">
                          {customFolders.map((cf) => {
                            const active = cf.id === selectedTagId;
                            return (
                              <button
                                key={cf.id}
                                type="button"
                                onClick={() => setSelectedTagId(cf.id)}
                                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition"
                                style={{
                                  background: active ? "var(--accent)" : "var(--bg-surface)",
                                  color: active ? "var(--text-on-accent)" : "var(--text-primary)",
                                  border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                                }}
                              >
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ background: active ? "#fff" : cf.color || "var(--accent)" }}
                                />
                                <span>{cf.name}</span>
                              </button>
                            );
                          })}
                        </div>
                        <div
                          className="flex items-center justify-between gap-2 text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <span>
                            {lang === "en"
                              ? `Selected ${selectedTagThreadIds.length}/${tagMatchingThreads.length} chats`
                              : lang === "ko"
                                ? `${selectedTagThreadIds.length}/${tagMatchingThreads.length}개 선택됨`
                                : `Đã chọn ${selectedTagThreadIds.length}/${tagMatchingThreads.length} hội thoại`}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedTagThreadIds(tagMatchingThreads.slice(0, 50).map((th) => th.id))
                              }
                              className="font-medium hover:underline"
                              style={{ color: "var(--accent)" }}
                            >
                              {lang === "en" ? "All" : lang === "ko" ? "전체" : "Chọn hết"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedTagThreadIds([])}
                              className="font-medium hover:underline"
                            >
                              {lang === "en" ? "Clear" : lang === "ko" ? "해제" : "Bỏ chọn"}
                            </button>
                          </div>
                        </div>
                        <div
                          className="max-h-36 space-y-1 overflow-y-auto rounded-xl p-1.5"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          {tagMatchingThreads.map((th) => {
                            const checked = selectedTagThreadIds.includes(th.id);
                            return (
                              <label
                                key={th.id}
                                className="hover-menu flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-xs"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedTagThreadIds((prev) =>
                                      prev.includes(th.id)
                                        ? prev.filter((id) => id !== th.id)
                                        : prev.length < 50
                                          ? [...prev, th.id]
                                          : prev,
                                    )
                                  }
                                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                                />
                                <span className="min-w-0 flex-1 truncate">{th.title || th.id}</span>
                                <span
                                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                                  style={{ background: "var(--chip-bg)", color: "var(--text-secondary)" }}
                                >
                                  {getThreadKindLabel(th.kind)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                        <div
                          className="rounded-xl px-2.5 py-1.5 text-[11px]"
                          style={{
                            background:
                              selectedTagThreadIds.length > 20
                                ? "rgba(245, 158, 11, 0.14)"
                                : "var(--accent-soft)",
                            color:
                              selectedTagThreadIds.length > 20
                                ? "var(--status-warn-text)"
                                : "var(--accent)",
                          }}
                        >
                          {lang === "en"
                            ? "Auto-staggered 3–6s between recipients to protect your account (max 50). Use {tên} for personalized names."
                            : lang === "ko"
                              ? "계정 보호를 위해 3~6초 간격으로 자동 발송됩니다 (최대 50명). {tên}으로 이름을 자동 치환할 수 있습니다."
                              : "Tự giãn cách 3–6 giây mỗi người để an toàn tài khoản (tối đa 50). Có thể dùng {tên} để tự điền tên người nhận."}
                        </div>
                      </>
                    )}
                  </div>
                ) : recipientMode === "thread" ? (
                  <div className="space-y-1.5">
                    {selectedThread && (
                      <div
                        className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px]"
                        style={{
                          background: "var(--accent-soft)",
                          border: "1px solid var(--border-subtle)",
                        }}
                        title={`${selectedThread.title || selectedThread.id} (${selectedThread.id})`}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                            {t("schedSelectedRecipientLabel")}
                          </span>
                          <span className="truncate font-semibold" style={{ color: "var(--accent)" }}>
                            {selectedThread.title || selectedThread.id}
                          </span>
                        </div>
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium"
                          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                        >
                          {getThreadKindLabel(selectedThread.kind)}
                        </span>
                      </div>
                    )}

                    <div
                      className="flex items-center gap-2 rounded-xl px-2.5 py-1.5"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                      <input
                        value={threadSearch}
                        onChange={(e) => setThreadSearch(e.target.value)}
                        onKeyDown={preventInputEnterSubmit}
                        placeholder={t("schedThreadSearchPlaceholder")}
                        className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                      />
                    </div>

                    <div
                      className="max-h-36 space-y-1 overflow-y-auto rounded-xl p-1.5"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      {filteredThreads.length === 0 ? (
                        <div
                          className="py-4 text-center text-xs"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("schedNoMatchingThreads")}
                        </div>
                      ) : (
                        filteredThreads.map((th) => {
                          const active = th.id === selectedThreadId;
                          return (
                            <button
                              key={th.id}
                              type="button"
                              onClick={() => setSelectedThreadId(th.id)}
                              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition"
                              style={{
                                background: active ? "var(--bg-active)" : "transparent",
                                color: active ? "var(--text-on-active)" : "var(--text-primary)",
                              }}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">{th.title || th.id}</div>
                                <div
                                  className="truncate font-mono text-[10.5px]"
                                  style={{
                                    color: active
                                      ? "var(--text-secondary-on-active)"
                                      : "var(--text-secondary)",
                                  }}
                                >
                                  {th.id}
                                </div>
                              </div>
                              <span
                                className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium"
                                style={{
                                  background: active ? "rgba(255,255,255,0.14)" : "var(--chip-bg)",
                                }}
                              >
                                {getThreadKindLabel(th.kind)}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                    {isRecipientListTruncated && (
                      <p className="px-1 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {t("folderThreadListTruncatedHint", {
                          shown: filteredThreads.length,
                          total: totalMatchingThreads,
                        })}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div
                      className="flex items-center gap-2 rounded-xl px-3 py-2"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <Hash className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                      <input
                        value={manualThreadId}
                        onChange={(e) => setManualThreadId(e.target.value)}
                        onKeyDown={preventInputEnterSubmit}
                        placeholder={t("schedManualThreadIdPlaceholder")}
                        className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none"
                      />
                    </div>
                    <input
                      value={manualThreadTitle}
                      onChange={(e) => setManualThreadTitle(e.target.value)}
                      onKeyDown={preventInputEnterSubmit}
                      placeholder={t("schedManualThreadTitlePlaceholder")}
                      className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                    <div className="grid grid-cols-3 gap-1.5">
                      {KIND_OPTIONS.map((k) => {
                        const Icon = k.icon;
                        const active = manualKind === k.value;
                        return (
                          <button
                            key={k.value}
                            type="button"
                            onClick={() => setManualKind(k.value)}
                            className="inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition"
                            style={{
                              background: active ? "var(--bg-active)" : "var(--bg-surface)",
                              color: active ? "var(--text-on-active)" : "var(--text-primary)",
                              border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                            }}
                          >
                            <Icon className="h-3.5 w-3.5" />
                            <span>{t(k.labelKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                  </>
                )}
              </div>
            )}

            <div>
              <div className="mb-1 flex items-center justify-between text-xs">
                <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                  {taskKind === "ai_prompt"
                    ? t("schedAiPromptLabel")
                    : t("schedMessageTextLabel")}
                </label>
                <span
                  className="font-mono text-[11px]"
                  style={{ color: text.length > 4000 ? "var(--danger-text)" : "var(--text-secondary)" }}
                >
                  {text.length}/4000
                </span>
              </div>
              {taskKind === "message" ? (
                <MiniRichTextEditor
                  value={text}
                  textStyles={textStyles}
                  onChange={(nextText, nextStyles) => {
                    setText(nextText);
                    setTextStyles(nextStyles);
                  }}
                  placeholder={t("schedMessageTextPlaceholder")}
                  rows={4}
                  showVariableChip={recipientMode === "tag" && !editingItem}
                  pickingAttachment={pickingAttachment}
                  disabled={submitting}
                  onAttachFile={() => void handlePickAttachment()}
                  onOpenAiCompose={() => setComposeView("text")}
                  onOpenCardStudio={() => setComposeView("card")}
                />
              ) : (
                <textarea
                  rows={4}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={t("schedAiPromptPlaceholder")}
                  className="w-full resize-y rounded-xl px-3 py-2 text-xs leading-relaxed outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("schedAttachmentLabel")}
                </span>
                <button
                  type="button"
                  disabled={pickingAttachment || submitting}
                  onClick={() => void handlePickAttachment()}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--accent)",
                  }}
                >
                  {pickingAttachment ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Paperclip className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {attachmentPath.trim()
                      ? t("schedChangeAttachmentBtn")
                      : t("schedAttachFileBtn")}
                  </span>
                </button>
              </div>
              <input
                ref={fallbackFileInputRef}
                type="file"
                className="hidden"
                onChange={handleFallbackFileChange}
              />
              {attachmentPath.trim() && (
                <div className="space-y-1.5">
                  <div
                    className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                    title={attachmentPath}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {isImageAttachmentPath(attachmentPath) ? (
                        <ImageIcon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                      ) : (
                        <FileText className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                      )}
                      <span className="truncate font-medium">
                        {editingItem?.attachment_source_name &&
                        editingItem.attachment_path === attachmentPath
                          ? editingItem.attachment_source_name
                          : selectedAttachmentBasename || t("attachmentFallbackLabel")}
                      </span>
                      {attachmentSizeBytes !== null && (
                        <span
                          className="shrink-0 font-mono text-[10.5px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          ({formatAttachmentBytes(attachmentSizeBytes)})
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachmentPath("");
                        setSnapshotAttachment(false);
                        setAttachmentSizeBytes(null);
                      }}
                      className="hover-menu shrink-0 rounded-md p-1 transition"
                      style={{ color: "var(--text-secondary)" }}
                      title={t("schedRemoveAttachmentTitle")}
                      aria-label={t("schedRemoveAttachmentTitle")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <label
                    className="flex cursor-pointer items-start gap-2 rounded-xl px-2.5 py-2 text-[11.5px]"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={snapshotAttachment}
                      onChange={(e) => setSnapshotAttachment(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                    />
                    <span className="min-w-0 leading-snug">
                      <span className="block font-medium">{t("schedSnapshotLabel")}</span>
                      <span
                        className="block text-[10.5px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {snapshotAttachment
                          ? t("schedSnapshotOnDesc")
                          : t("schedSnapshotOffDesc")}
                      </span>
                    </span>
                  </label>
                </div>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("schedSendTimeLabel")}
                </label>
                <div className="flex flex-wrap gap-1">
                  {[
                    { id: "10m" as const, label: t("schedPreset10m") },
                    { id: "1h" as const, label: t("schedPreset1h") },
                    { id: "today18" as const, label: t("schedPresetToday18") },
                    { id: "tomorrow9" as const, label: t("schedPresetTomorrow9") },
                  ].map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyTimePreset(preset.id)}
                      className="hover-menu rounded-md px-2 py-0.5 text-[11px] font-medium"
                      style={{ background: "var(--bg-surface)", color: "var(--accent)" }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="datetime-local"
                value={dateTimeStr}
                onChange={(e) => {
                  setDateTimeStr(e.target.value);
                  if (timeBumpedNotice) setTimeBumpedNotice(null);
                }}
                className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              {timeBumpedNotice && (
                <div
                  className="mt-1.5 flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed"
                  style={{
                    background: "rgba(245, 158, 11, 0.14)",
                    color: "var(--status-warn-text)",
                    border: "1px solid rgba(245, 158, 11, 0.3)",
                  }}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{timeBumpedNotice}</span>
                </div>
              )}
            </div>

            <div>
              <label
                className="mb-1 block text-xs font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("schedRecurrenceLabel")}
              </label>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 md:grid-cols-2">
                {RECURRENCE_OPTIONS.map((opt) => {
                  const active = recurrence === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setRecurrence(opt.value)}
                      className="rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                      style={{
                        background: active ? "var(--bg-active)" : "var(--bg-surface)",
                        color: active ? "var(--text-on-active)" : "var(--text-primary)",
                        border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                      }}
                    >
                      {t(opt.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div>
                <label
                  className="mb-1 block text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("schedMisfirePolicyLabel")}
                </label>
                <select
                  value={misfirePolicy}
                  onChange={(e) => setMisfirePolicy(e.target.value as ScheduleMisfirePolicy)}
                  className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {MISFIRE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {t(opt.labelKey)}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {(() => {
                    const matched = MISFIRE_OPTIONS.find((o) => o.value === misfirePolicy);
                    return matched ? t(matched.descKey) : "";
                  })()}
                </p>
              </div>
              <div>
                <label
                  className="mb-1 block text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("schedGraceWindowLabel")}
                </label>
                <select
                  value={misfireGraceSecs}
                  onChange={(e) => setMisfireGraceSecs(Number(e.target.value) || 600)}
                  className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {MISFIRE_GRACE_OPTIONS.map((opt) => (
                    <option key={opt.secs} value={opt.secs}>
                      {t(opt.labelKey)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {feedback && (
              <div
                className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs font-medium"
                style={{
                  background:
                    feedback.tone === "ok"
                      ? "rgba(34, 197, 94, 0.12)"
                      : feedback.tone === "warn"
                        ? "rgba(245, 158, 11, 0.14)"
                        : "var(--danger-bg)",
                  color:
                    feedback.tone === "ok"
                      ? "var(--status-success-text)"
                      : feedback.tone === "warn"
                        ? "var(--status-warn-text)"
                        : "var(--danger-text)",
                }}
              >
                {feedback.tone === "ok" ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span className="wrap-anywhere">{feedback.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !hasDraftContent}
              className="tf-btn mt-auto inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CalendarClock className="h-3.5 w-3.5" />
              )}
              <span>
                {editingItem ? t("schedSaveChangesBtn") : t("schedCreateSubmitBtn")}
              </span>
            </button>
          </form>

          <div className="flex min-h-[300px] flex-1 flex-col md:min-h-0 md:overflow-hidden">
            <div
              className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 py-3"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              {(
                [
                  { id: "pending" as const, label: t("schedFilterPending"), count: tabCounts.pending },
                  { id: "sent" as const, label: t("schedFilterSent"), count: tabCounts.sent },
                  { id: "attention" as const, label: t("schedFilterAttention"), count: tabCounts.attention },
                  { id: "all" as const, label: t("schedFilterAll"), count: tabCounts.all },
                ]
              ).map((tab) => {
                const active = filterTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition"
                    style={{
                      background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                      color: active ? "var(--accent)" : "var(--text-secondary)",
                      border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                    }}
                  >
                    <span>{tab.label}</span>
                    <span
                      className="rounded-full px-1.5 py-0.5 font-mono text-[10.5px]"
                      style={{ background: "var(--card-bg)" }}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
              {loading && schedules.length === 0 ? (
                <div
                  className="flex items-center justify-center gap-2 py-12 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{t("schedLoadingList")}</span>
                </div>
              ) : filteredSchedules.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-2 rounded-2xl py-12 text-center"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px dashed var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Clock className="h-7 w-7 opacity-60" />
                  <div className="text-xs font-medium">{t("schedEmptyListTitle")}</div>
                  <div className="max-w-xs text-[11.5px] opacity-80">
                    {t("schedEmptyListDesc")}
                  </div>
                </div>
              ) : (
                <>
                {campaignEntries.some((e) => e.kind === "campaign") && (
                  <div className="space-y-2">
                    {campaignEntries
                      .filter((e) => e.kind === "campaign")
                      .map((camp) => {
                        const expanded = Boolean(expandedBatchIds[camp.batchId]);
                        const pct = Math.round(((camp.sentCount + camp.cancelledCount + camp.failedCount) / Math.max(1, camp.total)) * 100);
                        return (
                          <div
                            key={camp.key}
                            className="overflow-hidden rounded-xl"
                            style={{
                              background: "var(--bg-surface)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedBatchIds((prev) => ({
                                    ...prev,
                                    [camp.batchId]: !prev[camp.batchId],
                                  }))
                                }
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              >
                                {expanded ? (
                                  <ChevronDown className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                                )}
                                <Tag className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                                <span className="truncate text-xs font-semibold">{camp.batchLabel}</span>
                                <span
                                  className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                                >
                                  {camp.sentCount}/{camp.total}
                                </span>
                              </button>
                              <div className="flex items-center gap-1.5">
                                {confirmBatchAction?.batchId === camp.batchId ? (
                                  <>
                                    <span className="text-[10.5px] font-medium" style={{ color: "var(--text-secondary)" }}>
                                      {confirmBatchAction.kind === "delete"
                                        ? lang === "en" ? "Delete all?" : lang === "ko" ? "전체 삭제할까요?" : "Xác nhận xóa lô?"
                                        : lang === "en" ? "Cancel all?" : lang === "ko" ? "전체 취소할까요?" : "Xác nhận hủy lô?"}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={busyBatchId === camp.batchId}
                                      onClick={() => setConfirmBatchAction(null)}
                                      className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                                      style={{ border: "1px solid var(--border-subtle)" }}
                                    >
                                      {t("cancel")}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busyBatchId === camp.batchId}
                                      onClick={() => {
                                        const act = confirmBatchAction.kind;
                                        setBusyBatchId(camp.batchId);
                                        setConfirmBatchAction(null);
                                        const fn = act === "delete" ? onDeleteBatch : onCancelBatch;
                                        void Promise.resolve(fn?.(camp.batchId))
                                          .then(() => {
                                            setFeedback({
                                              tone: "ok",
                                              text: act === "delete"
                                                ? (lang === "en" ? "Deleted batch." : lang === "ko" ? "예약 묶음을 삭제했습니다." : "Đã xóa lô tin hẹn giờ.")
                                                : (lang === "en" ? "Cancelled batch." : lang === "ko" ? "예약 묶음을 취소했습니다." : "Đã hủy lô tin hẹn giờ."),
                                            });
                                          })
                                          .catch((err) => setFeedback({ tone: "error", text: String(err) }))
                                          .finally(() => setBusyBatchId(null));
                                      }}
                                      className="rounded-lg px-2 py-1 text-[11px] font-semibold disabled:opacity-50"
                                      style={confirmBatchAction.kind === "delete"
                                        ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
                                        : { background: "rgba(245, 158, 11, 0.16)", color: "var(--status-warn-text)" }}
                                    >
                                      {busyBatchId === camp.batchId ? <Loader2 className="h-3 w-3 animate-spin" /> : (confirmBatchAction.kind === "delete" ? t("delete") : t("cancel"))}
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {onCancelBatch && camp.pendingCount > 0 && (
                                      <button
                                        type="button"
                                        disabled={busyBatchId === camp.batchId}
                                        onClick={() => setConfirmBatchAction({ batchId: camp.batchId, kind: "cancel" })}
                                        className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-50"
                                        style={{ border: "1px solid var(--border-subtle)", color: "var(--status-warn-text)" }}
                                      >
                                        {lang === "en" ? "Cancel all" : lang === "ko" ? "전체 취소" : "Hủy lô"}
                                      </button>
                                    )}
                                    {onDeleteBatch && (
                                      <button
                                        type="button"
                                        disabled={busyBatchId === camp.batchId}
                                        onClick={() => setConfirmBatchAction({ batchId: camp.batchId, kind: "delete" })}
                                        className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-50"
                                        style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                                      >
                                        {lang === "en" ? "Delete all" : lang === "ko" ? "전체 삭제" : "Xóa lô"}
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="h-1 w-full" style={{ background: "var(--chip-bg)" }}>
                              <div className="h-full transition-all" style={{ width: `${pct}%`, background: "var(--accent)" }} />
                            </div>
                            {expanded && (
                              <div className="space-y-1.5 px-3 py-2 text-[11px]" style={{ borderTop: "1px solid var(--border-subtle)" }}>
                                {camp.items[0] && (camp.items[0].text.trim() || camp.items[0].attachment_path.trim()) && (
                                  <div
                                    className="rounded-lg px-2.5 py-1.5 text-[11px]"
                                    style={{ background: "var(--bg-input)", color: "var(--text-secondary)" }}
                                  >
                                    {camp.items[0].text.trim() && (
                                      <p className="line-clamp-2 whitespace-pre-wrap" style={{ color: "var(--text-primary)" }}>
                                        {camp.items[0].text.trim()}
                                      </p>
                                    )}
                                    {camp.items[0].attachment_path.trim() && (
                                      <p className="mt-0.5 flex items-center gap-1 truncate">
                                        <Paperclip className="h-3 w-3 shrink-0" />
                                        <span className="truncate">
                                          {camp.items[0].attachment_source_name || extractAttachmentBasename(camp.items[0].attachment_path)}
                                        </span>
                                      </p>
                                    )}
                                  </div>
                                )}
                                <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                                  {camp.items.map((sub) => {
                                    const canSubSend = sub.status === "pending" || sub.status === "failed" || sub.status === "missed";
                                    const canSubDel = sub.status !== "sending";
                                    const isSubBusy = busyRowId === sub.id;
                                    return (
                                      <div key={sub.id} className="space-y-0.5 py-1.5" style={{ borderColor: "var(--border-subtle)" }}>
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="min-w-0 flex-1 truncate font-medium">{sub.thread_title || sub.thread_id}</span>
                                          <span className="shrink-0 font-mono text-[10px]" style={{ color: "var(--text-secondary)" }}>
                                            {formatLocalDateTime(sub.send_at_ts, false, locale)}
                                          </span>
                                          <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold" style={badgeStyle(getScheduleStatusTone(sub.status))}>
                                            {getStatusLabel(sub.status)}
                                          </span>
                                          {canSubSend && (
                                            <button
                                              type="button"
                                              disabled={isSubBusy}
                                              onClick={() => void runRowAction(sub.id, () => onSendNow(sub.id), t("schedQueuedSendNowToast"), { expectTruthy: true })}
                                              title={t("schedSendNowBtn")}
                                              aria-label={t("schedSendNowBtn")}
                                              className="hover-menu rounded p-1 disabled:opacity-45"
                                              style={{ color: "var(--accent)" }}
                                            >
                                              <Send className="h-3 w-3" />
                                            </button>
                                          )}
                                          {canSubDel && (
                                            <button
                                              type="button"
                                              disabled={isSubBusy}
                                              onClick={() => void runRowAction(sub.id, () => onDelete(sub.id), t("schedDeletedToast"), { expectTruthy: true })}
                                              title={t("delete")}
                                              aria-label={t("delete")}
                                              className="hover-menu rounded p-1 disabled:opacity-45"
                                              style={{ color: "var(--danger-text)" }}
                                            >
                                              <Trash2 className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                        {sub.last_error && (
                                          <p className="truncate text-[10.5px]" style={{ color: "var(--danger-text)" }} title={sub.last_error}>
                                            {sub.last_error}
                                          </p>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}
                {filteredSchedules
                  .filter((item) => !(item.batch_id || "").trim())
                  .map((item) => {
                  const isBusy = busyRowId === item.id;
                  const canSendNow =
                    item.status === "pending" ||
                    item.status === "missed" ||
                    item.status === "failed";
                  const canEdit =
                    item.status === "pending" ||
                    item.status === "missed" ||
                    item.status === "failed";
                  const canCancel = item.status === "pending";
                  const canDelete = item.status !== "sending";
                  const isEditingThis = editingItem?.id === item.id;
                  const itemAttachmentPath = (item.attachment_path || "").trim();
                  const itemAttachmentName =
                    (item.attachment_source_name || "").trim() ||
                    extractAttachmentBasename(itemAttachmentPath);
                  const hasItemAttachment = Boolean(itemAttachmentPath);
                  const isItemAi = item.task_kind === "ai_prompt";

                  return (
                    <div
                      key={item.id}
                      className="space-y-2.5 rounded-xl p-3.5 transition"
                      style={{
                        background: "var(--bg-surface)",
                        border: `1px solid ${
                          isEditingThis ? "var(--accent)" : "var(--border-subtle)"
                        }`,
                      }}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isItemAi && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                                style={{
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }}
                              >
                                <Sparkles className="h-3 w-3" />
                                <span>AI</span>
                              </span>
                            )}
                            <span className="truncate text-[13.5px] font-semibold">
                              {item.thread_title || item.thread_id || t("schedAiTaskDefaultTitle")}
                            </span>
                            {item.thread_id && (
                              <>
                                <span
                                  className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                                  style={{
                                    background: "var(--chip-bg)",
                                    color: "var(--text-secondary)",
                                  }}
                                >
                                  {getThreadKindLabel(item.thread_kind)}
                                </span>
                                <span
                                  className="font-mono text-[10.5px]"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  #{item.thread_id}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <span
                          className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                          style={badgeStyle(getScheduleStatusTone(item.status))}
                        >
                          {getStatusLabel(item.status)}
                        </span>
                      </div>

                      <div
                        className="space-y-1.5 rounded-lg px-3 py-2 text-xs leading-relaxed"
                        style={{
                          background: "var(--card-bg)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {hasItemAttachment && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <div
                              className="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium"
                              style={{
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                              title={itemAttachmentPath}
                            >
                              {isImageAttachmentPath(itemAttachmentName || itemAttachmentPath) ? (
                                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <FileText className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="truncate">
                                {itemAttachmentName || t("attachmentFallbackLabel")}
                              </span>
                            </div>
                            <span
                              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                              style={{
                                background: "var(--chip-bg)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {item.snapshot_attachment
                                ? t("schedSnapshotBadgeFixed")
                                : t("schedSnapshotBadgeLive")}
                            </span>
                          </div>
                        )}
                        {item.text.trim() ? (
                          item.text_styles && item.text_styles.length > 0 ? (
                            <div
                              className="selectable-text wrap-anywhere whitespace-pre-wrap"
                              dangerouslySetInnerHTML={{
                                __html: renderRichTextToHtml(item.text, item.text_styles),
                              }}
                            />
                          ) : (
                            <div className="selectable-text wrap-anywhere whitespace-pre-wrap">
                              {item.text}
                            </div>
                          )
                        ) : !hasItemAttachment ? (
                          <div style={{ color: "var(--text-secondary)" }}>—</div>
                        ) : null}
                      </div>

                      {item.last_result && item.last_result.trim() && (
                        <div
                          className="selectable-text wrap-anywhere flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-relaxed"
                          style={{
                            background: "rgba(34, 197, 94, 0.1)",
                            color: "var(--text-primary)",
                            border: "1px solid rgba(34, 197, 94, 0.25)",
                          }}
                        >
                          <CheckCircle2
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                            style={{ color: "var(--status-success-text)" }}
                          />
                          <div className="min-w-0 flex-1 whitespace-pre-wrap">
                            <span
                              className="mr-1 font-semibold"
                              style={{ color: "var(--status-success-text)" }}
                            >
                              {t("schedLastAiResultPrefix")}
                            </span>
                            {item.last_result}
                          </div>
                        </div>
                      )}

                      <div
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                          <span>
                            {t("schedSendAtPrefix")}: {formatLocalDateTime(item.send_at_ts, false, locale)}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Repeat className="h-3.5 w-3.5" />
                          <span>{getRecurrenceLabel(item.recurrence)}</span>
                        </span>
                        <span>· {getMisfirePolicyLabel(item.misfire_policy)}</span>
                        {item.sent_at_ts > 0 && (
                          <span style={{ color: "var(--status-success-text)" }}>
                            · {t("schedSentAtPrefix")}: {formatLocalDateTime(item.sent_at_ts, false, locale)}
                          </span>
                        )}
                      </div>

                      {item.last_error && (
                        <div
                          className="selectable-text wrap-anywhere flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px]"
                          style={{
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }}
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            {item.last_error}
                            {item.retry_count > 0
                              ? ` (${t("schedRetryCountSuffix", { count: item.retry_count })})`
                              : ""}
                          </span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                        {canSendNow &&
                          (confirmRowAction?.id === item.id &&
                          confirmRowAction.kind === "send_now" ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={Boolean(busyRowId)}
                                onClick={() => {
                                  setConfirmRowAction(null);
                                  void runRowAction(
                                    item.id,
                                    () => onSendNow(item.id),
                                    t("schedQueuedSendNowToast"),
                                    {
                                      expectTruthy: true,
                                      onSuccess: () => {
                                        if (item.status !== "pending") {
                                          setFilterTab("pending");
                                        }
                                      },
                                    },
                                  );
                                }}
                                className="tf-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold disabled:opacity-50"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Send className="h-3 w-3" />
                                )}
                                <span>{t("schedConfirmSendNowBtn")}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRowAction(null)}
                                className="hover-menu rounded-lg px-2 py-1 text-[11px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("cancel")}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(busyRowId)}
                              onClick={() =>
                                setConfirmRowAction({ id: item.id, kind: "send_now" })
                              }
                              className="tf-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Send className="h-3 w-3" />
                              )}
                              <span>{t("schedSendNowBtn")}</span>
                            </button>
                          ))}

                        {canEdit && (
                          <button
                            type="button"
                            disabled={Boolean(busyRowId)}
                            onClick={() => {
                              setConfirmRowAction(null);
                              startEditing(item);
                            }}
                            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium disabled:opacity-50"
                            style={{
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          >
                            <Pencil className="h-3 w-3" />
                            <span>{t("edit")}</span>
                          </button>
                        )}

                        {canCancel && (
                          <button
                            type="button"
                            disabled={Boolean(busyRowId)}
                            onClick={() => {
                              setConfirmRowAction(null);
                              void runRowAction(
                                item.id,
                                () => onCancel(item.id),
                                t("schedCancelledToast"),
                              );
                            }}
                            className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium disabled:opacity-50"
                            style={{
                              border: "1px solid var(--border-subtle)",
                              color: "var(--status-warn-text)",
                            }}
                          >
                            <Ban className="h-3 w-3" />
                            <span>{t("schedCancelBtn")}</span>
                          </button>
                        )}

                        {canDelete &&
                          (confirmRowAction?.id === item.id &&
                          confirmRowAction.kind === "delete" ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={Boolean(busyRowId)}
                                onClick={() => {
                                  setConfirmRowAction(null);
                                  void runRowAction(
                                    item.id,
                                    () => onDelete(item.id),
                                    t("schedDeletedToast"),
                                  );
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>{t("webappAccountsConfirmDelete")}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRowAction(null)}
                                className="hover-menu rounded-lg px-2 py-1 text-[11px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("cancel")}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(busyRowId)}
                              onClick={() => setConfirmRowAction({ id: item.id, kind: "delete" })}
                              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium disabled:opacity-50"
                              style={{
                                background: "var(--danger-bg)",
                                color: "var(--danger-text)",
                              }}
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{t("delete")}</span>
                            </button>
                          ))}
                      </div>
                    </div>
                  );
                })}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      {composeView && (
        <AiComposeModal
          initialView={composeView}
          initialPreset={initialPromptContext?.preset || "birthday"}
          initialRecipientName={recipientMode === "thread"
            ? selectedThread?.title || (selectedThreadId === initialThreadId ? initialPromptContext?.recipientName : "")
            : recipientMode === "manual"
              ? manualThreadTitle || (manualThreadId === initialThreadId ? initialPromptContext?.recipientName : "")
              : ""}
          action="schedule"
          isLocked={isLocked || aiSetupOpen}
          onClose={() => setComposeView(null)}
          onOpenAiSetup={onOpenAiSetup}
          onApply={(res) => {
            setText(res.text);
            setTextStyles(res.text_styles);
          }}
          onSubmitFile={async (file) => {
            const token = ++cardRequest.current;
            const b64 = await fileToBase64(file);
            if (token !== cardRequest.current) return;
            const saved = await bridge.scheduleSaveGeneratedMedia(file.name, b64);
            if (token !== cardRequest.current) return;
            setAttachmentPath(saved.path);
            setAttachmentSizeBytes(saved.size);
            setSnapshotAttachment(false);
          }}
        />
      )}
    </div>
  );
}

export default ScheduledMessagesModal;
