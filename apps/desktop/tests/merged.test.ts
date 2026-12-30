import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxRows, selectedRow } from "../src/domain/merged.ts";
import type { Thread } from "../src/domain/parallel.ts";

const row = (id: string, ts: number, unread = 0): Thread =>
  ({ id, ts, unread, title: "Đội thiết kế", pinned: ts === 1, muted: false, preview: "" });
const input = {
  A: { epoch: 2, rows: [row("pinned", 1), row("same", 6, 1), row("a", 4)] },
  B: { epoch: 1, rows: [row("same", 6), row("b", 5, 2)] },
  locked: null,
};

test("unified inbox keeps owner and epoch on ties, paginates and preserves pinned order", () => {
  const rows = inboxRows(input, ["A", "B", "locked"], true, 3, false, "");
  assert.deepEqual(rows.map(r => r.route), [
    { key: "A", epoch: 2, thread: "same" }, { key: "B", epoch: 1, thread: "same" },
    { key: "B", epoch: 1, thread: "b" },
  ]);
  assert.equal(inboxRows(input, ["A"], false, 1, false, "")[0].row.id, "pinned");
  assert.deepEqual(inboxRows(input, ["A"], true, 3, false, "").map(x => x.row.ts), [6, 4, 1]);
});

test("account, unread and Vietnamese search filters cannot silently include other accounts", () => {
  assert.deepEqual(inboxRows(input, ["B"], true, 20, true, "doi thiet ke").map(x => x.row.id), ["b"]);
  assert.deepEqual(inboxRows(input, [], true, 20, false, ""), []);
  assert.deepEqual(inboxRows(input, ["locked"], true, 20, false, ""), []);
  assert.deepEqual(inboxRows(input, ["A", "B"], true, 20, true, "unknown"), []);
});

test("changing only one profile refreshes order without mixing shared IDs", () => {
  const before = inboxRows(input, ["A", "B"], true, 1, false, "");
  const updated = { ...input, B: { epoch: 1, rows: [row("same", 9)] } };
  assert.equal(before[0].route.key, "A");
  assert.equal(inboxRows(updated, ["A", "B"], true, 1, false, "")[0].route.key, "B");
});

test("a reordered or filtered inbox never redirects the composer to a different owner", () => {
  const selected = { key: "A", epoch: 2, thread: "same" };
  const updated = { ...input, B: { epoch: 1, rows: [row("same", 40)] } };
  assert.equal(selectedRow(selected, updated, ["A", "B"], false, "")?.ts, 6);
  assert.equal(selectedRow(selected, updated, ["B"], false, ""), undefined);
  assert.equal(selectedRow(selected, input, ["A"], true, "doi thiet ke")?.ts, 6);
  assert.equal(selectedRow(selected, input, ["A"], false, "other"), undefined);
  assert.equal(selectedRow({ ...selected, epoch: 3 }, input, ["A"], false, ""), undefined);
  assert.equal(selectedRow(undefined, input, ["A", "B"], false, ""), undefined);
});
