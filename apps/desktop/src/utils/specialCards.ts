import type {
  LocationCardPayload,
  OaListActionItemPayload,
  OaListActionPayload,
  ZInstantButtonPayload,
  ZInstantPayload,
} from "../types.ts";

export const OA_LIST_PREFIX = "teza-oa:";
export const ZINSTANT_PREFIX = "teza-zinstant:";
export const LOCATION_CARD_PREFIX = "teza-location:";

/**
 * Only allows explicit `http://` or `https://` URLs.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, relative paths, and malformed inputs.
 */
export function sanitizeSafeExternalHttpUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().replace(/\\\//g, "/");
  if (!trimmed) return "";
  const candidate = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    return "";
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

function cleanString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function isSpecialCardAttachmentName(attachmentName: string | null | undefined): boolean {
  if (!attachmentName) return false;
  return (
    attachmentName.startsWith(OA_LIST_PREFIX) ||
    attachmentName.startsWith(ZINSTANT_PREFIX) ||
    attachmentName.startsWith(LOCATION_CARD_PREFIX)
  );
}

export function isDoodleMessageType(msgType: string | null | undefined): boolean {
  const t = (msgType ?? "").trim().toLowerCase();
  return t.includes("doodle") || t === "5" || t === "37";
}

/**
 * Safely parses `teza-oa:<json>` OA list action payloads and strips unsafe href/thumb schemes.
 */
export function parseOaListActionPayload(
  attachmentName: string | null | undefined,
): OaListActionPayload | null {
  if (!attachmentName || !attachmentName.startsWith(OA_LIST_PREFIX)) {
    return null;
  }
  try {
    const raw = JSON.parse(attachmentName.slice(OA_LIST_PREFIX.length)) as {
      items?: unknown;
    } | null;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) {
      return null;
    }
    const items: OaListActionItemPayload[] = [];
    for (const entry of raw.items) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const item_type = cleanString(obj.item_type);
      const title = cleanString(obj.title);
      const description = cleanString(obj.description);
      const thumb = sanitizeSafeExternalHttpUrl(obj.thumb);
      const href = sanitizeSafeExternalHttpUrl(obj.href);
      const action = cleanString(obj.action);
      if (!title && !description && !thumb) continue;
      items.push({
        item_type,
        title,
        description,
        thumb,
        href,
        action,
      });
    }
    return items.length > 0 ? { items } : null;
  } catch {
    return null;
  }
}

/**
 * Safely parses `teza-zinstant:<json>` ZInstant rich notification payloads and strips unsafe hrefs.
 */
export function parseZInstantPayload(
  attachmentName: string | null | undefined,
): ZInstantPayload | null {
  if (!attachmentName || !attachmentName.startsWith(ZINSTANT_PREFIX)) {
    return null;
  }
  try {
    const raw = JSON.parse(attachmentName.slice(ZINSTANT_PREFIX.length)) as Record<
      string,
      unknown
    > | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    const title = cleanString(raw.title);
    const message = cleanString(raw.message);
    const cta = cleanString(raw.cta);
    const href = sanitizeSafeExternalHttpUrl(raw.href);
    const icon = sanitizeSafeExternalHttpUrl(raw.icon);
    const thumb = sanitizeSafeExternalHttpUrl(raw.thumb);

    const buttons: ZInstantButtonPayload[] = [];
    if (Array.isArray(raw.buttons)) {
      for (const btn of raw.buttons) {
        if (!btn || typeof btn !== "object") continue;
        const b = btn as Record<string, unknown>;
        const btnTitle = cleanString(b.title);
        const btnHref = sanitizeSafeExternalHttpUrl(b.href);
        const btnAction = cleanString(b.action);
        if (!btnTitle) continue;
        buttons.push({
          title: btnTitle,
          href: btnHref,
          ...(btnAction ? { action: btnAction } : {}),
        });
      }
    }

    if (!title && !message && !thumb && !cta && buttons.length === 0) {
      return null;
    }

    return {
      title,
      message,
      cta,
      href,
      icon,
      thumb,
      buttons,
    };
  } catch {
    return null;
  }
}

/**
 * Safely parses `teza-location:<json>` location share payloads.
 * Validates latitude/longitude bounds and enforces `http(s)` on `maps_url` & `thumb`.
 */
export function parseLocationCardPayload(
  attachmentName: string | null | undefined,
): LocationCardPayload | null {
  if (!attachmentName || !attachmentName.startsWith(LOCATION_CARD_PREFIX)) {
    return null;
  }
  try {
    const raw = JSON.parse(attachmentName.slice(LOCATION_CARD_PREFIX.length)) as Record<
      string,
      unknown
    > | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    const lat = typeof raw.latitude === "number" ? raw.latitude : Number(raw.latitude);
    const lng = typeof raw.longitude === "number" ? raw.longitude : Number(raw.longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return null;
    }
    const place_id = cleanString(raw.place_id);
    const title = cleanString(raw.title);
    const description = cleanString(raw.description);
    const thumb = sanitizeSafeExternalHttpUrl(raw.thumb);
    const safeMapsUrl = sanitizeSafeExternalHttpUrl(raw.maps_url);
    const maps_url =
      safeMapsUrl ||
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`;

    return {
      latitude: lat,
      longitude: lng,
      place_id,
      title,
      description,
      thumb,
      maps_url,
    };
  } catch {
    return null;
  }
}

export function formatLocationCoords(latitude: number, longitude: number): string {
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}
