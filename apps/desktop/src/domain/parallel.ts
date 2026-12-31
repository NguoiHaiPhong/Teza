import { InboxTransfers } from "./inboxTransfers.ts";
export type Route = { key: string; epoch: number; thread: string };
export type ThreadKindName = "direct" | "group" | "cloud";
export type Thread = {
  id: string;
  title: string;
  kind?: ThreadKindName;
  avatar?: string;
  preview: string;
  ts: number;
  unread: number;
  pinned: boolean;
  muted: boolean;
};
export type MessageQuote = {
  msgId: string;
  sender: string;
  text: string;
  thumb?: string | null;
};
export type MessageReaction = {
  emoji: string;
  count: number;
  me: boolean;
};
export type Message = {
  id: string;
  ts: number;
  outgoing: boolean;
  sender: string;
  senderId?: string;
  text: string;
  recalled: boolean;
  type: string;
  file: string | null;
  url?: string | null;
  thumb?: string | null;
  quote?: MessageQuote | null;
  reactions?: MessageReaction[];
  durationMs?: number | null;
  ttl: number;
};
export type Snapshot = { epoch: number; rows: Thread[] };
export type Page = { messages: Message[]; more: boolean };
export type Target = {
  key?: string;
  thread?: string;
  epoch?: number;
  step?: number;
  manage?: boolean;
  addAccount?: boolean;
  botStudio?: boolean;
  botProfileKey?: string;
  botTab?: "overview" | "roles" | "memory" | "queue";
};

export function reorderAccountKeys(keys: readonly string[], fromIndex: number, toIndex: number): string[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= keys.length ||
    toIndex >= keys.length ||
    fromIndex === toIndex
  ) {
    return [...keys];
  }
  const next = [...keys];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function filterAccountCards<
  T extends { key: string; name: string; label?: string; uid?: string },
>(accounts: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...accounts];
  return accounts.filter(
    (a) =>
      (a.name || "").toLowerCase().includes(needle) ||
      (a.label || "").toLowerCase().includes(needle) ||
      (a.uid || "").toLowerCase().includes(needle) ||
      a.key.toLowerCase().includes(needle),
  );
}

export function selectMergedAccountKeys<
  T extends { key: string; includeInMerged?: boolean },
>(accounts: readonly T[]): string[] {
  return accounts.filter((a) => a.includeInMerged !== false).map((a) => a.key);
}

const ACCOUNT_PALETTE = [
  { fg: "#3b82f6", bg: "rgba(59,130,246,0.14)", border: "rgba(59,130,246,0.34)" },
  { fg: "#10b981", bg: "rgba(16,185,129,0.14)", border: "rgba(16,185,129,0.34)" },
  { fg: "#a855f7", bg: "rgba(168,85,247,0.14)", border: "rgba(168,85,247,0.34)" },
  { fg: "#f59e0b", bg: "rgba(245,158,11,0.14)", border: "rgba(245,158,11,0.34)" },
  { fg: "#ec4899", bg: "rgba(236,72,153,0.14)", border: "rgba(236,72,153,0.34)" },
  { fg: "#06b6d4", bg: "rgba(6,182,212,0.14)", border: "rgba(6,182,212,0.34)" },
] as const;

export type AccountAccent = (typeof ACCOUNT_PALETTE)[number];

export function accountAccent(index: number): AccountAccent {
  return ACCOUNT_PALETTE[Math.abs(index) % ACCOUNT_PALETTE.length];
}

export function isImageMessage(msg: Pick<Message, "type" | "url" | "thumb" | "recalled">): boolean {
  if (msg.recalled) return false;
  const mt = (msg.type || "").toLowerCase();
  if (mt.includes("photo") || mt.includes("image") || mt.includes("gif") || mt === "chat.doodle") {
    return Boolean(msg.url || msg.thumb);
  }
  return false;
}

export function isStickerMessage(msg: Pick<Message, "type" | "url" | "thumb" | "recalled">): boolean {
  if (msg.recalled) return false;
  const mt = (msg.type || "").toLowerCase();
  return mt.includes("sticker") && Boolean(msg.url || msg.thumb);
}

export function isVideoMessage(msg: Pick<Message, "type" | "recalled">): boolean {
  if (msg.recalled) return false;
  return (msg.type || "").toLowerCase().includes("video");
}

export function isVoiceMessage(msg: Pick<Message, "type" | "durationMs" | "recalled">): boolean {
  if (msg.recalled) return false;
  const mt = (msg.type || "").toLowerCase();
  return mt.includes("voice") || mt.includes("audio");
}

export function isFileMessage(msg: Pick<Message, "type" | "file" | "recalled">): boolean {
  if (msg.recalled) return false;
  const mt = (msg.type || "").toLowerCase();
  return (mt.includes("file") || Boolean(msg.file)) && !isImageMessage({ ...msg, url: "x", thumb: null }) && !isVideoMessage(msg) && !isVoiceMessage({ ...msg, durationMs: null });
}

export function formatDurationCompact(ms?: number | null): string {
  if (!ms || ms <= 0) return "0:00";
  const secs = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function localDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function formatParallelDayLabel(
  ts: number,
  now: number,
  lang: string,
  labels: { today: string; yesterday: string },
): string {
  const key = localDayKey(ts);
  if (key === localDayKey(now)) return labels.today;
  if (key === localDayKey(now - 86_400_000)) return labels.yesterday;
  return new Date(ts).toLocaleDateString(lang, { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function formatParallelRowTime(
  ts: number,
  now: number,
  lang: string,
  yesterdayLabel: string,
): string {
  if (!ts || ts <= 0) return "";
  const key = localDayKey(ts);
  if (key === localDayKey(now)) {
    return new Date(ts).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (key === localDayKey(now - 86_400_000)) return yesterdayLabel;
  return new Date(ts).toLocaleDateString(lang, { day: "2-digit", month: "2-digit" });
}

export function routeId({ key, epoch, thread }: Route) {
  return JSON.stringify([key, epoch, thread]);
}

export function noticeRoute(target: Target, snapshot?: Snapshot | null): Route | undefined {
  if (!target.key || !target.thread || !snapshot || target.epoch !== snapshot.epoch) return;
  if (!snapshot.rows.some(row => row.id === target.thread)) return;
  return { key: target.key, thread: target.thread, epoch: snapshot.epoch };
}

export function cycle(keys: string[], current: string, step: number) {
  if (!keys.length) return "";
  const start = Math.max(0, keys.indexOf(current));
  return keys[(start + step + keys.length) % keys.length];
}

export function workspaceRoute(target: Target, activeKey: string, worker: boolean, mergedKey: string) {
  if (target.thread) {
    if (worker || !target.key || target.key === activeKey || target.key === mergedKey ||
        target.epoch === undefined || !Number.isSafeInteger(target.epoch) || target.epoch < 0) return;
    return { kind: "account", key: target.key, target: { thread: target.thread, epoch: target.epoch } } as const;
  }
  if (target.key && target.key !== mergedKey && target.key !== activeKey) {
    return { kind: "account", key: target.key } as const;
  }
  if (!worker) return;
  if (target.botStudio) {
    return target.botTab
      ? ({ kind: "bot", tab: target.botTab } as const)
      : ({ kind: "bot" } as const);
  }
  if (target.addAccount) return { kind: "add" } as const;
  if (target.manage) return { kind: "manage" } as const;
  if (target.key === mergedKey) return { kind: "unified" } as const;
}

export function accountStep(
  profiles: readonly { key: string; active: boolean }[], tab: string | undefined, step: number,
) {
  const active = profiles.find(p => p.active)?.key;
  if (!active || profiles.length < 2) return undefined;
  const keys = profiles.map(p => p.key);
  const key = cycle(keys, tab && keys.includes(tab) ? tab : active, step);
  return { key, primary: key === active };
}

export function followInboxEnd(atEnd: boolean, paging: boolean, restoring: boolean) {
  return atEnd && !paging && !restoring;
}

export function resolveUnifiedThreadAction(
  route: Route,
  activeKey: string,
  hasNativeWorkspaces: boolean,
): "main" | "workspace" | "quick" {
  if (route.key === activeKey) return "main";
  return hasNativeWorkspaces ? "workspace" : "quick";
}

export function validMessages(messages: Message[], now: number) {
  return messages.filter(m => m.ttl <= 0 || m.ts + m.ttl > now);
}

// Each click extends the visible range by at most five local pages.
export async function readOlderMessages(
  first: Message,
  target: string | undefined,
  read: (before: [number, string]) => Promise<Page>,
  active: () => boolean,
): Promise<Page | undefined> {
  let cursor = first;
  const seen = new Set([first.id]);
  const messages: Message[] = [];
  for (let n = 0; n < (target ? 5 : 1); n++) {
    if (!active()) return;
    const data = await read([cursor.ts, cursor.id]);
    if (!active()) return;
    const batch = data.messages.filter(m => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
    if (!batch.length) return { messages, more: false };
    messages.unshift(...batch);
    if (!data.more || !target || seen.has(target)) return { messages, more: data.more };
    cursor = batch[0];
  }
  return { messages, more: true };
}

export function bubbleGesture(
  event: Pick<MouseEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "detail" | "type" | "button">,
  interactive: boolean,
  selected: boolean,
) {
  if (interactive || selected || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.type === "click" && event.shiftKey && event.detail <= 1) return "heart";
  if (event.type === "dblclick" && !event.shiftKey) return "reply";
}

// Re-read the already visible range, never merge back rows absent from storage.
// A timestamp alone is not a cursor: messages can have identical timestamps.
export async function refreshHistory(
  previous: Page,
  read: (before: [number, string] | null) => Promise<Page>,
  active: () => boolean,
): Promise<Page> {
  const first = previous.messages[0];
  const pages: Message[][] = [];
  let cursor: [number, string] | null = null;
  let more = false;
  const seen = new Set<string>();
  do {
    const data = await read(cursor);
    if (!active()) return previous;
    const chunk = data.messages.filter(m => !seen.has(m.id));
    for (const m of chunk) seen.add(m.id);
    pages.push(chunk);
    more = data.more;
    const oldest = chunk[0];
    if (!oldest || !first || !more || seen.has(first.id) || oldest.ts < first.ts) break;
    cursor = [oldest.ts, oldest.id];
  } while (pages.length <= Math.ceil(previous.messages.length / 50));
  const messages = pages.reverse().flat();
  return { messages, more: messages.length > 0 && (more || previous.more) };
}

// Lives only for the unlocked session. Never write worker data to the main profile's storage.
export class InboxMemory {
  readonly transfers = new InboxTransfers();
  last = new Map<string, Route>();
  drafts = new Map<string, string>();
  replies = new Map<string, Message>();
  tab = "";
  merged?: Route;
  excluded = new Set<string>();
  pending = new Map<string, Promise<boolean>>();
  errors = new Set<string>();

  send(
    route: Route,
    submit: (destination: Route, text: string, replyTo?: string) => Promise<unknown>,
  ) {
    const destination = { ...route };
    const id = routeId(destination);
    const text = this.drafts.get(id);
    if (!text?.trim() || this.pending.has(id)) return;
    const replyTo = this.replies.get(id)?.id;
    this.errors.delete(id);
    const task = Promise.resolve().then(() => submit(destination, text, replyTo)).then(() => {
      if (this.drafts.get(id) === text) this.drafts.delete(id);
      if (replyTo && this.replies.get(id)?.id === replyTo) this.replies.delete(id);
      return true;
    }, () => {
      this.errors.add(id);
      return false;
    }).finally(() => { this.pending.delete(id); });
    this.pending.set(id, task);
    return task;
  }

  remember(route: Route) {
    this.last.set(route.key, route);
  }
  restore(key: string, snapshot: Snapshot | undefined) {
    const route = this.last.get(key);
    return route && snapshot && snapshot.epoch === route.epoch &&
      snapshot.rows.some(r => r.id === route.thread) ? route : undefined;
  }
}
