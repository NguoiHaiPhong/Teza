import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge } from "../src/bridge.ts";

test("AI session creation, rename and removal share one preview store", async () => {
  const session = await bridge.aiCreateSession(" Draft ");
  assert.equal(session.title, "Draft");
  await bridge.aiRenameSession(session.id, "Review");
  const sessions = await bridge.aiListSessions();
  assert.equal(sessions.find((item) => item.id === session.id)?.title, "Review");
  await bridge.aiDeleteSession(session.id);
  assert.ok(!(await bridge.aiListSessions()).some((item) => item.id === session.id));
});

test("AI config copies do not expose mutable preview permissions", async () => {
  const cfg = await bridge.aiGetConfig();
  cfg.zeroclaw_allowed_roots.push("example");
  assert.ok(!(await bridge.aiGetConfig()).zeroclaw_allowed_roots.includes("example"));
});
