/**
 * Scroll only the nearest vertical scroll container (bounded by `boundary` or
 * an enclosing `<dialog>`) by the minimal delta needed to reveal `element`,
 * respecting scroll-padding and sticky headers while keeping the outer page
 * and schedule board stationary.
 */
function isVerticalScroller(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (
    style.overflowY !== "auto" &&
    style.overflowY !== "scroll" &&
    style.overflowY !== "overlay"
  ) {
    return false;
  }
  return el.scrollHeight > el.clientHeight + 1;
}

export function findVerticalScroller(
  element: HTMLElement,
  boundary: HTMLElement | null = null,
): HTMLElement | null {
  let cur = element.parentElement;
  while (cur && cur !== document.documentElement && cur !== document.body) {
    if (isVerticalScroller(cur)) return cur;
    if ((boundary && cur === boundary) || cur instanceof HTMLDialogElement) {
      break;
    }
    cur = cur.parentElement;
  }
  return null;
}

function stickyTopInset(scroller: HTMLElement, scrollerTop: number): number {
  let inset = 0;
  for (const sticky of scroller.querySelectorAll<HTMLElement>(
    "thead, [data-sticky-header]",
  )) {
    const style = getComputedStyle(sticky);
    if (style.position !== "sticky") continue;
    const rect = sticky.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.top <= scrollerTop + 4 && rect.bottom > scrollerTop) {
      inset = Math.max(inset, rect.bottom - scrollerTop);
    }
  }
  return inset;
}

function stickyBottomInset(
  scroller: HTMLElement,
  scrollerBottom: number,
  element: HTMLElement,
): number {
  let inset = 0;
  for (const sticky of scroller.querySelectorAll<HTMLElement>(
    "tfoot, .form-actions, [data-sticky-footer]",
  )) {
    if (sticky.contains(element)) continue;
    const style = getComputedStyle(sticky);
    if (style.position !== "sticky") continue;
    const rect = sticky.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom >= scrollerBottom - 4 && rect.top < scrollerBottom) {
      inset = Math.max(inset, scrollerBottom - rect.top);
    }
  }
  return inset;
}

/**
 * Prefer revealing the full `.review-pager` strip when focus sits on a pager
 * button so wrapped pagination labels and sibling controls stay visible too.
 */
export function revealTargetFor(element: HTMLElement): HTMLElement {
  return element.closest<HTMLElement>(".review-pager") ?? element;
}

export function isVisibleInScroller(
  element: HTMLElement,
  boundary: HTMLElement | null = null,
): boolean {
  if (!element.isConnected) return false;
  const elemRect = element.getBoundingClientRect();
  if (elemRect.height <= 0 || elemRect.width <= 0) return false;
  const scroller = findVerticalScroller(element, boundary);
  if (!scroller) {
    if (!boundary) return true;
    const boundRect = boundary.getBoundingClientRect();
    if (boundRect.height <= 0) return false;
    return elemRect.bottom > boundRect.top && elemRect.top < boundRect.bottom;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0) return false;
  const style = getComputedStyle(scroller);
  const padTop = Number.parseFloat(style.scrollPaddingTop) || 0;
  const padBottom = Number.parseFloat(style.scrollPaddingBottom) || 0;
  const topInset = Math.max(padTop, stickyTopInset(scroller, scrollerRect.top));
  const bottomInset = Math.max(
    padBottom,
    stickyBottomInset(scroller, scrollerRect.bottom, element),
  );
  const topEdge = scrollerRect.top + topInset;
  const bottomEdge = scrollerRect.bottom - bottomInset;
  if (topEdge >= bottomEdge) {
    return (
      elemRect.bottom > scrollerRect.top && elemRect.top < scrollerRect.bottom
    );
  }
  return elemRect.bottom > topEdge && elemRect.top < bottomEdge;
}

export function revealWithinScroller(
  element: HTMLElement,
  boundary: HTMLElement | null = null,
  margin = 8,
): void {
  const scroller = findVerticalScroller(element, boundary);
  if (!scroller) return;
  const scrollerRect = scroller.getBoundingClientRect();
  const elemRect = element.getBoundingClientRect();
  if (scrollerRect.height <= 0 || elemRect.height <= 0) return;

  const style = getComputedStyle(scroller);
  const padTop = Number.parseFloat(style.scrollPaddingTop) || 0;
  const padBottom = Number.parseFloat(style.scrollPaddingBottom) || 0;
  const stickyTop = stickyTopInset(scroller, scrollerRect.top);
  const stickyBottom = stickyBottomInset(
    scroller,
    scrollerRect.bottom,
    element,
  );
  const topEdge = scrollerRect.top + Math.max(padTop, stickyTop) + margin;
  const bottomEdge =
    scrollerRect.bottom - Math.max(padBottom, stickyBottom) - margin;

  if (topEdge >= bottomEdge) {
    const delta =
      elemRect.top - (scrollerRect.top + Math.max(padTop, stickyTop));
    if (Math.abs(delta) > 1) scroller.scrollTop += delta;
    return;
  }

  // Already completely visible inside the local scrollport: keep stationary.
  if (elemRect.top >= topEdge && elemRect.bottom <= bottomEdge) return;

  if (elemRect.top < topEdge) {
    scroller.scrollTop -= topEdge - elemRect.top;
  } else if (elemRect.bottom > bottomEdge) {
    // If the element is taller than the visible region, align its top rather
    // than pushing its top above sticky headers.
    const needed = elemRect.bottom - bottomEdge;
    const maxShift = elemRect.top - topEdge;
    scroller.scrollTop += Math.min(needed, Math.max(0, maxShift));
  }
}

const activeFocusResizeScopes = new WeakSet<HTMLElement>();

export interface FocusVisibilityTracker {
  /** Last known pre-resize visibility of `el`, falling back to a live check. */
  readonly wasVisible: (el: HTMLElement) => boolean;
  /** Synchronize tracked element, visibility, and baseline container size. */
  readonly sync: (el: HTMLElement | null, visible?: boolean) => void;
  readonly disconnect: () => void;
}

/**
 * Keeps a previously visible focused control inside `container` visible within
 * its own vertical scroller when `container` actually changes size (e.g. pure
 * height shrinking or width wrapping), without fighting deliberate scrolling
 * away from focus or scrolling outer ancestors. Nested scopes yield to the
 * innermost registered container.
 */
export function observeFocusVisibility(
  container: HTMLElement,
  options?: {
    readonly isPaused?: () => boolean;
  },
): FocusVisibilityTracker {
  activeFocusResizeScopes.add(container);

  let trackedEl: HTMLElement | null = null;
  let trackedVisible = false;
  let lastWidth = 0;
  let lastHeight = 0;
  let revealVersion = 0;

  const isOwned = (el: Element | null): el is HTMLElement => {
    if (
      !(el instanceof HTMLElement) ||
      el === container ||
      !container.contains(el)
    ) {
      return false;
    }
    let cur = el.parentElement;
    while (cur && cur !== container) {
      if (activeFocusResizeScopes.has(cur)) return false;
      cur = cur.parentElement;
    }
    return true;
  };

  const recordFocus = (el: HTMLElement) => {
    trackedEl = el;
    const target = revealTargetFor(el);
    trackedVisible = isVisibleInScroller(target, container);
    if (!trackedVisible) {
      const ver = ++revealVersion;
      // Programmatic focus is often followed synchronously by revealWithinScroller;
      // re-check visibility once the current turn finishes before paint.
      queueMicrotask(() => {
        if (ver !== revealVersion) return;
        if (document.activeElement === el && isOwned(el)) {
          trackedVisible = isVisibleInScroller(revealTargetFor(el), container);
        }
      });
    }
  };

  const syncSize = () => {
    const rect = container.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      lastWidth = rect.width;
      lastHeight = rect.height;
    }
  };

  syncSize();
  if (isOwned(document.activeElement)) {
    recordFocus(document.activeElement);
  }

  const onFocusIn = () => {
    if (options?.isPaused?.()) return;
    if (isOwned(document.activeElement)) {
      recordFocus(document.activeElement);
    }
  };

  const onFocusOut = (event: FocusEvent) => {
    if (options?.isPaused?.()) return;
    const next = event.relatedTarget;
    if (!(next instanceof Element) || !container.contains(next)) {
      revealVersion++;
      trackedEl = null;
      trackedVisible = false;
    }
  };

  const onScroll = () => {
    if (options?.isPaused?.()) return;
    const active = document.activeElement;
    if (isOwned(active)) {
      revealVersion++;
      trackedEl = active;
      trackedVisible = isVisibleInScroller(revealTargetFor(active), container);
    }
  };

  container.addEventListener("focusin", onFocusIn, true);
  container.addEventListener("focusout", onFocusOut, true);
  container.addEventListener("scroll", onScroll, {
    capture: true,
    passive: true,
  });

  const observer =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          const rect = container.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            if (!container.isConnected && !options?.isPaused?.()) {
              lastWidth = 0;
              lastHeight = 0;
            }
            return;
          }
          if (lastWidth === 0 && lastHeight === 0) {
            lastWidth = rect.width;
            lastHeight = rect.height;
            return;
          }
          const changed =
            Math.abs(rect.width - lastWidth) > 0.5 ||
            Math.abs(rect.height - lastHeight) > 0.5;
          lastWidth = rect.width;
          lastHeight = rect.height;
          if (!changed || options?.isPaused?.()) return;

          const active = document.activeElement;
          if (!isOwned(active)) return;
          if (trackedEl !== active || !trackedVisible) return;

          const target = revealTargetFor(active);
          revealWithinScroller(target, container);
          trackedVisible = isVisibleInScroller(target, container);
        })
      : null;
  observer?.observe(container);

  return {
    wasVisible(el) {
      if (trackedEl === el) return trackedVisible;
      return isVisibleInScroller(revealTargetFor(el), container);
    },
    sync(el, visible) {
      revealVersion++;
      trackedEl = el;
      trackedVisible = el
        ? (visible ?? isVisibleInScroller(revealTargetFor(el), container))
        : false;
      syncSize();
    },
    disconnect() {
      revealVersion++;
      activeFocusResizeScopes.delete(container);
      container.removeEventListener("focusin", onFocusIn, true);
      container.removeEventListener("focusout", onFocusOut, true);
      container.removeEventListener("scroll", onScroll, true);
      observer?.disconnect();
    },
  };
}

/**
 * Whether focus is still unassigned or sitting on the inspector's landing
 * point/tab button, so resolving a pending return-focus request won't steal
 * focus from a newer user action.
 */
export function canTakeReturnFocus(
  active: Element | null,
  inspectorRoot: HTMLElement | null,
): boolean {
  if (active === null || active === document.body) return true;
  if (
    active instanceof HTMLDialogElement &&
    (inspectorRoot === null || active.contains(inspectorRoot))
  ) {
    return true;
  }
  if (active.id === "issues-title") return true;
  if (
    inspectorRoot !== null &&
    inspectorRoot.contains(active) &&
    active.closest('[role="tablist"]') !== null
  ) {
    return true;
  }
  return false;
}
