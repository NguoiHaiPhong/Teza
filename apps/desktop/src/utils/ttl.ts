export const TTL_PRESETS = [
  0,
  3_600_000, // 1 hour
  86_400_000, // 1 day
  604_800_000, // 7 days
  1_209_600_000, // 14 days
  2_592_000_000, // 30 days
] as const;

export type TtlPresetMs = (typeof TTL_PRESETS)[number];
export type TtlLang = "vi" | "en" | "ko";

export function formatTtlLabel(
  ttlMs: number,
  lang: TtlLang = "vi",
  compact = false,
): string {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    if (lang === "en") return "Off";
    if (lang === "ko") return "꺼짐";
    return "Tắt";
  }

  const ms = Math.round(ttlMs);
  if (ms === 3_600_000) {
    if (lang === "en") return compact ? "1h" : "1 hour";
    if (lang === "ko") return "1시간";
    return "1 giờ";
  }
  if (ms === 86_400_000) {
    if (lang === "en") return compact ? "1d" : "1 day";
    if (lang === "ko") return "1일";
    return "1 ngày";
  }
  if (ms === 604_800_000) {
    if (lang === "en") return compact ? "7d" : "7 days";
    if (lang === "ko") return "7일";
    return "7 ngày";
  }
  if (ms === 1_209_600_000) {
    if (lang === "en") return compact ? "14d" : "14 days";
    if (lang === "ko") return "14일";
    return "14 ngày";
  }
  if (ms === 2_592_000_000) {
    if (lang === "en") return compact ? "30d" : "30 days";
    if (lang === "ko") return "30일";
    return "30 ngày";
  }

  if (ms >= 86_400_000) {
    const days = Math.round(ms / 86_400_000);
    if (lang === "en") return compact ? `${days}d` : `${days} ${days === 1 ? "day" : "days"}`;
    if (lang === "ko") return `${days}일`;
    return `${days} ngày`;
  }
  if (ms >= 3_600_000) {
    const hours = Math.round(ms / 3_600_000);
    if (lang === "en") return compact ? `${hours}h` : `${hours} ${hours === 1 ? "hour" : "hours"}`;
    if (lang === "ko") return `${hours}시간`;
    return `${hours} giờ`;
  }
  if (ms >= 60_000) {
    const mins = Math.round(ms / 60_000);
    if (lang === "en") return compact ? `${mins}m` : `${mins} ${mins === 1 ? "min" : "mins"}`;
    if (lang === "ko") return `${mins}분`;
    return `${mins} phút`;
  }
  const secs = Math.max(1, Math.round(ms / 1000));
  if (lang === "en") return `${secs}s`;
  if (lang === "ko") return `${secs}초`;
  return `${secs} giây`;
}

export function formatTtlRemaining(
  ts: number,
  ttlMs: number,
  nowMs: number,
  lang: TtlLang = "vi",
): string {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || !Number.isFinite(ts) || ts <= 0) {
    return "";
  }
  const msgMs = ts < 1_000_000_000_000 ? ts * 1000 : ts;
  const remainingMs = msgMs + ttlMs - nowMs;

  if (remainingMs <= 0) {
    if (lang === "en") return "Expired";
    if (lang === "ko") return "만료됨";
    return "Đã hết hạn";
  }

  if (remainingMs < 60_000) {
    if (lang === "en") return "< 1m";
    if (lang === "ko") return "1분 미만";
    return "Dưới 1 phút";
  }

  if (remainingMs < 3_600_000) {
    const mins = Math.ceil(remainingMs / 60_000);
    if (lang === "en") return `${mins}m`;
    if (lang === "ko") return `${mins}분`;
    return `${mins} phút`;
  }

  if (remainingMs < 86_400_000) {
    const hours = Math.floor(remainingMs / 3_600_000);
    const mins = Math.floor((remainingMs % 3_600_000) / 60_000);
    if (lang === "en") return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    if (lang === "ko") return mins > 0 ? `${hours}시간 ${mins}분` : `${hours}시간`;
    return mins > 0 ? `${hours} giờ ${mins} phút` : `${hours} giờ`;
  }

  const days = Math.floor(remainingMs / 86_400_000);
  const hours = Math.floor((remainingMs % 86_400_000) / 3_600_000);
  if (lang === "en") return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (lang === "ko") return hours > 0 ? `${days}일 ${hours}시간` : `${days}일`;
  return hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`;
}
