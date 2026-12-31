import { test } from "node:test";
import assert from "node:assert/strict";
import {
  botActionMeta,
  senderChoices,
  botCanApprove,
  botEmergencyAction,
  botModelSuggestions,
  commitBotModelDraft,
  botAiOwner,
  sameBotService,
  matchedMemory,
  pageWindow,
  filterBotThreadAssignments,
  filterContactMemories,
  filterTopicMemories,
  formatMinutesLeft,
  resolvePausedThreadLabel,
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
  assert.equal(roleBadgeAccent("auto").label, "Tự động linh hoạt");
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

test("filterBotThreadAssignments supports group, direct, enabled, and Vietnamese search filters", () => {
  const threads = [
    { id: "g1", title: "Nhóm Kế hoạch", kind: "group" },
    { id: "d1", title: "Anh Hùng", kind: "direct" },
    { id: "d2", title: "Chị Lan", kind: "direct" },
  ];
  const rules = {
    g1: { enabled: true, threadTitle: "Nhóm Kế hoạch" },
    d2: { enabled: false, threadTitle: "Chị Lan" },
  };
  const defaults = { defaultDmEnabled: true, defaultGroupTrigger: "off" };

  assert.equal(filterBotThreadAssignments(threads, rules, defaults, "", "all").length, 3);
  assert.deepEqual(
    filterBotThreadAssignments(threads, rules, defaults, "", "group").map((t) => t.id),
    ["g1"],
  );
  assert.deepEqual(
    filterBotThreadAssignments(threads, rules, defaults, "", "direct").map((t) => t.id),
    ["d1", "d2"],
  );
  assert.deepEqual(
    filterBotThreadAssignments(threads, rules, defaults, "", "enabled").map((t) => t.id),
    ["g1", "d1"],
  );
  assert.deepEqual(
    filterBotThreadAssignments(threads, rules, defaults, "ke hoach", "all").map((t) => t.id),
    ["g1"],
  );
});

test("botModelSuggestions deduplicates active, probed, and preset models cleanly", () => {
  const list = botModelSuggestions("antigravity", "gemini-3-flash", ["gemini-4-neon", "gemini-3-flash"]);
  assert.equal(list[0], "gemini-3-flash");
  assert.equal(list[1], "gemini-4-neon");
  assert.equal(list.filter((m) => m === "gemini-3-flash").length, 1);
  assert.ok(list.includes("gemini-3-pro"));
});

test("resolvePausedThreadLabel resolves rule title, snapshot title, or falls back to threadId", () => {
  assert.equal(
    resolvePausedThreadLabel("g1", { g1: { enabled: true, threadTitle: "Nhóm Sale" } }, []),
    "Nhóm Sale",
  );
  assert.equal(
    resolvePausedThreadLabel("g2", {}, [{ id: "g2", title: "MTL" }]),
    "MTL",
  );
  assert.equal(resolvePausedThreadLabel("999", {}, []), "999");
});

test("ignore choices match direct contacts by folded name without selecting groups or duplicates", () => {
  const user = { id: "11", title: "Đăng", kind: "direct" };
  const group = { id: "22", title: "Đăng", kind: "group" };
  assert.deepEqual(senderChoices([user, group, user], [], " dang "), [user]);
  assert.deepEqual(senderChoices([user, group], ["11"], "dang"), []);
  assert.deepEqual(senderChoices([user, group], [], "22"), []);
  assert.deepEqual(senderChoices([user], [], "11"), [user]);
  assert.deepEqual(senderChoices([user], [], ""), []);
});

test("ignore list accepts an explicit UID for a group member without a DM and respects the backend cap", () => {
  const uid = "12345678901234567890";
  assert.equal(senderChoices([], [], uid)[0].id, uid);
  assert.deepEqual(senderChoices([], [uid], uid), []);
  assert.deepEqual(senderChoices([], [], uid + "9"), []);
  assert.deepEqual(senderChoices([], [], "unknown"), []);
  assert.deepEqual(senderChoices([], Array.from({ length: 300 }, (_, n) => String(n)), uid), []);
});
