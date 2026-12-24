type PointerSample = Pick<PointerEvent, "pointerId" | "clientX" | "clientY">;
type PointerEdge = PointerSample & Pick<PointerEvent, "isPrimary" | "button" | "currentTarget" | "target">;

export const LIGHTBOX_DRAG_THRESHOLD = 4;

export function createLightboxBackdropGesture() {
  let start: (PointerSample & { hadSelection: boolean }) | null = null;
  let released = false;

  const cancel = () => {
    start = null;
    released = false;
  };
  const isBackdrop = (e: PointerEdge) =>
    e.isPrimary && e.button === 0 && e.target === e.currentTarget;
  const move = (e: PointerSample) => {
    if (!start || released) return;
    if (
      e.pointerId !== start.pointerId ||
      Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > LIGHTBOX_DRAG_THRESHOLD
    ) {
      cancel();
    }
  };

  return {
    cancel,
    move,
    begin(e: PointerEdge, hadSelection: boolean) {
      cancel();
      if (!isBackdrop(e)) return;
      const { pointerId, clientX, clientY } = e;
      start = { pointerId, clientX, clientY, hadSelection };
    },
    end(e: PointerEdge) {
      move(e);
      if (!isBackdrop(e)) cancel();
      released = start !== null;
    },
    consume() {
      const click = released ? start : null;
      cancel();
      return click;
    },
  };
}
