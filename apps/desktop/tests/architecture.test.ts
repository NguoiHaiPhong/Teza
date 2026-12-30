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
    mkdirSync(join(dir, "stores"));
    mkdirSync(join(dir, "infrastructure/ipc"), { recursive: true });
    writeFileSync(join(dir, "stores/state.ts"), "export const state = {};");
    writeFileSync(join(dir, "features/chat/domain/reader.ts"), 'import "../../../stores/state";');
    writeFileSync(join(dir, "infrastructure/ipc/chat.ts"), 'import "../../features/chat";');
    writeFileSync(join(dir, "outside.ts"), 'import { listen } from "@tauri-apps/api/event";');
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Import cycle/);
    assert.match(result.stderr, /public entry point/);
    assert.match(result.stderr, /outside.ts must use the IPC adapter/);
    assert.match(result.stderr, /reader.ts depends on stores/);
    assert.match(result.stderr, /cannot depend on UI features/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the app shell stays below 2000 lines and dependencies point out of the shell", () => {
  const dir = mkdtempSync(join(tmpdir(), "teza-shell-"));
  try {
    const app = join(dir, "App.tsx");
    const check = () => spawnSync(process.execPath, ["scripts/check-architecture.mjs", dir], { encoding: "utf8" });
    mkdirSync(join(dir, "app"));
    writeFileSync(join(dir, "app/Panel.tsx"), "export const Panel = () => null;");
    const valid = 'import { Panel } from "./app/Panel";\r\n' + "// line\r\n".repeat(1998);
    writeFileSync(app, valid);
    const ok = check();
    assert.equal(ok.status, 0, ok.stderr);

    writeFileSync(app, valid + 'import { listen } from "@tauri-apps/api/event";');
    mkdirSync(join(dir, "features/chat"), { recursive: true });
    mkdirSync(join(dir, "infrastructure/ipc"), { recursive: true });
    writeFileSync(join(dir, "features/chat/index.ts"), 'import type { Panel } from "../../app/Panel";');
    writeFileSync(join(dir, "infrastructure/ipc/chat.ts"), 'import "../../App";');
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /App\.tsx must stay below 2000 lines \(found 2000\)/);
    assert.match(result.stderr, /App\.tsx must use the IPC adapter/);
    assert.match(result.stderr, /features\/chat\/index\.ts cannot depend on the application shell/);
    assert.match(result.stderr, /ipc\/chat\.ts cannot depend on the application shell/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
