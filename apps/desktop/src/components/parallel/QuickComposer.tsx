import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Paperclip, Reply, SendHorizontal, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { routeId, type InboxMemory, type Message, type Route } from "../../domain/parallel";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { isImeComposingEvent } from "../../utils/searchNormalize";

type Props = {
  route: Route;
  owner: string;
  ownerColor: string;
  memory: InboxMemory;
  replyTarget: Message | null;
  onClearReply: () => void;
};

export function QuickComposer({
  route,
  owner,
  ownerColor,
  memory,
  replyTarget,
  onClearReply,
}: Props) {
  const { t } = useI18n();
  const id = routeId(route);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const aliveRef = useRef(true);
  const [draft, setDraft] = useState(() => memory.drafts.get(id) ?? "");
  const [task, setTask] = useState(() => memory.pending.get(id));
  const [sendingFile, setSendingFile] = useState(false);
  const [fileError, setFileError] = useState("");

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, [id]);

  useEffect(() => {
    if (replyTarget) {
      textareaRef.current?.focus();
    }
  }, [replyTarget]);

  useEffect(() => {
    if (!task) return;
    let active = true;
    void task.then(() => {
      if (!active) return;
      setTask(undefined);
      setDraft(memory.drafts.get(id) ?? "");
      if (!memory.replies.has(id)) onClearReply();
    });
    return () => {
      active = false;
    };
  }, [task, memory, id, onClearReply]);

  function send() {
    if (task || sendingFile || !draft.trim()) return;
    setFileError("");
    const result = memory.send(route, (dest, text, replyTo) =>
      parallelIpc.send(dest, text, replyTo),
    );
    if (!result) return;
    setTask(result);
    void result.then((ok) => {
      if (ok) {
        window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: route.key }));
      }
    });
  }

  async function attachPhoto() {
    if (task || sendingFile) return;
    setFileError("");
    try {
      const picked = await parallelIpc.pickImage();
      if (!picked || !aliveRef.current) return;
      setSendingFile(true);
      await parallelIpc.sendFile(route, picked, "");
      if (!aliveRef.current) return;
      window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: route.key }));
    } catch {
      if (aliveRef.current) setFileError(t("parallelFileFailed"));
    } finally {
      if (aliveRef.current) setSendingFile(false);
    }
  }

  async function attachFiles() {
    if (task || sendingFile) return;
    setFileError("");
    try {
      const picked = await parallelIpc.pickFiles();
      if (!picked.length || !aliveRef.current) return;
      setSendingFile(true);
      for (const file of picked) {
        if (!aliveRef.current) break;
        await parallelIpc.sendFile(route, file.path, "");
      }
      if (!aliveRef.current) return;
      window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: route.key }));
    } catch {
      if (aliveRef.current) setFileError(t("parallelFileFailed"));
    } finally {
      if (aliveRef.current) setSendingFile(false);
    }
  }

  const busy = Boolean(task) || sendingFile;

  return (
    <footer
      className="shrink-0 px-4 pb-3.5 pt-2.5"
      style={{
        background: "var(--bg-surface)",
        borderTop: "1px solid var(--border-subtle)",
      }}
    >
      {replyTarget && (
        <div
          className="mb-2 flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs"
          style={{
            background: "var(--bg-sidebar)",
            borderLeft: "3px solid var(--accent)",
          }}
        >
          <Reply size={14} className="shrink-0" style={{ color: "var(--accent)" }} />
          <div className="min-w-0 flex-1">
            <span className="font-semibold" style={{ color: "var(--accent)" }}>
              {t("parallelReplyingTo")} {replyTarget.outgoing ? owner : replyTarget.sender}
            </span>
            <p className="truncate opacity-80" style={{ color: "var(--text-secondary)" }}>
              {replyTarget.text || replyTarget.file || t("parallelAttachment")}
            </p>
          </div>
          <button
            type="button"
            aria-label={t("cancel")}
            onClick={() => {
              memory.replies.delete(id);
              onClearReply();
            }}
            className="hover-menu rounded-lg p-1"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="mb-2 flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ background: ownerColor }}
          />
          <span>{t("parallelFrom")}</span>
          <b className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
            {owner}
          </b>
        </span>
        {sendingFile && (
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--accent)" }}>
            <Loader2 size={12} className="animate-spin" />
            {t("parallelSendingFile")}
          </span>
        )}
      </div>

      {(memory.errors.has(id) || fileError) && (
        <p role="alert" className="mb-2 text-xs" style={{ color: "var(--danger-text)" }}>
          {fileError || t("parallelFailed")}
        </p>
      )}

      <div
        className="flex items-end gap-1.5 rounded-2xl p-1.5"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <button
          type="button"
          disabled={busy}
          onClick={() => void attachPhoto()}
          title={t("parallelAttachPhoto")}
          aria-label={t("parallelAttachPhoto")}
          className="hover-menu flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:opacity-45"
          style={{ color: "var(--text-secondary)" }}
        >
          <ImagePlus size={18} />
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void attachFiles()}
          title={t("parallelAttachFile")}
          aria-label={t("parallelAttachFile")}
          className="hover-menu flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:opacity-45"
          style={{ color: "var(--text-secondary)" }}
        >
          <Paperclip size={18} />
        </button>
        <textarea
          ref={textareaRef}
          aria-label={t("parallelDraft")}
          placeholder={t("parallelPlaceholder")}
          value={draft}
          readOnly={busy}
          maxLength={4000}
          rows={1}
          className="composer-input-text max-h-32 min-h-[36px] min-w-0 flex-1 resize-none bg-transparent px-2 py-2 leading-6 outline-none"
          style={{ color: "var(--text-primary)" }}
          onChange={(e) => {
            const text = e.currentTarget.value;
            setDraft(text);
            if (text) memory.drafts.set(id, text);
            else memory.drafts.delete(id);
            e.currentTarget.style.height = "auto";
            e.currentTarget.style.height = `${Math.min(128, Math.max(36, e.currentTarget.scrollHeight))}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && replyTarget) {
              e.preventDefault();
              e.stopPropagation();
              memory.replies.delete(id);
              onClearReply();
              return;
            }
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
          }}
        />
        <button
          type="button"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:opacity-40"
          disabled={busy || !draft.trim()}
          aria-label={t("parallelSend")}
          title={`${t("parallelFrom")} ${owner}`}
          style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
          onClick={send}
        >
          {task ? <Loader2 size={16} className="animate-spin" /> : <SendHorizontal size={17} />}
        </button>
      </div>
    </footer>
  );
}
