import type { RecalledMessageDisplayMode } from "../../utils/recalledDisplay";
import { useState } from "react";
import { inboxPresentation } from "../../domain/inboxRecall";
import { Check, Copy, FileText, Film, Heart, Mic, Reply } from "lucide-react";
import { QuickMediaImage } from "./QuickMedia";
import { useI18n } from "../../i18n";
import {
  formatDurationCompact,
  formatParallelDayLabel,
  isFileMessage,
  isImageMessage,
  isStickerMessage,
  isVideoMessage,
  isVoiceMessage,
  type Message,
  type Route,
} from "../../domain/parallel";

export interface QuickMessageRowProps {
  message: Message;
  recallMode: RecalledMessageDisplayMode;
  route: Route;
  now: number;
  showDayDivider: boolean;
  groupedWithPrev: boolean;
  copied: boolean;
  onReact: (msg: Message, emoji?: string) => void;
  onReply: (msg: Message) => void;
  onCopy: (msg: Message) => void;
  onPreview: (payload: { msgId: string; src: string; caption?: string }) => void;
}

export function QuickMessageRow({
  message: m,
  recallMode,
  route,
  now,
  showDayDivider,
  groupedWithPrev,
  copied,
  onReact,
  onReply,
  onCopy,
  onPreview,
}: QuickMessageRowProps) {
  const { t, lang } = useI18n();
  const [revealed, setRevealed] = useState(false);
  const display = inboxPresentation(m, recallMode, revealed);
  const content = display.showArchivedBadge ? { ...m, recalled: false } : m;
  const sticker = isStickerMessage(content);
  const photo = isImageMessage(content);
  const video = isVideoMessage(content);
  const voice = isVoiceMessage(content);
  const fileCard = isFileMessage(content);
  const timeText = new Date(m.ts).toLocaleTimeString(lang, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const trimmedText = m.text.trim();
  const normalizedFile = (m.file || "").trim().toLowerCase();
  const strippedFilePrefix = trimmedText
    .replace(/^\[?(tập tin|tệp tin|tệp|file)\]?:?\s*/i, "")
    .trim()
    .toLowerCase();
  const isRedundantFileCaption =
    fileCard &&
    (trimmedText.toLowerCase() === normalizedFile ||
      /^\[?(tập tin|tệp tin|tệp|file)\]?$/i.test(trimmedText) ||
      (Boolean(normalizedFile) && strippedFilePrefix === normalizedFile));
  const hasText =
    !display.renderAsTombstone &&
    Boolean(trimmedText) &&
    !(photo && /^\[?(hình ảnh|ảnh|photo|image)\]?$/i.test(trimmedText)) &&
    !(sticker && /^\[?(nhãn dán|sticker)\]?$/i.test(trimmedText)) &&
    !isRedundantFileCaption;

  const hoverActions = !m.recalled ? (
    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
      <button
        type="button"
        onClick={() => onReact(m, "❤️")}
        title={t("parallelReactHeart")}
        className="hover-menu rounded-lg p-1.5"
        style={{ color: "var(--text-secondary)" }}
      >
        <Heart size={13} />
      </button>
      <button
        type="button"
        onClick={() => onReply(m)}
        title={t("parallelReply")}
        className="hover-menu rounded-lg p-1.5"
        style={{ color: "var(--text-secondary)" }}
      >
        <Reply size={13} />
      </button>
      {m.text && (
        <button
          type="button"
          onClick={() => onCopy(m)}
          title={copied ? t("parallelCopied") : t("parallelCopyText")}
          className="hover-menu rounded-lg p-1.5"
          style={{ color: "var(--text-secondary)" }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
    </div>
  ) : null;

  return (
    <div>
      {showDayDivider && (
        <div className="my-3.5 flex justify-center">
          <span
            className="rounded-full px-3 py-1 text-[11px] font-medium"
            style={{
              background: "var(--pill-bg)",
              color: "var(--pill-text)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {formatParallelDayLabel(m.ts, now, lang, {
              today: t("parallelToday"),
              yesterday: t("parallelYesterday"),
            })}
          </span>
        </div>
      )}

      <div
        data-msg-id={m.id}
        className={`group flex items-end gap-2 ${m.outgoing ? "justify-end" : "justify-start"} ${
          groupedWithPrev ? "mt-1" : "mt-3"
        }`}
      >
        {m.outgoing && hoverActions}

        <div className={`flex max-w-[78%] flex-col ${m.outgoing ? "items-end" : "items-start"}`}>
          <article
            className={`relative rounded-2xl ${sticker ? "p-1.5" : "px-3.5"}`}
            style={
              sticker
                ? { background: "transparent" }
                : m.outgoing
                  ? {
                      background: "var(--bg-bubble-out)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--bubble-out-border)",
                      borderBottomRightRadius: groupedWithPrev ? 8 : 6,
                      paddingBlock: "var(--bubble-py)",
                    }
                  : {
                      background: "var(--bg-bubble-in)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--bubble-in-border)",
                      borderBottomLeftRadius: groupedWithPrev ? 8 : 6,
                      paddingBlock: "var(--bubble-py)",
                    }
            }
          >
            {!m.outgoing && !groupedWithPrev && !sticker && m.sender && (
              <p
                className="msg-meta-text mb-1 font-semibold leading-tight"
                style={{ color: "var(--accent)" }}
              >
                {m.sender}
              </p>
            )}

            {display.showArchivedBadge && (
              <div className="mb-1 text-xs font-semibold" title={t("recalledArchivedTooltip")}>
                {t("recalledArchivedBadge")}
              </div>
            )}
            {m.quote && !display.renderAsTombstone && (
              <div
                className="msg-meta-text mb-1.5 rounded-lg px-2.5 py-1.5"
                style={{
                  background: "var(--quote-bg)",
                  borderLeft: "2.5px solid var(--accent)",
                }}
              >
                <div className="truncate font-semibold opacity-95">{m.quote.sender}</div>
                <div className="line-clamp-2 opacity-80">{m.quote.text}</div>
              </div>
            )}

            {display.renderAsTombstone ? (
              <p className="msg-body-text italic opacity-75">{t("recalledMessagePlaceholder")}</p>
            ) : (
              <div className="space-y-1.5">
                {(photo || sticker || video) && (
                  <QuickMediaImage
                    route={route}
                    msgId={m.id}
                    archived={m.recalled}
                  url={m.url}
                    thumb={m.thumb}
                    sticker={sticker}
                    video={video}
                    onPreview={(src) =>
                      onPreview({
                        msgId: m.id,
                        src,
                        caption: m.file || (hasText ? m.text : t("parallelPhoto")),
                      })
                    }
                  />
                )}

                {voice && (
                  <div
                    className="inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <Mic size={14} style={{ color: "var(--accent)" }} />
                    <span>{t("parallelVoice")}</span>
                    <span style={{ color: "var(--text-secondary)" }}>
                      {formatDurationCompact(m.durationMs)}
                    </span>
                  </div>
                )}

                {fileCard && (
                  <div
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <FileText size={16} className="shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate font-medium">
                      {m.file || t("parallelAttachment")}
                    </span>
                  </div>
                )}

                {video && !m.url && !m.thumb && (
                  <div
                    className="inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <Film size={14} style={{ color: "var(--accent)" }} />
                    <span>{m.file || t("parallelVideo")}</span>
                  </div>
                )}

                {hasText && (
                  <p className="msg-body-text whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                    {m.text}
                  </p>
                )}
              </div>
            )}

            {(display.canRevealOriginal || display.canRemaskOriginal) && (
              <button type="button" className="mt-1 text-xs font-semibold underline"
                onClick={() => setRevealed(!revealed)}>
                {t(revealed ? "recalledRemaskOriginalBtn" : "recalledRevealOriginalBtn")}
              </button>
            )}
            <time
              className="msg-meta-text mt-1 block text-right"
              style={{
                color: sticker
                  ? "var(--text-secondary)"
                  : m.outgoing
                    ? "var(--text-bubble-out-meta)"
                    : "var(--text-muted)",
              }}
            >
              {timeText}
            </time>
          </article>

          {!m.recalled && m.reactions && m.reactions.length > 0 && (
            <div className={`mt-1 flex flex-wrap gap-1 ${m.outgoing ? "justify-end" : "justify-start"}`}>
              {m.reactions.map((r) => (
                <button
                  key={r.emoji}
                  type="button"
                  onClick={() => onReact(m, r.emoji)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition"
                  style={{
                    background: r.me ? "var(--accent-soft)" : "var(--bg-surface)",
                    color: r.me ? "var(--control-active-text)" : "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <span>{r.emoji}</span>
                  <span className="font-semibold">{r.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {!m.outgoing && hoverActions}
      </div>
    </div>
  );
}
