import { test } from "node:test";
import assert from "node:assert/strict";
import { createDirectorySnapshot } from "../src/features/conversation/domain/directory.ts";

test("unrelated activity and inbox reordering preserve the sender projection", () => {
  const a = { id: "a", kind: "direct", title: "A", avatar: "", alias: "" };
  const b = { ...a, id: "b", title: "B" };
  let threads = [a, b];
  const read = createDirectorySnapshot(() => threads);
  const initial = read();
  threads = [{ ...b, unread_count: 2, last_preview: "hi" }, a, { ...a, kind: "group", id: "g" }];
  assert.equal(read(), initial);
  for (const field of ["avatar", "alias", "title"]) {
    const before = read();
    threads = threads.map((entry) => entry.id === "b" ? { ...entry, [field]: "changed" } : entry);
    assert.notEqual(read(), before);
    assert.equal(read().find((entry) => entry.id === "b")?.[field], "changed");
  }
  threads = [];
  assert.deepEqual(read(), []);
});
