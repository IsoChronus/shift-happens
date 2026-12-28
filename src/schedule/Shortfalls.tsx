import { groupBy } from "../lib/grouping";
import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { previousDate } from "../availability/intervalPreview";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useAnnouncement } from "../lib/announce";
import {
  assignmentsInRange,
  boardShiftClock,
  positionTitleWithSlot,
  positionWithSlot,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { desktopInvoke } from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import {
  canTakeReturnFocus,
  revealWithinScroller,
} from "../lib/revealInScroller";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import type { Finding, ValidationResult } from "../lib/validation";
import { ReviewReadError } from "./CauseParts";
import type { IssuesReturnFocus } from "./useInspectorLayout";

interface Opening {
  employee_id: string;
  assignment_id: string;
  status: "eligible" | "requires_confirmation";
  remaining: number;
}
interface Page {
  checked: number;
  total: number;
  matches: Opening[];
}
interface Period {
  start: string;
  end: string;
  people: Map<string, Finding>;
}

/** Matches `(DIAGNOSTIC_LIMIT / employee_ids.len()).min(32)` in editor_analysis.rs. */
const SHORTFALL_DIAGNOSTIC_LIMIT = 1_000;
const MAX_SHORTFALL_PAGE_SIZE = 32;

export function Shortfalls({
  shortfalls,
  result,
  employeeNames,
  assignments,
  schedule,
  disabled,
  onOutdated,
  onOpenAssignment,
  returnFocus,
  onConsumeReturnFocus,
  onClearReturnFocus,
}: {
  shortfalls: readonly Finding[];
  result: ValidationResult;
  employeeNames: ReadonlyMap<string, string>;
  assignments: readonly Assignment[];
  schedule: Schedule | null;
  /** No shift can be opened right now. */
  disabled: boolean;
  onOutdated: () => void;
  onOpenAssignment: (focus: string, id: string, employeeId: string) => void;
  returnFocus: IssuesReturnFocus | null;
  onConsumeReturnFocus?: ((id: number) => void) | undefined;
  onClearReturnFocus?: (() => void) | undefined;
}) {
  const minimumReturn =
    returnFocus && returnFocus.target.startsWith("minimum:")
      ? returnFocus
      : null;
  const [, initialPeriod, initialOffset, returnEmployee, returnShift] =
    minimumReturn?.target.split(":") ?? [];
  const [selection, setSelection] = useState({
    period: initialPeriod,
    offset: Number(initialOffset) || 0,
    // Set by the page buttons, which then stay in place while a page loads.
    paged: false,
  });
  const [pageHistory, setPageHistory] = useState<{
    scope: string;
    offsets: readonly number[];
  }>({ scope: "", offsets: [] });
  const [observedPageSize, setObservedPageSize] = useState<{
    scope: string;
    size: number;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pager = useRef<HTMLDivElement>(null);
  // Expand the returning employee so a match past the first three can take focus.
  const [expandedStaff, setExpandedStaff] = useState<ReadonlySet<string>>(
    () => new Set(returnEmployee ? [returnEmployee] : []),
  );
  const [syncedReturnId, setSyncedReturnId] = useState<number | null>(
    () => minimumReturn?.id ?? null,
  );
  if (minimumReturn === null) {
    if (syncedReturnId !== null) setSyncedReturnId(null);
  } else if (minimumReturn.id !== syncedReturnId) {
    setSyncedReturnId(minimumReturn.id);
    setSelection({
      period: initialPeriod,
      offset: Number(initialOffset) || 0,
      paged: false,
    });
    if (returnEmployee && !expandedStaff.has(returnEmployee)) {
      const next = new Set(expandedStaff);
      next.add(returnEmployee);
      setExpandedStaff(next);
    }
  }
  const { periods, keys, key, group, people, openings, locked } =
    useMemo(() => {
      const periods = new Map<string, Period>();
      for (const finding of shortfalls) {
        const { period_start: start, period_end_exclusive: end } =
          finding.context;
        if (
          !finding.employee_id ||
          typeof start !== "string" ||
          typeof end !== "string"
        )
          continue;
        const key = start + "/" + end;
        const period = periods.get(key) ?? {
          start,
          end,
          people: new Map<string, Finding>(),
        };
        period.people.set(finding.employee_id, finding);
        periods.set(key, period);
      }
      const keys = [...periods.keys()].sort();

      const key =
        selection.period && periods.has(selection.period)
          ? selection.period
          : keys[0];
      const group = key ? periods.get(key) : undefined;
      const people = [...(group?.people.keys() ?? [])].sort((a, b) =>
        (employeeNames.get(a) ?? a).localeCompare(employeeNames.get(b) ?? b),
      );

      const openings = new Map<string, Assignment>();
      let locked = 0;
      if (group)
        for (const row of assignmentsInRange(
          assignments,
          group.start,
          previousDate(group.end),
        )) {
          if (!row.open_shift || row.assigned_employee_id) continue;
          if (row.locked) locked++;
          else openings.set(row.id, row);
        }
      return { periods, keys, key, group, people, openings, locked };
    }, [assignments, shortfalls, selection.period, employeeNames]);
  const nominalPageSize = Math.max(
    1,
    Math.min(
      MAX_SHORTFALL_PAGE_SIZE,
      Math.floor(SHORTFALL_DIAGNOSTIC_LIMIT / Math.max(1, people.length)),
    ),
  );
  const pageScope = `${schedule?.id ?? ""}:${key ?? ""}:${people.length}`;
  const pageSize =
    observedPageSize && observedPageSize.scope === pageScope
      ? observedPageSize.size
      : nominalPageSize;
  const rawOffset =
    selection.period === key && selection.offset < openings.size
      ? selection.offset
      : 0;
  const offset =
    rawOffset > 0 ? Math.floor(rawOffset / pageSize) * pageSize : 0;
  const activeHistory =
    pageHistory.scope === pageScope ? pageHistory.offsets : [];
  const editable = schedule?.status === "draft" && !schedule.archived_at;
  const request =
    group && editable && openings.size && result.complete
      ? {
          schedule_id: schedule.id,
          expected_revision: schedule.revision,
          employee_ids: people,
          period_start: group.start,
          period_end_exclusive: group.end,
          offset,
        }
      : null;
  const hasRequest = request !== null;
  const query = useCommandQuery(request ? JSON.stringify(request) : null, () =>
    desktopInvoke<Page>("get_shortfall_matches", { request }),
  );
  const outdated = needsScheduleReload(query.errorCode);
  const page = query.error ? null : query.currentData;
  const partial = Boolean(page && (offset > 0 || page.checked < page.total));
  if (
    page &&
    page.checked > 0 &&
    offset + page.checked < page.total &&
    (!observedPageSize ||
      observedPageSize.scope !== pageScope ||
      observedPageSize.size !== page.checked)
  ) {
    setObservedPageSize({ scope: pageScope, size: page.checked });
  }
  const currentPage = Math.floor(offset / pageSize) + 1;
  const totalPages = page
    ? Math.max(currentPage, Math.ceil(page.total / pageSize))
    : null;
  function changePage(next: number, history: readonly number[]) {
    onClearReturnFocus?.();
    setPageHistory({ scope: pageScope, offsets: history });
    setSelection({ period: key, offset: next, paged: true });
    // The pressed button is disabled until the page loads.
    if (pager.current) {
      pager.current.focus({ preventScroll: true });
      revealWithinScroller(
        pager.current,
        rootRef.current?.closest<HTMLElement>(
          ".dock-inspector-content, .cause-panel",
        ) ?? null,
      );
    }
  }
  const matches = groupBy(page?.matches ?? [], (match) => match.employee_id);
  let progress = "";
  if (!editable)
    progress = schedule?.archived_at
      ? "Archived schedules cannot be edited."
      : "Reopen this schedule as a draft to assign open shifts.";
  else if (!openings.size)
    progress = locked
      ? "All open shifts in this period are locked."
      : "No open shifts in this period.";
  else if (!result.complete)
    progress =
      "Open-shift matching is unavailable because the rule check was truncated.";
  else if (query.error)
    progress = outdated
      ? "This schedule changed before open shifts could be checked."
      : "Couldn’t check open shifts against assignment rules.";
  else if (query.loading)
    progress = "Checking open shifts against assignment rules…";
  else if (page)
    progress =
      (partial
        ? `Open shifts ${offset + 1}–${offset + page.checked} of ${page.total}. `
        : "") +
      (page.matches.length
        ? "Choose a match to review it before assigning. Each option is evaluated separately."
        : partial
          ? "No suitable matches on this page."
          : "No suitable open shifts for this group.");
  const unchecked = !result.complete && !result.truncated;
  useAnnouncement(group && !unchecked ? progress : "");

  // Resolve and consume a delayed `minimum:...` return-focus request once the
  // shortfall matches query has settled, revealing the target inside `.cause-scroll`
  // without stealing focus from a newer user action.
  const consumeReturn = useEffectEvent((id: number) =>
    onConsumeReturnFocus?.(id),
  );
  useLayoutEffect(() => {
    if (!minimumReturn || !group || unchecked) return;
    if (hasRequest && query.loading) return;
    consumeReturn(minimumReturn.id);
    if (selection.paged) return;
    const container = rootRef.current;
    if (!container) return;
    const inspectorRoot =
      container.closest<HTMLElement>(".dock-inspector-content, .cause-panel") ??
      container;
    const exact = container.querySelector<HTMLElement>(
      `[data-finding-id="${CSS.escape(minimumReturn.target)}"]`,
    );
    const sameShift =
      !exact && initialPeriod === key && returnEmployee && returnShift
        ? container.querySelector<HTMLElement>(
            `[data-shortfall-match="${CSS.escape(`${returnEmployee}:${returnShift}`)}"]`,
          )
        : null;
    const employeeFallback =
      !exact && !sameShift && returnEmployee
        ? container.querySelector<HTMLElement>(
            `[data-shortfall-staff="${CSS.escape(returnEmployee)}"]`,
          )
        : null;
    const landing =
      exact ??
      sameShift ??
      employeeFallback ??
      inspectorRoot.querySelector<HTMLElement>("#issues-title");
    if (!landing) return;
    const active = document.activeElement;
    if (active === landing || canTakeReturnFocus(active, inspectorRoot)) {
      if (document.activeElement !== landing) {
        landing.focus({ preventScroll: true });
      }
      revealWithinScroller(landing, inspectorRoot);
    }
  }, [
    minimumReturn,
    group,
    unchecked,
    hasRequest,
    query.loading,
    page,
    query.error,
    selection.paged,
    initialPeriod,
    key,
    returnEmployee,
    returnShift,
  ]);

  // A recheck stops at the same output limit, so show what was found.
  if (unchecked)
    return (
      <p className="notice notice-error">
        Recheck the schedule to finish evaluating minimums.
      </p>
    );
  if (!group)
    return (
      <p className="muted">
        {result.truncated
          ? "The issue list is incomplete."
          : "No shortfalls in complete periods."}
      </p>
    );
  return (
    <div ref={rootRef} className="stack" data-shortfalls-root="">
      {result.truncated && (
        <p className="notice notice-warn">
          Only shortfalls from the displayed findings are included.
        </p>
      )}
      <label>
        Minimum period
        <select
          value={key}
          disabled={disabled || outdated}
          onChange={(e) => {
            onClearReturnFocus?.();
            setPageHistory({ scope: "", offsets: [] });
            setObservedPageSize(null);
            setSelection({ period: e.target.value, offset: 0, paged: false });
          }}
        >
          {keys.map((k) => {
            const period = periods.get(k)!;
            return (
              <option value={k} key={k}>
                {displayLocalDate(period.start)} –{" "}
                {displayLocalDate(previousDate(period.end))} (
                {period.people.size})
              </option>
            );
          })}
        </select>
      </label>
      <p className="field-help">{progress}</p>
      {query.error && (
        <ReviewReadError
          message={query.error}
          outdated={outdated}
          onOutdated={onOutdated}
          onRetry={query.reload}
          disabled={disabled}
        />
      )}
      {(page ? partial : request && selection.paged) && (
        <div
          className="cluster"
          role="group"
          aria-label="Pages of open shifts"
          ref={pager}
          tabIndex={-1}
        >
          <button
            type="button"
            className="btn btn-sm"
            disabled={!page || !offset}
            onClick={() => changePage(0, [])}
          >
            First
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!page || !offset}
            onClick={() => {
              if (!page) return;
              const recordedPrev = activeHistory[activeHistory.length - 1];
              const useHistory =
                recordedPrev !== undefined &&
                recordedPrev < offset &&
                recordedPrev % pageSize === 0;
              const prevOffset = useHistory
                ? recordedPrev
                : Math.max(0, offset - pageSize);
              changePage(
                prevOffset,
                useHistory ? activeHistory.slice(0, -1) : [],
              );
            }}
          >
            ‹ Previous
          </button>
          <span className="fine-print">
            Page {currentPage}
            {totalPages !== null ? ` of ${totalPages}` : ""}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!page?.checked || offset + page.checked >= page.total}
            onClick={() => {
              if (page)
                changePage(offset + page.checked, [...activeHistory, offset]);
            }}
          >
            Next ›
          </button>
        </div>
      )}
      {(() => {
        return (
          <ul className="ruled-list shortfall-unified-list">
            {people.map((id) => {
              const { metric, total, threshold, shortfall } =
                group.people.get(id)!.context;
              const amount = (n: unknown) =>
                metric === "paid_minutes"
                  ? formatHours(Number(n))
                  : `${Number(n)} shift${n === 1 ? "" : "s"}`;
              const totalNum = Number(total) || 0;
              const thresholdNum = Math.max(1, Number(threshold) || 1);
              const pct = Math.min(
                100,
                Math.round((totalNum / thresholdNum) * 100),
              );
              const sortedList = [...(matches.get(id) ?? [])].sort(
                (a, b) =>
                  a.status.localeCompare(b.status) || a.remaining - b.remaining,
              );
              const canExpand = Boolean(editable && openings.size > 0);
              const isExpanded = canExpand && expandedStaff.has(id);
              const togglePerson = () => {
                if (!canExpand) return;
                onClearReturnFocus?.();
                setExpandedStaff((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              };
              return (
                <li key={id} className="shortfall-card">
                  <div className="shortfall-head">
                    {canExpand ? (
                      <button
                        type="button"
                        className="shortfall-row-toggle"
                        data-shortfall-staff={id}
                        aria-expanded={isExpanded}
                        onClick={togglePerson}
                      >
                        <strong>
                          {employeeNames.get(id) ?? "Unknown staff"}
                        </strong>
                        <span className="fine-print">
                          {!result.complete
                            ? "Matching unavailable (check truncated)"
                            : query.error
                              ? outdated
                                ? "Schedule changed · reload to check"
                                : "Couldn’t check open shifts"
                              : query.loading && !page
                                ? "Checking open shifts…"
                                : page
                                  ? sortedList.length > 0
                                    ? partial
                                      ? `${sortedList.length} matching ${sortedList.length === 1 ? "opening" : "openings"} on this page`
                                      : `${sortedList.length} matching ${sortedList.length === 1 ? "opening" : "openings"}`
                                    : partial
                                      ? "No match on this page"
                                      : "No matching opening"
                                  : "Open-shift check unavailable"}
                        </span>
                      </button>
                    ) : (
                      <strong>
                        {employeeNames.get(id) ?? "Unknown staff"}
                      </strong>
                    )}
                    <span className="tag tag-warn display">
                      −{amount(shortfall)} ({amount(total)} /{" "}
                      {amount(threshold)})
                    </span>
                  </div>
                  <div className="shortfall-track" aria-hidden="true">
                    <div
                      className="shortfall-bar"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  {isExpanded && (
                    <div className="shortfall-matches-body">
                      {!result.complete ? (
                        <p className="fine-print">
                          Open-shift matching is unavailable because the rule
                          check was truncated.
                        </p>
                      ) : query.error ? (
                        <p className="fine-print">
                          {outdated
                            ? "Reload the schedule above to check matching open shifts."
                            : "Couldn’t check open shifts. Use Try again above."}
                        </p>
                      ) : query.loading && !page ? (
                        <p className="fine-print">Checking open shifts…</p>
                      ) : !page ? (
                        <p className="fine-print">
                          Open-shift matching is unavailable right now.
                        </p>
                      ) : sortedList.length === 0 ? (
                        <p className="fine-print">
                          {partial
                            ? "No suitable open shift on this page. Check other pages above."
                            : "No suitable open shifts for this person."}
                        </p>
                      ) : (
                        sortedList.map((m) => {
                          const row = openings.get(m.assignment_id);
                          if (!row) return null;
                          const focus =
                            "minimum:" +
                            key +
                            ":" +
                            offset +
                            ":" +
                            id +
                            ":" +
                            row.id;
                          const clean = m.status === "eligible";
                          return (
                            <button
                              key={row.id}
                              type="button"
                              className="minimum-match"
                              data-finding-id={focus}
                              data-shortfall-match={`${id}:${row.id}`}
                              aria-disabled={disabled || undefined}
                              onClick={() => {
                                if (!disabled)
                                  onOpenAssignment(focus, row.id, id);
                              }}
                            >
                              <strong title={positionTitleWithSlot(row)}>
                                {positionWithSlot(row)} ·{" "}
                                {displayLocalDate(row.schedule_date)} ·{" "}
                                {boardShiftClock(row)}
                              </strong>
                              <span className="shortfall-match-meta">
                                <span
                                  className={`tag ${clean ? "tag-ok" : "tag-warn"}`}
                                >
                                  {clean
                                    ? "✓ Eligible"
                                    : "▲ Needs confirmation"}
                                </span>
                                <span>
                                  {m.remaining
                                    ? amount(m.remaining) + " still needed"
                                    : "Meets minimum"}{" "}
                                  →
                                </span>
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        );
      })()}
    </div>
  );
}
