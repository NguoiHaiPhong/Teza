import test from "node:test";
import assert from "node:assert/strict";
import {
  clampDrawerWidth,
  DRAWER_DEFAULT_WIDTH,
  DRAWER_MAX_WIDTH,
  DRAWER_MIN_WIDTH,
  MAX_DRAWER_STACK_DEPTH,
  popDrawerFrame,
  pushDrawerFrame,
  topDrawerFrame,
  type DrawerStackFrame,
} from "../src/utils/drawerStack.ts";

test("drawer stack pushes, deduplicates top frame, caps depth, and pops cleanly", () => {
  let stack: DrawerStackFrame[] = [];
  assert.equal(topDrawerFrame(stack), null);
  assert.deepEqual(popDrawerFrame(stack), []);

  stack = pushDrawerFrame(stack, { kind: "profile", userId: "u1" });
  assert.equal(stack.length, 1);
  assert.equal(topDrawerFrame(stack)?.kind, "profile");

  stack = pushDrawerFrame(stack, { kind: "profile", userId: "u1" });
  assert.equal(stack.length, 1);

  stack = pushDrawerFrame(stack, {
    kind: "mutual_groups",
    userId: "u1",
    displayName: "An",
    groups: [{ id: "g1", title: "Nhóm Kỹ thuật", avatar: "", total_members: 5 }],
  });
  assert.equal(stack.length, 2);
  assert.equal(topDrawerFrame(stack)?.kind, "mutual_groups");

  stack = popDrawerFrame(stack);
  assert.equal(stack.length, 1);
  assert.equal(topDrawerFrame(stack)?.kind, "profile");
  stack = popDrawerFrame(stack);
  assert.equal(stack.length, 0);
  assert.equal(topDrawerFrame(stack), null);

  let deep: DrawerStackFrame[] = [];
  for (let i = 0; i < MAX_DRAWER_STACK_DEPTH + 4; i += 1) {
    deep = pushDrawerFrame(deep, { kind: "profile", userId: `u-${i}` });
  }
  assert.equal(deep.length, MAX_DRAWER_STACK_DEPTH);
  assert.equal(topDrawerFrame(deep)?.userId, `u-${MAX_DRAWER_STACK_DEPTH + 3}`);
});

test("clampDrawerWidth enforces min, max, default fallback, and viewport ratios", () => {
  assert.equal(clampDrawerWidth(Number.NaN, 1440, false), DRAWER_DEFAULT_WIDTH);
  assert.equal(clampDrawerWidth(180, 1600, false), DRAWER_MIN_WIDTH);
  assert.equal(clampDrawerWidth(800, 1600, false), DRAWER_MAX_WIDTH);
  assert.equal(clampDrawerWidth(420, 1440, false), 420);
  assert.equal(clampDrawerWidth(540, 1000, false), 450);
  assert.equal(clampDrawerWidth(500, 700, true), 500);
  assert.equal(clampDrawerWidth(500, 400, true), 360);
});
