import test from "node:test";
import assert from "node:assert/strict";
import {
  formatPopoutWindowTitle,
  mergeSingleThreadDraft,
  parsePopoutWindowParams,
} from "../src/utils/popoutWindow.ts";

test("parsePopoutWindowParams parses detached chat URLs and ignores main/notify views", () => {
  assert.equal(parsePopoutWindowParams(""), null);
  assert.equal(parsePopoutWindowParams("?view=notify"), null);
  assert.equal(parsePopoutWindowParams("?view=chat"), null);
  assert.equal(parsePopoutWindowParams("?view=chat&threadId=%20%20"), null);

  assert.deepEqual(
    parsePopoutWindowParams("?view=chat&threadId=3948477506211801984&title=Nh%C3%B3m%20MTL"),
    {
      threadId: "3948477506211801984",
      titleHint: "Nhóm MTL",
    },
  );
  assert.deepEqual(parsePopoutWindowParams("?view=chat&threadId=g123"), {
    threadId: "g123",
    titleHint: "",
  });
});

test("formatPopoutWindowTitle includes unread count and falls back cleanly", () => {
  assert.equal(formatPopoutWindowTitle("Nhóm MTL", 0), "Nhóm MTL — Teza");
  assert.equal(formatPopoutWindowTitle("Nhóm MTL", 4), "(4) Nhóm MTL — Teza");
  assert.equal(formatPopoutWindowTitle("  ", 0), "Teza");
  assert.equal(formatPopoutWindowTitle("Teza", 2), "(2) Teza");
});

test("mergeSingleThreadDraft preserves concurrent drafts from other windows", () => {
  const existing = JSON.stringify({ t1: "Draft from main", t2: "Old draft" });
  const updated = JSON.parse(mergeSingleThreadDraft(existing, "t2", "Updated in popout"));
  assert.deepEqual(updated, { t1: "Draft from main", t2: "Updated in popout" });

  // Clearing draft in popout removes only that thread's key
  const cleared = JSON.parse(mergeSingleThreadDraft(JSON.stringify(updated), "t2", "   "));
  assert.deepEqual(cleared, { t1: "Draft from main" });

  // Corrupt JSON recovers gracefully
  const recovered = JSON.parse(mergeSingleThreadDraft("{broken", "t3", "Hello"));
  assert.deepEqual(recovered, { t3: "Hello" });
});
