import type {
  LocationCardPayload,
  OaListActionItemPayload,
  OaListActionPayload,
  ZInstantButtonPayload,
  ZInstantHydratedContentDto,
  ZInstantPayload,
  ZInstantRowPayload,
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

    const data_url = sanitizeSafeExternalHttpUrl(raw.data_url);
    const checksum = cleanString(raw.checksum);
    const template_id = cleanString(raw.template_id);
    const blocks: string[] = [];
    if (Array.isArray(raw.blocks)) {
      for (const blk of raw.blocks) {
        const s = cleanString(blk);
        if (s && !blocks.includes(s)) blocks.push(s);
      }
    }
    const rows: ZInstantRowPayload[] = [];
    if (Array.isArray(raw.rows)) {
      for (const row of raw.rows) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const label = cleanString(r.label);
        const value = cleanString(r.value);
        if (!label || !value) continue;
        rows.push({ label, value });
      }
    }
    const bundle_data =
      raw.bundle_data && typeof raw.bundle_data === "object" && !Array.isArray(raw.bundle_data)
        ? (raw.bundle_data as Record<string, unknown>)
        : null;

    if (
      !title &&
      !message &&
      !thumb &&
      !cta &&
      !data_url &&
      buttons.length === 0 &&
      blocks.length === 0 &&
      rows.length === 0
    ) {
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
      ...(data_url ? { data_url } : {}),
      ...(checksum ? { checksum } : {}),
      ...(template_id ? { template_id } : {}),
      ...(blocks.length > 0 ? { blocks } : {}),
      ...(rows.length > 0 ? { rows } : {}),
      ...(bundle_data ? { bundle_data } : {}),
    };
  } catch {
    return null;
  }
}

export interface MergedZInstantView {
  title: string;
  paragraphs: string[];
  rows: ZInstantRowPayload[];
  bannerImages: string[];
  actions: Array<{ title: string; href: string }>;
  copyText: string;
}

/**
 * Merges inline `ZInstantPayload` metadata with remotely hydrated `data_url` content
 * so long OA / Bot / ZNS messages render completely without duplicating fields.
 */
export function mergeZInstantHydratedContent(
  base: ZInstantPayload,
  hydrated: ZInstantHydratedContentDto | null | undefined,
  defaultCtaLabel: string,
): MergedZInstantView {
  const title = base.title || hydrated?.title || "";

  const bannerImages: string[] = [];
  const pushImg = (raw: string | undefined) => {
    const safe = sanitizeSafeExternalHttpUrl(raw);
    if (!safe || safe === base.icon || bannerImages.includes(safe)) return;
    bannerImages.push(safe);
  };
  pushImg(base.thumb);
  if (hydrated?.images) {
    for (const img of hydrated.images) pushImg(img);
  }

  const rows: ZInstantRowPayload[] = [];
  const pushRow = (r: ZInstantRowPayload) => {
    const label = cleanString(r.label);
    const value = cleanString(r.value);
    if (!label || !value) return;
    if (rows.some((x) => x.label === label && x.value === value)) return;
    rows.push({ label, value });
  };
  if (base.rows) {
    for (const r of base.rows) pushRow(r);
  }
  if (hydrated?.rows) {
    for (const r of hydrated.rows) pushRow(r);
  }

  const paragraphs: string[] = [];
  const pushPara = (raw: string | undefined) => {
    const text = cleanString(raw);
    if (!text) return;
    if (title && text.toLowerCase() === title.toLowerCase()) return;
    if (paragraphs.some((p) => p === text || p.includes(text))) return;
    // If the new paragraph strictly supersedes a shorter 1-line stub, replace the stub
    const replacedIdx = paragraphs.findIndex((p) => text.includes(p) && text.length > p.length + 12);
    if (replacedIdx >= 0) {
      paragraphs[replacedIdx] = text;
      return;
    }
    paragraphs.push(text);
  };

  // Prefer richer hydrated blocks first when available, then supplement with inline blocks/message
  if (hydrated?.blocks && hydrated.blocks.length > 0) {
    for (const blk of hydrated.blocks) pushPara(blk);
  } else if (hydrated?.full_text) {
    pushPara(hydrated.full_text);
  }
  if (base.blocks && base.blocks.length > 0) {
    for (const blk of base.blocks) pushPara(blk);
  }
  pushPara(base.message);

  const actions: Array<{ title: string; href: string }> = [];
  const pushAction = (actTitle: string, rawHref: string) => {
    const t = cleanString(actTitle);
    const h = sanitizeSafeExternalHttpUrl(rawHref);
    if (!t) return;
    if (actions.some((a) => (h && a.href === h) || (a.title === t && a.href === h))) return;
    actions.push({ title: t, href: h });
  };
  if (base.href) {
    pushAction(base.cta || defaultCtaLabel, base.href);
  }
  for (const b of base.buttons) pushAction(b.title, b.href);
  if (hydrated?.buttons) {
    for (const b of hydrated.buttons) pushAction(b.title, b.href);
  }

  const copyLines: string[] = [];
  if (title) copyLines.push(title);
  for (const p of paragraphs) copyLines.push(p);
  for (const r of rows) copyLines.push(`${r.label}: ${r.value}`);

  return {
    title,
    paragraphs,
    rows,
    bannerImages,
    actions,
    copyText: copyLines.join("\n"),
  };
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
