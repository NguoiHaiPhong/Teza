import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("architecture gate distinguishes type edges, cycles, private imports and IPC", () => {
  const dir = mkdtempSync(join(tmpdir(), "teza-graph-"));
  try {
    mkdirSync(join(dir, "features/chat/domain"), { recursive: true });
    writeFileSync(join(dir, "features/chat/index.ts"), 'export * from "./domain/model";');
    writeFileSync(join(dir, "features/chat/domain/peer.ts"), 'export * from "./model";');
    const model = join(dir, "features/chat/domain/model.ts");
    writeFileSync(model, 'import type { T } from "./peer";');
    writeFileSync(join(dir, "App.tsx"), 'import "./features/chat";');
    const check = () => spawnSync(process.execPath, ["scripts/check-architecture.mjs", dir], { encoding: "utf8" });
    assert.equal(check().status, 0);
    writeFileSync(model, 'import "../../../App"; import { invoke } from "@tauri-apps/api/core";');
    writeFileSync(join(dir, "bad.ts"), 'import "./features/chat/domain/model.ts";');
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Import cycle/);
    assert.match(result.stderr, /public entry point/);
    assert.match(result.stderr, /IPC adapter/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
