import { useEffect, useState } from "react";
import { SendHorizontal } from "lucide-react";
import { useI18n } from "../../i18n";
import { routeId, type InboxMemory, type Route } from "../../domain/parallel";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { isImeComposingEvent } from "../../utils/searchNormalize";

type Props = { route: Route; owner: string; memory: InboxMemory };

export function QuickComposer({ route, owner, memory }: Props) {
  const { t } = useI18n();
  const id = routeId(route);
  const [draft, setDraft] = useState(() => memory.drafts.get(id) ?? "");
  const [task, setTask] = useState(() => memory.pending.get(id));

  useEffect(() => {
    if (!task) return;
    let active = true;
    void task.then(() => {
      if (!active) return;
      setTask(undefined);
      setDraft(memory.drafts.get(id) ?? "");
    });
    return () => { active = false; };
  }, [task, memory, id]);

  function send() {
    if (task || !draft.trim()) return;
    const result = memory.send(route, parallelIpc.send);
    if (!result) return;
    setTask(result);
    // Also invalidate if another tab is selected before this send completes.
    void result.then(ok => { if (ok) window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: route.key })); });
  }

  return <footer className="p-3">
    <div className="mb-2 truncate text-xs" style={{ color: "var(--accent)" }}>
      {t("parallelFrom")} <b>{owner}</b>
    </div>
    {memory.errors.has(id) && <p role="alert" className="mb-2 text-xs" style={{ color: "var(--danger-text)" }}>{t("parallelFailed")}</p>}
    <div className="flex items-end gap-2">
      <textarea aria-label={t("parallelDraft")} placeholder={t("parallelPlaceholder")} value={draft}
        readOnly={!!task} maxLength={4000} rows={2}
        className="min-w-0 flex-1 resize-none rounded-xl p-3 text-sm" style={{ background: "var(--bg-sidebar)" }}
        onChange={e => {
          const text = e.currentTarget.value;
          setDraft(text);
          if (text) memory.drafts.set(id, text);
          else memory.drafts.delete(id);
        }}
        onKeyDown={e => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !isImeComposingEvent(e) &&
            !e.repeat
          ) {
            e.preventDefault();
            send();
          }
        }} />
      <button type="button" className="rounded-xl p-3 disabled:opacity-50" disabled={!!task || !draft.trim()}
        aria-label={t("parallelSend")} title={t("parallelFrom") + " " + owner}
        style={{ background: "var(--accent)", color: "var(--text-on-accent)" }} onClick={send}>
        <SendHorizontal size={19} />
      </button>
    </div>
  </footer>;
}
