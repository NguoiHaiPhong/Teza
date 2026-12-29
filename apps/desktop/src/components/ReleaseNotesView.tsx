import { useMemo } from "react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import {
  parseReleaseNotes,
  type ReleaseNoteBadgeKind,
  type ReleaseNoteInline,
} from "../utils/releaseNotes";

interface Props {
  body: string | null | undefined;
  emptyText?: string;
}

function renderInlines(inlines: ReleaseNoteInline[]) {
  return inlines.map((part, idx) => {
    if (part.kind === "bold") {
      return (
        <strong key={idx} className="font-semibold" style={{ color: "var(--text-primary)" }}>
          {part.text}
        </strong>
      );
    }
    if (part.kind === "italic") {
      return (
        <em key={idx} className="italic">
          {part.text}
        </em>
      );
    }
    if (part.kind === "code") {
      return (
        <code
          key={idx}
          className="rounded px-1 py-0.5 font-mono text-[11.5px]"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {part.text}
        </code>
      );
    }
    if (part.kind === "link") {
      return (
        <button
          key={idx}
          type="button"
          onClick={() => void bridge.openExternalUrl(part.url)}
          className="inline underline decoration-dotted underline-offset-2 transition hover:opacity-80"
          style={{ color: "var(--accent)" }}
        >
          {part.text}
        </button>
      );
    }
    return <span key={idx}>{part.text}</span>;
  });
}

function badgePresentation(badge: ReleaseNoteBadgeKind, lang: string) {
  if (badge === "new") {
    return {
      label: lang === "en" ? "New" : lang === "ko" ? "신규" : "Mới",
      style: {
        background: "var(--accent-soft)",
        color: "var(--accent)",
      },
    };
  }
  if (badge === "improved") {
    return {
      label: lang === "en" ? "Improved" : lang === "ko" ? "개선" : "Cải tiến",
      style: {
        background: "rgba(34, 197, 94, 0.14)",
        color: "var(--status-success-text)",
      },
    };
  }
  if (badge === "security") {
    return {
      label: lang === "en" ? "Security" : lang === "ko" ? "보안" : "Bảo mật",
      style: {
        background: "rgba(14, 165, 233, 0.15)",
        color: "var(--accent)",
      },
    };
  }
  if (badge === "notice") {
    return {
      label: lang === "en" ? "Notice" : lang === "ko" ? "안내" : "Lưu ý",
      style: {
        background: "rgba(148, 163, 184, 0.18)",
        color: "var(--text-secondary)",
      },
    };
  }
  return {
    label: lang === "en" ? "Fixed" : lang === "ko" ? "수정" : "Sửa lỗi",
    style: {
      background: "rgba(245, 158, 11, 0.16)",
      color: "var(--status-warn-text)",
    },
  };
}

export function ReleaseNotesView({ body, emptyText }: Props) {
  const { lang } = useI18n();
  const blocks = useMemo(() => parseReleaseNotes(body), [body]);

  if (blocks.length === 0) {
    return emptyText ? (
      <p className="text-[13px] italic" style={{ color: "var(--text-secondary)" }}>
        {emptyText}
      </p>
    ) : null;
  }

  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed" style={{ color: "var(--text-primary)" }}>
      {blocks.map((block, idx) => {
        if (block.kind === "heading") {
          return (
            <h4
              key={idx}
              className={
                block.level === 2
                  ? "pt-1 text-[13.5px] font-semibold"
                  : "pt-1 text-[13px] font-semibold"
              }
              style={{ color: "var(--accent)" }}
            >
              {renderInlines(block.inlines)}
            </h4>
          );
        }
        if (block.kind === "bullet") {
          const pill = block.badge ? badgePresentation(block.badge, lang) : null;
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              {pill ? (
                <span
                  className="mt-0.5 inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                  style={pill.style}
                >
                  {pill.label}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: "var(--accent)" }}
                />
              )}
              <span className="min-w-0 flex-1">{renderInlines(block.inlines)}</span>
            </div>
          );
        }
        return (
          <p key={idx} style={{ color: "var(--text-secondary)" }}>
            {renderInlines(block.inlines)}
          </p>
        );
      })}
    </div>
  );
}
