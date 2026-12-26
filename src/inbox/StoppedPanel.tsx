import { memo, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { LoadingLine } from "../components/LoadingLine";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { onAppEvent } from "../lib/appEvents";
import type { AttentionSummary } from "../lib/attentionSignals";
import {
  assignmentsInRange,
  employeeLabel,
  isOpen,
  positionLabel,
  positionTitle,
  positionWithSlot,
  shiftClock,
  shiftsByPerson,
} from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { listEmployees, type Employee } from "../lib/employees";
import { getSettings, readCommandResult } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import { shiftBeforeDate } from "../lib/localDateTime";
import { changesOnlyAvailability } from "../lib/operations";
import {
  loadRecentSchedule,
  readRecentChanges,
  recentScheduleIds,
  type ChangedShift,
  type RecentChange,
} from "../lib/recentChanges";
import { candidatesMatch, getCandidates } from "../lib/scheduleEditor";
import {
  listAssignments,
  listAssignmentsOn,
  planChoiceDetails,
  planChoiceLabel,
  scheduleHref,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  policyFromSettings,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { shortNames } from "../lib/shortNames";
import { staffLabels } from "../lib/staffLabels";
import { timeOfDayClass } from "../lib/timeOfDay";
import { LoadError } from "../RecordControls";
import { shiftsBeside, windowsBeside } from "../schedule/besideShifts";
import { planLabel } from "../year/yearPlan";
import { changeLine, changeSentence } from "./changeText";
import { MiniBoard, type MiniBoardPerson } from "./MiniBoard";
import { countWord, daysBetween, orList } from "./words";

const EARLIER_SHOWN = 4;

interface Plan {
  readonly schedule: Schedule;
  /** In the schedule's own order. */
  readonly rows: readonly Assignment[];
  readonly byId: ReadonlyMap<string, Assignment>;
  readonly complete: boolean;
}

/** Use the mini board's position labels for both sides of a change. A
 * removed shift has only the code saved with the edit. */
function displayChange(change: RecentChange, { byId }: Plan) {
  const display = (shift: ChangedShift, row: Assignment | undefined) => ({
    ...shift,
    code: row ? positionLabel(row) : shift.code,
    title: row && positionTitle(row),
    // Older edits only stored the schedule date.
    startsNextDay: row
      ? row.coverage_start_offset_snapshot === 1
      : !!shift.startsNextDay,
  });
  const first = byId.get(change.shift.id);
  const second = change.other ? byId.get(change.other.id) : undefined;
  const shift = display(change.shift, first);
  const other = change.other && display(change.other, second);
  const pair = change.kind === "swapped" || change.kind === "paired";
  if (
    pair &&
    other &&
    shift.code === other.code &&
    shift.date === other.date &&
    shift.startsNextDay === other.startsNextDay
  ) {
    const detail = (row: Assignment) =>
      `${positionWithSlot(row)} ${shiftClock(row)}`;
    if (first) shift.code = detail(first);
    if (second) other.code = detail(second);
  }
  const title =
    pair && other?.title && other.title !== shift.title
      ? [shift.title, other.title].filter(Boolean).join(" · ")
      : shift.title;
  return { ...change, shift, other, title };
}

type DisplayChange = ReturnType<typeof displayChange>;

interface Loaded {
  readonly changes: readonly DisplayChange[];
  /** Schedules that still exist, by id. */
  readonly plans: ReadonlyMap<string, Plan>;
  /** Everyone's name as the schedule shows it, by id. */
  readonly names: ReadonlyMap<string, string>;
  /** The same people, as a sentence calls them. */
  readonly short: ReadonlyMap<string, string>;
  readonly staff: ReadonlyMap<string, Employee>;
  readonly policy: SchedulingPolicy;
}

/** Null when the schedule was deleted. */
async function loadPlan(id: string, changes: readonly RecentChange[]) {
  const schedule = await loadRecentSchedule(id);
  if (!schedule) return null;
  // Only the weeks shown on the mini boards and the other legs of swaps
  // need to cross IPC. Read them together at one schedule revision.
  const dates = new Set<string>();
  for (const { scheduleId, shift, other } of changes) {
    if (scheduleId !== id) continue;
    for (const date of weekAround(schedule, shift.date)) dates.add(date);
    if (
      other &&
      other.date >= schedule.start_date &&
      other.date <= schedule.end_date
    )
      dates.add(other.date);
  }
  return {
    schedule,
    rows: dates.size
      ? readCommandResult(await listAssignmentsOn(schedule, [...dates].sort()))
      : [],
    complete:
      dates.size === daysBetween(schedule.start_date, schedule.end_date) + 1,
  };
}

async function load(changes: readonly RecentChange[]): Promise<Loaded> {
  const ids = recentScheduleIds(changes);
  const [staff, settings, loaded] = await Promise.all([
    listEmployees("all", null, "", { omit_notes: true }).then(
      readCommandResult,
    ),
    getSettings().then(readCommandResult),
    Promise.all(ids.map((id) => loadPlan(id, changes))),
  ]);
  const found = loaded.filter((plan) => plan !== null);
  const labels = staffLabels(staff, ...found.map((plan) => plan.rows));
  const employees = labels.employees();
  const names = new Map(
    employees.map((person) => [person.id, person.display_name]),
  );
  const plans = new Map<string, Plan>();
  for (const { schedule, rows, complete } of found) {
    const labelled = labels.assignments(rows);
    for (const row of labelled)
      if (row.assigned_employee_id && !names.has(row.assigned_employee_id))
        names.set(row.assigned_employee_id, employeeLabel(row));
    plans.set(schedule.id, {
      schedule,
      rows: labelled,
      complete,
      byId: new Map(labelled.map((row) => [row.id, row])),
    });
  }
  return {
    changes: changes.flatMap((change) => {
      const plan = plans.get(change.scheduleId);
      return plan ? [displayChange(change, plan)] : [];
    }),
    plans,
    names,
    short: shortNames(
      [...names].map(([id, display_name]) => ({ id, display_name })),
    ),
    staff: new Map(employees.map((person) => [person.id, person])),
    policy: policyFromSettings(settings),
  };
}

/** The seven days of the schedule week that holds `date`. */
function weekAround({ start_date, end_date }: Schedule, date: string) {
  const week = Math.floor(daysBetween(start_date, date) / 7);
  const first = moveDate(start_date, week * 7);
  return Array.from({ length: 7 }, (_, i) => moveDate(first, i)).filter(
    (day) => day >= start_date && day <= end_date,
  );
}

const holder = (row: Assignment | undefined) =>
  row && !isOpen(row) ? row.assigned_employee_id : null;

/** The people this change is about, then whoever works most like it that
 * week. */
function peopleAround(
  first: readonly (string | null)[],
  size: number,
  positionId: string | undefined,
  week: readonly Assignment[],
  names: Loaded["names"],
): readonly MiniBoardPerson[] {
  const wanted = new Set(first.filter((id) => id !== null));
  const work = new Map<string, number>();
  for (const row of week) {
    const id = holder(row);
    // Any count of the same position outweighs the rest of the week.
    if (id)
      work.set(
        id,
        (work.get(id) ?? 0) + (row.shift_position_id === positionId ? 100 : 1),
      );
  }
  for (const [id] of [...work].sort(
    ([a, x], [b, y]) =>
      y - x || (names.get(a) ?? "").localeCompare(names.get(b) ?? ""),
  ))
    wanted.add(id);
  return [...wanted]
    .slice(0, size)
    .map((id) => ({ id, name: names.get(id) ?? "Former employee" }));
}

/** Who could take an open shift, best first. The person it was just taken from
 * is no suggestion. */
function openHint(
  others: readonly RankedCandidate[],
  ready: readonly RankedCandidate[],
  takenFrom: string | null,
  short: Loaded["short"],
) {
  if (ready.length > 3)
    return `${countWord(ready.length)} people could take it.`;
  if (ready.length > 0) {
    const names = ready.map((one) => short.get(one.employeeId) ?? one.name);
    return `${orList(names)} could take it.`;
  }
  const nobody = takenFrom ? "Nobody else" : "Nobody";
  return others.some((one) => one.assignable)
    ? `${nobody} can take it without a warning.`
    : `${nobody} can take it under the current rules.`;
}

function ChangePanel({
  change,
  plan,
  detail,
  loaded,
  today,
  visible,
  rechecking,
  refreshVersion,
  onRetry,
}: {
  change: DisplayChange;
  plan: Plan;
  detail: string | undefined;
  loaded: Loaded;
  today: string;
  visible: boolean;
  rechecking: boolean;
  refreshVersion: number;
  onRetry: () => void;
}) {
  const { schedule, rows, byId } = plan;
  const { names, short, staff, policy } = loaded;
  const { shift, other, kind, takenFrom } = change;
  const row = byId.get(shift.id);
  const current = holder(row);
  const editable = schedule.status === "draft" && !schedule.archived_at;
  const askable =
    row !== undefined &&
    !row.locked &&
    current === null &&
    editable &&
    !shiftBeforeDate(row, today);
  // Ranking uses the whole workday run and the adjacent weeks. Include
  // refreshVersion so Inbox Refresh and Try again actually re-run checks.
  const roster = useAsyncQuery(
    askable ? `${schedule.id}:${schedule.revision}:${refreshVersion}` : null,
    async () => {
      const [neighbors, full] = await Promise.all([
        windowsBeside(schedule),
        plan.complete
          ? rows
          : listAssignments(schedule.id, undefined, schedule.revision).then(
              readCommandResult,
            ),
      ]);
      return {
        byPerson: shiftsByPerson(full),
        beside: shiftsBeside(full, neighbors),
        employeesById: staff,
        label: (id: string, display: string) => names.get(id) ?? display,
      };
    },
  );
  const query = useAsyncQuery(
    askable && !rechecking
      ? [
          schedule.id,
          schedule.revision,
          row.id,
          row.revision,
          refreshVersion,
        ].join(":")
      : null,
    async () => {
      const read = readCommandResult(
        await getCandidates(schedule.id, shift.id),
      );
      if (!row || !candidatesMatch(read, schedule, row))
        throw new Error("The schedule changed while checking cover.");
      return {
        row,
        candidates: read.candidates.filter(
          (one) => one.employee_id !== takenFrom,
        ),
      };
    },
  );
  const context = roster.currentData;
  const matched = query.currentData;
  const read = useMemo(
    () =>
      matched && context
        ? rankCandidates(matched.candidates, matched.row, context, policy)
        : null,
    [matched, context, policy],
  );
  if (!visible) return null;
  const failed = roster.error || query.error;
  const ready = !askable || !!read || !!failed;
  const others = read ?? [];
  const free = others.filter((one) => one.tone === "ready");

  const date = row?.schedule_date ?? shift.date;
  const days = weekAround(schedule, date);
  const week = assignmentsInRange(rows, days[0], days.at(-1));
  const otherRow = other ? byId.get(other.id) : undefined;
  const people = peopleAround(
    [
      row ? (current ?? takenFrom) : shift.personId,
      holder(otherRow),
      ...free.slice(0, 3).map((one) => one.employeeId),
    ],
    other ? 4 : 3,
    row?.shift_position_id,
    week,
    names,
  );

  let hint: string | null = null;
  if (!row) {
    if (kind !== "removed") hint = "That shift is no longer in the schedule.";
  } else if (current) {
    if (current !== shift.personId || kind === "undone" || kind === "redone")
      hint = `${short.get(current) ?? "Someone"} has it now.`;
  } else if (row.locked) hint = "This open shift is locked.";
  else if (read) hint = openHint(others, free, takenFrom, short);
  else if (!failed && shift.personId) hint = "It is open now.";

  return (
    <>
      <div className="stopped-schedule-bar">
        <span className="stopped-schedule-name prewrap">
          {planLabel(schedule)}
          {detail && ` · ${detail}`}
        </span>
        <span
          className={`tag ${schedule.archived_at ? "tag-archived" : schedule.status === "final" ? "tag-final" : "tag-draft"}`}
        >
          {schedule.archived_at
            ? "Archived"
            : schedule.status === "final"
              ? "Final"
              : "Draft"}
        </span>
      </div>
      <p className="stopped-text">
        <b id="stopped-text" tabIndex={-1} title={change.title}>
          {changeSentence(change, (id) =>
            id ? (names.get(id) ?? "someone") : "nobody",
          )}
        </b>{" "}
        {hint}
      </p>
      {failed && (
        <LoadError
          message="Couldn’t check who can cover this shift."
          onRetry={() => {
            roster.reload();
            query.reload();
            onRetry();
          }}
        />
      )}
      <div className="mini-wrap" aria-busy={!ready}>
        {!ready ? (
          <div className="mini-loading">
            <LoadingLine text="Checking who can cover this week…" />
          </div>
        ) : (
          days.length > 0 && (
            <MiniBoard
              scheduleId={schedule.id}
              days={days}
              shifts={week}
              people={people}
              marked={
                new Set([shift.id, other?.id].filter((id) => id !== undefined))
              }
              gap={row ? null : { personId: shift.personId, date: shift.date }}
            />
          )
        )}
      </div>
      <div className="stopped-actions">
        <Link
          className="btn"
          to={
            scheduleHref(schedule.id) +
            (row ? `&assignment=${encodeURIComponent(row.id)}` : "")
          }
        >
          {row && editable ? "Carry on from here →" : "Open the schedule →"}
        </Link>
        <span className="fine-print">
          Click any shift above to jump directly
        </span>
      </div>
    </>
  );
}

export const StoppedPanel = memo(function StoppedPanel({
  today,
  planLabels,
  visible,
  refreshVersion,
  showHeading = true,
}: {
  today: string;
  planLabels: AttentionSummary["planLabels"];
  visible: boolean;
  refreshVersion: number;
  showHeading?: boolean | undefined;
}) {
  const [changes, setChanges] = useState(readRecentChanges);
  const [shownId, setShownId] = useState<string | null>(null);
  const focusAfter = useFocusAfterRender();
  // Keep the selected shift and both reads while the decision preview is
  // open. A record change invalidates cover too, even if only PTO changed.
  const [pendingChange, setPendingChange] = useState<{
    roster: boolean;
  } | null>(null);
  useEffect(
    () =>
      onAppEvent("data-changed", ({ command }) => {
        // A later PTO decision must not cancel an earlier schedule refresh.
        setPendingChange((pending) => ({
          roster: pending?.roster || !changesOnlyAvailability(command),
        }));
      }),
    [],
  );
  useEffect(() => {
    if (!pendingChange || !visible) return;
    // Wait for the saved edit to reach the recent list and coalesce a batch.
    const timer = window.setTimeout(() => {
      if (pendingChange.roster) setChanges(readRecentChanges());
      setPendingChange(null);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [pendingChange, visible]);
  const { data, error, loading, reload } = useAsyncQuery(
    changes.length && !pendingChange?.roster
      ? JSON.stringify([refreshVersion, changes])
      : null,
    () => load(changes),
  );

  const heading = (
    <h2
      id="stopped-title"
      tabIndex={-1}
      className={showHeading ? undefined : "visually-hidden"}
    >
      Where you stopped
    </h2>
  );
  if (!changes.length)
    return visible ? (
      <section aria-labelledby="stopped-title">
        {heading}
        <div className="stopped-panel is-empty">
          <p className="stopped-text">
            <b>No recent shift edits yet</b>
          </p>
          <p className="inbox-line">
            Once you assign, swap, or open shifts on a schedule, your last edit
            appears here as a 7-day mini board so you can resume quickly.
          </p>
        </div>
      </section>
    ) : null;

  const usable = data?.changes ?? [];
  const shown =
    usable.find((change) => change.shift.id === shownId) ?? usable[0];
  const earlier = usable
    .filter((change) => change !== shown)
    .slice(0, EARLIER_SHOWN);
  // Keep active copies numbered as in the Inbox. Archived plans are only
  // available here, among the schedules loaded for these recent changes.
  const missing: Schedule[] = [];
  if (data) {
    for (const { schedule } of data.plans.values())
      if (!planLabels.has(schedule.id)) missing.push(schedule);
  }
  const details = missing.length > 1 ? planChoiceDetails(missing) : null;
  const showPlans = earlier.some(
    (item) => item.scheduleId !== shown?.scheduleId,
  );
  const labelFor = (id: string) =>
    planLabels.get(id)?.label ??
    (data && planChoiceLabel(data.plans.get(id)!.schedule, details?.get(id)));
  const nameOf = (id: string | null) =>
    id ? (data?.names.get(id) ?? "someone") : "nobody";
  const refreshing = loading || Boolean(pendingChange?.roster);
  return (
    <section
      aria-labelledby="stopped-title"
      aria-busy={refreshing || undefined}
      hidden={!visible}
    >
      {heading}
      {visible && error && (
        <LoadError message="Your last change couldn't load." onRetry={reload} />
      )}
      {visible && !data && refreshing && (
        <LoadingLine text="Loading your last change…" />
      )}
      {data && !shown && (
        <div className="stopped-panel is-empty">
          <p className="inbox-line">
            The schedule you last changed is no longer here.
          </p>
          <div className="stopped-actions">
            <Link className="btn btn-sm" to="/schedules">
              All schedules
            </Link>
            <Link className="btn btn-sm btn-quiet" to="/">
              Open current schedule
            </Link>
          </div>
        </div>
      )}
      {data && shown && (
        <div className={`stopped-panel${refreshing ? " is-refreshing" : ""}`}>
          <ChangePanel
            key={shown.shift.id}
            visible={visible}
            rechecking={!!pendingChange}
            refreshVersion={refreshVersion}
            onRetry={reload}
            change={shown}
            plan={data.plans.get(shown.scheduleId)!}
            detail={
              planLabels.get(shown.scheduleId)?.detail ??
              details?.get(shown.scheduleId)
            }
            loaded={data}
            today={today}
          />
        </div>
      )}
      {earlier.length > 0 && (
        <>
          <h3 className="stopped-more">
            {shown === usable[0]
              ? "Changes before that"
              : "Other recent changes"}
          </h3>
          <ul className="stopped-list">
            {earlier.map((change) => (
              <li key={change.shift.id}>
                <button
                  type="button"
                  onClick={() => {
                    setShownId(change.shift.id);
                    focusAfter(() => document.getElementById("stopped-text"));
                  }}
                >
                  <span
                    className={`tod-card prewrap ${change.shift.personId ? timeOfDayClass[change.shift.time] : "is-open"}`}
                    title={change.shift.title}
                  >
                    <b>{change.shift.code}</b>
                  </span>{" "}
                  <span
                    className="prewrap"
                    title={
                      change.kind === "swapped" || change.kind === "paired"
                        ? change.other?.title
                        : undefined
                    }
                  >
                    {changeLine(change, nameOf)}
                    {showPlans && (
                      <>
                        <br />
                        <span className="fine-print">
                          {labelFor(change.scheduleId)}
                        </span>
                      </>
                    )}
                  </span>
                  <em>Show</em>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
});
