import { memo, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { LoadingLine } from "../components/LoadingLine";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { onAppEvent } from "../lib/appEvents";
import type { AttentionSummary } from "../lib/attentionSignals";
import {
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
import { countWord, daysBetween, orList } from "./words";

const EARLIER_SHOWN = 4;

interface Plan {
  readonly schedule: Schedule;
  readonly rows: readonly Assignment[];
  readonly byId: ReadonlyMap<string, Assignment>;
  readonly complete: boolean;
}

function displayChange(change: RecentChange, { byId }: Plan) {
  const display = (shift: ChangedShift, row: Assignment | undefined) => ({
    ...shift,
    code: row ? positionLabel(row) : shift.code,
    title: row && positionTitle(row),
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
  readonly plans: ReadonlyMap<string, Plan>;
  readonly names: ReadonlyMap<string, string>;
  readonly short: ReadonlyMap<string, string>;
  readonly staff: ReadonlyMap<string, Employee>;
  readonly policy: SchedulingPolicy;
}

async function loadPlan(id: string, changes: readonly RecentChange[]) {
  const schedule = await loadRecentSchedule(id);
  if (!schedule) return null;
  const dates = new Set<string>();
  for (const { scheduleId, shift, other } of changes) {
    if (scheduleId !== id) continue;
    if (shift.date >= schedule.start_date && shift.date <= schedule.end_date)
      dates.add(shift.date);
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

const holder = (row: Assignment | undefined) =>
  row && !isOpen(row) ? row.assigned_employee_id : null;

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

function ChangeSummary({
  change,
  plan,
  detail,
  loaded,
  today,
  rechecking,
  refreshVersion,
  onRetry,
}: {
  change: DisplayChange;
  plan: Plan;
  detail: string | undefined;
  loaded: Loaded;
  today: string;
  rechecking: boolean;
  refreshVersion: number;
  onRetry: () => void;
}) {
  const { schedule, rows, byId } = plan;
  const { names, short, staff, policy } = loaded;
  const { shift, kind, takenFrom } = change;
  const row = byId.get(shift.id);
  const current = holder(row);
  const editable = schedule.status === "draft" && !schedule.archived_at;
  const askable =
    row !== undefined &&
    !row.locked &&
    current === null &&
    editable &&
    !shiftBeforeDate(row, today);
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
  const failed = roster.error || query.error;
  const others = read ?? [];
  const free = others.filter((one) => one.tone === "ready");

  let hint: string | null = null;
  if (!row) {
    if (kind !== "removed") hint = "That shift is no longer in the schedule.";
  } else if (current) {
    if (current !== shift.personId || kind === "undone" || kind === "redone")
      hint = `${short.get(current) ?? "Someone"} has it now.`;
  } else if (row.locked) hint = "This open shift is locked.";
  else if (read) hint = openHint(others, free, takenFrom, short);
  else if (askable && !failed) hint = "Checking who can cover…";
  else if (!failed && shift.personId) hint = "It is open now.";

  return (
    <div className="stopped-resume-row">
      <div className="stopped-resume-main">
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
          {hint && <span className="stopped-hint">{hint}</span>}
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
      </div>
      <div className="stopped-actions">
        <Link
          className="btn"
          to={
            scheduleHref(schedule.id) +
            (row ? `&assignment=${encodeURIComponent(row.id)}` : "")
          }
        >
          {row && editable ? "Resume on board →" : "Open schedule →"}
        </Link>
      </div>
    </div>
  );
}

/** Compact "Resume last edit" strip replacing the heavy 7-day MiniBoard. */
export const StoppedPanel = memo(function StoppedPanel({
  today,
  planLabels,
  visible,
  refreshVersion,
}: {
  today: string;
  planLabels: AttentionSummary["planLabels"];
  visible: boolean;
  refreshVersion: number;
}) {
  const [changes, setChanges] = useState(readRecentChanges);
  const [shownId, setShownId] = useState<string | null>(null);
  const focusAfter = useFocusAfterRender();
  const [pendingChange, setPendingChange] = useState<{
    roster: boolean;
  } | null>(null);
  useEffect(
    () =>
      onAppEvent("data-changed", ({ command }) => {
        setPendingChange((pending) => ({
          roster: pending?.roster || !changesOnlyAvailability(command),
        }));
      }),
    [],
  );
  useEffect(() => {
    if (!pendingChange || !visible) return;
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

  if (!changes.length || !visible) return null;

  const usable = data?.changes ?? [];
  const shown =
    usable.find((change) => change.shift.id === shownId) ?? usable[0];
  const earlier = usable
    .filter((change) => change !== shown)
    .slice(0, EARLIER_SHOWN);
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
      className="stopped-section"
      aria-labelledby="stopped-title"
      aria-busy={refreshing || undefined}
    >
      <h2 id="stopped-title" tabIndex={-1}>
        Resume last edit
      </h2>
      {error && (
        <LoadError message="Your last change couldn't load." onRetry={reload} />
      )}
      {!data && refreshing && <LoadingLine text="Loading your last change…" />}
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
          <ChangeSummary
            key={shown.shift.id}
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
          {earlier.length > 0 && (
            <details className="stopped-earlier">
              <summary>Earlier edits ({earlier.length})</summary>
              <ul className="stopped-list">
                {earlier.map((change) => (
                  <li key={change.shift.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setShownId(change.shift.id);
                        focusAfter(() =>
                          document.getElementById("stopped-text"),
                        );
                      }}
                    >
                      <span
                        className={`tod-card prewrap ${change.shift.personId ? timeOfDayClass[change.shift.time] : "is-open"}`}
                        title={change.shift.title}
                      >
                        <b>{change.shift.code}</b>
                      </span>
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
                      <em>Select</em>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
});
