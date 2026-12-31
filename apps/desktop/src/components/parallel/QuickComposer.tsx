import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ImagePlus, Loader2, Paperclip, Reply, SendHorizontal, Smile, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { routeId, type InboxMemory, type Message, type Route } from "../../domain/parallel";
import type { GifItem, StickerItem } from "../../types";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import { QuickPickerPopover } from "./QuickPickerPopover";

type Props = {
  route: Route;
  owner: string;
  recipient: string;
  ownerColor: string;
  memory: InboxMemory;
  replyTarget: Message | null;
  onClearReply: () => void;
};

export function QuickComposer({
  route,
  owner,
  recipient,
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
  const transfers = memory.transfers;
  const staged = useSyncExternalStore(transfers.subscribe, () => transfers.files(id));
  const progress = useSyncExternalStore(transfers.subscribe, () => transfers.get(id));
  const [picking, setPicking] = useState(false);
  const [sendingRich, setSendingRich] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiPopoverRef = useRef<HTMLDivElement>(null);
  const sendingFile = picking || sendingRich || Boolean(progress && !progress.failed);
  const [fileError, setFileError] = useState("");

  useEffect(() => {
    if (!emojiOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (emojiPopoverRef.current && !emojiPopoverRef.current.contains(e.target as Node)) {
        setEmojiOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [emojiOpen]);

  function insertEmoji(emoji: string) {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + emoji + draft.slice(end);
    setDraft(next);
    if (next) memory.drafts.set(id, next);
    else memory.drafts.delete(id);
    setEmojiOpen(false);
    window.requestAnimationFrame(() => {
      if (el) {
        el.focus();
        const pos = start + emoji.length;
        el.setSelectionRange(pos, pos);
      }
    });
  }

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
    transfers.clear(id);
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

  async function handleSendSticker(item: StickerItem) {
    if (task || sendingFile) return;
    setFileError("");
    setEmojiOpen(false);
    setSendingRich(true);
    try {
      await parallelIpc.sendSticker(route, item);
      window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: route.key }));
    } catch {
      if (aliveRef.current) setFileError(t("parallelFailed"));
    } finally {
      if (aliveRef.current) setSendingRich(false);
    }
  }

  async function handleSendGif(item: GifItem) {
    if (task || sendingFile) return;
    setFileError("");
    setEmojiOpen(false);
    setSendingRich(true);
    try {
      await parallelIpc.sendGif(route, item);
      window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: route.key }));
    } catch {
      if (aliveRef.current) setFileError(t("parallelFailed"));
    } finally {
      if (aliveRef.current) setSendingRich(false);
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (task || sendingFile) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find(
      (it) => it.kind === "file" && it.type.startsWith("image/") && it.type !== "image/svg+xml",
    );
    const file = imgItem?.getAsFile();
    if (!file) return;
    e.preventDefault();
    setFileError("");
    transfers.clear(id);
    if (file.size > 10 * 1024 * 1024) {
      setFileError(t("parallelFileFailed"));
      return;
    }
    transfers.paste(id, file);
  }

  async function attach(photo: boolean) {
    if (task || sendingFile) return;
    setFileError("");
    transfers.clear(id);
    setPicking(true);
    try {
      const paths = photo
        ? [await parallelIpc.pickImage()].filter((path): path is string => Boolean(path))
        : (await parallelIpc.pickFiles()).map(file => file.path);
      if (!paths.length || !aliveRef.current) return;
      transfers.stage(id, paths);
    } catch {
      if (aliveRef.current) setFileError(t("parallelFileFailed"));
    } finally {
      if (aliveRef.current) setPicking(false);
    }
  }

  const busy = Boolean(task) || sendingFile;
  function confirmFiles() {
    if (!staged?.length || busy || transfers.files(id) !== staged) return;
    setFileError("");
    void transfers.send(id, route, [...staged], async (dest, path) => {
      const image = transfers.image(path);
      let filePath = path;
      if (image) {
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reader.onabort = () => reject(new Error("IMAGE_READ_FAILED"));
          reader.readAsDataURL(image);
        });
        if (!transfers.image(path)) return;
        filePath = await parallelIpc.stagePastedImage(data);
        if (!transfers.image(path)) return;
      }
      await parallelIpc.sendFile(dest, filePath, "");
      window.dispatchEvent(new CustomEvent("teza-inbox-sent", { detail: dest.key }));
    });
  }

  return (
    <footer
      className="shrink-0 px-4 pb-3.5 pt-2.5"
      style={{
        background: "var(--bg-surface)",
        borderTop: "1px solid var(--border-subtle)",
      }}
    >
      {staged?.length ? (
        <div className="mb-2 rounded-xl px-3 py-2 text-xs" style={{ background: "var(--bg-sidebar)" }}>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={owner + " → " + recipient}>
              {owner} → <strong>{recipient}</strong>
            </span>
            <button type="button" disabled={busy} onClick={confirmFiles} data-testid="quick-confirm-files"
              className="shrink-0 rounded-lg px-3 py-1.5 font-semibold disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}>
              {t("parallelConfirmFiles")} ({staged.length})
            </button>
          </div>
          <div className="mt-1 max-h-24 overflow-auto">
            {staged.map(path => (
              <div className="flex items-center gap-2" key={path}>
                {transfers.image(path) ? (
                  <img src={path} className="h-10 w-10 rounded object-contain" alt="" />
                ) : <Paperclip size={13} />}
                <span className="min-w-0 flex-1 truncate" title={transfers.image(path)?.name ?? path}>
                  {transfers.image(path)?.name ?? path.split(/[\\/]/).pop()}
                </span>
                <button type="button" disabled={busy} aria-label={t("cancel")} className="hover-menu rounded p-1"
                  onClick={() => transfers.remove(id, path)}><X size={14} /></button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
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

      {sendingFile && (
        <div className="mb-2 flex items-center justify-end text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--accent)" }}>
            <Loader2 size={12} className="animate-spin" />
            {t("parallelSendingFile")} {progress && `${progress.done}/${progress.total}`}
          </span>
        </div>
      )}

      {(memory.errors.has(id) || fileError || progress?.failed) && (
        <p role="alert" className="mb-2 text-xs" style={{ color: "var(--danger-text)" }}>
          {progress?.failed
            ? t("parallelBatchFailed", { done: progress.done, total: progress.total })
            : fileError || t("parallelFailed")}
        </p>
      )}

      <div
        className="relative flex items-end gap-1.5 rounded-2xl p-1.5"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div ref={emojiPopoverRef} className="relative shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => setEmojiOpen((v) => !v)}
            title="Emoji"
            aria-label="Emoji"
            className="hover-menu flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:opacity-45"
            style={{ color: emojiOpen ? "var(--accent)" : "var(--text-secondary)" }}
          >
            <Smile size={18} />
          </button>
          {emojiOpen && (
            <QuickPickerPopover
              route={route}
              busy={busy}
              onSelectEmoji={insertEmoji}
              onSendSticker={handleSendSticker}
              onSendGif={handleSendGif}
            />
          )}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void attach(true)}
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
          onClick={() => void attach(false)}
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
          onPaste={handlePaste}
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
            if (e.key === "Escape" && emojiOpen) {
              e.preventDefault();
              e.stopPropagation();
              setEmojiOpen(false);
              return;
            }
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
        <span
          className="mb-1.5 hidden max-w-[110px] shrink-0 items-center gap-1 truncate rounded-full px-2 py-1 text-[10.5px] font-medium sm:inline-flex"
          title={`${t("parallelFrom")} ${owner}`}
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border: "1px solid var(--border-subtle)" }}
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: ownerColor }} />
          <span className="truncate">{owner}</span>
        </span>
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
