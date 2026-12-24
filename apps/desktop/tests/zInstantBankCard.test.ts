import assert from "node:assert/strict";
import test from "node:test";
import {
  extractBankCardFromZInstant,
  mergeZInstantHydratedContent,
} from "../src/utils/specialCards.ts";
import type { ZInstantPayload } from "../src/types.ts";

test("extractBankCardFromZInstant parses Woori Bank screenshot payload cleanly without boilerplate", () => {
  const payload: ZInstantPayload = {
    title: "",
    message: [
      "970457",
      "Ngân hàng Woori Bank",
      "100302007466",
      "Quét để chuyển khoản nhanh",
      "Scan to transfer money",
      "Bấm để chuyển khoản nhanh",
      "Press to transfer money quickly",
      "Chuyển khoản",
      "Transfer money",
      "Lưu tài khoản",
      "Save bank account",
      "[Tài khoản ngân hàng]",
    ].join("\n"),
    cta: "",
    href: "",
    icon: "",
    thumb: "",
    buttons: [],
  };
  const view = mergeZInstantHydratedContent(payload, null, "Mở");
  const card = extractBankCardFromZInstant(payload, view, payload.message);
  assert.ok(card);
  assert.equal(card.bankBin, "970457");
  assert.equal(card.bankCode, "WVN");
  assert.equal(card.bankShortName, "Woori Bank");
  assert.equal(card.accountNumber, "100302007466");
  assert.equal(card.accountHolder, "");
  assert.ok(card.bank);
});

test("extractBankCardFromZInstant reads structured bundle_data including holder and amount", () => {
  const payload: ZInstantPayload = {
    title: "",
    message: "[Tài khoản ngân hàng]",
    cta: "",
    href: "",
    icon: "",
    thumb: "",
    buttons: [],
    bundle_data: {
      bankBin: "970436",
      bankName: "Vietcombank",
      accountNumber: "0011001234567",
      accountName: "NGUYEN VAN A",
      amount: 250000,
      description: "Thanh toan don hang",
    },
  };
  const view = mergeZInstantHydratedContent(payload, null, "Mở");
  const card = extractBankCardFromZInstant(payload, view);
  assert.ok(card);
  assert.equal(card.bankBin, "970436");
  assert.equal(card.bankCode, "VCB");
  assert.equal(card.accountNumber, "0011001234567");
  assert.equal(card.accountHolder, "NGUYEN VAN A");
  assert.equal(card.amountVnd, 250000);
  assert.equal(card.description, "Thanh toan don hang");
});

test("extractBankCardFromZInstant ignores regular ZNS notification cards", () => {
  const payload: ZInstantPayload = {
    title: "Thông báo đơn hàng #12345678",
    message: "Đơn hàng của bạn đang được vận chuyển.",
    cta: "Xem chi tiết",
    href: "https://example.com/order",
    icon: "",
    thumb: "",
    buttons: [],
    rows: [{ label: "Mã vận đơn", value: "9876543210" }],
  };
  const view = mergeZInstantHydratedContent(payload, null, "Mở");
  assert.equal(extractBankCardFromZInstant(payload, view), null);
});
