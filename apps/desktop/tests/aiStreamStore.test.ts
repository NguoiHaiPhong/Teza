import test from "node:test";
import assert from "node:assert/strict";
import { createAiStreamStore } from "../src/stores/aiStreamStore.ts";

test("aiStreamStore isolates streamingText, per-session tool activities, and per-thread summaries", () => {
  const store = createAiStreamStore();

  let streamNotifies = 0;
  let toolS1Notifies = 0;
  let toolS2Notifies = 0;
  let sumT1Notifies = 0;
  let sumT2Notifies = 0;

  const unsubStream = store.subscribeStreamingText(() => {
    streamNotifies += 1;
  });
  const unsubS1 = store.subscribeToolActivities("s1", () => {
    toolS1Notifies += 1;
  });
  const unsubS2 = store.subscribeToolActivities("s2", () => {
    toolS2Notifies += 1;
  });
  const unsubT1 = store.subscribeSummary("t1", () => {
    sumT1Notifies += 1;
  });
  const unsubT2 = store.subscribeSummary("t2", () => {
    sumT2Notifies += 1;
  });

  // High-frequency streaming tokens only notify streaming subscribers
  store.appendStreamDelta("Xin ");
  store.appendStreamDelta("chào");
  assert.equal(store.getStreamingText(), "Xin chào");
  assert.equal(streamNotifies, 2);
  assert.equal(toolS1Notifies, 0);
  assert.equal(toolS2Notifies, 0);
  assert.equal(sumT1Notifies, 0);
  assert.equal(sumT2Notifies, 0);

  // Per-session tool activities merge by tool_call_id and only notify that session
  store.pushToolActivity("s1", {
    session_id: "s1",
    tool_call_id: "tc1",
    tool_name: "teza_list_threads",
    status: "pending",
  });
  store.pushToolActivity("s1", {
    session_id: "s1",
    tool_call_id: "tc1",
    tool_name: "teza_list_threads",
    status: "completed",
    summary: "12 threads",
  });
  assert.equal(store.getToolActivities("s1").length, 1);
  assert.equal(store.getToolActivities("s1")[0].status, "completed");
  assert.equal(toolS1Notifies, 2);
  assert.equal(toolS2Notifies, 0);

  // Per-thread summary streaming only notifies that thread
  store.appendSummaryDelta("t1", "Tóm tắt: ");
  store.appendSummaryDelta("t1", "họp 14h.");
  assert.equal(store.getSummary("t1")?.streamingText, "Tóm tắt: họp 14h.");
  assert.equal(store.getSummary("t1")?.loading, true);
  assert.equal(sumT1Notifies, 2);
  assert.equal(sumT2Notifies, 0);

  // Reset clears every slice and notifies active listeners
  store.reset();
  assert.equal(store.getStreamingText(), "");
  assert.equal(store.getToolActivities("s1").length, 0);
  assert.equal(store.getSummary("t1"), undefined);
  assert.equal(streamNotifies, 3);
  assert.equal(toolS1Notifies, 3);
  assert.equal(sumT1Notifies, 3);

  unsubStream();
  unsubS1();
  unsubS2();
  unsubT1();
  unsubT2();
});
