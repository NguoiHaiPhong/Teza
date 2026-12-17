import test from "node:test";
import assert from "node:assert/strict";
import { generateQrMatrix, generateQrSvg } from "../src/utils/qrSvg.ts";
import {
  buildVietQrPayload,
  computeCrc16CcittFalse,
  findBankByBin,
  formatBankAccountDisplay,
  formatBankTransferText,
  formatVndNumber,
  parseVndAmountInput,
  sanitizeBankAccountNumber,
  sanitizeVietQrMemo,
  searchVietnamBanks,
  VIETNAM_BANKS,
} from "../src/utils/vietQr.ts";

test("computeCrc16CcittFalse matches standard check value for 123456789", () => {
  assert.equal(computeCrc16CcittFalse("123456789"), "29B1");
});

test("VIETNAM_BANKS has unique valid 6-digit BINs and lookup works", () => {
  assert.ok(VIETNAM_BANKS.length >= 50);
  const seen = new Set<string>();
  for (const bank of VIETNAM_BANKS) {
    assert.match(bank.bin, /^\d{6}$/);
    assert.equal(seen.has(bank.bin), false, `duplicate BIN ${bank.bin}`);
    seen.add(bank.bin);
  }
  assert.equal(findBankByBin("970436")?.code, "VCB");
  assert.equal(findBankByBin("970422")?.code, "MB");
  assert.equal(findBankByBin("000000"), undefined);
});

test("searchVietnamBanks matches by code, BIN, alias, and Vietnamese diacritic-stripped name", () => {
  assert.equal(searchVietnamBanks("vcb")[0]?.bin, "970436");
  assert.equal(searchVietnamBanks("970407")[0]?.code, "TCB");
  assert.ok(searchVietnamBanks("quan doi").some((b) => b.code === "MB"));
  assert.ok(searchVietnamBanks("lienviet").some((b) => b.code === "LPB"));
  assert.equal(searchVietnamBanks("").length, VIETNAM_BANKS.length);
});

test("buildVietQrPayload generates valid static NAPAS EMVCo QR payload", () => {
  const payload = buildVietQrPayload({
    bankBin: "970436",
    accountNumber: "0123-4567 89",
  });
  assert.ok(payload.startsWith("000201010211"));
  assert.ok(payload.includes("0010A000000727"));
  assert.ok(payload.includes("000697043601100123456789"));
  assert.ok(payload.includes("0208QRIBFTTA"));
  assert.ok(payload.includes("53037045802VN"));

  const withoutCrc = payload.slice(0, -4);
  const crc = payload.slice(-4);
  assert.ok(withoutCrc.endsWith("6304"));
  assert.equal(crc, computeCrc16CcittFalse(withoutCrc));
});

test("buildVietQrPayload generates valid dynamic VietQR with amount and ASCII-normalized memo", () => {
  const payload = buildVietQrPayload({
    bankBin: "970422",
    accountNumber: "9988776655",
    amountVnd: 250000,
    description: "Thanh toán đơn hàng #123 - Đường Lê Lợi",
  });
  assert.ok(payload.startsWith("000201010212"));
  assert.ok(payload.includes("5406250000"));
  assert.ok(payload.includes("5802VN"));
  assert.ok(payload.includes("62"));
  assert.ok(payload.includes("Thanh toan don hang 123 - Duong Le Loi"));

  const withoutCrc = payload.slice(0, -4);
  const crc = payload.slice(-4);
  assert.equal(crc, computeCrc16CcittFalse(withoutCrc));
});

test("buildVietQrPayload rejects invalid BIN or blank account number", () => {
  assert.throws(() => buildVietQrPayload({ bankBin: "12345", accountNumber: "123456" }));
  assert.throws(() => buildVietQrPayload({ bankBin: "970436", accountNumber: "   ---   " }));
});

test("generateQrMatrix and generateQrSvg encode compact, Version 9, and max-length Version 10 VietQR payloads", () => {
  const shortPayload = buildVietQrPayload({
    bankBin: "970436",
    accountNumber: "1234567890",
  });
  const shortMatrix = generateQrMatrix(shortPayload);
  assert.ok(shortMatrix.length >= 29);
  assert.equal(shortMatrix.length, shortMatrix[0].length);

  const mediumPayload = buildVietQrPayload({
    bankBin: "970436",
    accountNumber: "1234567890123456",
    amountVnd: 250_000,
    description: "Thanh toan don hang thang 12 nam 2026 tai HCM",
  });
  assert.ok(mediumPayload.length > 152 && mediumPayload.length <= 180);
  const mediumMatrix = generateQrMatrix(mediumPayload);
  assert.equal(mediumMatrix.length, 53);

  const longPayload = buildVietQrPayload({
    bankBin: "970436",
    accountNumber: "12345678901234567890123456789012",
    amountVnd: 999_999_999_999,
    description: "Thanh toan hop dong dich vu doanh nghiep thang 12 nam 2026",
  });
  assert.ok(longPayload.length > 180 && longPayload.length <= 213);
  const longMatrix = generateQrMatrix(longPayload);
  assert.equal(longMatrix.length, 57);
  assert.equal(longMatrix.length, longMatrix[0].length);

  const svg = generateQrSvg(longPayload, 184);
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.endsWith("</svg>"));
});

test("sanitizers and formatters handle account numbers, amounts, memos, and locales", () => {
  assert.equal(sanitizeBankAccountNumber(" 0123-4567_89.01 "), "012345678901");
  assert.equal(formatBankAccountDisplay("012345678901"), "0123 4567 8901");
  assert.equal(formatBankAccountDisplay("ABC123"), "ABC123");
  assert.equal(sanitizeVietQrMemo("Đóng tiền ăn trưa!!   12/12"), "Dong tien an trua 12/12");
  assert.equal(parseVndAmountInput("1.500.000 đ"), 1500000);
  assert.equal(parseVndAmountInput("0"), null);
  assert.equal(formatVndNumber(1500000), "1.500.000");

  const viText = formatBankTransferText({
    bankShortName: "Vietcombank",
    bankCode: "VCB",
    accountNumber: "0123456789",
    accountHolder: "nguyen van a",
    amountVnd: 150000,
    description: "Tien cafe",
    lang: "vi",
  });
  assert.ok(viText.includes("Vietcombank (VCB)"));
  assert.ok(viText.includes("0123456789"));
  assert.ok(viText.includes("NGUYEN VAN A"));
  assert.ok(viText.includes("150.000 đ"));
  assert.ok(viText.includes("Tien cafe"));

  const enText = formatBankTransferText({
    bankShortName: "ACB",
    bankCode: "ACB",
    accountNumber: "987654321",
    accountHolder: "TRAN B",
    lang: "en",
  });
  assert.ok(enText.includes("Bank: ACB"));
  assert.equal(enText.includes("(ACB)"), false);

  const koText = formatBankTransferText({
    bankShortName: "Shinhan Bank",
    bankCode: "SHBVN",
    accountNumber: "110220330",
    accountHolder: "KIM C",
    amountVnd: 500000,
    lang: "ko",
  });
  assert.ok(koText.includes("계좌 이체 정보"));
  assert.ok(koText.includes("500.000 VND"));
});
