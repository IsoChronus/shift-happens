import { useLayoutEffect, useRef, type PointerEvent } from "react";

/** Keep a drag on its original handle, including outside the window. */
export function usePointerDrag(enabled = true) {
  const active = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!enabled) {
      active.current?.();
      return;
    }
    return () => active.current?.();
  }, [enabled]);

  return (
    event: PointerEvent<HTMLElement>,
    start: () => {
      move: (clientX: number) => void;
      end: () => void;
      cancel?: () => void;
    },
  ) => {
    if (!enabled || active.current || !event.isPrimary || event.button !== 0)
      return;
    event.preventDefault();
    event.stopPropagation();
    const { currentTarget: handle, pointerId } = event;
    handle.setPointerCapture(pointerId);
    const drag = start();
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId === pointerId) drag.move(e.clientX);
    };
    const finish = (cancelled: boolean, e?: globalThis.PointerEvent) => {
      if (e && e.pointerId !== pointerId) return;
      if (!active.current) return;
      active.current = null;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onCancel);
      handle.removeEventListener("lostpointercapture", onUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown, true);
      if (handle.hasPointerCapture(pointerId))
        handle.releasePointerCapture(pointerId);
      if (cancelled && drag.cancel) drag.cancel();
      else drag.end();
    };
    const onUp = (e: globalThis.PointerEvent) => finish(false, e);
    const onCancel = (e: globalThis.PointerEvent) => finish(true, e);
    const onBlur = () => finish(true);
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    };
    active.current = onBlur;
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onCancel);
    handle.addEventListener("lostpointercapture", onUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKeyDown, true);
  };
}
