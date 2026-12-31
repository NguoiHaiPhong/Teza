// Pure domain helpers for the Multi-Role Bot Studio (no React, Tauri, or shell dependencies).

export interface ContactMemoryView {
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

export interface TopicMemoryView {
  threadId: string;
  threadTitle: string;
  summary: string;
  openItems: string;
  facts: string;
  source: string;
  messageCount: number;
  updatedTs: number;
}

export function normalizeFold(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d");
}

export function filterContactMemories(
  contacts: readonly ContactMemoryView[],
  query: string,
): ContactMemoryView[] {
  const needle = normalizeFold(query);
  const richness = (c: ContactMemoryView) =>
    (c.tone.trim() || c.addressingStyle.trim() || c.notes.trim() || c.messageCount > 0 ? 1 : 0);
  const sorted = [...contacts].sort(
    (a, b) => richness(b) - richness(a) || b.updatedTs - a.updatedTs,
  );
  if (!needle) return sorted;
  return sorted.filter((c) => {
    const hay = normalizeFold(
      `${c.displayName} ${c.alias} ${c.senderId} ${c.addressingStyle} ${c.tone} ${c.interests} ${c.notes}`,
    );
    return hay.includes(needle);
  });
}

export function filterTopicMemories(
  topics: readonly TopicMemoryView[],
  query: string,
): TopicMemoryView[] {
  const needle = normalizeFold(query);
  const sorted = [...topics].sort((a, b) => b.updatedTs - a.updatedTs);
  if (!needle) return sorted;
  return sorted.filter((t) => {
    const hay = normalizeFold(
      `${t.threadTitle} ${t.threadId} ${t.summary} ${t.openItems} ${t.facts}`,
    );
    return hay.includes(needle);
  });
}

export function roleBadgeAccent(kind: string): { fg: string; bg: string; label: string } {
  switch (kind) {
    case "auto":
      return { fg: "#2dd4bf", bg: "rgba(45,212,191,0.16)", label: "Tự động linh hoạt" };
    case "sales_cskh":
      return { fg: "#38bdf8", bg: "rgba(56,189,248,0.14)", label: "CSKH & Bán hàng" };
    case "tech_assistant":
      return { fg: "#a855f7", bg: "rgba(168,85,247,0.14)", label: "Kỹ thuật" };
    case "web_lookup":
      return { fg: "#10b981", bg: "rgba(16,185,129,0.14)", label: "Tra cứu Web" };
    case "casual_friend":
      return { fg: "#f59e0b", bg: "rgba(245,158,11,0.14)", label: "Tán gẫu" };
    default:
      return { fg: "#60a5fa", bg: "rgba(96,165,250,0.14)", label: "Tùy chỉnh" };
  }
}

export function botActionMeta(action: string, status: string): { label: string; color: string } {
  if (status === "failed") return { label: "Lỗi (Im lặng an toàn)", color: "#ef4444" };
  if (status === "pending_approval") return { label: "Chờ duyệt", color: "#f59e0b" };
  if (action === "human_takeover") return { label: "Chủ nhân đang chat", color: "#38bdf8" };
  if (action === "handoff") return { label: "Chuyển người thật", color: "#f97316" };
  if (action === "react") return { label: "Thả cảm xúc", color: "#ec4899" };
  if (action === "ignore") return { label: "Im lặng", color: "#94a3b8" };
  if (action === "quote_reply") return { label: "Trả lời trích dẫn", color: "#22c55e" };
  return { label: "Đã trả lời", color: "#22c55e" };
}

export function formatMinutesLeft(untilTs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((untilTs - nowMs) / 60_000));
}

// Blurring an input starts a save before the click reaches the emergency button.
// Only resuming must wait for the save. Stopping always supersedes it.
export function botEmergencyAction(stopped: boolean, saving: boolean, checkingAi: boolean) {
  if (checkingAi) return "cancel";
  if (!stopped) return "stop";
  return saving ? null : "resume";
}

export function botCanApprove(
  status: { enabled: boolean; emergencyStopped: boolean; profileKey: string } | undefined,
  owner: { key: string; active: boolean; connected: boolean; signedIn: boolean } | undefined,
): boolean {
  return Boolean(status && owner && status.enabled && !status.emergencyStopped &&
    status.profileKey === owner.key && owner.signedIn && (owner.active || owner.connected));
}

export function pageWindow<T>(rows: readonly T[], requested: number) {
  const size = 60;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.max(0, Math.min(requested, pages - 1));
  return { page, pages, items: rows.slice(page * size, (page + 1) * size) };
}

export function matchedMemory(
  contacts: readonly string[],
  topics: readonly string[],
  threads: readonly {id: string; kind: string}[],
) {
  const direct = new Set(threads.filter(t => t.kind === "direct").map(t => t.id));
  const any = new Set(threads.map(t => t.id));
  return {
    contacts: contacts.filter(id => direct.has(id)).length,
    topics: topics.filter(id => any.has(id)).length,
  };
}

// The saved config owns the displayed value after a commit, including when
// saving fails or the backend normalizes the submitted model name.
export async function commitBotModelDraft(
  draft: string | null,
  current: string,
  save: (model: string) => Promise<boolean>,
  clear: () => void,
) {
  if (draft === null) return;
  try {
    const model = draft.trim();
    if (model !== current) await save(model);
  } finally {
    clear();
  }
}

type BotAiSelection = { profileKey: string; aiSourceKey?: string };

export function botAiOwner(selection: BotAiSelection) {
  return selection.aiSourceKey || selection.profileKey;
}

export function sameBotService(selection: BotAiSelection, service: { profileKey: string; sourceKey: string }) {
  return !!selection.profileKey && selection.profileKey === service.profileKey && botAiOwner(selection) === service.sourceKey;
}

export type BotThreadFilterKind = "all" | "group" | "direct" | "enabled";

export interface BotThreadOptionLike {
  id: string;
  title: string;
  kind: string;
}

export interface BotThreadRuleLike {
  enabled: boolean;
  threadTitle?: string;
}

export function filterBotThreadAssignments<T extends BotThreadOptionLike>(
  threads: readonly T[],
  rules: Readonly<Record<string, BotThreadRuleLike | undefined>>,
  defaults: { defaultDmEnabled: boolean; defaultGroupTrigger: string },
  query: string,
  filter: BotThreadFilterKind,
): T[] {
  const needle = normalizeFold(query);
  return threads.filter((th) => {
    const isGroup = th.kind === "group";
    if (filter === "group" && !isGroup) return false;
    if (filter === "direct" && isGroup) return false;
    if (filter === "enabled") {
      const rule = rules[th.id];
      const active = rule
        ? rule.enabled
        : isGroup
          ? defaults.defaultGroupTrigger !== "off"
          : defaults.defaultDmEnabled;
      if (!active) return false;
    }
    if (!needle) return true;
    return normalizeFold(`${th.title} ${th.id}`).includes(needle);
  });
}

const BACKEND_MODEL_PRESETS: Record<string, readonly string[]> = {
  antigravity: [
    "gemini-3-flash",
    "gemini-3-pro",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "claude-sonnet-4-5",
  ],
  cloud_api: [
    "gpt-4o-mini",
    "gpt-4o",
    "gemini-2.5-flash",
    "claude-3-5-sonnet-latest",
    "deepseek-chat",
  ],
  zeroclaw: ["gemini-2.5-flash", "gpt-4o-mini", "claude-sonnet-4-5"],
};

export function botModelSuggestions(
  backend: string | null | undefined,
  currentModel: string | null | undefined,
  probedModels: readonly string[] = [],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const v = (raw ?? "").trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  push(currentModel);
  for (const m of probedModels) push(m);
  for (const m of BACKEND_MODEL_PRESETS[backend ?? ""] ?? []) push(m);
  return out;
}

export function resolvePausedThreadLabel(
  threadId: string,
  rules: Readonly<Record<string, BotThreadRuleLike | undefined>>,
  knownThreads: readonly { id: string; title: string }[] = [],
): string {
  const fromRule = rules[threadId]?.threadTitle?.trim();
  if (fromRule) return fromRule;
  const fromList = knownThreads.find((t) => t.id === threadId)?.title?.trim();
  if (fromList) return fromList;
  return threadId;
}

// Keep in sync with the sender list cap in bot/storage.rs.
export const MAX_IGNORED_SENDERS = 300;

type SenderChoice = { id: string; title: string; kind: string };

export function senderChoices(
  threads: readonly SenderChoice[], ignored: readonly string[], search: string,
) {
  const query = normalizeFold(search);
  if (!query || ignored.length >= MAX_IGNORED_SENDERS) return [];
  const seen = new Set(ignored);
  const options: SenderChoice[] = [];
  for (const row of threads) {
    if (row.kind !== "direct" || !row.id || seen.has(row.id)) continue;
    if (!row.id.includes(query) && !normalizeFold(row.title).includes(query)) continue;
    seen.add(row.id);
    options.push(row);
    if (options.length === 8) break;
  }
  // A group member may have no direct conversation in this profile.
  if (/^[1-9][0-9]{0,19}$/.test(query) && !ignored.includes(query) && !threads.some(t => t.id === query)) {
    options.push({ id: query, title: "Thêm bằng UID", kind: "uid" });
  }
  return options;
}
