import { useCallback, useSyncExternalStore } from "react";
import type { MessageDto, ThreadDto } from "../types.ts";
import {
  compareThreads,
  reconcileUpdatedMessage,
  upsertMsg,
} from "../utils/threadState.ts";

export interface ThreadDeltaPatch {
  title?: string;
  original_name?: string;
  alias?: string;
  avatar?: string;
  last_preview?: string;
  last_ts?: number;
  unread_count?: number;
  is_pinned?: boolean;
  is_muted?: boolean;
  muted_until_ts?: number;
  is_archived?: boolean;
  is_hidden?: boolean;
  is_low_priority?: boolean;
  ttl_ms?: number;
  last_read_in_ts?: number;
  peer_read_ts?: number;
}

export type CoreDeltaOp =
  | { op: "thread_upsert"; thread: ThreadDto }
  | { op: "thread_patch"; thread_id: string; patch: ThreadDeltaPatch }
  | { op: "thread_delete"; thread_id: string }
  | {
      op: "unread_changed";
      thread_id: string;
      unread_count?: number;
      is_unread?: boolean;
      peer_read_ts?: number;
    }
  | { op: "message_upsert"; thread_id: string; message: MessageDto }
  | { op: "message_recalled"; thread_id: string; msg_id: string; message?: MessageDto }
  | { op: "message_deleted"; thread_id: string; msg_id: string }
  | { op: "threads_invalidate" };

export interface CoreDeltaEnvelope {
  epoch: number;
  seq: number;
  ops: CoreDeltaOp[];
}

export interface CoreDeltaApplyReport {
  accepted: boolean;
  invalidatedThreads: boolean;
  deletedThreadIds: string[];
  patchedThreadIds: string[];
  activeMessagesTouched: boolean;
}

type Listener = () => void;
type Updater<T> = T | ((prev: T) => T);

export interface ChatStore {
  getThreads(): ThreadDto[];
  getThreadById(id: string): ThreadDto | null;
  setThreads(next: Updater<ThreadDto[]>): void;
  patchThread(threadId: string, patch: ThreadDeltaPatch): boolean;
  upsertThread(thread: ThreadDto): void;
  deleteThread(threadId: string): boolean;

  getSelectedId(): string | null;
  setSelectedId(next: Updater<string | null>): void;

  getMessages(): MessageDto[];
  getMessageById(msgId: string): MessageDto | null;
  setMessages(next: Updater<MessageDto[]>): void;

  getDeltaCursor(): { epoch: number; seq: number };
  applyCoreDelta(envelope: CoreDeltaEnvelope): CoreDeltaApplyReport;
  reset(): void;

  subscribeThreads(listener: Listener): () => void;
  subscribeThread(threadId: string, listener: Listener): () => void;
  subscribeSelectedId(listener: Listener): () => void;
  subscribeMessages(listener: Listener): () => void;
}

function addChannelListener(
  map: Map<string, Set<Listener>>,
  key: string,
  listener: Listener,
): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(listener);
  return () => {
    const cur = map.get(key);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) {
      map.delete(key);
    }
  };
}

function emitSet(set: Set<Listener>) {
  for (const listener of [...set]) {
    listener();
  }
}

function emitChannel(map: Map<string, Set<Listener>>, key: string) {
  const set = map.get(key);
  if (!set || set.size === 0) return;
  for (const listener of [...set]) {
    listener();
  }
}

function findSortedInsertIndex(list: ThreadDto[], item: ThreadDto): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareThreads(list[mid], item) <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function createChatStore(): ChatStore {
  let threads: ThreadDto[] = [];
  let threadsById = new Map<string, ThreadDto>();
  let threadIndexById = new Map<string, number>();

  let selectedId: string | null = null;

  let messages: MessageDto[] = [];
  let messagesById = new Map<string, MessageDto>();

  let deltaEpoch = 0;
  let deltaSeq = 0;

  const threadsListeners = new Set<Listener>();
  const threadListeners = new Map<string, Set<Listener>>();
  const selectedListeners = new Set<Listener>();
  const messagesListeners = new Set<Listener>();

  const rebuildThreadIndices = (next: ThreadDto[]) => {
    threads = next;
    threadsById = new Map();
    threadIndexById = new Map();
    for (let i = 0; i < next.length; i++) {
      const th = next[i];
      threadsById.set(th.id, th);
      threadIndexById.set(th.id, i);
    }
  };

  const rebuildMessageIndex = (next: MessageDto[]) => {
    messages = next;
    messagesById = new Map();
    for (let i = 0; i < next.length; i++) {
      messagesById.set(next[i].msg_id, next[i]);
    }
  };

  const applyThreadPatchInternal = (
    threadId: string,
    patch: ThreadDeltaPatch,
  ): { changed: boolean } => {
    const idx = threadIndexById.get(threadId);
    if (idx === undefined) return { changed: false };
    const existing = threads[idx];
    if (!existing) return { changed: false };

    const updated: ThreadDto = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.original_name !== undefined ? { original_name: patch.original_name } : {}),
      ...(patch.alias !== undefined ? { alias: patch.alias } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
      ...(patch.last_preview !== undefined ? { last_preview: patch.last_preview } : {}),
      ...(patch.last_ts !== undefined ? { last_ts: patch.last_ts } : {}),
      ...(patch.unread_count !== undefined ? { unread_count: patch.unread_count } : {}),
      ...(patch.is_pinned !== undefined ? { is_pinned: patch.is_pinned } : {}),
      ...(patch.is_muted !== undefined ? { is_muted: patch.is_muted } : {}),
      ...(patch.muted_until_ts !== undefined ? { muted_until_ts: patch.muted_until_ts } : {}),
      ...(patch.is_archived !== undefined ? { is_archived: patch.is_archived } : {}),
      ...(patch.is_hidden !== undefined ? { is_hidden: patch.is_hidden } : {}),
      ...(patch.is_low_priority !== undefined ? { is_low_priority: patch.is_low_priority } : {}),
      ...(patch.ttl_ms !== undefined ? { ttl_ms: patch.ttl_ms } : {}),
      ...(patch.last_read_in_ts !== undefined
        ? { last_read_in_ts: Math.max(existing.last_read_in_ts ?? 0, patch.last_read_in_ts) }
        : {}),
      ...(patch.peer_read_ts !== undefined
        ? { peer_read_ts: Math.max(existing.peer_read_ts ?? 0, patch.peer_read_ts) }
        : {}),
    };

    const orderKeyChanged =
      updated.is_pinned !== existing.is_pinned || updated.last_ts !== existing.last_ts;

    if (!orderKeyChanged) {
      const next = threads.slice();
      next[idx] = updated;
      threads = next;
      threadsById.set(threadId, updated);
      return { changed: true };
    }

    const without = threads.slice();
    without.splice(idx, 1);
    const insertIdx = findSortedInsertIndex(without, updated);
    without.splice(insertIdx, 0, updated);
    rebuildThreadIndices(without);
    return { changed: true };
  };

  const upsertThreadInternal = (thread: ThreadDto) => {
    const idx = threadIndexById.get(thread.id);
    if (idx !== undefined) {
      const existing = threads[idx];
      const orderKeyChanged =
        thread.is_pinned !== existing.is_pinned || thread.last_ts !== existing.last_ts;
      if (!orderKeyChanged) {
        const next = threads.slice();
        next[idx] = thread;
        threads = next;
        threadsById.set(thread.id, thread);
        return;
      }
      const without = threads.slice();
      without.splice(idx, 1);
      const insertIdx = findSortedInsertIndex(without, thread);
      without.splice(insertIdx, 0, thread);
      rebuildThreadIndices(without);
      return;
    }
    const next = threads.slice();
    const insertIdx = findSortedInsertIndex(next, thread);
    next.splice(insertIdx, 0, thread);
    rebuildThreadIndices(next);
  };

  const deleteThreadInternal = (threadId: string): boolean => {
    const idx = threadIndexById.get(threadId);
    if (idx === undefined) return false;
    const next = threads.slice();
    next.splice(idx, 1);
    rebuildThreadIndices(next);
    return true;
  };

  return {
    getThreads() {
      return threads;
    },
    getThreadById(id: string) {
      return threadsById.get(id) ?? null;
    },
    setThreads(nextOrUpdater: Updater<ThreadDto[]>) {
      const prevMap = threadsById;
      const next =
        typeof nextOrUpdater === "function" ? nextOrUpdater(threads) : nextOrUpdater;
      if (next === threads) return;
      rebuildThreadIndices(next);
      emitSet(threadsListeners);
      if (threadListeners.size > 0) {
        for (const tid of [...threadListeners.keys()]) {
          if (prevMap.get(tid) !== threadsById.get(tid)) {
            emitChannel(threadListeners, tid);
          }
        }
      }
    },
    patchThread(threadId: string, patch: ThreadDeltaPatch) {
      const { changed } = applyThreadPatchInternal(threadId, patch);
      if (!changed) return false;
      emitSet(threadsListeners);
      emitChannel(threadListeners, threadId);
      return true;
    },
    upsertThread(thread: ThreadDto) {
      upsertThreadInternal(thread);
      emitSet(threadsListeners);
      emitChannel(threadListeners, thread.id);
    },
    deleteThread(threadId: string) {
      if (!deleteThreadInternal(threadId)) return false;
      emitSet(threadsListeners);
      emitChannel(threadListeners, threadId);
      return true;
    },

    getSelectedId() {
      return selectedId;
    },
    setSelectedId(nextOrUpdater: Updater<string | null>) {
      const next =
        typeof nextOrUpdater === "function" ? nextOrUpdater(selectedId) : nextOrUpdater;
      if (next === selectedId) return;
      selectedId = next;
      emitSet(selectedListeners);
    },

    getMessages() {
      return messages;
    },
    getMessageById(msgId: string) {
      return messagesById.get(msgId) ?? null;
    },
    setMessages(nextOrUpdater: Updater<MessageDto[]>) {
      const next =
        typeof nextOrUpdater === "function" ? nextOrUpdater(messages) : nextOrUpdater;
      if (next === messages) return;
      rebuildMessageIndex(next);
      emitSet(messagesListeners);
    },

    getDeltaCursor() {
      return { epoch: deltaEpoch, seq: deltaSeq };
    },

    applyCoreDelta(envelope: CoreDeltaEnvelope): CoreDeltaApplyReport {
      const report: CoreDeltaApplyReport = {
        accepted: false,
        invalidatedThreads: false,
        deletedThreadIds: [],
        patchedThreadIds: [],
        activeMessagesTouched: false,
      };
      if (!envelope || !Array.isArray(envelope.ops)) {
        return report;
      }

      if (envelope.epoch < deltaEpoch) {
        return report;
      }
      if (envelope.epoch > deltaEpoch) {
        deltaEpoch = envelope.epoch;
        deltaSeq = envelope.seq;
      } else {
        if (envelope.seq <= deltaSeq) {
          return report;
        }
        deltaSeq = envelope.seq;
      }
      report.accepted = true;

      let threadsChanged = false;
      const touchedThreads = new Set<string>();
      let nextMessages = messages;
      let messagesChanged = false;
      let addedMsgIds: Set<string> | null = null;

      for (const op of envelope.ops) {
        switch (op.op) {
          case "thread_upsert": {
            upsertThreadInternal(op.thread);
            threadsChanged = true;
            touchedThreads.add(op.thread.id);
            report.patchedThreadIds.push(op.thread.id);
            break;
          }
          case "thread_patch": {
            if (applyThreadPatchInternal(op.thread_id, op.patch).changed) {
              threadsChanged = true;
              touchedThreads.add(op.thread_id);
              report.patchedThreadIds.push(op.thread_id);
            }
            break;
          }
          case "thread_delete": {
            if (deleteThreadInternal(op.thread_id)) {
              threadsChanged = true;
              touchedThreads.add(op.thread_id);
            }
            report.deletedThreadIds.push(op.thread_id);
            break;
          }
          case "unread_changed": {
            const patch: ThreadDeltaPatch = {};
            const existing = threadsById.get(op.thread_id);
            if (op.unread_count !== undefined) {
              patch.unread_count = op.unread_count;
            } else if (op.is_unread !== undefined) {
              patch.unread_count = op.is_unread ? Math.max(1, existing?.unread_count ?? 1) : 0;
            }
            if (patch.unread_count === 0 && existing && existing.last_ts > 0) {
              patch.last_read_in_ts = Math.max(existing.last_read_in_ts ?? 0, existing.last_ts);
            }
            if (op.peer_read_ts !== undefined) {
              patch.peer_read_ts = op.peer_read_ts;
            }
            if (applyThreadPatchInternal(op.thread_id, patch).changed) {
              threadsChanged = true;
              touchedThreads.add(op.thread_id);
              report.patchedThreadIds.push(op.thread_id);
            }
            break;
          }
          case "message_upsert": {
            if (selectedId && op.thread_id === selectedId) {
              const updated = upsertMsg(nextMessages, op.message);
              if (updated !== nextMessages) {
                nextMessages = updated;
                messagesChanged = true;
                if (!addedMsgIds) addedMsgIds = new Set();
                addedMsgIds.add(op.message.msg_id);
              }
            }
            break;
          }
          case "message_recalled": {
            if (selectedId && op.thread_id === selectedId) {
              if (op.message) {
                const updated = reconcileUpdatedMessage(nextMessages, op.message);
                if (updated !== nextMessages) {
                  nextMessages = updated;
                  messagesChanged = true;
                  if (!addedMsgIds) addedMsgIds = new Set();
                  addedMsgIds.add(op.message.msg_id);
                }
              } else if (messagesById.has(op.msg_id) || addedMsgIds?.has(op.msg_id)) {
                const idx = nextMessages.findIndex((m) => m.msg_id === op.msg_id);
                if (idx >= 0) {
                  const updated = nextMessages.slice();
                  updated[idx] = { ...updated[idx], is_recalled: true };
                  nextMessages = updated;
                  messagesChanged = true;
                }
              }
            }
            break;
          }
          case "message_deleted": {
            if (
              selectedId &&
              op.thread_id === selectedId &&
              (messagesById.has(op.msg_id) || addedMsgIds?.has(op.msg_id))
            ) {
              const idx = nextMessages.findIndex((m) => m.msg_id === op.msg_id);
              if (idx >= 0) {
                nextMessages = nextMessages.filter((m) => m.msg_id !== op.msg_id);
                addedMsgIds?.delete(op.msg_id);
                messagesChanged = true;
              }
            }
            break;
          }
          case "threads_invalidate": {
            report.invalidatedThreads = true;
            break;
          }
        }
      }

      if (threadsChanged) {
        emitSet(threadsListeners);
        for (const tid of touchedThreads) {
          emitChannel(threadListeners, tid);
        }
      }
      if (messagesChanged) {
        rebuildMessageIndex(nextMessages);
        report.activeMessagesTouched = true;
        emitSet(messagesListeners);
      }

      return report;
    },

    reset() {
      const prevTids = [...threadListeners.keys()];
      rebuildThreadIndices([]);
      selectedId = null;
      rebuildMessageIndex([]);
      deltaSeq = 0;
      deltaEpoch = 0;
      emitSet(threadsListeners);
      for (const tid of prevTids) {
        emitChannel(threadListeners, tid);
      }
      emitSet(selectedListeners);
      emitSet(messagesListeners);
    },

    subscribeThreads(listener: Listener) {
      threadsListeners.add(listener);
      return () => {
        threadsListeners.delete(listener);
      };
    },
    subscribeThread(threadId: string, listener: Listener) {
      if (!threadId) return () => {};
      return addChannelListener(threadListeners, threadId, listener);
    },
    subscribeSelectedId(listener: Listener) {
      selectedListeners.add(listener);
      return () => {
        selectedListeners.delete(listener);
      };
    },
    subscribeMessages(listener: Listener) {
      messagesListeners.add(listener);
      return () => {
        messagesListeners.delete(listener);
      };
    },
  };
}

export const chatStore = createChatStore();

export function useChatThreads(): ThreadDto[] {
  return useSyncExternalStore(
    chatStore.subscribeThreads,
    chatStore.getThreads,
    chatStore.getThreads,
  );
}

export function useChatThread(threadId: string | null | undefined): ThreadDto | null {
  const tid = threadId ?? "";
  const subscribe = useCallback(
    (onStoreChange: () => void) => chatStore.subscribeThread(tid, onStoreChange),
    [tid],
  );
  const getSnapshot = useCallback(() => (tid ? chatStore.getThreadById(tid) : null), [tid]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useChatSelectedId(): string | null {
  return useSyncExternalStore(
    chatStore.subscribeSelectedId,
    chatStore.getSelectedId,
    chatStore.getSelectedId,
  );
}

export function useChatMessages(): MessageDto[] {
  return useSyncExternalStore(
    chatStore.subscribeMessages,
    chatStore.getMessages,
    chatStore.getMessages,
  );
}
