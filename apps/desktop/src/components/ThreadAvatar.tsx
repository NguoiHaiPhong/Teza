import { useEffect, useState } from "react";
import { Bookmark, Check, Users } from "lucide-react";
import { useTezaPeerStatus } from "../contexts/TezaPresenceContext";
import { useI18n } from "../i18n";
import type { ThreadKind } from "../types";
import {
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
  useResolvedMediaUrl,
} from "../utils/mediaCache";
import type { TezaPeerDisplayStatus } from "../utils/tezaPresence";
import { formatTezaStatusTooltip } from "./TezaPeerBadge";

interface Props {
  avatar: string;
  title: string;
  kind: ThreadKind;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  userId?: string | null;
  tezaStatus?: TezaPeerDisplayStatus | null;
}

interface MultiSlot {
  name: string;
  url: string;
}

const PALETTE = ["#3b82f6", "#8b5cf6", "#10b981", "#f59e0b", "#ec4899", "#06b6d4"];

function pickColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

function parseMultiAvatar(raw: string): MultiSlot[] | null {
  if (!raw.startsWith("multi:")) return null;
  const parts = raw.split(";").slice(1);
  const slots = parts
    .map((p) => {
      const idx = p.indexOf("|");
      if (idx < 0) return { name: p.trim(), url: "" };
      return {
        name: p.slice(0, idx).trim(),
        url: p.slice(idx + 1).trim(),
      };
    })
    .filter((s) => s.name || s.url)
    .slice(0, 4);
  return slots.length > 0 ? slots : null;
}

function SingleImg({
  src,
  alt,
  className,
  fallback,
}: {
  src: string;
  alt: string;
  className: string;
  fallback: React.ReactNode;
}) {
  const normalizedSrc = normalizeMediaRequestUrl(src);
  const { src: resolvedSrc, requestFallback } = useResolvedMediaUrl(normalizedSrc);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [normalizedSrc]);

  if (!normalizedSrc || failed || !resolvedSrc) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        if (
          resolvedSrc === normalizedSrc &&
          isRemoteMediaUrl(normalizedSrc) &&
          requestFallback()
        ) {
          return;
        }
        setFailed(true);
      }}
      className={className}
    />
  );
}

export function ThreadAvatar({ avatar, title, kind, size = "md", userId, tezaStatus }: Props) {
  const { lang, t } = useI18n();
  const ctxStatus = useTezaPeerStatus(kind === "direct" ? userId : null);
  const resolvedTezaStatus =
    kind === "direct" ? (tezaStatus !== undefined ? tezaStatus : ctxStatus) : null;

  const boxCls =
    size === "xl"
      ? "h-20 w-20 text-2xl"
      : size === "lg"
        ? "h-16 w-16 text-xl"
        : size === "sm"
          ? "h-9 w-9 text-xs"
          : size === "xs"
            ? "h-7 w-7 text-[11px]"
            : "h-11 w-11 text-sm";

  const wrapWithTezaDecoration = (node: React.ReactNode): React.ReactNode => {
    if (!resolvedTezaStatus) return node;
    const isLan = resolvedTezaStatus.mode === "lan_online";
    const accentHex = isLan ? "#10b981" : "#0ea5e9";
    const ringShadow =
      size === "xs"
        ? `0 0 0 1px var(--bg-stage), 0 0 0 2.5px ${accentHex}`
        : size === "lg" || size === "xl"
          ? `0 0 0 2px var(--bg-panel-solid), 0 0 0 4.5px ${accentHex}`
          : `0 0 0 1.5px var(--bg-sidebar), 0 0 0 3.5px ${accentHex}`;
    const badgeCls =
      size === "xl"
        ? "top-0.5 right-0.5 h-6 w-6"
        : size === "lg"
          ? "top-0 right-0 h-5 w-5"
          : size === "md"
            ? "-top-0.5 -right-0.5 h-[17px] w-[17px]"
            : size === "sm"
              ? "-top-1 -right-1 h-4 w-4"
              : "-top-1 -right-1 h-3.5 w-3.5";
    const iconCls =
      size === "xl"
        ? "h-3.5 w-3.5"
        : size === "lg"
          ? "h-3 w-3"
          : size === "xs"
            ? "h-2 w-2"
            : "h-2.5 w-2.5";
    const cutoutShadow =
      size === "xs"
        ? "0 0 0 1.2px var(--bg-stage)"
        : size === "lg" || size === "xl"
          ? "0 0 0 2px var(--bg-panel-solid)"
          : "0 0 0 1.5px var(--bg-sidebar)";
    const tooltip = formatTezaStatusTooltip(resolvedTezaStatus, lang, t);

    return (
      <span
        className="relative inline-flex shrink-0 rounded-full"
        style={{ boxShadow: ringShadow }}
        title={tooltip}
        data-teza-avatar-mode={resolvedTezaStatus.mode}
      >
        {node}
        <span
          title={tooltip}
          aria-label={tooltip}
          className={`pointer-events-none absolute z-10 inline-flex items-center justify-center rounded-full text-white ${badgeCls}`}
          style={{
            background: accentHex,
            boxShadow: cutoutShadow,
          }}
        >
          <Check className={iconCls} strokeWidth={3.2} />
        </span>
      </span>
    );
  };

  const multiSlots = parseMultiAvatar(avatar);
  if (multiSlots) {
    return (
      <div
        className={`${boxCls} grid shrink-0 grid-cols-2 grid-rows-2 gap-0.5 overflow-hidden rounded-full p-0.5`}
        style={{ background: "var(--bg-surface)" }}
      >
        {multiSlots.map((slot, idx) => (
          <div key={`${slot.name}-${idx}`} className="min-h-0 min-w-0 h-full w-full overflow-hidden rounded-full">
            <SingleImg
              src={slot.url}
              alt={slot.name || title}
              className="h-full w-full object-cover"
              fallback={
                <div
                  className="flex h-full w-full items-center justify-center rounded-full text-[9px] font-semibold text-white"
                  style={{ background: pickColor(slot.name || `${title}-${idx}`) }}
                >
                  {(slot.name || "?").slice(0, 1).toUpperCase()}
                </div>
              }
            />
          </div>
        ))}
      </div>
    );
  }

  const fallback = (
    <div
      className={`${boxCls} flex shrink-0 items-center justify-center rounded-full font-semibold text-white`}
      style={{
        background:
          kind === "cloud" ? "var(--accent)" : pickColor(title || "L"),
      }}
    >
      {kind === "cloud" ? (
        <Bookmark className={size === "lg" ? "h-7 w-7" : "h-5 w-5"} />
      ) : kind === "group" && (!title || title.startsWith("Nhóm ")) ? (
        <Users className={size === "lg" ? "h-7 w-7" : "h-5 w-5"} />
      ) : (
        (title || "?").slice(0, 1).toUpperCase()
      )}
    </div>
  );

  if (!avatar) {
    return <>{wrapWithTezaDecoration(fallback)}</>;
  }

  return (
    <>
      {wrapWithTezaDecoration(
        <SingleImg
          src={avatar}
          alt={title}
          className={`${boxCls} shrink-0 rounded-full object-cover`}
          fallback={fallback}
        />,
      )}
    </>
  );
}
