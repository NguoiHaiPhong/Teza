import { generateQrMatrix } from "./qrSvg.ts";

export interface BankDirectoryItem {
  bin: string;
  code: string;
  shortName: string;
  name: string;
  accent: string;
  aliases?: readonly string[];
}

export const VIETNAM_BANKS: readonly BankDirectoryItem[] = [
  { bin: "970436", code: "VCB", shortName: "Vietcombank", name: "Ngân hàng TMCP Ngoại thương Việt Nam", accent: "#006f3c", aliases: ["vcb", "vietcom", "ngoai thuong"] },
  { bin: "970422", code: "MB", shortName: "MB Bank", name: "Ngân hàng TMCP Quân đội", accent: "#141ed2", aliases: ["mb", "mbbank", "quan doi"] },
  { bin: "970407", code: "TCB", shortName: "Techcombank", name: "Ngân hàng TMCP Kỹ thương Việt Nam", accent: "#d71920", aliases: ["tcb", "techcom", "ky thuong"] },
  { bin: "970418", code: "BIDV", shortName: "BIDV", name: "Ngân hàng TMCP Đầu tư và Phát triển Việt Nam", accent: "#005baa", aliases: ["bidv", "dau tu"] },
  { bin: "970415", code: "ICB", shortName: "VietinBank", name: "Ngân hàng TMCP Công thương Việt Nam", accent: "#0054a6", aliases: ["ctg", "icb", "vietin", "cong thuong"] },
  { bin: "970405", code: "VBA", shortName: "Agribank", name: "Ngân hàng Nông nghiệp và Phát triển Nông thôn", accent: "#ae1c3f", aliases: ["agri", "vba", "nong nghiep"] },
  { bin: "970416", code: "ACB", shortName: "ACB", name: "Ngân hàng TMCP Á Châu", accent: "#0055a5", aliases: ["acb", "a chau"] },
  { bin: "970432", code: "VPB", shortName: "VPBank", name: "Ngân hàng TMCP Việt Nam Thịnh Vượng", accent: "#008744", aliases: ["vpb", "vpbank", "thinh vuong"] },
  { bin: "970423", code: "TPB", shortName: "TPBank", name: "Ngân hàng TMCP Tiên Phong", accent: "#5c2d91", aliases: ["tpb", "tpbank", "tien phong"] },
  { bin: "970403", code: "STB", shortName: "Sacombank", name: "Ngân hàng TMCP Sài Gòn Thương Tín", accent: "#0057a8", aliases: ["stb", "sacom"] },
  { bin: "970437", code: "HDB", shortName: "HDBank", name: "Ngân hàng TMCP Phát triển TP.HCM", accent: "#e31b23", aliases: ["hdb", "hdbank"] },
  { bin: "970441", code: "VIB", shortName: "VIB", name: "Ngân hàng TMCP Quốc tế Việt Nam", accent: "#0055a2", aliases: ["vib", "quoc te"] },
  { bin: "970443", code: "SHB", shortName: "SHB", name: "Ngân hàng TMCP Sài Gòn - Hà Nội", accent: "#f37021", aliases: ["shb"] },
  { bin: "970426", code: "MSB", shortName: "MSB", name: "Ngân hàng TMCP Hàng Hải Việt Nam", accent: "#f15a24", aliases: ["msb", "maritime", "hang hai"] },
  { bin: "970448", code: "OCB", shortName: "OCB", name: "Ngân hàng TMCP Phương Đông", accent: "#007a3d", aliases: ["ocb", "phuong dong"] },
  { bin: "970431", code: "EIB", shortName: "Eximbank", name: "Ngân hàng TMCP Xuất Nhập khẩu Việt Nam", accent: "#0066b3", aliases: ["eib", "exim"] },
  { bin: "970440", code: "SEAB", shortName: "SeABank", name: "Ngân hàng TMCP Đông Nam Á", accent: "#c8102e", aliases: ["seab", "seabank", "dong nam a"] },
  { bin: "970449", code: "LPB", shortName: "LPBank", name: "Ngân hàng TMCP Lộc Phát Việt Nam", accent: "#e87722", aliases: ["lpb", "lienviet", "lien viet", "loc phat"] },
  { bin: "970428", code: "NAB", shortName: "Nam A Bank", name: "Ngân hàng TMCP Nam Á", accent: "#004b93", aliases: ["nab", "nam a", "nama"] },
  { bin: "970409", code: "BAB", shortName: "Bac A Bank", name: "Ngân hàng TMCP Bắc Á", accent: "#b8860b", aliases: ["bab", "bac a", "baca"] },
  { bin: "970429", code: "SCB", shortName: "SCB", name: "Ngân hàng TMCP Sài Gòn", accent: "#004990", aliases: ["scb"] },
  { bin: "970425", code: "ABB", shortName: "ABBANK", name: "Ngân hàng TMCP An Bình", accent: "#008060", aliases: ["abb", "abbank", "an binh"] },
  { bin: "970454", code: "BVB", shortName: "BVBank", name: "Ngân hàng TMCP Bản Việt", accent: "#005a9c", aliases: ["bvb", "ban viet", "vietcapital"] },
  { bin: "546034", code: "CAKE", shortName: "CAKE by VPBank", name: "Ngân hàng số CAKE by VPBank", accent: "#ff2d78", aliases: ["cake"] },
  { bin: "546035", code: "UBANK", shortName: "Ubank by VPBank", name: "Ngân hàng số Ubank by VPBank", accent: "#2563eb", aliases: ["ubank"] },
  { bin: "963388", code: "TIMO", shortName: "Timo", name: "Ngân hàng số Timo by BVBank", accent: "#6d28d9", aliases: ["timo"] },
  { bin: "971005", code: "VTLMONEY", shortName: "Viettel Money", name: "Ví điện tử Viettel Money", accent: "#ee0033", aliases: ["viettel", "viettelpay"] },
  { bin: "971011", code: "VNPTMONEY", shortName: "VNPT Money", name: "Ví điện tử VNPT Money", accent: "#0066b3", aliases: ["vnpt", "vnptpay"] },
  { bin: "970412", code: "PVCB", shortName: "PVcomBank", name: "Ngân hàng TMCP Đại Chúng Việt Nam", accent: "#0054a6", aliases: ["pvcb", "pvcom"] },
  { bin: "970452", code: "KLB", shortName: "KienlongBank", name: "Ngân hàng TMCP Kiên Long", accent: "#007a5e", aliases: ["klb", "kien long", "kienlong"] },
  { bin: "970419", code: "NCB", shortName: "NCB", name: "Ngân hàng TMCP Quốc Dân", accent: "#004b87", aliases: ["ncb", "quoc dan"] },
  { bin: "970430", code: "PGB", shortName: "PGBank", name: "Ngân hàng TMCP Thịnh vượng và Phát triển", accent: "#0054a6", aliases: ["pgb", "pgbank"] },
  { bin: "970427", code: "VAB", shortName: "VietABank", name: "Ngân hàng TMCP Việt Á", accent: "#00549f", aliases: ["vab", "viet a", "vieta"] },
  { bin: "970400", code: "SGICB", shortName: "SaigonBank", name: "Ngân hàng TMCP Sài Gòn Công Thương", accent: "#005a9e", aliases: ["sgb", "saigonbank"] },
  { bin: "970438", code: "BVBANK", shortName: "BaoViet Bank", name: "Ngân hàng TMCP Bảo Việt", accent: "#005bac", aliases: ["baoviet", "bao viet"] },
  { bin: "970414", code: "MBV", shortName: "MBV (OceanBank)", name: "Ngân hàng TNHH MTV Việt Nam Hiện Đại", accent: "#00599c", aliases: ["ocean", "oceanbank", "mbv"] },
  { bin: "970406", code: "VIKKI", shortName: "Vikki (DongA)", name: "Ngân hàng số Vikki by HDBank", accent: "#0066b3", aliases: ["vikki", "donga", "dong a", "dob"] },
  { bin: "970433", code: "VIETBANK", shortName: "VietBank", name: "Ngân hàng TMCP Việt Nam Thương Tín", accent: "#00549e", aliases: ["vbb", "vietbank"] },
  { bin: "970408", code: "GPB", shortName: "GPBank", name: "Ngân hàng TM TNHH MTV Dầu Khí Toàn Cầu", accent: "#006837", aliases: ["gpb", "gpbank"] },
  { bin: "970444", code: "VCBNEO", shortName: "VCBNeo (CBBank)", name: "Ngân hàng TNHH MTV Ngoại thương Công nghệ số", accent: "#006f3c", aliases: ["cbb", "cbbank", "vcbneo"] },
  { bin: "970446", code: "COOPBANK", shortName: "Co-opBank", name: "Ngân hàng Hợp tác xã Việt Nam", accent: "#0066b3", aliases: ["coop", "hop tac xa"] },
  { bin: "970434", code: "IVB", shortName: "Indovina Bank", name: "Ngân hàng TNHH Indovina", accent: "#00529b", aliases: ["ivb", "indovina"] },
  { bin: "970421", code: "VRB", shortName: "VRB", name: "Ngân hàng Liên doanh Việt - Nga", accent: "#004b87", aliases: ["vrb", "viet nga"] },
  { bin: "970424", code: "SHBVN", shortName: "Shinhan Bank", name: "Ngân hàng TNHH MTV Shinhan Việt Nam", accent: "#0046ff", aliases: ["shinhan", "shbvn"] },
  { bin: "970457", code: "WVN", shortName: "Woori Bank", name: "Ngân hàng TNHH MTV Woori Việt Nam", accent: "#0067ac", aliases: ["woori", "wvn"] },
  { bin: "458761", code: "HSBC", shortName: "HSBC", name: "Ngân hàng TNHH MTV HSBC Việt Nam", accent: "#db0011", aliases: ["hsbc"] },
  { bin: "970410", code: "SCVN", shortName: "Standard Chartered", name: "Ngân hàng TNHH MTV Standard Chartered", accent: "#0072aa", aliases: ["scvn", "standard chartered"] },
  { bin: "970458", code: "UOB", shortName: "UOB", name: "Ngân hàng TNHH MTV United Overseas Bank", accent: "#00377b", aliases: ["uob"] },
  { bin: "422589", code: "CIMB", shortName: "CIMB", name: "Ngân hàng TNHH MTV CIMB Việt Nam", accent: "#d91f26", aliases: ["cimb"] },
  { bin: "970439", code: "PBVN", shortName: "Public Bank", name: "Ngân hàng TNHH MTV Public Việt Nam", accent: "#c8102e", aliases: ["pbvn", "public"] },
  { bin: "970442", code: "HLBVN", shortName: "Hong Leong Bank", name: "Ngân hàng TNHH MTV Hong Leong Việt Nam", accent: "#003a70", aliases: ["hlb", "hong leong"] },
  { bin: "970455", code: "IBKHN", shortName: "IBK Hà Nội", name: "Ngân hàng Công nghiệp Hàn Quốc - CN Hà Nội", accent: "#005bac", aliases: ["ibk", "ibkhn"] },
  { bin: "970456", code: "IBKHCM", shortName: "IBK TP.HCM", name: "Ngân hàng Công nghiệp Hàn Quốc - CN TP.HCM", accent: "#005bac", aliases: ["ibkhcm"] },
  { bin: "970462", code: "KBHN", shortName: "Kookmin Hà Nội", name: "Ngân hàng Kookmin - CN Hà Nội", accent: "#ffb300", aliases: ["kb", "kookmin", "kbhn"] },
  { bin: "970463", code: "KBHCM", shortName: "Kookmin TP.HCM", name: "Ngân hàng Kookmin - CN TP.HCM", accent: "#ffb300", aliases: ["kbhcm"] },
  { bin: "668888", code: "KBANK", shortName: "KBank", name: "Ngân hàng Đại chúng TNHH Kasikornbank", accent: "#138f2d", aliases: ["kbank", "kasikorn"] },
  { bin: "796500", code: "DBS", shortName: "DBS Bank", name: "DBS Bank Ltd - CN TP.HCM", accent: "#e31837", aliases: ["dbs"] },
  { bin: "801011", code: "NHB", shortName: "Nonghyup Bank", name: "Ngân hàng Nonghyup - CN Hà Nội", accent: "#006cb7", aliases: ["nhb", "nonghyup"] },
  { bin: "533948", code: "CITI", shortName: "Citibank", name: "Ngân hàng Citibank Việt Nam", accent: "#003b70", aliases: ["citi", "citibank"] },
];

export function stripViDiacriticsAscii(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

export function findBankByBin(bin: string): BankDirectoryItem | undefined {
  const clean = bin.trim();
  return VIETNAM_BANKS.find((b) => b.bin === clean);
}

export function searchVietnamBanks(query: string): readonly BankDirectoryItem[] {
  const q = stripViDiacriticsAscii(query).toLowerCase().trim();
  if (!q) return VIETNAM_BANKS;
  return VIETNAM_BANKS.filter((bank) => {
    const haystack = stripViDiacriticsAscii(
      `${bank.code} ${bank.shortName} ${bank.name} ${bank.bin} ${(bank.aliases ?? []).join(" ")}`,
    ).toLowerCase();
    return haystack.includes(q);
  });
}

export function sanitizeBankAccountNumber(raw: string): string {
  return raw
    .trim()
    .replace(/[\s\-_.]+/g, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 32);
}

export function formatBankAccountDisplay(accountNumber: string): string {
  const clean = sanitizeBankAccountNumber(accountNumber);
  if (/^\d{8,}$/.test(clean)) {
    return clean.replace(/(.{4})(?=.)/g, "$1 ").trim();
  }
  return clean;
}

export function sanitizeVietQrMemo(raw: string, maxLen = 50): string {
  return stripViDiacriticsAscii(raw)
    .replace(/[^A-Za-z0-9 .,_\-/]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function parseVndAmountInput(raw: string): number | null {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return null;
  const val = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(val) || val <= 0 || val > 999_999_999_999) {
    return null;
  }
  return val;
}

export function formatVndNumber(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "";
  return Math.round(amount)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function computeCrc16CcittFalse(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i += 1) {
    crc ^= (input.charCodeAt(i) & 0xff) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function tlv(id: string, value: string): string {
  const len = value.length.toString().padStart(2, "0");
  return `${id}${len}${value}`;
}

export interface VietQrBuildInput {
  bankBin: string;
  accountNumber: string;
  amountVnd?: number | null;
  description?: string;
}

export function buildVietQrPayload(input: VietQrBuildInput): string {
  const bin = input.bankBin.trim();
  if (!/^\d{6}$/.test(bin)) {
    throw new Error("Mã BIN ngân hàng không hợp lệ (cần đúng 6 chữ số)");
  }
  const account = sanitizeBankAccountNumber(input.accountNumber);
  if (!account) {
    throw new Error("Số tài khoản không được để trống");
  }

  const amount =
    typeof input.amountVnd === "number" &&
    Number.isSafeInteger(input.amountVnd) &&
    input.amountVnd > 0 &&
    input.amountVnd <= 999_999_999_999
      ? input.amountVnd
      : null;

  const memo = sanitizeVietQrMemo(input.description ?? "", 50);

  const beneficiaryOrg = tlv("00", bin) + tlv("01", account);
  const merchantAccountInfo =
    tlv("00", "A000000727") + tlv("01", beneficiaryOrg) + tlv("02", "QRIBFTTA");

  let payload =
    tlv("00", "01") +
    tlv("01", amount !== null ? "12" : "11") +
    tlv("38", merchantAccountInfo) +
    tlv("53", "704");

  if (amount !== null) {
    payload += tlv("54", String(amount));
  }

  payload += tlv("58", "VN");

  if (memo) {
    payload += tlv("62", tlv("08", memo));
  }

  const withoutCrc = `${payload}6304`;
  return `${withoutCrc}${computeCrc16CcittFalse(withoutCrc)}`;
}

export function formatBankTransferText(opts: {
  bankShortName: string;
  bankCode: string;
  accountNumber: string;
  accountHolder: string;
  amountVnd?: number | null;
  description?: string;
  lang?: "vi" | "en" | "ko";
}): string {
  const lang = opts.lang ?? "vi";
  const acct = sanitizeBankAccountNumber(opts.accountNumber);
  const holder = opts.accountHolder.trim().toUpperCase();
  const memo = (opts.description ?? "").trim();
  const bankDisplay =
    opts.bankShortName.toLowerCase() === opts.bankCode.toLowerCase()
      ? opts.bankShortName
      : `${opts.bankShortName} (${opts.bankCode})`;

  const lines: string[] = [];
  if (lang === "en") {
    lines.push("Bank Transfer Info");
    lines.push(`• Bank: ${bankDisplay}`);
    lines.push(`• Account No: ${acct}`);
    if (holder) lines.push(`• Account Name: ${holder}`);
    if (opts.amountVnd && opts.amountVnd > 0) {
      lines.push(`• Amount: ${formatVndNumber(opts.amountVnd)} VND`);
    }
    if (memo) lines.push(`• Memo: ${memo}`);
  } else if (lang === "ko") {
    lines.push("계좌 이체 정보");
    lines.push(`• 은행: ${bankDisplay}`);
    lines.push(`• 계좌번호: ${acct}`);
    if (holder) lines.push(`• 예금주: ${holder}`);
    if (opts.amountVnd && opts.amountVnd > 0) {
      lines.push(`• 금액: ${formatVndNumber(opts.amountVnd)} VND`);
    }
    if (memo) lines.push(`• 메모: ${memo}`);
  } else {
    lines.push("Thông tin chuyển khoản:");
    lines.push(`• Ngân hàng: ${bankDisplay}`);
    lines.push(`• Số tài khoản: ${acct}`);
    if (holder) lines.push(`• Chủ tài khoản: ${holder}`);
    if (opts.amountVnd && opts.amountVnd > 0) {
      lines.push(`• Số tiền: ${formatVndNumber(opts.amountVnd)} đ`);
    }
    if (memo) lines.push(`• Nội dung: ${memo}`);
  }
  return lines.join("\n");
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function renderVietQrCardToFile(opts: {
  bankBin: string;
  bankCode: string;
  bankShortName: string;
  bankFullName: string;
  accentColor: string;
  accountNumber: string;
  accountHolder: string;
  amountVnd?: number | null;
  description?: string;
}): Promise<{ file: File; payload: string }> {
  const payload = buildVietQrPayload({
    bankBin: opts.bankBin,
    accountNumber: opts.accountNumber,
    amountVnd: opts.amountVnd,
    description: opts.description,
  });
  const matrix = generateQrMatrix(payload);

  const hasAmount = Boolean(opts.amountVnd && opts.amountVnd > 0);
  const memoText = (opts.description ?? "").trim();
  const hasMemo = Boolean(memoText);

  const width = 760;
  const height = 860 + (hasAmount ? 72 : 0) + (hasMemo ? 68 : 0);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Không khởi tạo được canvas tạo ảnh VietQR");
  }

  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(0, 0, width, height);

  const pad = 28;
  const cardX = pad;
  const cardY = pad;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;

  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.14)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.clip();

  const headerH = 128;
  const grad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + headerH);
  grad.addColorStop(0, opts.accentColor || "#0068ff");
  grad.addColorStop(1, "#0f172a");
  ctx.fillStyle = grad;
  ctx.fillRect(cardX, cardY, cardW, headerH);

  ctx.fillStyle = "rgba(255,255,255,0.16)";
  drawRoundedRect(ctx, cardX + 28, cardY + 26, 92, 34, 17);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 15px 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("VietQR", cardX + 28 + 46, cardY + 26 + 17);

  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.font = "600 14px 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText("NAPAS 247", cardX + cardW - 28, cardY + 43);

  ctx.fillStyle = "#ffffff";
  ctx.font = "700 28px 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(opts.bankShortName, cardX + 28, cardY + 86);

  ctx.fillStyle = "rgba(255,255,255,0.78)";
  ctx.font = "400 13.5px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(opts.bankFullName.slice(0, 62), cardX + 28, cardY + 111);

  const qrBoxSize = 440;
  const qrBoxX = Math.round((width - qrBoxSize) / 2);
  const qrBoxY = cardY + headerH + 34;

  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 20);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#e2e8f0";
  ctx.stroke();

  const modules = matrix.length;
  const quiet = 4;
  const totalModules = modules + quiet * 2;
  const innerPad = 18;
  const avail = qrBoxSize - innerPad * 2;
  const cell = Math.floor(avail / totalModules);
  const drawnSize = cell * totalModules;
  const originX = qrBoxX + Math.floor((qrBoxSize - drawnSize) / 2);
  const originY = qrBoxY + Math.floor((qrBoxSize - drawnSize) / 2);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(originX, originY, drawnSize, drawnSize);

  ctx.fillStyle = "#0f172a";
  for (let r = 0; r < modules; r += 1) {
    const row = matrix[r];
    for (let c = 0; c < modules; c += 1) {
      if (row[c]) {
        ctx.fillRect(originX + (c + quiet) * cell, originY + (r + quiet) * cell, cell, cell);
      }
    }
  }

  let cursorY = qrBoxY + qrBoxSize + 36;

  ctx.textAlign = "center";
  ctx.fillStyle = "#0f172a";
  ctx.font = "700 32px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(formatBankAccountDisplay(opts.accountNumber), width / 2, cursorY);
  cursorY += 38;

  if (opts.accountHolder.trim()) {
    ctx.fillStyle = "#334155";
    ctx.font = "700 20px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(opts.accountHolder.trim().toUpperCase().slice(0, 42), width / 2, cursorY);
    cursorY += 36;
  }

  if (hasAmount && opts.amountVnd) {
    const pillW = 360;
    const pillH = 52;
    const pillX = Math.round((width - pillW) / 2);
    drawRoundedRect(ctx, pillX, cursorY - 6, pillW, pillH, 16);
    ctx.fillStyle = "#eff6ff";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#bfdbfe";
    ctx.stroke();

    ctx.fillStyle = "#0068ff";
    ctx.font = "700 26px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(`${formatVndNumber(opts.amountVnd)} VND`, width / 2, cursorY + 21);
    cursorY += 68;
  }

  if (hasMemo) {
    const boxW = cardW - 88;
    const boxH = 48;
    const boxX = Math.round((width - boxW) / 2);
    drawRoundedRect(ctx, boxX, cursorY - 4, boxW, boxH, 12);
    ctx.fillStyle = "#f8fafc";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#e2e8f0";
    ctx.stroke();

    ctx.fillStyle = "#475569";
    ctx.font = "500 16px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(memoText.slice(0, 56), width / 2, cursorY + 20);
    cursorY += 64;
  }

  ctx.fillStyle = "#94a3b8";
  ctx.font = "500 14px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("Quét mã VietQR bằng ứng dụng Ngân hàng hoặc Ví điện tử", width / 2, cardY + cardH - 26);

  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Không xuất được ảnh PNG VietQR"));
    }, "image/png");
  });

  const cleanAcct = sanitizeBankAccountNumber(opts.accountNumber);
  const last4 = cleanAcct.slice(-4) || "qr";
  const safeCode = opts.bankCode.replace(/[^A-Za-z0-9]/g, "").toLowerCase() || "bank";
  const file = new File([blob], `vietqr-${safeCode}-${last4}.png`, {
    type: "image/png",
    lastModified: Date.now(),
  });
  return { file, payload };
}
