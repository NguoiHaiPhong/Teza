import { useMemo } from "react";
import { bridge } from "../bridge";
import { parseReleaseNotes, type ReleaseNoteInline } from "../utils/releaseNotes";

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

export function ReleaseNotesView({ body, emptyText }: Props) {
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
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span
                aria-hidden="true"
                className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: "var(--accent)" }}
              />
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
