import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  useFocusAfterRender,
  useFocusOnRemoval,
} from "../hooks/useFocusAfterRender";
import { REVIEW_PAGE_SIZE, useReviewPages } from "../hooks/useReviewPages";
import {
  boardShiftClock,
  positionLabel,
  positionDescriptionWithSlot,
  positionTitleWithSlot,
  slotLabel,
  type AssignmentIndex,
} from "../lib/board";
import {
  hoursChange,
  noFreeCandidates,
  rankCandidates,
} from "../lib/candidateRanking";
import { QuickAssignPills } from "./CauseParts";
import { dayTitle } from "../lib/handoffWeeks";
import {
  candidatesMatch,
  getOpenCandidates,
  type Candidates,
} from "../lib/scheduleEditor";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  createRestLookup,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { Finding } from "../lib/validation";
import {
  findingText,
  preferredTime,
  type Cause,
  type CauseNames,
} from "./causes";
import { useRejectedAssignment } from "./useAssignmentCandidates";

const SHORT_LIST = 8;
const NAMED = 3;

/** Opens a shift, with the swaps showing when that is what is wanted. */
export type OpenShift = (
  returnTo: string,
  assignmentId: string,
  isSwap?: boolean,
) => void;

/** Keep the eight-shift preview. Returning from a shift opens its page. */
function useShortList({ findings }: Cause, opened: string | null) {
  const [page, setPage] = useState(() => {
    const index = opened ? findings.findIndex((f) => f.id === opened) : -1;
    return index < SHORT_LIST ? null : Math.floor(index / REVIEW_PAGE_SIZE);
  });
  const expanded = page !== null;
  const rows = useMemo(
    () => (expanded ? findings : findings.slice(0, SHORT_LIST)),
    [expanded, findings],
  );
  const pages = useReviewPages(rows, page ?? 0, setPage, "shifts");
  const focusAfterRender = useFocusAfterRender();
  return {
    visible: pages.visible,
    top: pages.top,
    bottom: pages.bottom,
    total: findings.length,
    expanded,
    toggle: () => {
      if (!expanded && findings.length > REVIEW_PAGE_SIZE)
        focusAfterRender(() => pages.firstPager.current);
      setPage(expanded ? null : 0);
    },
  };
}

type QuickAssign = (assignmentId: string, employeeId: string) => void;

interface RowActions {
  names: CauseNames;
  disabled: boolean;
  onOpen: OpenShift;
  onQuickAssign?: QuickAssign | undefined;
  onRetryCandidate?: ((assignmentId: string) => void) | undefined;
  mode: "preference" | "open" | "cover";
}

const shiftTitle = (row: Assignment) =>
  `${positionDescriptionWithSlot(row)}, ${dayTitle(row.schedule_date)} ${boardShiftClock(row)}`;

/** A page of fresh suggestions should only update the rows it answers. */
const ShiftRow = memo(function ShiftRow({
  finding,
  names,
  disabled,
  onOpen,
  onQuickAssign,
  onRetryCandidate,
  mode,
  candidates,
}: RowActions & {
  finding: Finding;
  candidates: CoverEntry | undefined;
}) {
  const row = names.shift(finding.assignment_id);
  const choose = useRef<HTMLButtonElement>(null);
  const day = row?.schedule_date ?? finding.operational_date;
  const preference = mode === "preference";
  const wants = preference && preferredTime(finding);
  const isSwap = preference && !!row?.assigned_employee_id && !row.locked;
  const label = isSwap
    ? "Find a swap"
    : preference || row?.locked
      ? "Open shift"
      : "Choose someone";
  const title = preference
    ? [
        finding.employee_id && names.full(finding.employee_id),
        day && dayTitle(day),
      ]
        .filter(Boolean)
        .join(", ")
    : row
      ? dayTitle(row.schedule_date)
      : findingText(finding, names);
  return (
    <li>
      {row && (
        <span
          className={`tod-card ${timeOfDayClass[timeOfDayOf(row)]}${row.assigned_employee_id ? "" : " is-open"}`}
          title={positionTitleWithSlot(row)}
        >
          <b>{positionLabel(row)}</b>
          <small>{boardShiftClock(row)}</small>
        </span>
      )}
      <div className="review-row-body">
        <p className="review-row-title">
          <b>
            {row
              ? slotLabel(
                  title,
                  row.coverage_slot_index_snapshot,
                  row.coverage_required_count_snapshot,
                )
              : title}
          </b>
        </p>
        <div className="review-row-sub">
          {preference
            ? wants
              ? `Prefers ${wants}`
              : findingText(finding, names)
            : mode === "open"
              ? "Open shift"
              : row && (
                  <WhoCanWork
                    row={row}
                    choose={choose}
                    candidates={candidates}
                    names={names}
                    disabled={disabled}
                    onQuickAssign={onQuickAssign}
                    onRetry={onRetryCandidate}
                  />
                )}
        </div>
      </div>
      {row && (
        <button
          ref={choose}
          type="button"
          className="btn btn-sm"
          data-finding-id={finding.id}
          aria-label={`${label}, ${shiftTitle(row)}`}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!disabled) onOpen(finding.id, row.id, isSwap);
          }}
        >
          {label}
        </button>
      )}
    </li>
  );
});

function findingsLabel(total: number) {
  return total > REVIEW_PAGE_SIZE
    ? `Browse all ${total} shifts`
    : `Show all ${total} shifts`;
}

function ShiftRows({
  list: { visible, top, bottom, total, expanded, toggle },
  candidates,
  ...actions
}: RowActions & {
  list: ReturnType<typeof useShortList>;
  candidates?: ReadonlyMap<string, CoverEntry> | null;
}) {
  return (
    <>
      {top}
      <ul className="review-rows">
        {visible.map((finding) => (
          <ShiftRow
            key={finding.id}
            {...actions}
            finding={finding}
            candidates={
              finding.assignment_id
                ? candidates?.get(finding.assignment_id)
                : undefined
            }
          />
        ))}
      </ul>
      {bottom}
      {total > SHORT_LIST && (
        <button
          type="button"
          className="btn-link"
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? "Show fewer" : findingsLabel(total)}
        </button>
      )}
    </>
  );
}

// Retain only what each row displays, not a full roster of rule evidence
// and rest calculations for every open shift.
function coverSummary(
  read: Candidates | undefined,
  row: Assignment,
  {
    schedule,
    roster,
    policy,
    lookup,
  }: {
    schedule: Schedule;
    roster: AssignmentIndex;
    policy: SchedulingPolicy;
    lookup: ReturnType<typeof createRestLookup>;
  },
) {
  try {
    if (!read || !candidatesMatch(read, schedule, row)) return null;
    const ranked = rankCandidates(read.candidates, row, roster, policy, lookup);
    const ready = ranked.filter((c) => c.tone === "ready");
    const closest = ranked.find((c) => c.tone === "caution");
    return {
      count: ready.length,
      ready: ready.slice(0, NAMED).map((c) => ({
        employeeId: c.employeeId,
        hours: hoursChange(c),
        summary: c.summary,
      })),
      unavailable: !ready.length && !closest ? noFreeCandidates(ranked) : null,
      closest: closest && {
        employeeId: closest.employeeId,
        text: closest.reasons[0]?.text ?? closest.summary,
      },
    };
  } catch {
    return null;
  }
}
type CoverSummary = ReturnType<typeof coverSummary>;
type CoverEntry =
  | { readonly kind: "ok"; readonly summary: CoverSummary }
  | { readonly kind: "error"; readonly message: string };

/** Read up to 1,000 shift/employee pairs per request, or one shift
 * for a larger roster. A roster or policy refresh also
 * invalidates suggestions when the schedule revision did not change. */
function useCandidates(
  rows: readonly Assignment[],
  schedule: Schedule,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  onOutdated: () => void,
) {
  const inputs = useMemo(
    () => ({
      schedule,
      roster,
      policy,
      lookup: createRestLookup(roster, policy),
    }),
    [schedule, roster, policy],
  );
  const [found, setFound] = useState<{
    inputs: typeof inputs;
    results: ReadonlyMap<string, CoverEntry>;
  } | null>(null);
  const results = found?.inputs === inputs ? found.results : null;
  function retry(id: string) {
    setFound((current) => {
      if (current?.inputs !== inputs || !current.results.has(id))
        return current;
      const remaining = new Map(current.results);
      remaining.delete(id);
      return { inputs, results: remaining };
    });
  }
  useRejectedAssignment(retry);
  useEffect(() => {
    if (schedule.status !== "draft" || schedule.archived_at) return;
    const limit = Math.max(
      1,
      Math.floor(1000 / Math.max(1, roster.employeesById.size)),
    );
    const pending: Assignment[] = [];
    for (const row of rows) {
      if (!row.locked && !results?.has(row.id)) pending.push(row);
      if (pending.length === limit) break;
    }
    if (!pending.length) return;
    let canceled = false;
    async function readPage(page: readonly Assignment[]): Promise<void> {
      const result = await getOpenCandidates(
        schedule,
        page.map((row) => row.id),
      ).catch(() => null);
      if (canceled) return;
      if (result && "error" in result) {
        const { code } = result.error;
        if (needsScheduleReload(code)) {
          // All suggestions and decisions rely on the same obsolete revision.
          onOutdated();
          return;
        }
        // A wide range can exceed the rule expansion budget even though its
        // individual shifts fit. Leave the rest for the next page.
        if (
          page.length > 1 &&
          (code === "candidate_input_limit_exceeded" ||
            code === "editor_output_limit_exceeded")
        ) {
          return readPage(page.slice(0, Math.ceil(page.length / 2)));
        }
      }
      const failed = !result || result.status !== "success";
      const errorMessage =
        result && "error" in result
          ? result.error.message
          : "Could not check who can work this shift.";
      const lists = new Map(
        result?.status === "success"
          ? result.data.map((data) => [data.assignment_id, data])
          : [],
      );
      const entries: (readonly [string, CoverEntry])[] = page.map((row) => [
        row.id,
        failed
          ? { kind: "error", message: errorMessage }
          : {
              kind: "ok",
              summary: coverSummary(lists.get(row.id), row, inputs),
            },
      ]);
      // A rejection may have removed another shift while this page loaded.
      setFound((current) => {
        const next = new Map(
          current?.inputs === inputs ? current.results : null,
        );
        for (const [id, entry] of entries) next.set(id, entry);
        return { inputs, results: next };
      });
    }
    void readPage(pending);
    return () => {
      canceled = true;
    };
  }, [inputs, rows, results, schedule, roster, onOutdated]);
  return { results, retry };
}

/** Who can work an open shift, with 1-click inline Quick-Assign pills for ready candidates. */
function WhoCanWork({
  row,
  choose,
  candidates,
  names,
  disabled,
  onQuickAssign,
  onRetry,
}: {
  row: Assignment;
  choose: RefObject<HTMLButtonElement | null>;
  candidates: CoverEntry | undefined;
  names: CauseNames;
  disabled: boolean;
  onQuickAssign?: QuickAssign | undefined;
  onRetry?: ((assignmentId: string) => void) | undefined;
}) {
  const candidateButton = useFocusOnRemoval(choose);
  if (row.locked) return "Locked. Unlock it to choose someone.";
  if (candidates === undefined) return "Checking who can work it…";
  if (candidates.kind === "error")
    return (
      <span className="cluster">
        <span>{candidates.message}</span>
        {onRetry && (
          <button
            type="button"
            className="btn-link"
            disabled={disabled}
            onClick={() => onRetry(row.id)}
          >
            Retry
          </button>
        )}
      </span>
    );
  const summary = candidates.summary;
  if (summary === null) return "Open the shift to see who can work it.";
  const { ready, count, closest } = summary;
  if (count) {
    const more = count - NAMED;
    if (onQuickAssign) {
      return (
        <QuickAssignPills
          options={ready.map((c) => ({
            employeeId: c.employeeId,
            label: names.short(c.employeeId),
            hours: c.hours,
            title: c.summary,
            ariaLabel: `Assign ${names.full(c.employeeId)} to ${shiftTitle(row)} (${c.hours})`,
          }))}
          disabled={disabled}
          buttonRef={candidateButton}
          moreCount={more}
          onPick={(employeeId) => onQuickAssign(row.id, employeeId)}
        />
      );
    }
    const first = ready.map((c) => names.short(c.employeeId)).join(", ");
    return more > 0 ? `${first} and ${more} more ready` : `${first} ready`;
  }
  if (closest)
    return `No one ready. Closest: ${names.short(closest.employeeId)}, ${closest.text}`;
  return summary.unavailable;
}

/** Open shifts, each with the people who could take it. */
export function OpenRows({
  cause,
  names,
  roster,
  schedule,
  policy,
  opened,
  disabled,
  onOutdated,
  onOpen,
  onQuickAssign,
}: {
  cause: Cause;
  names: CauseNames;
  roster: AssignmentIndex;
  schedule: Schedule;
  policy: SchedulingPolicy;
  opened: string | null;
  disabled: boolean;
  onOutdated: () => void;
  onOpen: OpenShift;
  onQuickAssign?: QuickAssign | undefined;
}) {
  const list = useShortList(cause, opened);
  // Each answer checks everyone, so only the listed shifts are asked about.
  const rows = useMemo(
    () => list.visible.flatMap((f) => names.shift(f.assignment_id) ?? []),
    [list.visible, names],
  );
  const { results: candidates, retry } = useCandidates(
    rows,
    schedule,
    roster,
    policy,
    onOutdated,
  );
  return (
    <ShiftRows
      list={list}
      names={names}
      disabled={disabled}
      onOpen={onOpen}
      onQuickAssign={onQuickAssign}
      onRetryCandidate={retry}
      mode={
        schedule.status === "draft" && !schedule.archived_at ? "cover" : "open"
      }
      candidates={candidates}
    />
  );
}

/** People at a time they would not pick, each with a way to a swap. */
export function PreferenceRows({
  cause,
  names,
  opened,
  disabled,
  onOpen,
}: {
  cause: Cause;
  names: CauseNames;
  opened: string | null;
  disabled: boolean;
  onOpen: OpenShift;
}) {
  const list = useShortList(cause, opened);
  return (
    <ShiftRows
      list={list}
      names={names}
      disabled={disabled}
      onOpen={onOpen}
      mode="preference"
    />
  );
}
