import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./runtime.ts";

export type BotRoleKind =
  | "auto"
  | "sales_cskh"
  | "tech_assistant"
  | "web_lookup"
  | "casual_friend"
  | "custom";

export type BotReplyMode = "auto" | "copilot";
export type BotGroupTrigger = "mention_or_reply" | "smart_question" | "all_messages" | "off";

export interface BotRolePreset {
  id: string;
  name: string;
  kind: BotRoleKind;
  instructions: string;
  allowWebSearch: boolean;
  allowImageOcr: boolean;
  allowReactions: boolean;
  knowledgeDir: string;
  handoffKeywords: string[];
}

export interface BotThreadRule {
  threadId: string;
  threadTitle: string;
  enabled: boolean;
  roleId: string;
  replyMode: BotReplyMode;
  groupTrigger: BotGroupTrigger;
  customNote: string;
}

export interface BotAiService {
  profileKey: string;
  sourceKey: string;
  backend: string | null;
  model: string | null;
  error: string | null;
}

export interface BotConfig {
  aiSourceKey: string;
  webSearchEnabled: boolean;
  enabled: boolean;
  emergencyStopped: boolean;
  profileKey: string;
  botName: string;
  defaultDmEnabled: boolean;
  defaultDmRoleId: string;
  defaultDmMode: BotReplyMode;
  defaultGroupTrigger: BotGroupTrigger;
  defaultGroupRoleId: string;
  defaultGroupMode: BotReplyMode;
  debounceSecs: number;
  minDelayMs: number;
  maxDelayMs: number;
  humanTakeoverMins: number;
  maxRepliesPerHourPerThread: number;
  maxRepliesPerHourGlobal: number;
  minIntervalSecsPerThread: number;
  fastModel: string;
  smartModel: string;
  memoryBatchInterval: number;
  roles: BotRolePreset[];
  threadRules: Record<string, BotThreadRule>;
  blacklistThreadIds: string[];
  blacklistSenderIds: string[];
}

export interface BotContactProfile {
  senderId: string;
  displayName: string;
  alias: string;
  addressingStyle: string;
  tone: string;
  interests: string;
  notes: string;
  source: string;
  messageCount: number;
  updatedTs: number;
}

export interface BotTopicMemory {
  threadId: string;
  threadTitle: string;
  summary: string;
  openItems: string;
  facts: string;
  source: string;
  messageCount: number;
  updatedTs: number;
}

export interface BotMemoryStore {
  contacts: Record<string, BotContactProfile>;
  topics: Record<string, BotTopicMemory>;
}

export interface BotPendingDraft {
  deliveryNote?: string;
  triggerId: string;
  senderId: string;
  roleId: string;
  id: string;
  profileKey: string;
  epoch: number;
  threadId: string;
  threadTitle: string;
  senderName: string;
  triggerPreview: string;
  action: string;
  replyText: string;
  quoteMsgId?: string | null;
  emoji?: string | null;
  roleName: string;
  createdTs: number;
  usedWebSearch: boolean;
  usedKnowledge: boolean;
  usedOcr: boolean;
}

export interface BotHandoffAlert {
  id: string;
  threadId: string;
  threadTitle: string;
  senderName: string;
  reason: string;
  summary: string;
  createdTs: number;
  resolved: boolean;
}

export interface BotActivityEntry {
  id: string;
  ts: number;
  threadId: string;
  threadTitle: string;
  senderName: string;
  roleName: string;
  action: string;
  status: string;
  preview: string;
  detail: string;
  latencyMs: number;
}

export interface BotPausedThread {
  threadId: string;
  untilTs: number;
}

export interface BotStatusSnapshot {
  restoreError: string | null;
  config: BotConfig;
  activeDebounceCount: number;
  inFlightCount: number;
  pendingDrafts: BotPendingDraft[];
  handoffs: BotHandoffAlert[];
  recentActivity: BotActivityEntry[];
  memoryStats: { contactCount: number; topicCount: number };
  pausedThreads: BotPausedThread[];
}

export interface BotProfileThreadOption {
  id: string;
  title: string;
  kind: string;
  unread: number;
  ts: number;
}

export interface BotPrimarySeedCandidate {
  threadId: string;
  title: string;
  alias: string;
  kind: string;
  lastTs: number;
}

export interface BotSeedFromPrimaryRequest {
  importContactDirectory: boolean;
  styleThreadIds: string[];
  topicThreadIds: string[];
}

export interface BotSeedPreview {
  token: string;
  contacts: BotContactProfile[];
  topics: BotTopicMemory[];
  counts: BotSeedResult;
}

export interface BotSeedResult {
  contactsImported: number;
  stylesLearned: number;
  topicsSeeded: number;
}

export interface BotSimulateRequest {
  roleId: string;
  senderId?: string | null;
  senderName: string;
  threadId?: string | null;
  threadTitle: string;
  isGroup: boolean;
  messageText: string;
  allowWebSearch?: boolean | null;
}

export interface BotSimulateResult {
  action: string;
  replyText: string;
  emoji?: string | null;
  handoffReason?: string | null;
  usedWebSearch: boolean;
  webSources: string[];
  knowledgeSources: string[];
  memoryUsed: boolean;
  modelUsed: string;
  latencyMs: number;
}

export const botIpc = {
  available: isTauri,
  aiService: (): Promise<BotAiService> => invoke("bot_ai_service_status"),
  getStatus: (): Promise<BotStatusSnapshot> => invoke("bot_get_status"),
  saveConfig: (config: BotConfig): Promise<BotConfig> => invoke("bot_save_config", { config }),
  emergencyStop: (stopped: boolean): Promise<BotConfig> =>
    invoke("bot_emergency_stop", { stopped }),
  listProfileThreads: (profileKey: string): Promise<BotProfileThreadOption[]> =>
    invoke("bot_list_threads_for_profile", { profileKey }),
  approveDraft: (draftId: string, editedText?: string | null): Promise<void> =>
    invoke("bot_approve_draft", { draftId, editedText: editedText ?? null }),
  dismissDraft: (draftId: string): Promise<void> => invoke("bot_dismiss_draft", { draftId }),
  resolveHandoff: (handoffId: string): Promise<void> =>
    invoke("bot_resolve_handoff", { handoffId }),
  clearHumanTakeover: (threadId: string): Promise<void> =>
    invoke("bot_clear_human_takeover", { threadId }),
  listMemory: (profileKey: string): Promise<BotMemoryStore> => invoke("bot_list_memory", { profileKey }),
  upsertContactMemory: (profileKey: string, profile: BotContactProfile, mode: "create" | "edit"): Promise<BotContactProfile> =>
    invoke("bot_upsert_contact_memory", { profileKey, profile, createOnly: mode === "create" }),
  deleteContactMemory: (profileKey: string, senderId: string): Promise<void> =>
    invoke("bot_delete_contact_memory", { profileKey, senderId }),
  upsertTopicMemory: (profileKey: string, topic: BotTopicMemory, mode: "create" | "edit"): Promise<BotTopicMemory> =>
    invoke("bot_upsert_topic_memory", { profileKey, topic, createOnly: mode === "create" }),
  deleteTopicMemory: (profileKey: string, threadId: string): Promise<void> =>
    invoke("bot_delete_topic_memory", { profileKey, threadId }),
  listPrimarySeedSources: (): Promise<BotPrimarySeedCandidate[]> =>
    invoke("bot_list_primary_seed_sources"),
  previewSeed: (profileKey: string, request: BotSeedFromPrimaryRequest): Promise<BotSeedPreview> =>
    invoke("bot_preview_seed", { profileKey, request }),
  seedFromPrimary: (token: string): Promise<BotSeedResult> =>
    invoke("bot_seed_from_primary", { token }),
  pickKnowledgeDir: (): Promise<string | null> => invoke("bot_pick_knowledge_dir"),
  testSimulate: (request: BotSimulateRequest): Promise<BotSimulateResult> =>
    invoke("bot_test_simulate", { request }),
  probeActiveAntigravityModels: async (): Promise<string[]> => {
    if (!isTauri()) return [];
    const res = await invoke<{ models?: Array<{ value?: string }> }>("ai_probe_antigravity", {
      cliPath: null,
    });
    return (res.models ?? []).map((m) => (m.value ?? "").trim()).filter(Boolean);
  },
  onStatus: (fn: (slot: string) => void) =>
    listen<string>("teza://bot-status", (e) => fn(e.payload)),
  onDraft: (fn: (draft: BotPendingDraft) => void) =>
    listen<BotPendingDraft>("teza://bot-draft", (e) => fn(e.payload)),
  onHandoff: (fn: (alert: BotHandoffAlert) => void) =>
    listen<BotHandoffAlert>("teza://bot-handoff", (e) => fn(e.payload)),
};
