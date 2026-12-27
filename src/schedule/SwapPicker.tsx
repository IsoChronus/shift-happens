import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { localNow } from "../callOff/absence";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  type AssignmentIndex,
  assignmentsInRange,
  boardShiftClock,
  employeeLabel,
  positionCode,
  positionLabel,
  positionTitle,
  positionDescriptionWithSlot,
  positionTitleWithSlot,
  positionWithSlot,
  shiftClock,
} from "../lib/board";
import { firstEscape } from "../lib/dialogFocus";
import { formatHours } from "../lib/duration";
import { editorFindingLabel } from "../lib/editorText";
import { dayTitle } from "../lib/handoffWeeks";
import {
  getSwapTargetBlockers,
  type Candidates,
  type SwapWarning,
} from "../lib/scheduleEditor";
import { windowDate } from "../lib/localDate";
import {
  createRestLookup,
  totalPaidMinutes,
  prepareRestCalculation,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { needsScheduleReload, type Assignment } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { foldSearchText, plural } from "../lib/text";
import { LoadError } from "../RecordControls";

const SWAP_PAGE_SIZE = 24;
const BLOCKED_PAGE_SIZE = 16;

/** Only acknowledge warnings actually described beside a name. An overlap
 * across midnight need not mean two shifts on one operational date. */
function shownWarnings(preview: SwapEntry["preview"]): SwapWarning[] {
  const shown: SwapWarning[] = [];
  for (const leg of [preview.own, preview.theirs]) {
    if (!leg) continue;
    const { employee_id } = leg;
    if (leg.tier === 3)
      shown.push({ employee_id, code: "employee_assignment_overlap" });
    if (leg.sameDay)
      shown.push({ employee_id, code: "multiple_shifts_same_day" });
    if (leg.days) shown.push({ employee_id, code: "max_consecutive_workdays" });
  }
  return shown;
}

function createSwapSearch() {
  const cache = new WeakMap<Assignment, string>();
  return (shift: Assignment) => {
    let text = cache.get(shift);
    if (text === undefined) {
      const fields = [
        shift.open_shift ? "Open shift" : employeeLabel(shift),
        positionWithSlot(shift),
        shift.schedule_date,
        dayTitle(shift.schedule_date),
        shiftClock(shift),
        boardShiftClock(shift),
        shift.shift_name_snapshot,
        shift.position_name_snapshot,
      ];
      if (shift.roster_position_label) fields.push(positionCode(shift));
      text = foldSearchText(fields.join(" "));
      cache.set(shift, text);
    }
    return text;
  };
}

function tradeRest(
  gives: Assignment,
  lookup: ReturnType<typeof createRestLookup>,
  gets: ReturnType<typeof prepareRestCalculation>,
  getsRow: Assignment,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
) {
  const empId = gives.assigned_employee_id!;
  const ctx = lookup(empId, gets, gives);
  const {
    restBeforeMinutes: before,
    restAfterMinutes: after,
    sameDay,
    run,
  } = ctx;
  const days = run > gets.policy.maxConsecutiveWorkdays ? run : null;
  let otAdded = 0;
  const week = workweekRange(getsRow.schedule_date, policy.workweekStart);
  if (week) {
    const weekShifts = assignmentsInRange(
      roster.byPerson.get(empId) ?? [],
      week.start,
      week.endInclusive,
    );
    const beforeMin = totalPaidMinutes(weekShifts);
    const incoming = {
      ...getsRow,
      assigned_employee_id: empId,
      open_shift: false,
    };
    const afterMin = totalPaidMinutes([
      ...weekShifts.filter((s) => s.id !== gives.id),
      incoming,
    ]);
    const threshold = policy.weeklyOvertimeThresholdMinutes;
    const otBefore = Math.max(0, beforeMin - threshold);
    const otAfter = Math.max(0, afterMin - threshold);
    otAdded = Math.max(0, otAfter - otBefore);
  }
  return {
    employee_id: empId,
    days,
    sameDay: !!sameDay,
    otAdded,
    minutes:
      before === null
        ? after
        : after === null
          ? before
          : Math.min(before, after),
    tier: ctx.overlap ? 3 : ctx.short || days || otAdded > 0 ? 2 : 1,
  };
}

function createSwapPreview(
  row: Assignment,
  policy: SchedulingPolicy,
  roster: AssignmentIndex,
) {
  const rowRest = prepareRestCalculation(row, policy);
  const trades = createRestLookup(roster, policy);
  // Several positions and coverage slots can have the same hours. For the
  // person giving up this row, each such trade has identical rest, days, and OT.
  const byTime = new Map<string, ReturnType<typeof tradeRest>>();
  return (other: Assignment) => {
    const theirs = other.assigned_employee_id
      ? tradeRest(other, trades, rowRest, row, roster, policy)
      : null;
    let own = null;
    if (row.assigned_employee_id) {
      const key = [
        other.schedule_date,
        other.actual_start_datetime,
        other.actual_end_datetime,
        other.shift_paid_minutes_snapshot,
        other.shift_recovery_snapshot,
      ].join("|");
      own =
        byTime.get(key) ??
        tradeRest(
          row,
          trades,
          prepareRestCalculation(other, policy),
          other,
          roster,
          policy,
        );
      byTime.set(key, own);
    }
    return {
      tier: Math.max(own?.tier ?? 1, theirs?.tier ?? 1),
      own,
      theirs,
      samePos: other.shift_position_id === row.shift_position_id,
    };
  };
}

/** Only the visible trades need a paid-hours preview. Giving away one half
 * of a double can restore shared minutes to the shift the person keeps. */
function tradeMinutes(
  roster: AssignmentIndex,
  gives: Assignment,
  gets: Assignment,
) {
  const id = gives.assigned_employee_id!;
  const shifts = roster.byPerson.get(id) ?? [];
  const overlaps = (a: Assignment, b: Assignment) =>
    a.actual_start_datetime < b.actual_end_datetime &&
    b.actual_start_datetime < a.actual_end_datetime;
  // Only a later overlapping shift can lose or regain minutes. Any earlier
  // shift covering those same minutes also intersects the trade.
  // A shift falls on its schedule date, the following day, or both.
  const around = (shift: Assignment) =>
    assignmentsInRange(
      shifts,
      windowDate(shift.schedule_date, -1),
      windowDate(shift.schedule_date, 1),
    );
  const near = [...new Set([...around(gives), ...around(gets)])].filter(
    (s) => s.id !== gives.id && (overlaps(s, gives) || overlaps(s, gets)),
  );
  if (!near.length)
    return gets.shift_paid_minutes_snapshot - gives.shift_paid_minutes_snapshot;

  const incoming = { ...gets, assigned_employee_id: id, open_shift: false };
  return (
    totalPaidMinutes([...near, incoming]) - totalPaidMinutes([...near, gives])
  );
}

/** Compact tabular delta chip: "Jo +2h · 15.5h rest · +2h OT" */
function tradeChip(
  name: string,
  delta: number,
  leg: ReturnType<typeof tradeRest>,
) {
  const parts: string[] = [
    delta ? `${delta > 0 ? "+" : "−"}${formatHours(Math.abs(delta))}` : "±0h",
  ];
  if (leg.minutes !== null) {
    parts.push(
      leg.minutes < 0
        ? "overlap"
        : leg.minutes === 0
          ? "0h rest"
          : `${formatHours(leg.minutes)} rest`,
    );
  }
  if (leg.otAdded > 0) parts.push(`+${formatHours(leg.otAdded)} OT`);
  if (leg.sameDay) parts.push("2nd shift");
  if (leg.days) parts.push(`${leg.days}d run`);
  return {
    name,
    summary: parts.join(" · "),
    tone: leg.tier === 3 ? "danger" : leg.tier === 2 ? "warn" : "neutral",
  } as const;
}

type SwapEntry = {
  other: Assignment;
  preview: ReturnType<ReturnType<typeof createSwapPreview>>;
  /** Its shift is over, and the one being traded is not. */
  isOver: boolean;
};

const overLast = (a: SwapEntry, b: SwapEntry) =>
  Number(a.isOver) - Number(b.isOver);

// Same role first, then shorter or equal hours (helps reduce overtime).
function byFit(a: SwapEntry, b: SwapEntry) {
  return (
    overLast(a, b) ||
    Number(b.preview.samePos) - Number(a.preview.samePos) ||
    a.other.shift_paid_minutes_snapshot - b.other.shift_paid_minutes_snapshot ||
    a.other.schedule_date.localeCompare(b.other.schedule_date)
  );
}

// A group header gives the group's full count, and says when only part of
// the group is listed.
function groupCount(shown: number, total: number) {
  return shown < total ? `${shown} of ${total}` : String(total);
}

/** Every shift this one can trade places with: first those with enough rest
 * and no long run of days, then the others, then overlaps. In each group the
 * shifts that are over come last. The panel around it names the shift. */
export function SwapPicker({
  row,
  staffingRevision,
  roster,
  policy,
  candidates,
  disabled,
  onReload,
  onSwap,
  onPreviewSwap,
}: {
  row: Assignment;
  staffingRevision: number;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  candidates: Candidates | null;
  disabled: boolean;
  onReload: () => void;
  /** With the codes of the warnings that were on screen. */
  onSwap: (target: Assignment, shown: readonly SwapWarning[]) => void;
  /** Highlights the candidate swap target live on the board before confirming. */
  onPreviewSwap?: ((target: Assignment | null) => void) | undefined;
}) {
  const { findRosterIds, rows: swapTargets } = roster;
  const [swapSearch, setSwapSearch] = useState("");
  const [samePositionOnly, setSamePositionOnly] = useState(false);
  const [sameWeekOnly, setSameWeekOnly] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const [showExcluded, setShowExcluded] = useState<boolean | null>(null);
  const [swapLimit, setSwapLimit] = useState(SWAP_PAGE_SIZE);
  const [blockedLimit, setBlockedLimit] = useState(BLOCKED_PAGE_SIZE);
  const [now] = useState(() => localNow());
  const picker = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  // The candidate list covers the incoming employee. Only a staffed shift
  // has a holder who also needs to be eligible for the return shift.
  // Like direct candidates, retain the check across local note saves.
  // Each new request still uses the current revision from candidates.
  const {
    currentData: unavailable,
    loading,
    error,
    errorCode,
    reload,
  } = useCommandQuery(
    candidates && row.assigned_employee_id
      ? JSON.stringify([candidates.schedule_id, staffingRevision, row.id])
      : null,
    () => getSwapTargetBlockers(candidates!),
  );
  const outdated = needsScheduleReload(errorCode);
  const swapCandidates = row.locked || loading || outdated ? null : candidates;
  // A row can disappear during a refresh without firing mouseleave or blur.
  useEffect(() => {
    if (!swapCandidates) return;
    return () => onPreviewSwap?.(null);
  }, [swapCandidates, onPreviewSwap]);
  const rowWeek = useMemo(
    () => workweekRange(row.schedule_date, policy.workweekStart),
    [policy, row.schedule_date],
  );

  const swapText = useMemo(() => createSwapSearch(), []);
  const short = useMemo(
    () => shortNames([...roster.employeesById.values()]),
    [roster.employeesById],
  );
  // Rate every possible trade once. Typing and the role filter only narrow
  // these results; the search runs a render behind so typing stays smooth.
  const rated = useMemo(() => {
    const rec: SwapEntry[] = [];
    const caut: SwapEntry[] = [];
    const blk: SwapEntry[] = [];
    const restricted: { other: Assignment; reason: string }[] = [];
    if (!swapCandidates) return { rec, caut, blk, restricted };
    const incoming = new Map(
      swapCandidates.candidates.map((c) => [c.employee_id, c]),
    );
    const previewFor = createSwapPreview(row, policy, roster);
    const isComing = row.actual_end_datetime > now;
    for (const other of swapTargets) {
      if (other.id === row.id || other.locked) continue;
      if (
        other.assigned_employee_id === row.assigned_employee_id &&
        other.open_shift === row.open_shift
      )
        continue;
      const id = other.assigned_employee_id;
      const person = id && incoming.get(id);
      const blocker =
        id &&
        (!person
          ? "employee_ineligible"
          : person.status === "blocked"
            ? person.blockers[0]?.code
            : null);
      const reason = blocker || unavailable?.[other.id];
      if (reason) {
        const holder = blocker ? other : row;
        const name =
          short.get(holder.assigned_employee_id!) ?? employeeLabel(holder);
        restricted.push({
          other,
          reason: `${name} — ${editorFindingLabel(reason)}`,
        });
        continue;
      }
      const preview = previewFor(other);
      const isOver = isComing && other.actual_end_datetime <= now;
      const entry = { other, preview, isOver };
      if (preview.tier === 3) blk.push(entry);
      else if (preview.tier === 2) caut.push(entry);
      else rec.push(entry);
    }
    rec.sort(byFit);
    caut.sort(byFit);
    blk.sort(overLast);
    return { rec, caut, blk, restricted };
  }, [
    swapTargets,
    roster,
    row,
    policy,
    now,
    swapCandidates,
    unavailable,
    short,
  ]);

  const query = useDeferredValue(swapSearch);
  const matches = useMemo(() => {
    const q = foldSearchText(query.trim());
    const staffIds = q ? findRosterIds(query) : null;
    const keep = ({ other }: { other: Assignment }) => {
      if (samePositionOnly && other.shift_position_id !== row.shift_position_id)
        return false;
      if (
        sameWeekOnly &&
        rowWeek &&
        (other.schedule_date < rowWeek.start ||
          other.schedule_date > rowWeek.endInclusive)
      )
        return false;
      if (!q) return true;
      const id = other.assigned_employee_id;
      return Boolean(id && staffIds?.has(id)) || swapText(other).includes(q);
    };
    const reasons = new Map<string, number>();
    let excluded = 0;
    for (const entry of rated.restricted) {
      if (!keep(entry)) continue;
      excluded++;
      reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
    }
    return {
      rec: rated.rec.filter(keep),
      caut: rated.caut.filter(keep),
      blk: rated.blk.filter(keep),
      reasons,
      excluded,
    };
  }, [
    rated,
    query,
    samePositionOnly,
    sameWeekOnly,
    rowWeek,
    row,
    findRosterIds,
    swapText,
  ]);

  if (row.locked) {
    return (
      <p className="field-help">
        Unlock this shift to swap staff with another shift on the board.
      </p>
    );
  }
  if (outdated)
    return (
      <LoadError
        message={error}
        disabled={disabled}
        retryLabel="Reload schedule"
        onRetry={onReload}
      />
    );
  if (!swapCandidates) return <p className="as-lead">Checking who can swap…</p>;

  const recommended = matches.rec.slice(0, swapLimit);
  const caution = matches.caut.slice(
    0,
    Math.max(8, swapLimit - matches.rec.length),
  );
  const blocked = matches.blk;
  const totalVisible = matches.rec.length + matches.caut.length;

  /** Keyboard users continue on the first new row. Focus its description
   * so a held Enter key cannot immediately save a swap. */
  function focusAdded(added: SwapEntry | undefined, pointer: boolean) {
    if (added)
      focusAfterRender(
        () =>
          picker.current?.querySelector<HTMLElement>(
            `[data-shift="${CSS.escape(added.other.id)}"]`,
          ),
        pointer,
      );
  }

  const shortName = (shift: Assignment) =>
    short.get(shift.assigned_employee_id ?? "") ?? employeeLabel(shift);
  const renderRow = ({ other, preview, isOver }: SwapEntry) => {
    const who = other.open_shift ? "Open shift" : employeeLabel(other);
    const position = positionTitleWithSlot(other);
    const when = `${dayTitle(other.schedule_date)}, ${boardShiftClock(other)}`;
    const chips = [
      preview.theirs &&
        tradeChip(
          shortName(other),
          tradeMinutes(roster, other, row),
          preview.theirs,
        ),
      preview.own &&
        tradeChip(
          shortName(row),
          tradeMinutes(roster, row, other),
          preview.own,
        ),
    ].filter((chip): chip is ReturnType<typeof tradeChip> => Boolean(chip));
    const tierClass =
      preview.tier === 3
        ? " is-overlap"
        : preview.tier === 2
          ? " is-caution"
          : "";
    return (
      <li
        key={other.id}
        className={`as-row as-swap-row${tierClass}`}
        data-shift={other.id}
        tabIndex={-1}
        onMouseEnter={() => onPreviewSwap?.(other)}
        onMouseLeave={(event) => {
          if (!event.currentTarget.matches(":focus-within"))
            onPreviewSwap?.(null);
        }}
        onFocus={() => onPreviewSwap?.(other)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            onPreviewSwap?.(null);
        }}
      >
        <div className="as-swap-main">
          <div className="as-swap-top">
            <b>
              {who}
              {isOver && <span className="tag tag-muted">Past</span>}
            </b>
            <span className="as-swap-meta" title={position}>
              {positionWithSlot(other)} · {when}
            </span>
          </div>
          {chips.length > 0 && (
            <div className="as-swap-deltas">
              {chips.map((chip, i) => (
                <span
                  key={i}
                  className={`as-swap-delta${chip.tone !== "neutral" ? ` is-${chip.tone}` : ""}`}
                >
                  <strong>{chip.name}</strong> {chip.summary}
                </span>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Swap with ${who}, ${positionDescriptionWithSlot(other)}, ${when}`}
          aria-disabled={disabled || undefined}
          onClick={(event) => {
            // The second click of a double click would answer the next question.
            if (!disabled && event.detail <= 1) {
              onPreviewSwap?.(null);
              onSwap(other, shownWarnings(preview));
            }
          }}
        >
          Swap
        </button>
      </li>
    );
  };
  const hasFilters = Boolean(
    swapSearch.trim() || samePositionOnly || sameWeekOnly,
  );
  const excludedOpen = showExcluded ?? (!totalVisible && !blocked.length);

  return (
    <div ref={picker} className="swap-picker">
      {error && (
        <>
          <LoadError message={error} disabled={disabled} onRetry={reload} />
          <p className="field-help">
            The return shift could not be checked here. Choosing Swap checks
            both shifts before saving.
          </p>
        </>
      )}
      <div className="as-search">
        <input
          type="search"
          placeholder="Name, position or date…"
          aria-label="Find a shift to swap with"
          value={swapSearch}
          onChange={(e) => {
            setSwapSearch(e.target.value);
            setSwapLimit(SWAP_PAGE_SIZE);
            setBlockedLimit(BLOCKED_PAGE_SIZE);
          }}
          onKeyDown={(e) => {
            // Escape clears the search first, and closes the panel after that.
            if (!firstEscape(e.nativeEvent) || !swapSearch) return;
            e.preventDefault();
            setSwapSearch("");
            setSwapLimit(SWAP_PAGE_SIZE);
            setBlockedLimit(BLOCKED_PAGE_SIZE);
          }}
        />
      </div>
      <div className="as-swap-filters" role="group" aria-label="Swap filters">
        <button
          type="button"
          className={`btn btn-sm${samePositionOnly ? " btn-primary" : ""}`}
          aria-pressed={samePositionOnly}
          title={positionTitle(row)}
          onClick={() => setSamePositionOnly((v) => !v)}
        >
          Only {positionLabel(row)}
        </button>
        {rowWeek && (
          <button
            type="button"
            className={`btn btn-sm${sameWeekOnly ? " btn-primary" : ""}`}
            aria-pressed={sameWeekOnly}
            onClick={() => setSameWeekOnly((v) => !v)}
          >
            Same week
          </button>
        )}
      </div>

      {totalVisible + blocked.length > 0 && (
        <p className="field-help">
          Hour caps and weekend limits are also checked on save.
        </p>
      )}
      {recommended.length > 0 && (
        <>
          <h4>
            Ready to swap ({groupCount(recommended.length, matches.rec.length)})
          </h4>
          <ol className="as-list">{recommended.map(renderRow)}</ol>
        </>
      )}
      {caution.length > 0 && (
        <>
          <h4>
            Caution: rest, run, or overtime (
            {groupCount(caution.length, matches.caut.length)})
          </h4>
          <ol className="as-list">{caution.map(renderRow)}</ol>
        </>
      )}
      {recommended.length + caution.length < totalVisible && (
        <button
          type="button"
          className="btn btn-sm as-more"
          onClick={(event) => {
            setSwapLimit((limit) => limit + SWAP_PAGE_SIZE);
            focusAdded(
              matches.rec[recommended.length] ?? matches.caut[caution.length],
              event.detail > 0,
            );
          }}
        >
          Show more swaps ({recommended.length + caution.length} of{" "}
          {totalVisible} shown)
        </button>
      )}
      {blocked.length > 0 && (
        <details
          className="as-fold"
          open={showBlocked}
          onToggle={(event) => setShowBlocked(event.currentTarget.open)}
        >
          <summary>
            {plural(blocked.length, "shift overlaps", "shifts overlap")}
          </summary>
          {showBlocked && (
            <>
              <ol className="as-list">
                {blocked.slice(0, blockedLimit).map(renderRow)}
              </ol>
              {blocked.length > blockedLimit && (
                <button
                  type="button"
                  className="btn btn-sm as-more"
                  onClick={(event) => {
                    setBlockedLimit((limit) => limit + BLOCKED_PAGE_SIZE);
                    focusAdded(blocked[blockedLimit], event.detail > 0);
                  }}
                >
                  Show more ({blockedLimit} of {blocked.length} shown)
                </button>
              )}
            </>
          )}
        </details>
      )}
      {matches.excluded > 0 && (
        <details
          className="as-fold"
          open={excludedOpen}
          onToggle={(event) => setShowExcluded(event.currentTarget.open)}
        >
          <summary>
            {plural(
              matches.excluded,
              "shift can’t be swapped",
              "shifts can’t be swapped",
            )}
          </summary>
          <ul>
            {[...matches.reasons].map(([reason, count]) => (
              <li key={reason}>
                {reason} ({count})
              </li>
            ))}
          </ul>
        </details>
      )}
      {!matches.excluded && !totalVisible && !blocked.length && (
        <div className="as-no">
          <span>No unlocked shift matches.</span>
          {hasFilters && (
            <>
              {" "}
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  setSwapSearch("");
                  setSamePositionOnly(false);
                  setSameWeekOnly(false);
                  setSwapLimit(SWAP_PAGE_SIZE);
                  setBlockedLimit(BLOCKED_PAGE_SIZE);
                }}
              >
                Clear filters
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
