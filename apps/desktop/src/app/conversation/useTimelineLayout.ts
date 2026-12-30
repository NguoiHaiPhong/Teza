import { useMemo } from "react";
import { dayKey } from "../../utils/threadState";
import { type TimelineEntryMeta } from "../../components/VirtualizedTimelineRows";
import { groupTimelineEntries } from "../../utils/albumLayout";
import { estimateTimelineEntryHeight, getTimelineEntryKey } from "../../utils/virtualTimeline";
import type { MessageDto } from "../../types";
import type { InboxModel } from "./useInbox";
import type { RepliesModel } from "./useReplies";
import type { ViewportModel } from "./useViewport";
import type { VisibleHistoryModel } from "./useVisibleHistory";

interface Inputs {
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  replies: Pick<RepliesModel, "localThreadLinks">;
  viewport: Pick<ViewportModel, "unreadDividerCount">;
  visibleHistory: Pick<VisibleHistoryModel, "visibleMessages" | "firstUnreadMsgId">;
}

export function useTimelineLayout({
  inbox: { messages, activeThread },
  replies: { localThreadLinks },
  viewport: { unreadDividerCount },
  visibleHistory: { visibleMessages, firstUnreadMsgId },
}: Inputs) {
  const replyGraph = useMemo(() => {
    const byId = new Map<string, MessageDto>();
    for (const m of messages) {
      byId.set(m.msg_id, m);
      if (m.cli_msg_id && !byId.has(m.cli_msg_id)) {
        byId.set(m.cli_msg_id, m);
      }
    }
    const resolveRoot = (msgId: string): string => {
      let cur = byId.get(msgId)?.msg_id ?? msgId;
      const visited = new Set<string>([cur]);
      while (true) {
        const node = byId.get(cur);
        const parentId = node?.quote?.msg_id || localThreadLinks[cur];
        const parentNode = parentId ? byId.get(parentId) : undefined;
        const nextId = parentNode?.msg_id;
        if (!nextId || visited.has(nextId)) {
          return cur;
        }
        visited.add(nextId);
        cur = nextId;
      }
    };
    const repliesByRoot: Record<string, MessageDto[]> = {};
    for (const m of messages) {
      const parentId = m.quote?.msg_id || localThreadLinks[m.msg_id];
      if (!parentId) continue;
      const rootId = byId.has(parentId) ? resolveRoot(parentId) : parentId;
      if (!repliesByRoot[rootId]) repliesByRoot[rootId] = [];
      repliesByRoot[rootId].push(m);
    }
    return { byId, resolveRoot, repliesByRoot };
  }, [messages, localThreadLinks]);

  const timelineEntries = useMemo(() => {
    const replyCountByMsg: Record<string, number> = {};
    for (const [rootId, replies] of Object.entries(replyGraph.repliesByRoot)) {
      if (replies.length > 0) replyCountByMsg[rootId] = replies.length;
    }
    return groupTimelineEntries(visibleMessages, {
      firstUnreadMsgId,
      unreadDividerCount,
      replyCountByMsg,
      dayKeyFn: dayKey,
    });
  }, [visibleMessages, firstUnreadMsgId, unreadDividerCount, replyGraph.repliesByRoot]);

  const activeThreadKindForLayout = activeThread?.kind ?? "direct";
  const { timelineMeta, timelineKeys, timelineEstimates, msgIdToEntryIndex } = useMemo(() => {
    const meta: TimelineEntryMeta[] = new Array(timelineEntries.length);
    const keys: string[] = new Array(timelineEntries.length);
    const estimates: number[] = new Array(timelineEntries.length);
    const idMap = new Map<string, number>();

    for (let i = 0; i < timelineEntries.length; i++) {
      const entry = timelineEntries[i];
      const firstMsg = entry.kind === "album" ? entry.messages[0] : entry.msg;
      const lastMsg =
        entry.kind === "album" ? entry.messages[entry.messages.length - 1] : entry.msg;
      const firstIdx = entry.kind === "album" ? entry.firstIndex : entry.index;
      const lastIdx = entry.kind === "album" ? entry.lastIndex : entry.index;
      const prev = firstIdx > 0 ? visibleMessages[firstIdx - 1] : null;
      const next = lastIdx < visibleMessages.length - 1 ? visibleMessages[lastIdx + 1] : null;
      const dayKeyStr = dayKey(firstMsg.ts);
      const showDate = !prev || dayKey(prev.ts) !== dayKeyStr;
      const showUnread = firstUnreadMsgId === firstMsg.msg_id && unreadDividerCount > 0;
      const groupedWithPrev =
        !!prev &&
        !showDate &&
        !showUnread &&
        prev.sender_id === firstMsg.sender_id &&
        prev.is_outgoing === firstMsg.is_outgoing &&
        firstMsg.ts - prev.ts < 300_000;
      const nextShowDate = !next || dayKey(lastMsg.ts) !== dayKey(next.ts);
      const nextShowUnread = Boolean(
        next && firstUnreadMsgId === next.msg_id && unreadDividerCount > 0,
      );
      const groupedWithNext =
        !!next &&
        !nextShowDate &&
        !nextShowUnread &&
        next.sender_id === lastMsg.sender_id &&
        next.is_outgoing === lastMsg.is_outgoing &&
        next.ts - lastMsg.ts < 300_000;
      const key = getTimelineEntryKey(entry);
      const est = estimateTimelineEntryHeight(entry, {
        showDate,
        showUnread,
        isGroupIncoming:
          activeThreadKindForLayout === "group" && !firstMsg.is_outgoing && !groupedWithPrev,
      });

      meta[i] = {
        entry,
        key,
        firstMsg,
        lastMsg,
        firstIdx,
        lastIdx,
        showDate,
        showUnread,
        groupedWithPrev,
        groupedWithNext,
        dayKeyStr,
        firstMsgTs: firstMsg.ts,
      };
      keys[i] = key;
      estimates[i] = est;

      if (entry.kind === "album") {
        for (const m of entry.messages) {
          idMap.set(m.msg_id, i);
        }
      } else {
        idMap.set(entry.msg.msg_id, i);
      }
    }
    return {
      timelineMeta: meta,
      timelineKeys: keys,
      timelineEstimates: estimates,
      msgIdToEntryIndex: idMap,
    };
  }, [
    timelineEntries,
    visibleMessages,
    firstUnreadMsgId,
    unreadDividerCount,
    activeThreadKindForLayout,
  ]);

  return {
    replyGraph, msgIdToEntryIndex, timelineEstimates, timelineKeys, timelineMeta,
  };
}

export type TimelineLayoutModel = ReturnType<typeof useTimelineLayout>;
