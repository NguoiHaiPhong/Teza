import assert from "node:assert/strict";
import { test } from "node:test";
import { bridge } from "../src/bridge.ts";
import { loadMediaProtocolToken } from "../src/utils/mediaProtocolToken.ts";

test("protocol loader retries empty responses and shares the token with URL builders", async () => {
  assert.equal(await loadMediaProtocolToken(async () => "  "), null);
  let count = 0;
  const fetch = async () => { count++; return " shared-token "; };
  assert.deepEqual(await Promise.all([loadMediaProtocolToken(fetch), loadMediaProtocolToken(fetch)]),
    ["shared-token", "shared-token"]);
  assert.equal(count, 1);
  assert.equal(bridge.buildMediaLibraryUrl("asset"), bridge.buildMediaLibraryUrl("asset", "shared-token"));
});
