// Each registration settles independently. A late listener is disposed even
// when another registration failed or the component has already unmounted.
export function ownSubscriptions(
  registrations: Array<Promise<() => void>>,
  onError: (error: unknown) => void = (err) => console.warn("Desktop event registration failed", err),
) {
  let closed = false;
  const active = new Set<() => void>();
  for (const pending of registrations) {
    void pending.then((stop) => {
      if (closed) stop();
      else active.add(stop);
    }).catch(onError);
  }
  return () => {
    if (closed) return;
    closed = true;
    for (const stop of active) {
      try {
        stop();
      } catch (err) {
        onError(err);
      }
    }
    active.clear();
  };
}
