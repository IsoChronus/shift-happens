import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { announce } from "../lib/announce";
import { revealWithinScroller } from "../lib/revealInScroller";

export const REVIEW_PAGE_SIZE = 50;

type PageDirection = "prev" | "next" | "first" | "last";

/** Only mount the visible rows. Counts and decisions still use the full result. */
export function useReviewPages<T>(
  rows: readonly T[],
  requestedPage: number,
  onPage: (page: number) => void,
  label: string,
  busy = false,
) {
  const firstPager = useRef<HTMLElement>(null);
  const firstPrev = useRef<HTMLButtonElement>(null);
  const firstNext = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{
    readonly targetPage: number;
    readonly direction: PageDirection;
  } | null>(null);
  const last = Math.max(0, Math.ceil(rows.length / REVIEW_PAGE_SIZE) - 1);
  const page = Math.min(requestedPage, last);

  const clampPage = useEffectEvent((target: number) => onPage(target));
  useEffect(() => {
    if (requestedPage > last) clampPage(last);
  }, [requestedPage, last]);

  const start = page * REVIEW_PAGE_SIZE;
  const visible = useMemo(
    () => rows.slice(start, start + REVIEW_PAGE_SIZE),
    [rows, start],
  );

  // Restore focus to a sensible enabled pager control and keep the pager in
  // view inside its own scroll container before the browser paints.
  useLayoutEffect(() => {
    if (!last) {
      pendingFocus.current = null;
      return;
    }
    const intent = pendingFocus.current;
    if (!intent) return;
    const expected = Math.min(intent.targetPage, last);
    if (page !== expected) return;
    pendingFocus.current = null;

    const nav = firstPager.current;
    if (!nav || !nav.isConnected) return;
    const active = document.activeElement;
    const stillOurs =
      active === null ||
      active === document.body ||
      nav.contains(active) ||
      (active instanceof HTMLDialogElement && active.contains(nav));
    if (!stillOurs) return;

    const prevBtn =
      firstPrev.current && !firstPrev.current.disabled
        ? firstPrev.current
        : null;
    const nextBtn =
      firstNext.current && !firstNext.current.disabled
        ? firstNext.current
        : null;
    const target =
      intent.direction === "prev"
        ? (prevBtn ?? nextBtn ?? nav)
        : intent.direction === "next"
          ? (nextBtn ?? prevBtn ?? nav)
          : intent.direction === "first"
            ? (nextBtn ?? prevBtn ?? nav)
            : (prevBtn ?? nextBtn ?? nav);

    if (document.activeElement !== target) {
      target.focus({ preventScroll: true });
    }
    revealWithinScroller(nav);
  }, [page, last, visible.length, busy]);

  function changePage(next: number, direction: PageDirection) {
    const clamped = Math.max(0, Math.min(last, next));
    if (clamped === page) return;
    pendingFocus.current = { targetPage: clamped, direction };
    onPage(clamped);
    const nextStart = clamped * REVIEW_PAGE_SIZE + 1;
    const nextEnd = Math.min(rows.length, (clamped + 1) * REVIEW_PAGE_SIZE);
    announce(
      `Page ${clamped + 1} of ${last + 1}: ${nextStart}–${nextEnd} of ${rows.length} ${label}`,
    );
  }

  function pager() {
    if (!last) return null;
    const showEnds = last >= 2;
    return (
      <nav
        className="cluster review-pager"
        ref={firstPager}
        tabIndex={-1}
        aria-label={`${label} pages`}
      >
        {showEnds && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy || page === 0}
            aria-label={`First ${label} page`}
            onClick={() => changePage(0, "first")}
          >
            First
          </button>
        )}
        <button
          ref={firstPrev}
          type="button"
          className="btn btn-sm"
          disabled={busy || page === 0}
          aria-label={`Previous ${label} page`}
          onClick={() => changePage(page - 1, "prev")}
        >
          Previous
        </button>
        <span className="fine-print review-pager-range">
          Page {page + 1} of {last + 1} ({start + 1}–{start + visible.length} of{" "}
          {rows.length} {label})
        </span>
        <button
          ref={firstNext}
          type="button"
          className="btn btn-sm"
          disabled={busy || page === last}
          aria-label={`Next ${label} page`}
          onClick={() => changePage(page + 1, "next")}
        >
          Next
        </button>
        {showEnds && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy || page === last}
            aria-label={`Last ${label} page`}
            onClick={() => changePage(last, "last")}
          >
            Last
          </button>
        )}
      </nav>
    );
  }

  return { page, visible, firstPager, top: null, bottom: pager() };
}
