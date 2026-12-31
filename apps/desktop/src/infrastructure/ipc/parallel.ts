import { invoke } from "@tauri-apps/api/core";
import type { Message, MessageReaction, Page, Route, Snapshot } from "../../domain/parallel";
import type { GifItem, StickerItem } from "../../types";
import { isTauri } from "./runtime.ts";

const previewSent = new Map<string, Message[]>();
const previewRead = new Set<string>();
const demoTime = Date.now();
function preview(key: string): Message {
  const home = key === "home";
  return {
    id: "sample", ts: demoTime - (home ? 120000 : 60000), outgoing: false,
    sender: home ? "An" : "Minh", text: home ? "Hẹn gặp lúc 9 giờ nhé." : "Đã nhận được lịch hẹn.",
    recalled: false, type: "chat.text", file: null, url: null, thumb: null, quote: null, reactions: [],
    durationMs: null, ttl: 0,
  };
}

export interface PickedParallelFile {
  path: string;
  name: string;
  size: number;
}

export const parallelIpc = {
  async list(key: string): Promise<Snapshot> {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "list" } });
    const sample = previewSent.get(key)?.at(-1) ?? preview(key);
    return {
      epoch: 1,
      rows: [{
        id: "shared", title: "Teza Team", kind: "group", avatar: "",
        preview: sample.text, ts: sample.ts, unread: previewRead.has(key) ? 0 : 1,
        pinned: false, muted: false,
      }],
    };
  },
  async page({ key, epoch, thread }: Route, before: [number, string] | null, localOnly = false): Promise<Page> {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "page", epoch, thread, before, local_only: localOnly } });
    return { messages: [preview(key), ...(previewSent.get(key) ?? [])], more: false };
  },
  async send({ key, epoch, thread }: Route, text: string, replyTo?: string) {
    if (isTauri()) {
      return invoke("parallel_query", {
        key,
        query: { kind: "send", epoch, thread, text, reply_to: replyTo ?? null },
      });
    }
    const row: Message = {
      ...preview(key),
      outgoing: true,
      text: text.trim(),
      id: crypto.randomUUID(),
      ts: Date.now(),
      quote: replyTo ? { msgId: replyTo, sender: "An", text: "…" } : null,
    };
    previewSent.set(key, [...(previewSent.get(key) ?? []), row]);
  },
  async sendFile({ key, epoch, thread }: Route, path: string, caption = "") {
    if (isTauri()) {
      return invoke<{ id: string }>("parallel_query", {
        key,
        query: { kind: "sendFile", epoch, thread, path, caption },
      });
    }
    const name = path.split(/[\\/]/).pop() || "file";
    const row: Message = {
      ...preview(key),
      outgoing: true,
      text: caption || name,
      type: "chat.file",
      file: name,
      id: crypto.randomUUID(),
      ts: Date.now(),
    };
    previewSent.set(key, [...(previewSent.get(key) ?? []), row]);
    return { id: row.id };
  },
  async react({ key, epoch, thread }: Route, msgId: string, emoji: string): Promise<MessageReaction[]> {
    if (isTauri()) {
      const res = await invoke<{ reactions: MessageReaction[] }>("parallel_query", {
        key,
        query: { kind: "react", epoch, thread, msg_id: msgId, emoji },
      });
      return res?.reactions ?? [];
    }
    return [{ emoji, count: 1, me: true }];
  },
  async media({ key, epoch, thread }: Route, msgId: string, thumb = true): Promise<string> {
    if (!isTauri()) return "";
    const res = await invoke<{ dataUrl: string }>("parallel_query", {
      key,
      query: { kind: "media", epoch, thread, msg_id: msgId, thumb },
    });
    return res?.dataUrl ?? "";
  },
  async audio({ key, epoch, thread }: Route, msgId: string): Promise<string> {
    if (!isTauri()) return "";
    const res = await invoke<{ dataUrl: string }>("parallel_query", {
      key,
      query: { kind: "audio", epoch, thread, msg_id: msgId },
    });
    return res?.dataUrl ?? "";
  },
  async openFile(
    { key, epoch, thread }: Route,
    msgId: string,
    open = true,
  ): Promise<{ status: string; path: string }> {
    if (!isTauri()) return { status: "opened", path: "" };
    return invoke<{ status: string; path: string }>("parallel_query", {
      key,
      query: { kind: "openFile", epoch, thread, msg_id: msgId, open },
    });
  },
  async recall({ key, epoch, thread }: Route, msgId: string): Promise<void> {
    if (!isTauri()) return;
    await invoke("parallel_query", {
      key,
      query: { kind: "recall", epoch, thread, msg_id: msgId },
    });
  },
  async stickers(key: string, keyword?: string): Promise<StickerItem[]> {
    if (!isTauri()) return [];
    const res = await invoke<{ items: StickerItem[] }>("parallel_query", {
      key,
      query: { kind: "stickers", keyword: keyword?.trim() || null },
    });
    return res?.items ?? [];
  },
  async sendSticker({ key, epoch, thread }: Route, item: StickerItem): Promise<void> {
    if (!isTauri()) return;
    await invoke("parallel_query", {
      key,
      query: {
        kind: "sendSticker",
        epoch,
        thread,
        sticker_id: item.id,
        cate_id: item.cate_id,
        sticker_type: item.sticker_type,
      },
    });
  },
  async gifs(key: string, keyword: string): Promise<GifItem[]> {
    if (!isTauri()) return [];
    const res = await invoke<{ items: GifItem[] }>("parallel_query", {
      key,
      query: { kind: "gifs", keyword: keyword.trim() },
    });
    return res?.items ?? [];
  },
  async klipyGifs({ key, epoch }: Route, keyword: string, locale: string): Promise<GifItem[]> {
    if (!isTauri()) return [];
    const res = await invoke<{ items: GifItem[] }>("parallel_query", {
      key,
      query: { kind: "klipyGifs", epoch, keyword: keyword.trim(), locale },
    });
    return res.items;
  },
  async sendGif({ key, epoch, thread }: Route, item: GifItem): Promise<void> {
    if (!isTauri()) return;
    await invoke("parallel_query", {
      key,
      query: {
        kind: "sendGif",
        epoch,
        thread,
        gif_url: item.url,
        title: item.title ?? null,
        preview_url: item.preview_url || null,
        width: item.width ?? null,
        height: item.height ?? null,
      },
    });
  },
  async stagePastedImage(dataBase64: string): Promise<string> {
    if (!isTauri()) return "";
    return invoke<string>("parallel_stage_pasted_image", { dataBase64 });
  },
  async read({ key, epoch, thread }: Route) {
    if (isTauri()) return invoke("parallel_query", { key, query: { kind: "read", epoch, thread } });
    previewRead.add(key);
  },
  async pickImage(): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("pick_image_file", { title: null });
  },
  async pickFiles(): Promise<PickedParallelFile[]> {
    if (!isTauri()) return [];
    return invoke<PickedParallelFile[]>("pick_attachment_files");
  },
};
