import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeZInstantHydratedContent,
  parseZInstantPayload,
} from "../src/utils/specialCards.ts";

test("parseZInstantPayload extracts data_url, structured rows, blocks, and bundle_data safely", () => {
  const payload = {
    title: "Biến động số dư",
    message: "Thông báo giao dịch mới",
    cta: "Xem chi tiết",
    href: "https://zalo.me/detail",
    icon: "https://res-zalo.zadn.vn/icon.png",
    thumb: "",
    buttons: [{ title: "Mở ứng dụng", href: "https://zalo.me/app" }],
    data_url: "https://zinst-stc.zadn.vn/static/tmp/17123/msg.html",
    checksum: "5789963fe67ed30f5d2481b4c3901a83",
    template_id: "templateId=17123",
    blocks: ["Đoạn 1", "Đoạn 2"],
    rows: [
      { label: "Số tiền", value: "+5.000.000 VND" },
      { label: "Mã GD", value: "FT001" },
    ],
    bundle_data: { customer: "An" },
  };
  const parsed = parseZInstantPayload(`teza-zinstant:${JSON.stringify(payload)}`);
  assert.ok(parsed);
  assert.equal(parsed.data_url, "https://zinst-stc.zadn.vn/static/tmp/17123/msg.html");
  assert.equal(parsed.checksum, "5789963fe67ed30f5d2481b4c3901a83");
  assert.equal(parsed.rows?.length, 2);
  assert.equal(parsed.blocks?.length, 2);
  assert.deepEqual(parsed.bundle_data, { customer: "An" });

  // Reject javascript: data_url
  const bad = parseZInstantPayload(
    `teza-zinstant:${JSON.stringify({
      title: "Test",
      message: "Hi",
      cta: "",
      href: "javascript:alert(1)",
      icon: "",
      thumb: "",
      buttons: [],
      data_url: "javascript:alert(2)",
    })}`,
  );
  assert.ok(bad);
  assert.equal(bad.href, "");
  assert.equal(bad.data_url, undefined);
});

test("mergeZInstantHydratedContent merges remote full text, rows, images, and deduplicates stub", () => {
  const base = parseZInstantPayload(
    `teza-zinstant:${JSON.stringify({
      title: "",
      message: "Thông báo bảo trì",
      cta: "",
      href: "",
      icon: "https://res-zalo.zadn.vn/icon.png",
      thumb: "",
      buttons: [],
      data_url: "https://zinst-stc.zadn.vn/static/tmp/1/a.html",
    })}`,
  );
  assert.ok(base);
  const merged = mergeZInstantHydratedContent(
    base,
    {
      title: "Thông báo bảo trì hệ thống",
      blocks: [
        "Thông báo bảo trì định kỳ từ 00:00 đến 02:00 ngày 08/12/2026.",
        "Toàn bộ dịch vụ sẽ tự động hoạt động bình thường trở lại sau khung giờ này.",
      ],
      rows: [
        { label: "Thời gian", value: "00:00 - 02:00" },
        { label: "Phạm vi", value: "Toàn hệ thống" },
      ],
      images: [
        "https://res-zalo.zadn.vn/icon.png", // should skip duplicate icon
        "https://res-zalo.zadn.vn/banner.jpg",
      ],
      buttons: [{ title: "Xem hướng dẫn", href: "https://zalo.me/help" }],
      full_text: "Thông báo bảo trì định kỳ...",
    },
    "Xem chi tiết",
  );
  assert.equal(merged.title, "Thông báo bảo trì hệ thống");
  assert.equal(merged.paragraphs.length, 2);
  assert.ok(merged.paragraphs[0].includes("00:00 đến 02:00"));
  assert.equal(merged.rows.length, 2);
  assert.deepEqual(merged.bannerImages, ["https://res-zalo.zadn.vn/banner.jpg"]);
  assert.equal(merged.actions.length, 1);
  assert.ok(merged.copyText.includes("Thời gian: 00:00 - 02:00"));
});
