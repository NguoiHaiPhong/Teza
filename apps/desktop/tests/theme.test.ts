import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dictionaries } from "../src/i18n/core.ts";
import { buildMiniAppThemePayload } from "../src/utils/miniAppBridge.ts";
import { searchSettingsEntries } from "../src/utils/settingsSearch.ts";
import {
  applyWindowTheme,
  isThemeMode,
  nextTheme,
  THEME_MODES,
  THEMES,
  watchWindowTheme,
  type ThemeMode,
} from "../src/utils/theme.ts";

test("desktop themes accept legacy preferences and cycle through every option exactly once", () => {
  const expected = ["zalo-light", "triforce", "night-blue", "blue-slate", "dark", "light"];
  let current: ThemeMode = "zalo-light";
  assert.equal(THEME_MODES.length, expected.length);
  for (const id of expected) {
    assert.equal(isThemeMode(id), true);
    assert.equal(current, id);
    const payload = buildMiniAppThemePayload(current);
    assert.equal(payload.theme, current);
    assert.equal(payload.isDark, current !== "light" && current !== "zalo-light");
    assert.equal(payload.mode, payload.isDark ? "dark" : "light");
    current = nextTheme(current);
  }
  assert.equal(current, "zalo-light");
  for (const value of [null, undefined, "", "junk", "constructor", "__proto__", ["dark"]]) {
    assert.equal(isThemeMode(value), false);
  }
});

test("Blue Slate has unique, searchable labels in each UI language", () => {
  for (const dict of Object.values(dictionaries)) {
    const labels = THEME_MODES.map((id) => dict[THEMES[id].labelKey]);
    assert.equal(new Set(labels).size, THEME_MODES.length);
    const query = dict[THEMES["blue-slate"].labelKey];
    assert.equal(searchSettingsEntries(query, (key) => dict[key])[0]?.entry.id, "appearance-theme");
  }
});

test("secondary windows prefer current settings to stale payloads and never write them back", (t) => {
  let saved: string | null = "blue-slate";
  let applied = "";
  let writes = 0;
  const target = Object.assign(new EventTarget(), {
    localStorage: {
      setItem() {
        writes++;
      },
      getItem(key: string) {
        assert.equal(key, "litechat.theme");
        return saved;
      },
    },
  });
  const documentElement = {
    setAttribute(key: string, value: string) {
      assert.equal(key, "data-theme");
      applied = value;
    },
  };
  Object.assign(globalThis, { window: target, document: { documentElement } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  const notify = (key: string | null) => target.dispatchEvent(Object.assign(new Event("storage"), { key }));
  const stop = watchWindowTheme();
  assert.equal(applied, "blue-slate");
  applyWindowTheme("light");
  assert.equal(applied, "blue-slate");
  saved = "night-blue";
  notify("litechat.fontSize");
  assert.equal(applied, "blue-slate");
  notify("litechat.theme");
  assert.equal(applied, "night-blue");
  saved = null;
  notify(null);
  assert.equal(applied, "zalo-light");
  applyWindowTheme("blue-slate");
  assert.equal(applied, "blue-slate");
  saved = "invalid";
  applyWindowTheme("__proto__");
  assert.equal(applied, "zalo-light");
  stop();
  saved = "blue-slate";
  notify("litechat.theme");
  assert.equal(applied, "zalo-light");
  assert.equal(writes, 0);
});

function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((start) => {
    const n = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

test("small accent labels never lose contrast compared with their original white text", () => {
  for (const id of THEME_MODES) {
    const block = css.split(`[data-theme="${id}"] {`)[1].split("}")[0];
    const accent = block.match(/--accent:\s*(#[a-f0-9]{6});/i)![1];
    const foreground = block.match(/--text-on-accent:\s*(#[a-f0-9]{6});/i)![1];
    const strong = block.match(/--text-on-accent-strong:\s*([^;]+);/)![1];
    const ink = strong === "var(--text-on-accent)" ? foreground : strong;
    assert.ok(contrast(ink, accent) >= contrast("#ffffff", accent), id);
    if (id === "blue-slate") assert.ok(contrast(ink, accent) >= 7);
  }
});

test("Blue Slate keeps its flat palette and readable chat, links and controls", () => {
  const block = css.match(/\[data-theme="blue-slate"\]\s*\{([^}]+)\}/)?.[1];
  assert.ok(block);
  assert.match(block, /color-scheme:\s*dark;/);
  assert.match(block, /--stage-glow:\s*none;/);
  const colors = Object.fromEntries(
    Array.from(block.matchAll(/--([\w-]+):\s*(#[a-f0-9]{6});/gi), ([, key, color]) => [key, color]),
  );
  assert.equal(colors["bg-stage"], "#161b22");
  assert.equal(colors["bg-sidebar"], "#1f252e");
  assert.equal(colors["bg-bubble-in"], "#2a323d");
  assert.equal(colors["bg-bubble-out"], "#174b82");
  assert.equal(colors["text-primary"], "#edf2f8");
  assert.equal(colors["text-secondary"], "#b6c6d9");
  assert.equal(colors.accent, THEMES["blue-slate"].dot);
  for (const [ink, bg] of [
    ["text-primary", "bg-bubble-in"], ["text-primary", "bg-bubble-out"],
    ["text-secondary", "bg-bubble-in"], ["text-bubble-out-meta", "bg-bubble-out"],
    ["link-in", "bg-bubble-in"], ["link-out", "bg-bubble-out"],
    ["text-on-accent", "accent"], ["text-secondary-on-active", "bg-active"],
    ["rail-badge-text", "rail-badge-bg"], ["unread-pill-text", "unread-pill-bg"],
  ]) {
    const ratio = contrast(colors[ink], colors[bg]);
    assert.ok(ratio >= 4.5, `${ink} on ${bg}: ${ratio}`);
  }
});
