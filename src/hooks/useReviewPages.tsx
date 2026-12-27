import { useEffect, useMemo, useRef } from "react";
import { announce } from "../lib/announce";

export const REVIEW_PAGE_SIZE = 50;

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
  const last = Math.max(0, Math.ceil(rows.length / REVIEW_PAGE_SIZE) - 1);
  const page = Math.min(requestedPage, last);

  useEffect(() => {
    if (requestedPage > last) onPage(last);
  }, [requestedPage, last, onPage]);

  const start = page * REVIEW_PAGE_SIZE;
  const visible = useMemo(
    () => rows.slice(start, start + REVIEW_PAGE_SIZE),
    [rows, start],
  );
  function changePage(
    next: number,
    direction: "prev" | "next" | "jump",
    fromFirst: boolean,
  ) {
    const clamped = Math.max(0, Math.min(last, next));
    onPage(clamped);
    const nextStart = clamped * REVIEW_PAGE_SIZE + 1;
    const nextEnd = Math.min(rows.length, (clamped + 1) * REVIEW_PAGE_SIZE);
    announce(
      `Page ${clamped + 1} of ${last + 1}: ${nextStart}–${nextEnd} of ${rows.length} ${label}`,
    );
    const targetDisabled =
      direction === "prev"
        ? clamped <= 0
        : direction === "next"
          ? clamped >= last
          : true;
    if (fromFirst && !targetDisabled) return;
    requestAnimationFrame(() => {
      if (direction === "prev" && !targetDisabled && firstPrev.current) {
        firstPrev.current.focus({ preventScroll: true });
      } else if (direction === "next" && !targetDisabled && firstNext.current) {
        firstNext.current.focus({ preventScroll: true });
      } else {
        firstPager.current?.focus({ preventScroll: true });
      }
      if (!fromFirst) firstPager.current?.scrollIntoView({ block: "nearest" });
    });
  }

  function pager(first: boolean) {
    if (!last) return null;
    const showEnds = last >= 2;
    return (
      <nav
        className="cluster review-pager"
        ref={first ? firstPager : undefined}
        tabIndex={first ? -1 : undefined}
        aria-label={`${label} pages${first ? "" : " (bottom)"}`}
      >
        {showEnds && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy || page === 0}
            aria-label={`First ${label} page`}
            onClick={() => changePage(0, "jump", first)}
          >
            First
          </button>
        )}
        <button
          ref={first ? firstPrev : undefined}
          type="button"
          className="btn btn-sm"
          disabled={busy || page === 0}
          aria-label={`Previous ${label} page`}
          onClick={() => changePage(page - 1, "prev", first)}
        >
          Previous
        </button>
        <span className="fine-print review-pager-range">
          Page {page + 1} of {last + 1} ({start + 1}–{start + visible.length} of{" "}
          {rows.length} {label})
        </span>
        <button
          ref={first ? firstNext : undefined}
          type="button"
          className="btn btn-sm"
          disabled={busy || page === last}
          aria-label={`Next ${label} page`}
          onClick={() => changePage(page + 1, "next", first)}
        >
          Next
        </button>
        {showEnds && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy || page === last}
            aria-label={`Last ${label} page`}
            onClick={() => changePage(last, "jump", first)}
          >
            Last
          </button>
        )}
      </nav>
    );
  }

  return { page, visible, firstPager, top: pager(true), bottom: pager(false) };
}
