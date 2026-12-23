import assert from "node:assert/strict";
import test from "node:test";
import {
  buildInternetP2pChatMessage,
  formatP2pTransportLabel,
  parseInternetP2pCardMessage,
} from "../src/utils/internetP2pCard.ts";

const SAMPLE_TICKET = `teza-p2p://v1/${"eyJ2IjoxLCJ0b2tlbiI6ImFiY2QifQ".repeat(2)}`;

test("buildInternetP2pChatMessage and parseInternetP2pCardMessage round-trip", () => {
  const msg = buildInternetP2pChatMessage({
    title: "Video du lich.mp4",
    totalFiles: 3,
    totalBytes: 105 * 1024 * 1024,
    ticket: SAMPLE_TICKET,
    hasPin: true,
  });
  const parsed = parseInternetP2pCardMessage(msg);
  assert.ok(parsed);
  assert.equal(parsed.ticket, SAMPLE_TICKET);
  assert.equal(parsed.title, "Video du lich.mp4");
  assert.equal(parsed.fileCount, 3);
  assert.equal(parsed.sizeLabel, "105.00 MB");
  assert.equal(parsed.hasPin, true);
});

test("parseInternetP2pCardMessage supports single file without PIN and bare ticket", () => {
  const msg = buildInternetP2pChatMessage({
    title: "archive.zip",
    totalFiles: 1,
    totalBytes: 512 * 1024,
    ticket: SAMPLE_TICKET,
    hasPin: false,
  });
  const parsed = parseInternetP2pCardMessage(msg);
  assert.ok(parsed);
  assert.equal(parsed.title, "archive.zip");
  assert.equal(parsed.fileCount, 1);
  assert.equal(parsed.hasPin, false);

  const bare = parseInternetP2pCardMessage(SAMPLE_TICKET);
  assert.ok(bare);
  assert.equal(bare.ticket, SAMPLE_TICKET);
  assert.equal(bare.hasPin, false);
});

test("parseInternetP2pCardMessage rejects unrelated or malformed messages", () => {
  assert.equal(parseInternetP2pCardMessage(""), null);
  assert.equal(parseInternetP2pCardMessage("hello world"), null);
  assert.equal(parseInternetP2pCardMessage("teza-p2p://v1/short"), null);
  assert.equal(parseInternetP2pCardMessage(`check this random note ${SAMPLE_TICKET}`), null);
});

test("formatP2pTransportLabel localizes known transports", () => {
  assert.equal(formatP2pTransportLabel("direct", "vi"), "Direct P2P");
  assert.equal(formatP2pTransportLabel("pipe_relay", "vi"), "Relay E2EE 4L");
  assert.equal(formatP2pTransportLabel("pipe_relay", "en"), "E2EE Relay 4L");
  assert.equal(formatP2pTransportLabel("relay", "ko"), "Iroh Relay");
  assert.equal(formatP2pTransportLabel("mixed", "en"), "Hybrid P2P");
});
