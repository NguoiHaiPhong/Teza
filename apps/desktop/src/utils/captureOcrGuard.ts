export interface CaptureOcrGuard {
  begin: () => number;
  isCurrent: (seq: number) => boolean;
  invalidate: () => number;
  current: () => number;
}

export function createCaptureOcrGuard(): CaptureOcrGuard {
  let seq = 0;
  return {
    begin() {
      seq += 1;
      return seq;
    },
    isCurrent(token: number) {
      return token === seq;
    },
    invalidate() {
      seq += 1;
      return seq;
    },
    current() {
      return seq;
    },
  };
}

export async function runGuardedOcrRequest<T>(
  guard: CaptureOcrGuard,
  run: () => Promise<T>,
  callbacks: {
    onStart: () => void;
    onSuccess: (result: T) => void;
    onError: (err: unknown) => void;
    onSettledCurrent: () => void;
  },
): Promise<{ applied: boolean; seq: number }> {
  const seq = guard.begin();
  callbacks.onStart();
  try {
    const res = await run();
    if (!guard.isCurrent(seq)) {
      return { applied: false, seq };
    }
    callbacks.onSuccess(res);
    return { applied: true, seq };
  } catch (err) {
    if (!guard.isCurrent(seq)) {
      return { applied: false, seq };
    }
    callbacks.onError(err);
    return { applied: true, seq };
  } finally {
    if (guard.isCurrent(seq)) {
      callbacks.onSettledCurrent();
    }
  }
}
