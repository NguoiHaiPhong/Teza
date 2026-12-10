import { Check } from "lucide-react";
import { useI18n } from "../i18n";
import {
  formatRelativeTezaTime,
  type TezaDetectionSource,
  type TezaPeerDisplayStatus,
} from "../utils/tezaPresence";

export interface TezaPeerBadgeProps {
  status: TezaPeerDisplayStatus | null | undefined;
  size?: "xs" | "sm";
  className?: string;
}

function sourceLabel(source: TezaDetectionSource, t: ReturnType<typeof useI18n>["t"]): string {
  switch (source) {
    case "lan":
      return t("tezaSourceLan");
    case "buzz":
      return t("tezaSourceBuzz");
    case "xml":
      return t("tezaSourceXml");
    case "miniapp":
      return t("tezaSourceMiniapp");
    default:
      return t("tezaSourceClientId");
  }
}

export function formatTezaStatusTooltip(
  status: TezaPeerDisplayStatus,
  lang: string,
  t: ReturnType<typeof useI18n>["t"],
): string {
  if (status.mode === "lan_online") {
    return status.appVersion
      ? t("tezaBadgeOnlineLan", { ver: status.appVersion })
      : t("tezaBadgeOnlineLanNoVer");
  }
  return status.lastSeenTs > 0
    ? t("tezaBadgeSeenRecent", {
        time: formatRelativeTezaTime(status.lastSeenTs, lang),
        source: sourceLabel(status.source, t),
      })
    : t("tezaBadgeSeenUnknownTime", { source: sourceLabel(status.source, t) });
}

export function TezaPeerBadge({ status, size = "xs", className = "" }: TezaPeerBadgeProps) {
  const { lang, t } = useI18n();
  if (!status) return null;

  const isLanOnline = status.mode === "lan_online";
  const tooltip = formatTezaStatusTooltip(status, lang, t);

  const sizeCls =
    size === "sm"
      ? "px-2 py-0.5 text-[11px] gap-1"
      : "px-1.5 py-[1px] text-[10px] gap-1";

  const accentHex = isLanOnline ? "#10b981" : "#0ea5e9";

  return (
    <span
      title={tooltip}
      data-testid={`teza-peer-badge-${status.uid}`}
      className={`inline-flex shrink-0 select-none items-center rounded-full font-semibold leading-tight ${sizeCls} ${className}`}
      style={
        isLanOnline
          ? {
              background: "rgba(16, 185, 129, 0.14)",
              color: "var(--status-success-text)",
              border: "1px solid rgba(16, 185, 129, 0.34)",
            }
          : {
              background: "rgba(14, 165, 233, 0.14)",
              color: "var(--status-info-text)",
              border: "1px solid rgba(14, 165, 233, 0.34)",
            }
      }
    >
      <span
        className="inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full text-white"
        style={{ background: accentHex }}
      >
        <Check className="h-2 w-2" strokeWidth={3.2} />
      </span>
      <span>Teza</span>
    </span>
  );
}
