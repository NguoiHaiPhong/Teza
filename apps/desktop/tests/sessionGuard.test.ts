import { test } from "node:test";
import assert from "node:assert/strict";
import { createSessionGuard } from "../src/app/session/sessionGuard.ts";

test("login lifetime rejects late writes even after returning to the same UID", () => {
  let active: string | null = "a";
  const a = createSessionGuard("a", () => active);
  assert.equal(a.current(), true);
  active = "b";
  assert.equal(a.current(), false);
  a.close();
  active = "a";
  assert.equal(a.current(), false);
  const next = createSessionGuard("a", () => active);
  assert.equal(next.current(), true);
  active = null;
  assert.equal(next.current(), false);
});
