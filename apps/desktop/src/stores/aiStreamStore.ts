import { useCallback, useSyncExternalStore } from "react";
import type { AiSummaryDto } from "../types.ts";
import { mergeToolActivities, type AiToolActivityEvent } from "../utils/aiPermissions.ts";

export interface AiThreadSummaryState {
  loading: boolean;
  streamingText: string;
  result: AiSummaryDto | null;
  error: string | null;
}

type Listener = () => void;

const EMPTY_ACTIVITIES: ReadonlyArray<AiToolActivityEvent> = Object.freeze([]);

export interface AiStreamStore {
  getStreamingText(): string;
  setStreamingText(text: string): void;
  appendStreamDelta(delta: string): void;
  subscribeStreamingText(listener: Listener): () => void;

  getToolActivities(sessionId: string): ReadonlyArray<AiToolActivityEvent>;
  pushToolActivity(sessionId: string, event: AiToolActivityEvent): void;
  clearToolActivities(sessionId: string): void;
  clearAllToolActivities(): void;
  subscribeToolActivities(sessionId: string, listener: Listener): () => void;

  getSummary(threadId: string): AiThreadSummaryState | undefined;
  setSummary(threadId: string, next: AiThreadSummaryState): void;
  appendSummaryDelta(threadId: string, delta: string): void;
  deleteSummary(threadId: string): void;
  subscribeSummary(threadId: string, listener: Listener): () => void;

  reset(): void;
}

function addChannelListener(map: Map<string, Set<Listener>>, key: string, listener: Listener): () => void {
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

function emitChannel(map: Map<string, Set<Listener>>, key: string) {
  const set = map.get(key);
  if (!set || set.size === 0) return;
  for (const listener of [...set]) {
    listener();
  }
}

export function createAiStreamStore(): AiStreamStore {
  let streamingText = "";
  const streamingListeners = new Set<Listener>();

  const toolActivitiesBySession = new Map<string, ReadonlyArray<AiToolActivityEvent>>();
  const toolListeners = new Map<string, Set<Listener>>();

  const summaryByThread = new Map<string, AiThreadSummaryState>();
  const summaryListeners = new Map<string, Set<Listener>>();

  const emitStreaming = () => {
    for (const listener of [...streamingListeners]) {
      listener();
    }
  };

  return {
    getStreamingText() {
      return streamingText;
    },
    setStreamingText(text: string) {
      if (streamingText === text) return;
      streamingText = text;
      emitStreaming();
    },
    appendStreamDelta(delta: string) {
      if (!delta) return;
      streamingText += delta;
      emitStreaming();
    },
    subscribeStreamingText(listener: Listener) {
      streamingListeners.add(listener);
      return () => {
        streamingListeners.delete(listener);
      };
    },

    getToolActivities(sessionId: string) {
      if (!sessionId) return EMPTY_ACTIVITIES;
      return toolActivitiesBySession.get(sessionId) ?? EMPTY_ACTIVITIES;
    },
    pushToolActivity(sessionId: string, event: AiToolActivityEvent) {
      const sid = sessionId.trim();
      if (!sid) return;
      const prev = toolActivitiesBySession.get(sid) ?? EMPTY_ACTIVITIES;
      const merged = mergeToolActivities([...prev, event]);
      toolActivitiesBySession.set(sid, merged);
      emitChannel(toolListeners, sid);
    },
    clearToolActivities(sessionId: string) {
      const sid = sessionId.trim();
      if (!sid || !toolActivitiesBySession.has(sid)) return;
      toolActivitiesBySession.delete(sid);
      emitChannel(toolListeners, sid);
    },
    clearAllToolActivities() {
      if (toolActivitiesBySession.size === 0) return;
      const keys = [...toolActivitiesBySession.keys()];
      toolActivitiesBySession.clear();
      for (const k of keys) {
        emitChannel(toolListeners, k);
      }
    },
    subscribeToolActivities(sessionId: string, listener: Listener) {
      const sid = sessionId.trim();
      if (!sid) return () => {};
      return addChannelListener(toolListeners, sid, listener);
    },

    getSummary(threadId: string) {
      if (!threadId) return undefined;
      return summaryByThread.get(threadId);
    },
    setSummary(threadId: string, next: AiThreadSummaryState) {
      if (!threadId) return;
      summaryByThread.set(threadId, next);
      emitChannel(summaryListeners, threadId);
    },
    appendSummaryDelta(threadId: string, delta: string) {
      if (!threadId || !delta) return;
      const prev = summaryByThread.get(threadId) ?? {
        loading: true,
        streamingText: "",
        result: null,
        error: null,
      };
      summaryByThread.set(threadId, {
        ...prev,
        loading: true,
        streamingText: prev.streamingText + delta,
        error: null,
      });
      emitChannel(summaryListeners, threadId);
    },
    deleteSummary(threadId: string) {
      if (!threadId || !summaryByThread.has(threadId)) return;
      summaryByThread.delete(threadId);
      emitChannel(summaryListeners, threadId);
    },
    subscribeSummary(threadId: string, listener: Listener) {
      if (!threadId) return () => {};
      return addChannelListener(summaryListeners, threadId, listener);
    },

    reset() {
      const hadStream = streamingText !== "";
      streamingText = "";
      if (hadStream) emitStreaming();

      if (toolActivitiesBySession.size > 0) {
        const toolKeys = [...toolActivitiesBySession.keys()];
        toolActivitiesBySession.clear();
        for (const k of toolKeys) {
          emitChannel(toolListeners, k);
        }
      }

      if (summaryByThread.size > 0) {
        const sumKeys = [...summaryByThread.keys()];
        summaryByThread.clear();
        for (const k of sumKeys) {
          emitChannel(summaryListeners, k);
        }
      }
    },
  };
}

export const aiStreamStore = createAiStreamStore();

export function useAiStreamingText(): string {
  return useSyncExternalStore(
    aiStreamStore.subscribeStreamingText,
    aiStreamStore.getStreamingText,
    aiStreamStore.getStreamingText,
  );
}

export function useAiToolActivities(sessionId: string): ReadonlyArray<AiToolActivityEvent> {
  const subscribe = useCallback(
    (onStoreChange: () => void) => aiStreamStore.subscribeToolActivities(sessionId, onStoreChange),
    [sessionId],
  );
  const getSnapshot = useCallback(
    () => aiStreamStore.getToolActivities(sessionId),
    [sessionId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useAiSummaryForThread(threadId: string | null | undefined): AiThreadSummaryState | undefined {
  const tid = threadId ?? "";
  const subscribe = useCallback(
    (onStoreChange: () => void) => aiStreamStore.subscribeSummary(tid, onStoreChange),
    [tid],
  );
  const getSnapshot = useCallback(() => aiStreamStore.getSummary(tid), [tid]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
