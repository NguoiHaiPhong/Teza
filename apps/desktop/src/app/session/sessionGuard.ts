/** One lifetime per login, independent of sidebar refreshes and same-UID relogin. */
export function createSessionGuard(uid: string | undefined, active: () => string | undefined | null) {
  let closed = false;
  return {
    current: () => !closed && active() === uid,
    close: () => { closed = true; },
  };
}
