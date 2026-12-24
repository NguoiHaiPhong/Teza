import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { blockBuzzKey, isBuzzActivation, isCurrentBuzzRequest } from "../src/utils/buzzActivation.ts";

const modifiers = {
  altKey: false,
  ctrlKey: false,
  shiftKey: false,
  metaKey: false,
  getModifierState: (_key: string) => false,
};
const modified = [
  { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
  { ctrlKey: true, altKey: true }, { getModifierState: (key: string) => key === "AltGraph" },
];
const press = { ...modifiers, key: "Enter", repeat: false, isComposing: false, keyCode: 13 };
const click = { ...modifiers, button: 0, detail: 1, defaultPrevented: false };

test("BUZZ controls allow native Enter and Space but suppress repeats, modifiers, AltGr and IME", () => {
  for (const key of ["Enter", " ", "Spacebar"]) {
    assert.equal(blockBuzzKey({ ...press, key }), false);
    for (const override of [...modified, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      assert.equal(blockBuzzKey({ ...press, key, ...override }), true);
    }
  }
  for (const key of ["Tab", "Escape"]) {
    assert.equal(blockBuzzKey({ ...press, key, shiftKey: true }), false);
  }
});

test("BUZZ requires a single primary click or a focused keyboard/assistive activation", () => {
  assert.equal(isBuzzActivation(click, false), true);
  assert.equal(isBuzzActivation({ ...click, detail: 0 }, true), true);
  assert.equal(isBuzzActivation({ ...click, detail: 0 }, false), false);
  for (const override of [...modified, { button: 1 }, { button: 2 }, { detail: 2 }, { defaultPrevented: true }]) {
    assert.equal(isBuzzActivation({ ...click, ...override }, true), false);
  }
});

test("BUZZ approval belongs to one chat, reply root and account-bound callback, never a disabled composer", () => {
  const send = async () => {};
  const otherAccount = async () => {};
  for (const threadKey of ["chat", "chat:thread:root"]) {
    const request = { send, threadKey };
    assert.equal(isCurrentBuzzRequest(null, threadKey, send, false), false);
    assert.equal(isCurrentBuzzRequest(request, threadKey, send, false), true);
    assert.equal(isCurrentBuzzRequest(request, threadKey, send, true), false);
    assert.equal(isCurrentBuzzRequest(request, "other", send, false), false);
    assert.equal(isCurrentBuzzRequest(request, "chat:thread:other", send, false), false);
    assert.equal(isCurrentBuzzRequest(request, threadKey, otherAccount, false), false);
    assert.equal(isCurrentBuzzRequest(request, threadKey, undefined, false), false);
  }
});

test("Composer replaces Send with a distinct BUZZ button; only the separate confirmation dispatches", () => {
  const source = readFileSync(new URL("../src/components/Composer.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('key={`send:${threadKey}`}'));
  assert.ok(source.includes('key={`buzz:${threadKey}`}'));
  assert.ok(source.includes("buzzCancelRef.current?.focus()"));
  assert.doesNotMatch(source, /\bonBuzz\??\.?\(/);
  const confirm = source.indexOf('data-testid="composer-buzz-send"');
  const dispatch = source.indexOf("buzzRequest.send()");
  assert.ok(confirm > 0 && dispatch > confirm);
  assert.ok(source.slice(confirm, dispatch).includes("dialog.close()"));
});
