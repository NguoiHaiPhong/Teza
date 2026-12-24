import assert from "node:assert/strict";
import test from "node:test";
import {
  groupSchedulesIntoCampaigns,
  type ScheduledMessageDto,
} from "../src/utils/automationHelpers.ts";

function makeSched(overrides: Partial<ScheduledMessageDto> & { id: string }): ScheduledMessageDto {
  return {
    thread_id: overrides.id,
    thread_title: `User ${overrides.id}`,
    thread_kind: "direct",
    task_kind: "message",
    text: "Hello",
    attachment_path: "",
    send_at_ts: 1_800_000_000_000,
    recurrence: "once",
    misfire_policy: "send_on_resume",
    misfire_grace_secs: 600,
    status: "pending",
    retry_count: 0,
    last_error: "",
    created_at: 1_799_999_000_000,
    updated_at: 1_799_999_000_000,
    sent_at_ts: 0,
    ...overrides,
  };
}

test("groupSchedulesIntoCampaigns leaves single items ungrouped and summarizes batch campaigns accurately", () => {
  const entries = groupSchedulesIntoCampaigns([
    makeSched({ id: "s1", status: "pending", send_at_ts: 5000 }),
    makeSched({ id: "b1", batch_id: "batch-1", batch_label: "Khách VIP", status: "sent", send_at_ts: 3000 }),
    makeSched({ id: "b2", batch_id: "batch-1", batch_label: "Khách VIP", status: "pending", send_at_ts: 2000 }),
    makeSched({ id: "b3", batch_id: "batch-1", batch_label: "Khách VIP", status: "failed", send_at_ts: 4000 }),
  ]);

  assert.equal(entries.length, 2);
  assert.equal(entries[0].kind, "single");
  assert.equal(entries[0].total, 1);

  const camp = entries[1];
  assert.equal(camp.kind, "campaign");
  assert.equal(camp.batchId, "batch-1");
  assert.equal(camp.batchLabel, "Khách VIP");
  assert.equal(camp.total, 3);
  assert.equal(camp.sentCount, 1);
  assert.equal(camp.pendingCount, 1);
  assert.equal(camp.failedCount, 1);
  assert.equal(camp.earliestSendAtTs, 2000);
});
