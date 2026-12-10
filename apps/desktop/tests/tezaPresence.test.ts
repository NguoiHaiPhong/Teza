import test from "node:test";
import assert from "node:assert/strict";
import {
  applyTezaClientIdWatermark,
  type CliWatermarkTracker,
  hasTezaClientIdWatermark,
  mergeLanPeersIntoPassive,
  observeMessagesForTezaPeers,
  type PassiveTezaPeerRecord,
  resolveTezaPeerStatus,
  TEZA_CLIENT_ID_MOD,
  TEZA_CLIENT_ID_TAG,
} from "../src/utils/tezaPresence.ts";
import { generateStableClientId } from "../src/utils/outboxState.ts";
import { getSenderNameColor, SENDER_NAME_COLOR_COUNT } from "../src/utils/threadState.ts";

test("getSenderNameColor returns deterministic theme-aware palette variables and handles empty input", () => {
  assert.equal(getSenderNameColor("", ""), "var(--accent)");
  assert.equal(getSenderNameColor(null, null), "var(--accent)");

  const c1 = getSenderNameColor("3948477506211801984", "An");
  const c2 = getSenderNameColor("3948477506211801984", "An (renamed)");
  assert.equal(c1, c2);
  assert.match(c1, /^var\(--sender-color-[0-9]\)$/);

  const seen = new Set<string>();
  for (let i = 0; i < 60; i += 1) {
    seen.add(getSenderNameColor(`uid-${100000 + i}`));
  }
  assert.equal(seen.size, SENDER_NAME_COLOR_COUNT);
});

test("applyTezaClientIdWatermark and generateStableClientId align cleanly and respect opt-out", () => {
  const base = 1_796_870_000_000;
  const tagged = applyTezaClientIdWatermark(base, true);
  assert.ok(tagged >= base && tagged < base + TEZA_CLIENT_ID_MOD);
  assert.equal(tagged % TEZA_CLIENT_ID_MOD, TEZA_CLIENT_ID_TAG);
  assert.equal(hasTezaClientIdWatermark(String(tagged)), true);

  // Disabled opt-out never emits the watermark residue
  const untagged = applyTezaClientIdWatermark(tagged, false);
  assert.equal(untagged, tagged + 1);
  assert.equal(hasTezaClientIdWatermark(String(untagged)), false);

  // Reject malformed / short IDs
  assert.equal(hasTezaClientIdWatermark(""), false);
  assert.equal(hasTezaClientIdWatermark("577"), false);
  assert.equal(hasTezaClientIdWatermark("123456789012a"), false);

  // generateStableClientId keeps monotonicity and obeys watermark option
  const idA = generateStableClientId(1_850_000_000_000, { watermark: true });
  const idB = generateStableClientId(1_850_000_000_000, { watermark: true });
  const idC = generateStableClientId(1_850_000_000_000, { watermark: false });
  assert.ok(idB > idA);
  assert.ok(idC > idB);
  assert.equal(hasTezaClientIdWatermark(String(idA)), true);
  assert.equal(hasTezaClientIdWatermark(String(idB)), true);
  assert.equal(hasTezaClientIdWatermark(String(idC)), false);
});

test("observeMessagesForTezaPeers confirms explicit Teza signals immediately and requires >=2 cli_msg_id hits in recent window", () => {
  const ownUid = "1943001684283423421";
  const tracker: CliWatermarkTracker = new Map();
  let peers: Record<string, PassiveTezaPeerRecord> = {};

  const tag1 = String(applyTezaClientIdWatermark(1_796_870_001_000, true));
  const tag2 = String(applyTezaClientIdWatermark(1_796_870_010_000, true));
  const plain1 = String(applyTezaClientIdWatermark(1_796_870_002_000, false));

  // 1) Explicit signatures confirm immediately on first message (BUZZ, XML table, MiniApp)
  const res1 = observeMessagesForTezaPeers(
    [
      {
        msg_id: "m-self",
        cli_msg_id: tag1,
        sender_id: ownUid,
        text: "⚡ BUZZ!",
        attachment_name: null,
        ts: 1_796_870_000_001,
        is_outgoing: true,
        is_recalled: false,
      },
      {
        msg_id: "m-buzz",
        cli_msg_id: plain1,
        sender_id: "20001",
        text: "⚡ BUZZ!",
        attachment_name: null,
        ts: 1_796_870_000_100,
        is_outgoing: false,
        is_recalled: false,
      },
      {
        msg_id: "m-xml",
        cli_msg_id: plain1,
        sender_id: "20002",
        text: "Bang_Excel_20261210_090000.xml",
        attachment_name: "Bang_Excel_20261210_090000.xml",
        ts: 1_796_870_000_200,
        is_outgoing: false,
        is_recalled: false,
      },
      {
        msg_id: "m-app",
        cli_msg_id: plain1,
        sender_id: "20003",
        text: "[TezaApp|v1|vn.teza.bulletin-board|put|posts|r1|e1|1796870000300] {}\nThông báo",
        attachment_name: null,
        ts: 1_796_870_000_300,
        is_outgoing: false,
        is_recalled: false,
      },
      // Single watermarked message from 20004 must NOT falsely confirm yet
      {
        msg_id: "m-wm-1",
        cli_msg_id: tag1,
        sender_id: "20004",
        text: "chào bạn",
        attachment_name: null,
        ts: 1_796_870_001_000,
        is_outgoing: false,
        is_recalled: false,
      },
    ],
    ownUid,
    peers,
    tracker,
  );
  assert.equal(res1.changed, true);
  peers = res1.peers;
  assert.equal(peers[ownUid], undefined);
  assert.equal(peers["20001"]?.source, "buzz");
  assert.equal(peers["20002"]?.source, "xml");
  assert.equal(peers["20003"]?.source, "miniapp");
  assert.equal(peers["20004"], undefined);

  // Duplicate delivery of m-wm-1 still does not falsely confirm
  const resDup = observeMessagesForTezaPeers(
    [
      {
        msg_id: "m-wm-1",
        cli_msg_id: tag1,
        sender_id: "20004",
        text: "chào bạn",
        attachment_name: null,
        ts: 1_796_870_001_000,
        is_outgoing: false,
        is_recalled: false,
      },
    ],
    ownUid,
    peers,
    tracker,
  );
  assert.equal(resDup.changed, false);
  assert.equal(peers["20004"], undefined);

  // 2nd distinct watermarked message from 20004 confirms Teza via client_id
  const res2 = observeMessagesForTezaPeers(
    [
      {
        msg_id: "m-wm-2",
        cli_msg_id: tag2,
        sender_id: "20004",
        text: "ok nhé",
        attachment_name: null,
        ts: 1_796_870_010_000,
        is_outgoing: false,
        is_recalled: false,
      },
    ],
    ownUid,
    peers,
    tracker,
  );
  assert.equal(res2.changed, true);
  peers = res2.peers;
  assert.equal(peers["20004"]?.source, "client_id");
  assert.equal(peers["20004"]?.lastSeenTs, 1_796_870_010_000);
});

test("LAN peers take priority as lan_online and remain remembered as passive_seen after leaving LAN", () => {
  const ownUid = "1943001684283423421";
  const lanList = [
    { uid: ownUid, app_version: "0.14.12", last_seen_ts: 1_796_870_100_000 },
    { uid: "30001", app_version: "0.14.12", last_seen_ts: 1_796_870_100_000 },
  ];
  const merged = mergeLanPeersIntoPassive(lanList, ownUid, {});
  assert.equal(merged.changed, true);
  assert.equal(merged.peers[ownUid], undefined);
  assert.equal(merged.peers["30001"]?.source, "lan");

  const lanMap = { "30001": lanList[1] };
  const onlineStatus = resolveTezaPeerStatus("30001", lanMap, merged.peers);
  assert.equal(onlineStatus?.mode, "lan_online");
  assert.equal(onlineStatus?.appVersion, "0.14.12");

  // Peer leaves LAN -> still remembered passively
  const offlineStatus = resolveTezaPeerStatus("30001", {}, merged.peers);
  assert.equal(offlineStatus?.mode, "passive_seen");
  assert.equal(offlineStatus?.source, "lan");
  assert.equal(offlineStatus?.appVersion, "0.14.12");
});
