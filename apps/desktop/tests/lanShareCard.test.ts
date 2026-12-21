import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLanShareChatMessage,
  formatLanBytes,
  parseLanShareCardMessage,
} from "../src/utils/lanShareCard.ts";

test("buildLanShareChatMessage and parseLanShareCardMessage roundtrip single and multi-file cards", () => {
  const msgSingle = buildLanShareChatMessage({
    title: "BaoCao_2026.xlsx",
    totalFiles: 1,
    totalBytes: 52_428_800,
    url: "http://192.168.1.45:54321/s/0123456789abcdef0123456789abcdef",
    hasPin: false,
  });
  const parsedSingle = parseLanShareCardMessage(msgSingle);
  assert.ok(parsedSingle);
  assert.equal(parsedSingle.title, "BaoCao_2026.xlsx");
  assert.equal(parsedSingle.sizeLabel, "50.00 MB");
  assert.equal(parsedSingle.fileCount, 1);
  assert.equal(parsedSingle.hasPin, false);
  assert.equal(parsedSingle.hostIp, "192.168.1.45");
  assert.equal(parsedSingle.port, 54321);

  const msgMulti = buildLanShareChatMessage({
    title: "ThuMucDuAn",
    totalFiles: 14,
    totalBytes: 2 * 1024 * 1024 * 1024,
    url: "http://10.20.30.40:49152/s/abcdef0123456789abcdef0123456789",
    hasPin: true,
  });
  const parsedMulti = parseLanShareCardMessage(msgMulti);
  assert.ok(parsedMulti);
  assert.equal(parsedMulti.title, "ThuMucDuAn");
  assert.equal(parsedMulti.sizeLabel, "2.00 GB");
  assert.equal(parsedMulti.fileCount, 14);
  assert.equal(parsedMulti.hasPin, true);
  assert.equal(parsedMulti.url, "http://10.20.30.40:49152/s/abcdef0123456789abcdef0123456789");
});

test("parseLanShareCardMessage rejects non-private IPs, malformed ports, and ordinary chat links", () => {
  const publicIpMsg = [
    "📡 Chia sẻ tệp qua mạng LAN (Teza)",
    "📦 Evil.zip • 10 MB",
    "🔗 http://8.8.8.8:54321/s/0123456789abcdef0123456789abcdef",
  ].join("\n");
  assert.equal(parseLanShareCardMessage(publicIpMsg), null);

  const metadataIpMsg = [
    "📡 Chia sẻ tệp qua mạng LAN (Teza)",
    "📦 Meta • 1 KB",
    "🔗 http://169.254.169.254:8080/s/0123456789abcdef0123456789abcdef",
  ].join("\n");
  assert.equal(parseLanShareCardMessage(metadataIpMsg), null);

  assert.equal(
    parseLanShareCardMessage("Xem link http://192.168.1.1:8080/home nha"),
    null,
  );
  assert.equal(formatLanBytes(0), "0 B");
  assert.equal(formatLanBytes(1536), "1.5 KB");
});
