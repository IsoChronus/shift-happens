import { useEffect, useMemo, useRef, useState } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { REVIEW_PAGE_SIZE, useReviewPages } from "../hooks/useReviewPages";
import { revealWithinScroller } from "../lib/revealInScroller";
import {
  boardShiftClock,
  positionTitleWithSlot,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { hoursChange } from "../lib/candidateRanking";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import {
  QuickAssignPills,
  ReviewReadError,
  type OpenFinding,
} from "./CauseParts";
import type { Cause, CauseNames } from "./causes";
import { useQuickCovers, type IssueReview } from "./quickCovers";
import type { IssuesReturnFocus } from "./useInspectorLayout";

/** One open shift row with inline quick-assign pills directly beneath it. */
export function OpenShiftCoverRow({
  id,
  row,
  expanded,
  schedule,
  roster,
  policy,
  review,
  disabled,
  onToggleExpand,
  onOpen,
  onOutdated,
  onQuickAssign,
}: {
  id: string;
  row: Assignment;
  expanded: boolean;
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  review: IssueReview;
  disabled: boolean;
  onToggleExpand: () => void;
  onOpen: OpenFinding;
  onOutdated: () => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
}) {
  const supportsQuick = Boolean(
    onQuickAssign && schedule && roster && policy && !row.locked,
  );
  const canQuick = expanded && supportsQuick;
  const { options, loading, error, outdated, reload } = useQuickCovers(
    schedule,
    canQuick ? row : null,
    roster,
    policy,
    review.refresh,
    review.reviewed,
    review.remember,
  );
  const label = `${positionWithSlot(row)} · ${dayTitle(row.schedule_date)} ${boardShiftClock(row)}`;
  return (
    <li className={`open-cover-row${canQuick ? " is-expanded" : ""}`}>
      <div className="open-cover-head">
        <button
          type="button"
          className="open-cover-trigger"
          data-finding-id={id}
          aria-expanded={supportsQuick ? expanded : undefined}
          aria-disabled={disabled || undefined}
          title={positionTitleWithSlot(row)}
          onClick={() => {
            if (disabled) return;
            if (!supportsQuick) {
              onOpen(id, row.id);
              return;
            }
            onToggleExpand();
          }}
        >
          <span className="open-cover-label">{label}</span>
          {row.locked && <span className="tag">Locked</span>}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!disabled) onOpen(id, row.id);
          }}
        >
          {row.locked ? "View" : "All options →"}
        </button>
      </div>
      {canQuick && (
        <div
          className="open-cover-body"
          role="group"
          aria-label={`Quick fill for ${label}`}
        >
          {loading && (
            <span className="fine-print">Checking clean covers…</span>
          )}
          {error && (
            <ReviewReadError
              message={error}
              outdated={outdated}
              onOutdated={onOutdated}
              onRetry={reload}
              disabled={disabled}
            />
          )}
          {options && options.length > 0 && onQuickAssign && (
            <QuickAssignPills
              options={options.map((c) => ({
                employeeId: c.employeeId,
                label: c.name,
                hours: hoursChange(c),
                title: c.summary,
              }))}
              disabled={disabled}
              onPick={(employeeId) => onQuickAssign(row, employeeId)}
            />
          )}
          {options?.length === 0 && (
            <span className="fine-print">No clean cover found.</span>
          )}
        </div>
      )}
    </li>
  );
}

const INITIAL_OPEN_ROWS = 12;

/** Shared list of open shifts using OpenShiftCoverRow with inline quick-assign. */
export function OpenShiftCoverList({
  review,
  cause,
  names,
  schedule,
  roster,
  policy,
  returnFocus,
  onClearReturnFocus,
  disabled,
  onOpen,
  onOutdated,
  onQuickAssign,
}: {
  review: IssueReview;
  cause: Cause;
  names: CauseNames;
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  returnFocus: IssuesReturnFocus | null;
  onClearReturnFocus?: (() => void) | undefined;
  disabled: boolean;
  onOpen: OpenFinding;
  onOutdated: () => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
}) {
  const items = useMemo(
    () =>
      cause.findings.flatMap((f) => {
        const row = names.shift(f.assignment_id);
        return row ? [{ id: `chip:${f.id}`, row }] : [];
      }),
    [cause.findings, names],
  );
  const returnTarget = returnFocus?.target ?? null;
  const returnIdx = returnTarget
    ? items.findIndex(({ id }) => id === returnTarget)
    : -1;
  const [showsAll, setShowsAll] = useState(
    () => returnIdx >= INITIAL_OPEN_ROWS,
  );
  const [page, setPage] = useState(() =>
    returnIdx >= INITIAL_OPEN_ROWS
      ? Math.floor(returnIdx / REVIEW_PAGE_SIZE)
      : 0,
  );
  const [syncedReturnId, setSyncedReturnId] = useState<number | null>(() =>
    returnFocus && returnIdx >= 0 ? returnFocus.id : null,
  );
  if (returnFocus === null) {
    if (syncedReturnId !== null) setSyncedReturnId(null);
  } else if (returnFocus.id !== syncedReturnId && returnIdx >= 0) {
    setSyncedReturnId(returnFocus.id);
    if (returnIdx >= INITIAL_OPEN_ROWS) {
      setShowsAll(true);
      setPage(Math.floor(returnIdx / REVIEW_PAGE_SIZE));
    } else {
      setPage(0);
    }
  }
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const pendingQuickFocusRef = useRef<{ id: string; index: number } | null>(
    null,
  );
  const focusAfterRender = useFocusAfterRender();
  const activeItems = useMemo(
    () => (showsAll ? items : items.slice(0, INITIAL_OPEN_ROWS)),
    [items, showsAll],
  );
  const handlePage = (nextPage: number) => {
    onClearReturnFocus?.();
    setPage(nextPage);
  };
  const pages = useReviewPages(activeItems, page, handlePage, "open shifts");

  const focusQuickTarget = (targetId: string, fallbackIndex: number) => {
    const root = wrapRef.current;
    if (!root) return document.getElementById("issues-title");
    const same = root.querySelector<HTMLElement>(
      `[data-finding-id="${CSS.escape(targetId)}"]`,
    );
    if (same) return same;
    const triggers = [
      ...root.querySelectorAll<HTMLElement>("[data-finding-id]"),
    ];
    return (
      triggers[
        Math.min(Math.max(fallbackIndex, 0), Math.max(triggers.length - 1, 0))
      ] ??
      root
        .closest(".cause-panel, .dock-inspector, .dock-sheet-wrap")
        ?.querySelector<HTMLElement>("#issues-title") ??
      document.getElementById("issues-title")
    );
  };

  useEffect(() => {
    const pending = pendingQuickFocusRef.current;
    if (!pending) return;
    if (pages.visible.some((entry) => entry.id === pending.id)) return;
    pendingQuickFocusRef.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== null
    )
      return;
    const target = focusQuickTarget(pending.id, pending.index);
    if (target) {
      target.focus({ preventScroll: true });
      revealWithinScroller(
        target,
        wrapRef.current?.closest<HTMLElement>(
          ".dock-inspector-content, .cause-panel",
        ) ?? null,
      );
    }
  }, [pages.visible]);

  return (
    <div ref={wrapRef} className="open-cover-wrap">
      <ul className="open-cover-list" aria-label="Open shifts">
        {pages.visible.map((item, visibleIndex) => (
          <OpenShiftCoverRow
            key={item.id}
            id={item.id}
            row={item.row}
            expanded={expandedId === item.id}
            schedule={schedule}
            roster={roster}
            policy={policy}
            review={review}
            disabled={disabled}
            onToggleExpand={() => {
              pendingQuickFocusRef.current = null;
              onClearReturnFocus?.();
              setExpandedId((cur) => (cur === item.id ? null : item.id));
            }}
            onOpen={onOpen}
            onOutdated={onOutdated}
            onQuickAssign={
              onQuickAssign
                ? (assignment, employeeId) => {
                    pendingQuickFocusRef.current = {
                      id: item.id,
                      index: visibleIndex,
                    };
                    onQuickAssign(assignment, employeeId);
                    setExpandedId(null);
                    focusAfterRender(
                      () => focusQuickTarget(item.id, visibleIndex),
                      true,
                    );
                  }
                : undefined
            }
          />
        ))}
      </ul>
      {pages.bottom}
      {items.length > INITIAL_OPEN_ROWS && (
        <button
          type="button"
          className="btn-link cause-more"
          aria-expanded={showsAll}
          onClick={() => {
            onClearReturnFocus?.();
            setShowsAll((v) => !v);
            setPage(0);
          }}
        >
          {showsAll ? "Show fewer" : `Show all ${items.length} open shifts`}
        </button>
      )}
    </div>
  );
}
