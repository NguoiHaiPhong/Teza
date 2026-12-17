import test from "node:test";
import assert from "node:assert/strict";
import { createCaptureOcrGuard, runGuardedOcrRequest } from "../src/utils/captureOcrGuard.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("runGuardedOcrRequest prevents slower older OCR request from overwriting newer result or loading state", async () => {
  const guard = createCaptureOcrGuard();
  const req1 = deferred<string>();
  const req2 = deferred<string>();

  let text = "";
  let error: string | null = null;
  let loading = false;

  const p1 = runGuardedOcrRequest(guard, () => req1.promise, {
    onStart: () => {
      loading = true;
      error = null;
    },
    onSuccess: (v) => {
      text = v;
    },
    onError: (e) => {
      error = String(e);
    },
    onSettledCurrent: () => {
      loading = false;
    },
  });

  const p2 = runGuardedOcrRequest(guard, () => req2.promise, {
    onStart: () => {
      loading = true;
      error = null;
    },
    onSuccess: (v) => {
      text = v;
    },
    onError: (e) => {
      error = String(e);
    },
    onSettledCurrent: () => {
      loading = false;
    },
  });

  assert.equal(loading, true);

  req2.resolve("NEWER_OCR_TEXT");
  const r2 = await p2;
  assert.equal(r2.applied, true);
  assert.equal(text, "NEWER_OCR_TEXT");
  assert.equal(loading, false);

  req1.resolve("STALE_OLD_OCR_TEXT");
  const r1 = await p1;
  assert.equal(r1.applied, false);
  assert.equal(text, "NEWER_OCR_TEXT");
  assert.equal(error, null);
});

test("runGuardedOcrRequest keeps loading active when stale request settles before newer request", async () => {
  const guard = createCaptureOcrGuard();
  const req1 = deferred<string>();
  const req2 = deferred<string>();

  let text = "";
  let error: string | null = null;
  let loading = false;

  const p1 = runGuardedOcrRequest(guard, () => req1.promise, {
    onStart: () => {
      loading = true;
      error = null;
    },
    onSuccess: (v) => {
      text = v;
    },
    onError: (e) => {
      error = String(e);
    },
    onSettledCurrent: () => {
      loading = false;
    },
  });

  const p2 = runGuardedOcrRequest(guard, () => req2.promise, {
    onStart: () => {
      loading = true;
      error = null;
    },
    onSuccess: (v) => {
      text = v;
    },
    onError: (e) => {
      error = String(e);
    },
    onSettledCurrent: () => {
      loading = false;
    },
  });

  req1.reject(new Error("old timeout"));
  const r1 = await p1;
  assert.equal(r1.applied, false);
  assert.equal(error, null);
  assert.equal(loading, true);

  req2.resolve("FINAL_RESULT");
  const r2 = await p2;
  assert.equal(r2.applied, true);
  assert.equal(text, "FINAL_RESULT");
  assert.equal(loading, false);
});

test("createCaptureOcrGuard invalidate cancels in-flight result after close or selection change", async () => {
  const guard = createCaptureOcrGuard();
  const req = deferred<string>();
  let text = "";
  let error: string | null = null;
  let loading = false;

  const p = runGuardedOcrRequest(guard, () => req.promise, {
    onStart: () => {
      loading = true;
      error = null;
    },
    onSuccess: (v) => {
      text = v;
    },
    onError: (e) => {
      error = String(e);
    },
    onSettledCurrent: () => {
      loading = false;
    },
  });

  guard.invalidate();
  loading = false;

  req.resolve("GHOST_RESULT");
  const res = await p;
  assert.equal(res.applied, false);
  assert.equal(text, "");
  assert.equal(error, null);
  assert.equal(loading, false);
});
