function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Parses Zalo's `sdob` display string (`DD/MM/YYYY`, `D/M/YYYY`, `YYYY-MM-DD`,
 * `DD-MM-YYYY`, or `YYYY/MM/DD`) into HTML `<input type="date">` / backend `YYYY-MM-DD` format.
 * Returns `""` when empty, masked, or not a valid calendar date.
 */
export function parseSdobToIsoDate(sdob: string | null | undefined): string {
  const trimmed = (sdob ?? "").trim();
  if (!trimmed) return "";

  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return "";
    return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
  }

  const dmyMatch = trimmed.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return "";
    return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
  }

  return "";
}

/**
 * Formats an ISO `YYYY-MM-DD` date string back into Zalo's `DD/MM/YYYY` display string.
 * Returns `""` if invalid.
 */
export function formatIsoDateToSdob(isoDate: string | null | undefined): string {
  const trimmed = (isoDate ?? "").trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return "";
  return `${pad2(day)}/${pad2(month)}/${String(year).padStart(4, "0")}`;
}

export function isValidIsoDate(isoDate: string | null | undefined): boolean {
  return parseSdobToIsoDate(isoDate) !== "" && /^\d{4}-\d{2}-\d{2}$/.test((isoDate ?? "").trim());
}
