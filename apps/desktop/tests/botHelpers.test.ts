import { test } from "node:test";
import assert from "node:assert/strict";
import {
  botActionMeta,
  botCanApprove,
  botEmergencyAction,
  commitBotModelDraft,
  botAiOwner,
  sameBotService,
  matchedMemory,
  pageWindow,
  filterContactMemories,
  filterTopicMemories,
  formatMinutesLeft,
  roleBadgeAccent,
} from "../src/features/bot/domain/botHelpers.ts";

test("filterContactMemories matches Vietnamese names accent-insensitively and sorts newest first", () => {
  const rows = [
    {
      senderId: "u1",
      displayName: "Nguyễn Văn Hùng",
      alias: "A Hùng",
      addressingStyle: "Anh / Em",
      tone: "thân mật",
      interests: "SMT",
      notes: "",
      source: "seeded_primary",
      messageCount: 10,
      updatedTs: 100,
    },
    {
      senderId: "u2",
      displayName: "Trần Thị Lan",
      alias: "Chị Lan CSKH",
      addressingStyle: "Chị / Em",
      tone: "lịch sự",
      interests: "đơn hàng",
      notes: "",
      source: "learned",
      messageCount: 5,
      updatedTs: 200,
    },
  ];

  const all = filterContactMemories(rows, "");
  assert.equal(all[0].senderId, "u2");
  const hits = filterContactMemories(rows, "hung");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].senderId, "u1");
});

test("filterTopicMemories filters strictly by thread content and role/action metadata resolve", () => {
  const topics = [
    {
      threadId: "g1",
      threadTitle: "Nhóm Kế hoạch",
      summary: "Kiểm tra tồn kho và đơn hàng mới",
      openItems: "Báo giá tuần này",
      facts: "",
      source: "seeded_primary",
      messageCount: 25,
      updatedTs: 500,
    },
  ];
  assert.equal(filterTopicMemories(topics, "bao gia").length, 1);
  assert.equal(filterTopicMemories(topics, "không khớp").length, 0);
  assert.equal(roleBadgeAccent("sales_cskh").label, "CSKH & Bán hàng");
  assert.equal(botActionMeta("handoff", "sent").label, "Chuyển người thật");
  assert.equal(formatMinutesLeft(600_000, 120_000), 8);
});

test("approval requires the assigned connected profile and a running bot", () => {
  const cfg = {enabled: true, emergencyStopped: false, profileKey: "A"};
  const owner = {key: "A", signedIn: true, active: false, connected: true};
  assert.ok(botCanApprove(cfg, owner));
  assert.ok(!botCanApprove(cfg, {...owner, key: "B"}));
  assert.ok(!botCanApprove({...cfg, emergencyStopped: true}, owner));
  assert.ok(!botCanApprove(cfg, {...owner, connected: false}));
  assert.ok(!botCanApprove({...cfg, enabled: false}, owner));
});

test("thread and source pages expose the whole roster and clamp after filtering", () => {
  const rows = Array.from({length: 737}, (_, i) => i);
  const pages = pageWindow(rows, 0).pages;
  assert.deepEqual(Array.from({length: pages}, (_, i) => pageWindow(rows,i).items).flat(),rows);
  assert.deepEqual(pageWindow([1],12).items,[1]);
  assert.deepEqual(pageWindow([],0).items,[]);
});

test("memory coverage uses exact IDs, and group IDs cannot count as DM contacts", () => {
  assert.deepEqual(matchedMemory(["x","y","z"], ["x","other"], [
    {id:"x",kind:"group"}, {id:"y",kind:"direct"}
  ]), {contacts:1, topics:1});
});

test("AI source is explicit and status from an earlier owner or provider is ignored", () => {
  const shared = { profileKey: "B", aiSourceKey: "A" };
  const status = { profileKey: "B", sourceKey: "A" };
  assert.equal(botAiOwner({ profileKey: "B" }), "B");
  assert.equal(botAiOwner(shared), "A");
  assert.ok(sameBotService(shared, status));
  assert.ok(!sameBotService({ ...shared, profileKey: "C" }, status));
  assert.ok(!sameBotService({ ...shared, aiSourceKey: "" }, status));
  assert.ok(!sameBotService({ profileKey: "" }, { profileKey: "", sourceKey: "" }));
});

test("a blur save cannot swallow the emergency click or allow a premature resume", () => {
  assert.equal(botEmergencyAction(false, true, false), "stop");
  assert.equal(botEmergencyAction(true, true, false), null);
  assert.equal(botEmergencyAction(true, false, false), "resume");
  assert.equal(botEmergencyAction(false, true, true), "cancel");
  assert.equal(botEmergencyAction(true, true, true), "cancel");
});

test("model fields show the committed value after a rejected save or normalization", async () => {
  for (const previous of ["", "old"]) {
    let saved = previous;
    let draft: string | null = " new ";
    const clear = () => { draft = null; };
    await commitBotModelDraft(draft, saved, async (model) => {
      assert.equal(model, "new");
      return false;
    }, clear);
    assert.equal(draft ?? saved, previous);

    draft = " custom ";
    await commitBotModelDraft(draft, saved, async (model) => {
      saved = model.toUpperCase();
      return true;
    }, clear);
    assert.equal(draft ?? saved, "CUSTOM");
    draft = " CUSTOM ";
    await commitBotModelDraft(draft, saved, async () => assert.fail("unchanged"), clear);
    assert.equal(draft, null);
  }
});
