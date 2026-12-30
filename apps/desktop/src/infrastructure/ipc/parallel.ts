import { invoke } from "@tauri-apps/api/core";
import type { Message, Page, Route, Snapshot } from "../../domain/parallel";
import { isTauri } from "./runtime.ts";

const previewSent = new Map<string, Message[]>();
const previewRead = new Set<string>();
const demoTime = Date.now();
function preview(key: string): Message {
  const home = key === "home";
  return {
    id: "sample", ts: demoTime - (home ? 120000 : 60000), outgoing: false,
    sender: home ? "An" : "Minh", text: home ? "Hẹn gặp lúc 9 giờ nhé." : "Đã nhận được lịch hẹn.",
    recalled: false, type: "text", file: null, ttl: 0,
  };
}

export const parallelIpc = {
  async list(key: string): Promise<Snapshot> {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "list" } });
    const sample = previewSent.get(key)?.at(-1) ?? preview(key);
    return { epoch: 1, rows: [{ id: "shared", title: "Teza Team", preview: sample.text,
      ts: sample.ts, unread: previewRead.has(key) ? 0 : 1, pinned: false, muted: false }] };
  },
  async page({ key, epoch, thread }: Route, before: [number, string] | null): Promise<Page> {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "page", epoch, thread, before } });
    return { messages: [preview(key), ...(previewSent.get(key) ?? [])], more: false };
  },
  async send({ key, epoch, thread }: Route, text: string) {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "send", epoch, thread, text } });
    const row = { ...preview(key), outgoing: true, text: text.trim(), id: crypto.randomUUID(), ts: Date.now() };
    previewSent.set(key, [...(previewSent.get(key) ?? []), row]);
  },
  async read({ key, epoch, thread }: Route) {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "read", epoch, thread } });
    previewRead.add(key);
  },
};
