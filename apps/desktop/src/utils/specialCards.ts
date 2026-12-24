import type {
  LocationCardPayload,
  OaListActionItemPayload,
  OaListActionPayload,
  ZInstantButtonPayload,
  ZInstantHydratedContentDto,
  ZInstantPayload,
  ZInstantRowPayload,
} from "../types.ts";
import {
  findBankByBin,
  parseVndAmountInput,
  sanitizeBankAccountNumber,
  searchVietnamBanks,
  stripViDiacriticsAscii,
  type BankDirectoryItem,
} from "./vietQr.ts";

export const OA_LIST_PREFIX = "teza-oa:";
export const ZINSTANT_PREFIX = "teza-zinstant:";
export const LOCATION_CARD_PREFIX = "teza-location:";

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
    const replacedIdx = paragraphs.findIndex((p) => text.includes(p) && text.length > p.length + 12);
    if (replacedIdx >= 0) {
      paragraphs[replacedIdx] = text;
      return;
    }
    paragraphs.push(text);
  };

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

export interface ZInstantBankCardData {
  bank: BankDirectoryItem | null;
  bankBin: string;
  bankName: string;
  bankShortName: string;
  bankCode: string;
  accent: string;
  accountNumber: string;
  accountHolder: string;
  amountVnd: number | null;
  description: string;
}

const BANK_CARD_MARKER_LINES = [
  "[tai khoan ngan hang]",
  "tai khoan ngan hang",
  "bank account",
  "quet de chuyen khoan nhanh",
  "scan to transfer money",
  "bam de chuyen khoan nhanh",
  "press to transfer money quickly",
  "luu tai khoan",
  "save bank account",
];

const BANK_CARD_BOILERPLATE_EXACT = new Set([
  "[tai khoan ngan hang]",
  "tai khoan ngan hang",
  "bank account",
  "thong tin tai khoan",
  "quet de chuyen khoan nhanh",
  "scan to transfer money",
  "bam de chuyen khoan nhanh",
  "press to transfer money quickly",
  "chuyen khoan",
  "transfer money",
  "luu tai khoan",
  "save bank account",
  "sao chep",
  "sao chep stk",
  "copy",
  "vietqr",
  "thong bao",
]);

function foldBankCardText(raw: string): string {
  return stripViDiacriticsAscii(raw)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isBankCardBoilerplateLine(raw: string): boolean {
  const folded = foldBankCardText(raw);
  if (!folded) return true;
  if (BANK_CARD_BOILERPLATE_EXACT.has(folded)) return true;
  if (
    folded.includes("quet de chuyen khoan") ||
    folded.includes("scan to transfer money") ||
    folded.includes("bam de chuyen khoan") ||
    folded.includes("press to transfer money") ||
    folded === "save bank account" ||
    folded === "transfer money"
  ) {
    return true;
  }
  return false;
}

function readBundleString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string") {
      const cleaned = cleanString(val);
      if (cleaned) return cleaned;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      return String(val);
    }
  }
  return "";
}

function collectBundleObjects(
  root: Record<string, unknown> | null | undefined,
  depth = 3,
): Record<string, unknown>[] {
  if (!root || depth <= 0) return [];
  const out: Record<string, unknown>[] = [root];
  for (const key of ["data", "bank", "bankInfo", "bank_info", "account", "payload", "info"]) {
    const child = root[key];
    if (child && typeof child === "object" && !Array.isArray(child)) {
      out.push(...collectBundleObjects(child as Record<string, unknown>, depth - 1));
    } else if (typeof child === "string") {
      const trimmed = child.trim();
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            out.push(...collectBundleObjects(parsed as Record<string, unknown>, depth - 1));
          }
        } catch {
        }
      }
    }
  }
  return out;
}

function pickBankFromLine(line: string): BankDirectoryItem | null {
  const clean = cleanString(line);
  if (!clean) return null;
  const binExact = clean.match(/^\d{6}$/);
  if (binExact) {
    return findBankByBin(binExact[0]) ?? null;
  }
  const stripped = clean
    .replace(/^(?:ngan\s*hang|ngân\s*hàng|bank)\s*[:\-]?\s*/i, "")
    .trim();
  if (!stripped) return null;
  const direct = searchVietnamBanks(stripped);
  if (direct.length === 1) return direct[0];
  const folded = foldBankCardText(stripped);
  const exact = direct.find(
    (b) =>
      foldBankCardText(b.shortName) === folded ||
      foldBankCardText(b.code) === folded ||
      foldBankCardText(b.name) === folded ||
      (b.aliases ?? []).some((a) => foldBankCardText(a) === folded),
  );
  if (exact) return exact;
  const byContainment = direct.find((b) => {
    const sn = foldBankCardText(b.shortName);
    return sn.length >= 4 && folded.includes(sn);
  });
  return byContainment ?? null;
}

function isLikelyAccountHolderLine(raw: string): boolean {
  const trimmed = cleanString(raw);
  if (!trimmed || trimmed.length < 3 || trimmed.length > 64) return false;
  if (/^\d+$/.test(trimmed.replace(/\s+/g, ""))) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  const folded = foldBankCardText(trimmed);
  if (
    folded.includes("ngan hang") ||
    folded.includes("bank") ||
    folded.includes("so tai khoan") ||
    folded.includes("stk") ||
    folded.includes("chuyen khoan") ||
    folded.includes("transfer") ||
    folded.includes("ma bin") ||
    folded.includes("bin:")
  ) {
    return false;
  }
  if (!/^[A-Za-zÀ-ỹ\s'.-]+$/.test(trimmed)) return false;
  return trimmed.includes(" ") || trimmed === trimmed.toUpperCase();
}

export function extractBankCardFromZInstant(
  payload: ZInstantPayload | null | undefined,
  view: MergedZInstantView | null | undefined,
  fallbackText = "",
): ZInstantBankCardData | null {
  if (!payload && !view && !fallbackText.trim()) return null;

  let bankBin = "";
  let bankName = "";
  let bankCode = "";
  let bankShortName = "";
  let accountNumber = "";
  let accountHolder = "";
  let amountVnd: number | null = null;
  let description = "";
  let hasStructuredBankSignal = false;

  const bundleObjs = collectBundleObjects(payload?.bundle_data ?? null);
  for (const obj of bundleObjs) {
    const b = readBundleString(obj, ["bin", "bankBin", "bank_bin", "binCode", "napasBin"]);
    const bn = readBundleString(obj, ["bankName", "bank_name", "bankFullName"]);
    const bs = readBundleString(obj, ["shortName", "bankShortName", "bank_short_name"]);
    const bc = readBundleString(obj, ["bankCode", "bank_code"]);
    const acct = readBundleString(obj, [
      "accountNumber",
      "account_number",
      "bankAccount",
      "bank_account",
      "acctNo",
      "stk",
    ]);
    const holder = readBundleString(obj, [
      "accountName",
      "account_name",
      "accountHolder",
      "account_holder",
      "holderName",
    ]);
    const amtRaw = readBundleString(obj, ["amount", "amountVnd", "amount_vnd"]);
    const desc = readBundleString(obj, ["description", "memo", "note", "content"]);

    if (b || bn || bs || acct) {
      hasStructuredBankSignal = true;
    }
    if (!bankBin && /^\d{6}$/.test(b)) bankBin = b;
    if (!bankName && bn) bankName = bn;
    if (!bankShortName && bs) bankShortName = bs;
    if (!bankCode && bc) bankCode = bc;
    if (!accountNumber && acct) {
      const sanitized = sanitizeBankAccountNumber(acct);
      if (sanitized.length >= 6 && sanitized.replace(/\D/g, "").length >= 6) {
        accountNumber = sanitized;
      }
    }
    if (!accountHolder && holder) accountHolder = holder;
    if (amountVnd === null && amtRaw) amountVnd = parseVndAmountInput(amtRaw);
    if (!description && desc) description = desc;
  }

  const rawLines: string[] = [];
  const pushTextLines = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(/\r?\n+/)) {
      const c = cleanString(part);
      if (c && !rawLines.includes(c)) rawLines.push(c);
    }
  };
  pushTextLines(view?.title);
  for (const p of view?.paragraphs ?? []) pushTextLines(p);
  for (const r of view?.rows ?? []) {
    pushTextLines(`${r.label}: ${r.value}`);
    const lf = foldBankCardText(r.label);
    if (!bankBin && (lf.includes("bin") || lf.includes("ma ngan hang"))) {
      const m = r.value.match(/\b(\d{6})\b/);
      if (m) bankBin = m[1];
    }
    if (!bankName && (lf.includes("ngan hang") || lf === "bank")) {
      bankName = cleanString(r.value);
    }
    if (!accountNumber && (lf.includes("stk") || lf.includes("tai khoan") || lf.includes("account"))) {
      const sanitized = sanitizeBankAccountNumber(r.value);
      if (sanitized.length >= 6 && sanitized.replace(/\D/g, "").length >= 6) {
        accountNumber = sanitized;
      }
    }
    if (!accountHolder && (lf.includes("chu tk") || lf.includes("chu tai khoan") || lf.includes("holder"))) {
      accountHolder = cleanString(r.value);
    }
  }
  for (const blk of payload?.blocks ?? []) pushTextLines(blk);
  pushTextLines(payload?.message);
  pushTextLines(fallbackText);

  const templateIdLower = (payload?.template_id || "").toLowerCase();
  const hasLineSignal = rawLines.some((line) => {
    const folded = foldBankCardText(line);
    return BANK_CARD_MARKER_LINES.some((marker) => folded.includes(marker));
  });
  const hasTemplateSignal = templateIdLower.includes("bank") || templateIdLower.includes("vietqr");

  if (!hasStructuredBankSignal && !hasLineSignal && !hasTemplateSignal) {
    return null;
  }

  let matchedBank: BankDirectoryItem | null = bankBin ? (findBankByBin(bankBin) ?? null) : null;
  const candidateHolders: string[] = [];

  for (const line of rawLines) {
    if (isBankCardBoilerplateLine(line)) continue;
    const strippedLine = line.replace(/^[•\-*]\s*/, "").trim();
    const folded = foldBankCardText(strippedLine);

    if (/^\d{6}$/.test(strippedLine)) {
      const byBin = findBankByBin(strippedLine);
      if (byBin) {
        if (!bankBin) bankBin = strippedLine;
        if (!matchedBank) matchedBank = byBin;
        continue;
      }
    }

    if (
      folded.startsWith("ngan hang ") ||
      folded.startsWith("ngan hang:") ||
      folded.startsWith("bank:")
    ) {
      const after = strippedLine
        .replace(/^(?:ngan\s*hang|ngân\s*hàng|bank)\s*[:\-]?\s*/i, "")
        .trim();
      if (after && !bankName) bankName = after;
      const found = pickBankFromLine(after);
      if (found && !matchedBank) matchedBank = found;
      continue;
    }

    const pureDigits = strippedLine.replace(/[\s\-_.]+/g, "");
    if (/^\d{7,20}$/.test(pureDigits) && pureDigits !== bankBin) {
      if (!accountNumber) accountNumber = pureDigits;
      continue;
    }

    const labelAcct = strippedLine.match(
      /^(?:stk|so\s*tk|so\s*tai\s*khoan|số\s*tài\s*khoản|account(?:\s*no|\s*number)?|acct)\s*[:=\-#]?\s*([A-Za-z0-9\s\-_.]{6,28})$/i,
    );
    if (labelAcct) {
      const cleaned = sanitizeBankAccountNumber(labelAcct[1]);
      if (cleaned.length >= 6 && cleaned.replace(/\D/g, "").length >= 6 && cleaned !== bankBin) {
        if (!accountNumber) accountNumber = cleaned;
        continue;
      }
    }

    const labelHolder = strippedLine.match(
      /^(?:chu\s*tk|chủ\s*tk|chu\s*tai\s*khoan|chủ\s*tài\s*khoản|account\s*holder|holder)\s*[:=\-]?\s*(.+)$/i,
    );
    if (labelHolder) {
      const h = cleanString(labelHolder[1]);
      if (h && !accountHolder) accountHolder = h;
      continue;
    }

    const maybeBank = pickBankFromLine(strippedLine);
    if (maybeBank) {
      if (!matchedBank) matchedBank = maybeBank;
      if (!bankName) bankName = maybeBank.shortName;
      continue;
    }

    if (isLikelyAccountHolderLine(strippedLine)) {
      candidateHolders.push(strippedLine);
    }
  }

  if (!accountHolder && candidateHolders.length > 0) {
    const first = candidateHolders[0];
    if (first.length <= 42) {
      accountHolder = first;
    }
  }

  if (!matchedBank && bankName) {
    matchedBank = pickBankFromLine(bankName);
  }
  if (!bankBin && matchedBank) {
    bankBin = matchedBank.bin;
  }
  if (!bankName && matchedBank) {
    bankName = `Ngân hàng ${matchedBank.shortName}`;
  }
  if (!bankShortName) {
    bankShortName = matchedBank?.shortName || bankName;
  }
  if (!bankCode) {
    bankCode = matchedBank?.code || "";
  }

  if ((!bankBin && !bankName) || !accountNumber) {
    return null;
  }

  return {
    bank: matchedBank,
    bankBin,
    bankName: bankName || bankShortName,
    bankShortName,
    bankCode,
    accent: matchedBank?.accent || "#0068ff",
    accountNumber,
    accountHolder,
    amountVnd,
    description,
  };
}
