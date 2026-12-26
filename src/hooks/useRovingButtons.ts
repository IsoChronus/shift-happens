import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

const preferred =
  'button:enabled:is([aria-current="true"], [aria-pressed="true"])';

// Each item is a button, a list item or a table cell. Skip row headings,
// disabled buttons and stamps already placed.
function findButton(item: Element | null, forward: boolean) {
  while (item) {
    const button =
      item instanceof HTMLButtonElement ? item : item.querySelector("button");
    if (button?.matches(":enabled")) return button;
    item = forward ? item.nextElementSibling : item.previousElementSibling;
  }
  return null;
}

/** Give each button tabIndex={-1}. Arrow keys move the group's one Tab stop
 * without changing the selection. Re-enter at the selected or first button. */
export function useRovingButtons<T extends HTMLElement>(
  axis: "horizontal" | "vertical",
  { wrap = false, revealSelection = false } = {},
) {
  const ref = useRef<T>(null);
  const entry = useRef<HTMLButtonElement | null>(null);
  const stop = useRef<HTMLButtonElement | null>(null);
  const focused = useRef<HTMLButtonElement | null>(null);

  function mark(button: HTMLButtonElement | null) {
    if (stop.current === button) return;
    if (stop.current) stop.current.tabIndex = -1;
    if (button) button.tabIndex = 0;
    stop.current = button;
  }

  useLayoutEffect(() => {
    const root = ref.current;
    const selected =
      entry.current?.matches(preferred) && root?.contains(entry.current)
        ? entry.current
        : root?.querySelector<HTMLButtonElement>(preferred);
    if (revealSelection && selected && selected !== entry.current)
      selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    entry.current =
      selected ??
      root?.querySelector<HTMLButtonElement>("button:enabled") ??
      null;
    const active = document.activeElement;
    const prev = focused.current;
    const lost =
      prev !== null && (!prev.isConnected || prev.matches(":disabled"));
    let fallback = entry.current;
    if (lost && prev?.isConnected && root) {
      const item = prev.parentElement === root ? prev : prev.parentElement;
      fallback =
        (item
          ? (findButton(item.nextElementSibling, true) ??
            findButton(item.previousElementSibling, false))
          : null) ?? entry.current;
    }
    focused.current =
      active instanceof HTMLButtonElement &&
      active.matches(":enabled") &&
      root?.contains(active)
        ? active
        : null;
    mark(focused.current ?? fallback);
    if (lost && (active === document.body || active === prev))
      fallback?.focus({ preventScroll: true });
  });

  function onFocus(event: FocusEvent<T>) {
    if (!(event.target instanceof HTMLButtonElement)) return;
    focused.current = event.target;
    mark(event.target);
  }

  function onBlur(event: FocusEvent<T>) {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    focused.current = null;
    mark(entry.current);
  }

  function onKeyDown(event: KeyboardEvent<T>) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const { currentTarget: root, target, key } = event;
    if (!(target instanceof HTMLButtonElement)) return;
    const forward = key === (axis === "vertical" ? "ArrowDown" : "ArrowRight");
    const backward = key === (axis === "vertical" ? "ArrowUp" : "ArrowLeft");
    const edge = key === "Home" || key === "End";
    if (!forward && !backward && !edge) return;
    event.preventDefault();
    const item = target.parentElement === root ? target : target.parentElement;
    let next = null;
    if (!edge && item)
      next = findButton(
        forward ? item.nextElementSibling : item.previousElementSibling,
        forward,
      );
    if (edge || (!next && wrap)) {
      const first = edge ? key === "Home" : forward;
      next = findButton(
        first ? root.firstElementChild : root.lastElementChild,
        first,
      );
    }
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  return { ref, onFocus, onBlur, onKeyDown };
}
