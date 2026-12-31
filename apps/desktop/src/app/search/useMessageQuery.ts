import { useRef, useState } from "react";
import { createSearchQueue } from "../../utils/searchQueue";
import { type ThreadSearchHit, type ThreadSearchRequest } from "../../utils/inChatSearch";

export function useMessageQuery() {
  const [inChatSearchOpen, setInChatSearchOpen] = useState(false);
  const [inChatSearchQuery, setInChatSearchQuery] = useState("");
  const [inChatSearchSender, setInChatSearchSender] = useState("");
  const [inChatSearchFromDate, setInChatSearchFromDate] = useState("");
  const [inChatSearchToDate, setInChatSearchToDate] = useState("");
  const [inChatSearchUrgentOnly, setInChatSearchUrgentOnly] = useState(false);
  const [inChatComposing, setInChatComposing] = useState(false);
  const [inChatSearchRevision, setInChatSearchRevision] = useState(0);
  const [inChatQueue] = useState(() => createSearchQueue());
  const [inChatDeepResults, setInChatDeepResults] = useState<{
    request: ThreadSearchRequest;
    hits: ThreadSearchHit[] | null;
  } | null>(null);
  const [inChatSelection, setInChatSelection] = useState<{
    request: ThreadSearchRequest;
    id: string;
  } | null>(null);
  const pendingInChatStep = useRef<1 | -1 | null>(null);

  const inChatSearchInputRef = useRef<HTMLInputElement | null>(null);

  return {
    inChatSearchOpen, setInChatSearchOpen, inChatSearchQuery, setInChatSearchQuery,
    inChatSearchSender, setInChatSearchSender, inChatSearchFromDate, setInChatSearchFromDate,
    inChatSearchToDate, setInChatSearchToDate, inChatSearchUrgentOnly, setInChatSearchUrgentOnly,
    inChatComposing, setInChatComposing, inChatSearchRevision, setInChatSearchRevision, inChatQueue,
    inChatDeepResults, setInChatDeepResults, inChatSelection, setInChatSelection, pendingInChatStep,
    inChatSearchInputRef,
  };
}

export type MessageQueryModel = ReturnType<typeof useMessageQuery>;
