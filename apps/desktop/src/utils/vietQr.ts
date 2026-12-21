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

export interface DetectedBankTransfer {
  bank: BankDirectoryItem;
  accountNumber: string;
  accountHolder: string;
  amountVnd: number | null;
  description: string;
}

interface BankTokenEntry {
  bank: BankDirectoryItem;
  token: string;
  requiresContext: boolean;
}

const CONTEXT_REQUIRED_BANK_TOKENS = new Set([
  "mb",
  "kb",
  "cake",
  "public",
  "ocean",
  "coop",
  "citi",
  "dbs",
  "abb",
  "bab",
  "bvb",
  "eib",
  "gpb",
  "hdb",
  "icb",
  "ivb",
  "klb",
  "lpb",
  "msb",
  "nab",
  "ncb",
  "nhb",
  "ocb",
  "pgb",
  "scb",
  "shb",
  "stb",
  "tpb",
  "uob",
  "vab",
  "vba",
  "vbb",
  "vcb",
  "vib",
  "vpb",
  "vrb",
  "wvn",
  "tcb",
  "acb",
  "ctg",
  "dob",
  "sgb",
  "cbb",
]);

const SKIPPED_GENERIC_BANK_TOKENS = new Set(["public", "ocean", "dau tu", "quoc te", "quoc dan", "ban viet"]);

const BANK_TOKEN_INDEX: readonly BankTokenEntry[] = (() => {
  const entries: BankTokenEntry[] = [];
  const seen = new Set<string>();
  const add = (bank: BankDirectoryItem, rawToken: string, requiresContext?: boolean) => {
    const clean = stripViDiacriticsAscii(rawToken)
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean || clean.length < 2) return;
    if (SKIPPED_GENERIC_BANK_TOKENS.has(clean)) return;
    const key = `${bank.bin}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({
      bank,
      token: clean,
      requiresContext: requiresContext ?? CONTEXT_REQUIRED_BANK_TOKENS.has(clean),
    });
  };
  for (const bank of VIETNAM_BANKS) {
    add(bank, bank.shortName, false);
    add(bank, bank.code);
    for (const alias of bank.aliases ?? []) {
      add(bank, alias);
    }
    const noSpaceShort = stripViDiacriticsAscii(bank.shortName).toLowerCase().replace(/\s+/g, "");
    if (noSpaceShort.length >= 4) {
      add(bank, noSpaceShort, false);
    }
  }
  const mb = VIETNAM_BANKS.find((b) => b.bin === "970422");
  if (mb) {
    add(mb, "mb bank", false);
    add(mb, "mbbank", false);
    add(mb, "ngan hang quan doi", false);
  }
  const vcb = VIETNAM_BANKS.find((b) => b.bin === "970436");
  if (vcb) add(vcb, "vietcombank", false);
  const tcb = VIETNAM_BANKS.find((b) => b.bin === "970407");
  if (tcb) add(tcb, "techcombank", false);
  const vtb = VIETNAM_BANKS.find((b) => b.bin === "970415");
  if (vtb) add(vtb, "vietinbank", false);
  const pb = VIETNAM_BANKS.find((b) => b.bin === "970439");
  if (pb) add(pb, "public bank", false);
  const mbv = VIETNAM_BANKS.find((b) => b.bin === "970414");
  if (mbv) add(mbv, "ocean bank", false);
  entries.sort((a, b) => b.token.length - a.token.length);
  return entries;
})();

const BANK_CONTEXT_HINT_RE =
  /(?:^|[^a-z0-9])(?:stk|so\s*tk|so\s*tai\s*khoan|tai\s*khoan|tk\b|ck\b|chuyen\s*khoan|chuyen\s*tien|ngan\s*hang|bank|vietqr|qr|account\s*(?:no|number)?|acct|chu\s*tk|chu\s*tai\s*khoan|noi\s*dung\s*ck|계좌|은행)(?:$|[^a-z0-9])/i;

const PHONE_PREFIX_HINT_RE =
  /(?:^|[^a-z0-9])(?:sdt|so\s*dt|dien\s*thoai|so\s*dien\s*thoai|dt|tel|phone|hotline|lien\s*he|lh|call|goi|zalo)\s*[:=\-#]?\s*$/i;

const STORAGE_UNIT_BEFORE_RE = /\d(?:[.,]\d+)?\s*$/;

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[a-z0-9]/i.test(ch);
}

function findTokenMatch(
  folded: string,
  token: string,
): { start: number; end: number } | null {
  let idx = 0;
  while (idx <= folded.length - token.length) {
    const pos = folded.indexOf(token, idx);
    if (pos < 0) return null;
    const before = pos > 0 ? folded[pos - 1] : undefined;
    const after = pos + token.length < folded.length ? folded[pos + token.length] : undefined;
    if (isWordBoundaryChar(before) && isWordBoundaryChar(after)) {
      if (token === "mb" || token === "kb") {
        const prefixSlice = folded.slice(Math.max(0, pos - 12), pos);
        const suffixSlice = folded.slice(pos + token.length, pos + token.length + 4);
        if (STORAGE_UNIT_BEFORE_RE.test(prefixSlice) || /^\/s|^ps/i.test(suffixSlice)) {
          idx = pos + token.length;
          continue;
        }
      }
      return { start: pos, end: pos + token.length };
    }
    idx = pos + 1;
  }
  return null;
}

function maskNonAccountSpans(folded: string): string {
  return folded
    .replace(/https?:\/\/\S+/gi, (m) => " ".repeat(m.length))
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, (m) => " ".repeat(m.length))
    .replace(/\b\d{4}[/.-]\d{1,2}[/.-]\d{1,2}\b/g, (m) => " ".repeat(m.length))
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, (m) => " ".repeat(m.length));
}

function isLikelyVnPhoneNumber(digits: string): boolean {
  return /^0(?:3|5|7|8|9)\d{8}$/.test(digits);
}

function extractDetectedAccountNumber(
  rawText: string,
  folded: string,
  bankPos: number,
  bankEnd: number,
): { accountNumber: string; spanStart: number; spanEnd: number } | null {
  const maskedFolded = maskNonAccountSpans(folded);

  const explicitLabelRe =
    /(?:^|[^a-z0-9])(?:stk|so\s*tai\s*khoan|so\s*tk|tai\s*khoan|account\s*(?:no|number)?|acct|계좌번호|계좌)\s*[:=\-#]?\s*([0-9][0-9\s.\-]{4,24}[0-9]|[a-z0-9]{6,20})/gi;
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = explicitLabelRe.exec(maskedFolded)) !== null) {
    const rawCandidate = labelMatch[1] ?? "";
    const spanStart = labelMatch.index + labelMatch[0].length - rawCandidate.length;
    const spanEnd = spanStart + rawCandidate.length;
    const originalSlice = rawText.slice(spanStart, spanEnd);
    const cleaned = sanitizeBankAccountNumber(originalSlice);
    if (cleaned.length >= 6 && cleaned.length <= 20 && /\d/.test(cleaned)) {
      return { accountNumber: cleaned, spanStart, spanEnd };
    }
  }

  const candidateRe = /(?:^|[^a-z0-9])(\d(?:[\s.\-]?\d){5,19})(?=$|[^a-z0-9])/gi;
  let best: { accountNumber: string; spanStart: number; spanEnd: number; distance: number } | null =
    null;
  let m: RegExpExecArray | null;
  while ((m = candidateRe.exec(maskedFolded)) !== null) {
    const rawNum = m[1] ?? "";
    const spanStart = m.index + m[0].length - rawNum.length;
    const spanEnd = spanStart + rawNum.length;
    const digits = rawNum.replace(/\D/g, "");
    if (digits.length < 6 || digits.length > 20) continue;

    const afterSlice = maskedFolded.slice(spanEnd, spanEnd + 10);
    if (
      /^\s*(?:d\b|vnd\b|k\b|tr\b|trieu\b|nghin\b|ngan\b|usd\b|%|mb\b|gb\b|kb\b|kg\b|cm\b|mm\b|pcs\b|ea\b)/i.test(
        afterSlice,
      )
    ) {
      continue;
    }

    const beforeSlice = maskedFolded.slice(Math.max(0, spanStart - 22), spanStart);
    if (isLikelyVnPhoneNumber(digits) && PHONE_PREFIX_HINT_RE.test(beforeSlice)) {
      continue;
    }

    const hasThousandsSep = /^\d{1,3}(?:[.,]\d{3})+$/.test(rawNum.trim());
    if (hasThousandsSep && digits.length <= 9 && digits.endsWith("000")) {
      continue;
    }

    const distance =
      spanStart >= bankEnd
        ? spanStart - bankEnd
        : bankPos >= spanEnd
          ? bankPos - spanEnd
          : 0;
    if (distance > 180) continue;

    if (!best || distance < best.distance) {
      best = { accountNumber: digits, spanStart, spanEnd, distance };
    }
  }

  if (!best) return null;
  return {
    accountNumber: best.accountNumber,
    spanStart: best.spanStart,
    spanEnd: best.spanEnd,
  };
}

function parseCompactVndAmountFromFolded(foldedWithoutAcct: string): number | null {
  const clampAmount = (val: number): number | null => {
    const rounded = Math.round(val);
    if (!Number.isSafeInteger(rounded) || rounded < 1_000 || rounded > 999_999_999_999) {
      return null;
    }
    return rounded;
  };

  const trSplitMatch =
    /(?:^|[^a-z0-9])(\d{1,4})\s*(?:trieu|tr)\s*(\d{1,3})(?=$|[^a-z0-9])/i.exec(foldedWithoutAcct);
  if (trSplitMatch) {
    const major = Number.parseInt(trSplitMatch[1], 10);
    const fracStr = trSplitMatch[2];
    const scale = fracStr.length === 1 ? 100_000 : fracStr.length === 2 ? 10_000 : 1_000;
    const minor = Number.parseInt(fracStr, 10) * scale;
    const parsed = clampAmount(major * 1_000_000 + minor);
    if (parsed !== null) return parsed;
  }

  const trDecMatch =
    /(?:^|[^a-z0-9])(\d{1,4}(?:[.,]\d{1,3})?)\s*(?:trieu|tr)(?=$|[^a-z0-9])/i.exec(
      foldedWithoutAcct,
    );
  if (trDecMatch) {
    const num = Number.parseFloat(trDecMatch[1].replace(",", "."));
    const parsed = clampAmount(num * 1_000_000);
    if (parsed !== null) return parsed;
  }

  const kMatch =
    /(?:^|[^a-z0-9])(\d{1,3}(?:[.,]\d{3})+|\d{1,6}(?:[.,]\d{1,2})?)\s*(?:nghin|ngan|k)(?=$|[^a-z0-9])/i.exec(
      foldedWithoutAcct,
    );
  if (kMatch) {
    const raw = kMatch[1];
    const normalized = /^\d{1,3}(?:[.,]\d{3})+$/.test(raw)
      ? raw.replace(/[.,]/g, "")
      : raw.replace(",", ".");
    const num = Number.parseFloat(normalized);
    const parsed = clampAmount(num * 1_000);
    if (parsed !== null) return parsed;
  }

  const vndMatch =
    /(?:^|[^a-z0-9])(\d{1,3}(?:[.,]\d{3})+|\d{4,12})\s*(?:vnd|d)(?=$|[^a-z0-9])/i.exec(
      foldedWithoutAcct,
    );
  if (vndMatch) {
    const digits = vndMatch[1].replace(/[^\d]/g, "");
    const parsed = clampAmount(Number.parseInt(digits, 10));
    if (parsed !== null) return parsed;
  }

  const labeledAmountMatch =
    /(?:^|[^a-z0-9])(?:so\s*tien|tien|amount|금액)\s*[:=\-]\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,12})(?=$|[^a-z0-9])/i.exec(
      foldedWithoutAcct,
    );
  if (labeledAmountMatch) {
    const digits = labeledAmountMatch[1].replace(/[^\d]/g, "");
    const parsed = clampAmount(Number.parseInt(digits, 10));
    if (parsed !== null) return parsed;
  }

  return null;
}

function extractDetectedAccountHolder(rawText: string): string {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const foldedLine = stripViDiacriticsAscii(line);
    const labeled =
      /^(?:[•\-*]\s*)?(?:chu\s*tai\s*khoan|chu\s*tk|ten\s*chu\s*tk|ten\s*tk|account\s*name|holder|예금주)\s*[:=\-]\s*(.+)$/i.exec(
        foldedLine,
      );
    if (labeled) {
      const colonIdx = line.indexOf(":");
      const value = (colonIdx >= 0 ? line.slice(colonIdx + 1) : labeled[1]).trim();
      if (value && value.length <= 60 && !/\d{5,}/.test(value)) {
        return value;
      }
    }
  }
  for (const line of lines) {
    const clean = line.replace(/^[•\-*]\s*/, "").trim();
    if (clean.length < 5 || clean.length > 44) continue;
    if (/\d/.test(clean) || /https?:\/\//i.test(clean) || /[:@#/.]/.test(clean)) continue;
    const words = clean.split(/\s+/);
    if (words.length < 2 || words.length > 5) continue;
    if (clean === clean.toUpperCase() && /^[A-ZÀ-Ỹ\s]+$/.test(clean)) {
      const foldedClean = stripViDiacriticsAscii(clean).toLowerCase();
      const isBankName = VIETNAM_BANKS.some(
        (b) =>
          stripViDiacriticsAscii(b.shortName).toLowerCase() === foldedClean ||
          b.code.toLowerCase() === foldedClean,
      );
      if (!isBankName) {
        return clean;
      }
    }
  }
  return "";
}

function extractDetectedMemo(rawText: string): string {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const foldedLine = stripViDiacriticsAscii(line);
    const labeled =
      /^(?:[•\-*]\s*)?(?:noi\s*dung(?:\s*ck|\s*chuyen\s*khoan)?|nd(?:\s*ck)?|memo|loi\s*nhan|메모)\s*[:=\-]\s*(.+)$/i.exec(
        foldedLine,
      );
    if (labeled) {
      const colonIdx = line.indexOf(":");
      const value = (colonIdx >= 0 ? line.slice(colonIdx + 1) : labeled[1]).trim();
      if (value) {
        return value.slice(0, 50);
      }
    }
  }
  return "";
}

export function detectBankTransferInText(
  raw: string | null | undefined,
): DetectedBankTransfer | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 8) return null;
  const sample = trimmed.length > 1500 ? trimmed.slice(0, 1500) : trimmed;
  if (/http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d{4,5}\/s\/[0-9a-f]{16,64}/i.test(sample)) {
    return null;
  }

  const folded = stripViDiacriticsAscii(sample).toLowerCase();
  const hasBankContext = BANK_CONTEXT_HINT_RE.test(folded);

  let matchedBank: { bank: BankDirectoryItem; start: number; end: number } | null = null;
  for (const entry of BANK_TOKEN_INDEX) {
    const found = findTokenMatch(folded, entry.token);
    if (!found) continue;
    if (entry.requiresContext && !hasBankContext) {
      const windowStart = Math.max(0, found.start - 26);
      const windowEnd = Math.min(folded.length, found.end + 26);
      const nearby = folded.slice(windowStart, windowEnd);
      const hasAdjacentLongDigits = /\d{7,16}/.test(nearby);
      if (!hasAdjacentLongDigits) {
        continue;
      }
      if (entry.token === "mb" || entry.token === "kb" || entry.token === "cake") {
        continue;
      }
    }
    matchedBank = { bank: entry.bank, start: found.start, end: found.end };
    break;
  }
  if (!matchedBank) return null;

  const acct = extractDetectedAccountNumber(sample, folded, matchedBank.start, matchedBank.end);
  if (!acct) return null;

  const foldedWithoutAcct =
    folded.slice(0, acct.spanStart) +
    " ".repeat(Math.max(0, acct.spanEnd - acct.spanStart)) +
    folded.slice(acct.spanEnd);
  const amountVnd = parseCompactVndAmountFromFolded(maskNonAccountSpans(foldedWithoutAcct));
  const accountHolder = extractDetectedAccountHolder(sample);
  const description = extractDetectedMemo(sample);

  return {
    bank: matchedBank.bank,
    accountNumber: acct.accountNumber,
    accountHolder,
    amountVnd,
    description,
  };
}
