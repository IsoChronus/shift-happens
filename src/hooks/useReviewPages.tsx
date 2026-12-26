import { useEffect, useMemo, useRef } from "react";

export const REVIEW_PAGE_SIZE = 50;

/** Only mount the visible rows. Counts and decisions still use the full result. */
export function useReviewPages<T>(
  rows: readonly T[],
  requestedPage: number,
  onPage: (page: number) => void,
  label: string,
  busy = false,
) {
  const firstPager = useRef<HTMLDivElement>(null);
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
    direction: "prev" | "next",
    fromFirst: boolean,
  ) {
    onPage(next);
    const targetDisabled = direction === "prev" ? next <= 0 : next >= last;
    if (fromFirst && !targetDisabled) return;
    const focusButton =
      direction === "prev"
        ? targetDisabled
          ? firstNext.current
          : firstPrev.current
        : targetDisabled
          ? firstPrev.current
          : firstNext.current;
    requestAnimationFrame(() => {
      if (focusButton && !focusButton.disabled)
        focusButton.focus({ preventScroll: true });
      else firstPager.current?.focus({ preventScroll: true });
      if (!fromFirst) firstPager.current?.scrollIntoView({ block: "start" });
    });
  }

  function pager(first: boolean) {
    if (!last) return null;
    return (
      <div
        className="cluster"
        ref={first ? firstPager : undefined}
        tabIndex={first ? -1 : undefined}
        aria-label={first ? `${label} pages` : undefined}
      >
        <button
          ref={first ? firstPrev : undefined}
          type="button"
          className="btn btn-sm"
          disabled={busy || page === 0}
          onClick={() => changePage(page - 1, "prev", first)}
        >
          Previous
        </button>
        <span role={first ? "status" : undefined} className="fine-print">
          {start + 1}–{start + visible.length} of {rows.length} {label}
        </span>
        <button
          ref={first ? firstNext : undefined}
          type="button"
          className="btn btn-sm"
          disabled={busy || page === last}
          onClick={() => changePage(page + 1, "next", first)}
        >
          Next
        </button>
      </div>
    );
  }

  return { page, visible, firstPager, top: pager(true), bottom: pager(false) };
}
