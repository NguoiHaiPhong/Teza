import { useCallback } from "react";
import { bridge } from "../../bridge";
import { applyPollUpdateToMessages } from "../../utils/threadState";
import { parsePollPayload } from "../../utils/richMessage";
import type { MessageDto } from "../../types";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setMessages">;
}

export function usePollActions({
  feedback: { showError },
  inbox: { setMessages },
}: Inputs) {
  const handleVotePoll = useCallback(
    async (msg: MessageDto, optionIds: number[]): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      if (!poll || poll.poll_id <= 0) return false;
      try {
        const updated = await bridge.votePoll(
          poll.poll_id,
          optionIds,
          msg.thread_id,
          msg.msg_id,
        );
        setMessages((prev) => applyPollUpdateToMessages(prev, poll.poll_id, updated, msg.msg_id));
        return true;
      } catch (err) {
        showError(err);
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const handleAddPollOption = useCallback(
    async (
      msg: MessageDto,
      optionText: string,
      votedOptionIds: number[],
    ): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      const trimmed = optionText.trim();
      if (!poll || poll.poll_id <= 0 || !trimmed) return false;
      try {
        const updated = await bridge.addPollOptions(
          msg.thread_id,
          poll.poll_id,
          [trimmed],
          votedOptionIds,
          msg.msg_id,
        );
        setMessages((prev) => applyPollUpdateToMessages(prev, poll.poll_id, updated, msg.msg_id));
        return true;
      } catch (err) {
        showError(err);
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const handleLockPoll = useCallback(
    async (msg: MessageDto): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      if (!poll || poll.poll_id <= 0) return false;
      try {
        const updated = await bridge.lockPoll(msg.thread_id, poll.poll_id, msg.msg_id);
        setMessages((prev) =>
          applyPollUpdateToMessages(prev, poll.poll_id, { ...updated, closed: true }, msg.msg_id),
        );
        return true;
      } catch (err) {
        showError(err);
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const handleRefreshPoll = useCallback(
    async (msg: MessageDto, silent = false): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      if (!poll || poll.poll_id <= 0) return false;
      try {
        const updated = await bridge.getPollDetail(poll.poll_id, msg.thread_id, msg.msg_id);
        setMessages((prev) => applyPollUpdateToMessages(prev, poll.poll_id, updated, msg.msg_id));
        return true;
      } catch (err) {
        if (!silent) {
          showError(err);
        }
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  return {
    handleVotePoll, handleAddPollOption, handleLockPoll, handleRefreshPoll,
  };
}

export type PollActionsModel = ReturnType<typeof usePollActions>;
