import { useRef, useState } from "react";
import type { MessageDto } from "../../types";

export function useActionsState() {
  const [deleteForEveryoneTarget, setDeleteForEveryoneTarget] = useState<{
    threadId: string;
    msg: MessageDto;
  } | null>(null);
  const [deleteForEveryoneBusy, setDeleteForEveryoneBusy] = useState(false);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(() => new Set());
  const [bulkRecalling, setBulkRecalling] = useState(false);

  const lastSelectAnchorMsgIdRef = useRef<string | null>(null);
  const orderedSelectableMsgIdsRef = useRef<string[]>([]);

  const pollRefreshTimersRef = useRef<Map<number, number>>(new Map());

  const reactionSeqCounterRef = useRef(0);
  const reactionSeqByMsgRef = useRef<Map<string, number>>(new Map());
  const reactionQueueByMsgRef = useRef<Map<string, Promise<void>>>(new Map());

  return {
    deleteForEveryoneTarget, setDeleteForEveryoneTarget, deleteForEveryoneBusy,
    setDeleteForEveryoneBusy, selectMode, setSelectMode, selectedMsgIds, setSelectedMsgIds,
    bulkRecalling, setBulkRecalling, lastSelectAnchorMsgIdRef, orderedSelectableMsgIdsRef,
    pollRefreshTimersRef, reactionSeqCounterRef, reactionSeqByMsgRef, reactionQueueByMsgRef,
  };
}

export type ActionsStateModel = ReturnType<typeof useActionsState>;
