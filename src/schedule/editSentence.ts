import {
  isOpen,
  positionDescriptionWithSlot,
  positionLabel,
  shiftClock,
  shiftKind,
  shiftsForRest,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import {
  editorFindingLabel,
  groupPayWarnings,
  isOutgoingWarning,
  sharedPayText,
} from "../lib/editorText";
import { exclusionLabels } from "../lib/generation";
import { dayTitle } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import {
  savedRows,
  type EditorOutcome,
  type Finding,
  type Head,
  type SavedRow,
} from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import {
  computeCandidateRestContext,
  daysInARowWith,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { shortNames } from "../lib/shortNames";
import type { EditCommand, RowEditCommand } from "./useAssignmentEdits";

/** The plan as it was before the edit. */
export interface PlanBefore {
  readonly roster: AssignmentIndex;
  readonly policy: SchedulingPolicy;
}

interface Change {
  readonly before: Assignment;
  readonly after: Assignment;
}

type EditorShift = EditorOutcome["assignment"];

const holder = (row: EditorShift) =>
  isOpen(row) ? null : row.assigned_employee_id;

function shiftDay(row: EditorShift) {
  const date = dayTitle(row.schedule_date);
  return row.coverage_start_offset_snapshot === 1
    ? `${date} (starts ${dayTitle(row.actual_start_datetime.slice(0, 10))})`
    : date;
}

/** "T4 on Sat Jan 9" */
export function shiftPlace(row: EditorShift) {
  return `${positionLabel(row)} on ${shiftDay(row)}`;
}

/** A person can have two shifts in the same part of the same day. */
export function confirmedShift(row: EditorShift) {
  return `${positionDescriptionWithSlot(row)} ${shiftClock(row)} on ${shiftDay(row)}`;
}

function sentences({ roster }: PlanBefore) {
  const names = shortNames(
    Array.from(roster.employeeNames, ([id, display_name]) => ({
      id,
      display_name,
    })),
  );
  const person = (id: string) => names.get(id) ?? "This person";
  const name = (row: EditorShift) =>
    names.get(row.assigned_employee_id ?? "") ??
    row.employee_display_name_snapshot ??
    "Someone";
  /** "Hana’s evening shift on Tue Jan 12", or the place of an open shift. */
  const shift = (row: Assignment) =>
    holder(row)
      ? `${name(row)}’s ${shiftKind(row)} shift on ${shiftDay(row)}`
      : shiftPlace(row);
  /** What is true of one shift now. Null when nothing about it changed. */
  function state({ before, after }: Change, exact: boolean) {
    if (holder(before) !== holder(after)) {
      if (exact) {
        const slot = confirmedShift(after);
        return holder(after)
          ? `${name(after)} works ${slot}`
          : `${name(before)}’s ${slot} is open`;
      }
      return holder(after)
        ? `${name(after)} works ${shiftPlace(after)}`
        : `${shift(before)} is open`;
    }
    if (before.locked !== after.locked)
      return `${shift(after)} is ${after.locked ? "locked" : "unlocked"}`;
    return before.notes === after.notes
      ? null
      : `the note on ${shift(after)} is ${after.notes ? "changed" : "gone"}`;
  }
  return { names, person, name, shift, state, roster };
}

/** Every shift a saved edit touched, for the outline on the board. */
export function changedIds(outcome: EditorOutcome): ReadonlySet<string> {
  return new Set(savedRows(outcome).map((row) => row.id));
}

function changes(rows: readonly SavedRow[], { roster }: PlanBefore): Change[] {
  return rows.flatMap((row) => {
    const before = roster.get(row.id);
    return before ? [{ before, after: { ...before, ...row } }] : [];
  });
}

function whatChanged(
  command: EditCommand,
  outcome: EditorOutcome,
  made: readonly Change[],
  text: ReturnType<typeof sentences>,
) {
  if (command.kind === "add") {
    const row = outcome.assignment;
    const day = shiftDay(row);
    return holder(row)
      ? `${text.name(row)} works an added ${positionLabel(row)} shift on ${day}.`
      : `An open ${positionLabel(row)} shift was added on ${day}.`;
  }
  const [only, second] = made;
  const samePlace =
    !!only && !!second && shiftPlace(only.after) === shiftPlace(second.after);
  const states = made.flatMap((change) => text.state(change, samePlace) ?? []);
  if (command.kind === "replay") {
    const undone = command.request.direction === "undo";
    const { undo, redo } = outcome.history;
    // The step just taken heads the opposite list.
    const summary = (undone ? redo : undo)?.summary;
    const what =
      states.length > 0 && states.length <= 2
        ? states.join(" and ")
        : summary && historySummary(summary, text.roster);
    const word = undone ? "Undone" : "Redone";
    return what ? `${word}: ${what}.` : `${word}.`;
  }
  if (
    command.kind === "edit" &&
    command.request.action.kind === "assign" &&
    only &&
    holder(only.before) &&
    holder(only.after)
  )
    return `${text.name(only.after)} now has ${text.shift(only.before)}.`;
  if (command.kind === "edit" && command.request.action.kind === "note")
    return only
      ? `The note on ${text.shift(only.after)} is saved.`
      : "Note saved.";
  return states.length > 0 ? `${states.join(" and ")}.` : "Saved.";
}

const count = (value: unknown) => (typeof value === "number" ? value : 0);
const date = (value: unknown) => (typeof value === "string" ? value : "");

const TOO_MANY_DAYS = "max_consecutive_workdays";
const daysText = (who: string, limit: number, excess: number) =>
  `${who} works ${limit + excess} days in a row, ${excess} over the limit.`;

/** "that week", for the period a finding counts over. */
function periodText(context: Finding["context"]) {
  return moveDate(date(context.period_start), 7) ===
    context.period_end_exclusive
    ? "that week"
    : "in that period";
}

function findingSentence(
  finding: Finding,
  who: string,
  employeeName: (id: string) => string,
  overtime: number | undefined,
) {
  const { code, context } = finding;
  const shared = sharedPayText(finding, who, overtime);
  if (shared) return `${shared}.`;
  const after = count(context.after_paid_minutes);
  switch (code) {
    case "source_employee_minimum_shortfall_worsened": {
      const left = count(context.after);
      const short = count(context.shortfall_after);
      const person = employeeName(date(context.employee_id));
      return context.metric === "paid_minutes"
        ? `${person} is at ${formatHours(left)} ${periodText(context)}, ${formatHours(short)} under their minimum.`
        : `${person} has ${left} ${left === 1 ? "shift" : "shifts"} ${periodText(context)}, ${short} under their minimum.`;
    }
    case "projected_overtime":
      return `${who} goes to ${formatHours(after)} that week, ${formatHours(count(context.excess_minutes))} of it overtime.`;
    case "maximum_paid_minutes_exceeded":
      return `${who} goes to ${formatHours(after)} ${periodText(context)}, ${formatHours(after - count(context.maximum_paid_minutes))} over their maximum.`;
    case TOO_MANY_DAYS:
      return daysText(who, count(context.limit), count(context.excess));
    case "employee_assignment_overlap":
      return `${who} has another shift that overlaps this one.`;
    case "multiple_shifts_same_day":
      return `${who} has another shift that day.`;
    case "requested_pto_overlap":
      return `${who} asked for time off then.`;
    case "preferred_availability_not_met":
      return `${who} prefers to work at other times.`;
    case "preferred_time_mismatch":
      return `${who} prefers ${date(context.preferred_category) || "other"} shifts.`;
    case "weekend_off_rotation":
      return `${who} is off that weekend in the rotation.`;
    case "holiday_group_mismatch":
      return `${who} is not in the holiday group for that day.`;
    case "weekday_availability_missing":
      return `${who} is not set up to work weekdays.`;
    default:
      return `${editorFindingLabel(code)}.`;
  }
}

/** The costs worth reading first. Codes that are not here come in between. */
const FIRST_COSTS = [
  "employee_assignment_overlap",
  "requested_pto_overlap",
  "maximum_paid_minutes_exceeded",
  "source_employee_maximum_exceeded",
  "projected_overtime",
  "source_employee_overtime_increased",
  "employee_minimum_shortfall_worsened",
  TOO_MANY_DAYS,
];
const LAST_COST = "source_employee_minimum_shortfall_worsened";
function costRank(code: string) {
  if (code === LAST_COST) return FIRST_COSTS.length + 1;
  const rank = FIRST_COSTS.indexOf(code);
  return rank < 0 ? FIRST_COSTS.length : rank;
}
/** What a finding already says about the same person, by the code it covers. */
const SAID_BY: Readonly<Record<string, string>> = {
  multiple_shifts_same_day: "employee_assignment_overlap",
};
/** Whether the overtime of a week is what the maximum already says: the same
 * hours over, of the same person in the same days. */
function isSaidByMaximum(overtime: Finding, all: readonly Finding[]) {
  const { employee_id, period_start, period_end_exclusive, excess_minutes } =
    overtime.context;
  return (
    overtime.code === "projected_overtime" &&
    all.some(
      ({ code, context }) =>
        code === "maximum_paid_minutes_exceeded" &&
        context.employee_id === employee_id &&
        context.period_start === period_start &&
        context.period_end_exclusive === period_end_exclusive &&
        count(context.after_paid_minutes) -
          count(context.maximum_paid_minutes) ===
          count(excess_minutes),
    )
  );
}

/** What a step through a rebuild left open, in conflict or unchecked. */
function rebuildCosts(
  {
    left_open_count: open,
    problems,
  }: NonNullable<NonNullable<EditorOutcome["replay"]>["rebuild"]>,
  made: readonly Change[],
  text: ReturnType<typeof sentences>,
) {
  const rows = new Map(made.map(({ after }) => [after.id, after]));
  // Only an unchecked two-week maximum produces this code during replay.
  const unchecked = "candidate_eligibility_data_incomplete";
  return [
    ...(open > 0
      ? [
          open === 1
            ? "1 shift is open, because its person is archived or deleted."
            : `${open} shifts are open, because their people are archived or deleted.`,
        ]
      : []),
    ...problems.flatMap(({ assignment_id, inactive, exclusions }) => {
      const row = rows.get(assignment_id);
      if (!row) return [];
      const why = inactive
        ? `${text.name(row)} is inactive`
        : exclusions
            .filter((code) => code !== unchecked)
            .map((code) => exclusionLabels[code] ?? editorFindingLabel(code))
            .map((label) => label.charAt(0).toLowerCase() + label.slice(1))
            .join("; ");
      const messages = why ? [`${text.shift(row)} breaks a rule: ${why}.`] : [];
      if (exclusions.includes(unchecked))
        messages.push(
          `Set the two-week pay period start in Rules to check ${text.name(row)}’s maximum hours.`,
        );
      return messages;
    }),
  ];
}

/**
 * What the edit costs: rest, hours and wishes, each named with its person and
 * the most important first. The key says what a sentence is about, so a later
 * one can replace it.
 */
function tradeOffs(
  command: EditCommand,
  outcome: EditorOutcome,
  made: readonly Change[],
  plan: PlanBefore,
  text: ReturnType<typeof sentences>,
): ReadonlyMap<string, string> {
  // The warnings of an added shift were just read and accepted.
  if (command.kind === "add") return new Map();
  if (outcome.replay?.rebuild)
    return new Map(
      rebuildCosts(outcome.replay.rebuild, made, text).map((sentence) => [
        sentence,
        sentence,
      ]),
    );
  const { roster, policy } = plan;
  const incoming = made
    .filter(({ before, after }) => holder(after) !== holder(before))
    .map(({ after }) => after)
    .filter((row) => holder(row) !== null);
  const isUndo =
    command.kind === "replay" && command.request.direction === "undo";
  const changed = new Set(made.map(({ after }) => after.id));
  const theirsAfter = (id: string) => [
    ...shiftsForRest(roster, id).filter((a) => !changed.has(a.id)),
    ...incoming.filter((a) => holder(a) === id),
  ];
  // The editor does not check rest for one edit, so work it out here.
  const rest = isUndo
    ? []
    : incoming.flatMap((row) => {
        const id = holder(row)!;
        const theirs = theirsAfter(id);
        const context = computeCandidateRestContext(
          id,
          theirs,
          prepareRestCalculation(row, policy),
        );
        if (!context.short) return [];
        const gaps = [
          ...(context.shortBefore ? [context.restBeforeMinutes] : []),
          ...(context.shortAfter ? [context.restAfterMinutes] : []),
        ].filter((gap) => gap !== null);
        return `This leaves ${text.name(row)} with ${formatHours(Math.min(...gaps))} of rest.`;
      });
  // It counts days in a row only inside the schedule, so the shifts right next
  // to the schedule are counted here.
  const runs = isUndo
    ? []
    : incoming.flatMap((row) => {
        const id = holder(row)!;
        const date = row.schedule_date;
        if (shiftsForRest(roster, id).some((a) => a.schedule_date === date))
          return [];
        const limit = policy.maxConsecutiveWorkdays;
        const excess = daysInARowWith(date, theirsAfter(id)) - limit;
        if (excess <= 0) return [];
        const who = text.name(row);
        const sentence = daysText(who, limit, excess);
        return [{ code: TOO_MANY_DAYS, who, key: sentence, sentence }];
      });
  // The index already covers active staff and every previous holder. A
  // replay can also bring back a person missing from the current roster.
  function nameOf(id: string) {
    const known = text.names.get(id);
    if (known) return known;
    const row = incoming.find((shift) => holder(shift) === id);
    return row && text.name(row);
  }
  const [first] = incoming;
  const { warnings } = outcome.analysis;
  const toSay = warnings.filter((w) => !isSaidByMaximum(w, warnings));
  const findings = groupPayWarnings(toSay).map(({ finding, overtime }) => {
    const { employee_id, metric, period_start } = finding.context;
    // A change for two people says whose finding it is. Any other has one.
    const who =
      nameOf(date(employee_id)) ?? (first ? text.name(first) : "Someone");
    const sentence = findingSentence(
      finding,
      who,
      (id) => nameOf(id) ?? "Someone",
      overtime,
    );
    return {
      code: finding.code,
      who,
      key:
        isOutgoingWarning(finding.code) ||
        finding.code === "employee_minimum_shortfall_worsened"
          ? [finding.code, employee_id, metric, period_start].join("|")
          : sentence,
      sentence,
    };
  });
  const found = [
    ...runs,
    ...findings.filter(
      ({ code, who }) =>
        code !== TOO_MANY_DAYS || !runs.some((run) => run.who === who),
    ),
  ];
  const said = new Set(found.map(({ code, who }) => `${code}|${who}`));
  return new Map([
    ...rest.map((sentence) => [sentence, sentence] as const),
    ...found
      .filter(({ code, who }) => !said.has(`${SAID_BY[code] ?? ""}|${who}`))
      .sort((a, b) => costRank(a.code) - costRank(b.code))
      .map(({ key, sentence }) => [key, sentence] as const),
  ]);
}

/** One saved edit in plain words: what is true now, then what it costs. */
export function describeEdit(
  command: EditCommand,
  outcome: EditorOutcome,
  plan: PlanBefore,
): string {
  if (outcome.other_locks?.length) {
    const prefix = !outcome.replay
      ? ""
      : outcome.replay.direction === "undo"
        ? "Undone. "
        : "Redone. ";
    return `${prefix}${outcome.other_locks.length + 1} shifts are ${outcome.assignment.locked ? "locked" : "unlocked"}.`;
  }
  const text = sentences(plan);
  const made = changes(savedRows(outcome), plan);
  const costs = [...tradeOffs(command, outcome, made, plan, text).values()];
  return [
    whatChanged(command, outcome, made, text),
    // The bar is read in passing. Issues lists all of them.
    ...(costs.length > 3
      ? [...costs.slice(0, 2), `${costs.length - 2} more to check.`]
      : costs),
  ].join(" ");
}

export interface SavedEdit {
  readonly command: RowEditCommand;
  readonly outcome: EditorOutcome;
}

/** Several shifts opened, locked or unlocked together. */
export function describeBatch(
  word: "open" | "locked" | "unlocked",
  saved: readonly SavedEdit[],
  plan: PlanBefore,
): string {
  const [only] = saved;
  if (only && saved.length === 1)
    return describeEdit(only.command, only.outcome, plan);
  const text = sentences(plan);
  // The later of two sentences about one person's week has the final hours.
  const costs = new Map(
    saved.flatMap(({ command, outcome }) => [
      ...tradeOffs(
        command,
        outcome,
        changes(savedRows(outcome), plan),
        plan,
        text,
      ),
    ]),
  );
  return [
    `${saved.length} shifts are ${word}.`,
    ...(costs.size > 3
      ? ["Check Issues for changes to minimums, overtime and hour limits."]
      : costs.values()),
  ].join(" ");
}

export function describeUndoBlock(code: string) {
  return code === "approved_pto_conflict"
    ? "Undo can restore the shift only after you change the absence in Time off."
    : `Undo can't restore the previous assignment. ${editorFindingLabel(code)}.`;
}

export function blockedMessage(asked: string, codes: readonly string[]) {
  // Both people in a swap can have the same reason.
  return [
    asked,
    ...new Set(codes.map((c) => `${editorFindingLabel(c)}.`)),
  ].join(" ");
}

/** Why the editor refused an edit, starting with what was asked. */
export function describeBlocked(
  command: EditCommand,
  codes: readonly string[],
  plan: PlanBefore,
): string {
  const text = sentences(plan);
  function asked() {
    if (command.kind === "swap") return "These shifts can’t be swapped.";
    if (command.kind === "pair") return "These two moves can’t be made.";
    if (command.kind === "replay")
      return `This can’t be ${command.request.direction === "undo" ? "undone" : "redone"}.`;
    const id =
      command.kind === "add"
        ? command.request.employee_id
        : command.request.action.kind === "assign"
          ? command.request.action.employee_id
          : null;
    const row =
      command.kind === "edit"
        ? plan.roster.get(command.request.assignment_id)
        : undefined;
    return id
      ? `${text.person(id)} can’t work ${row ? shiftPlace(row) : "this shift"}.`
      : "Nothing was changed.";
  }
  const message = blockedMessage(asked(), codes);
  return command.kind === "replay" && codes.includes("approved_pto_conflict")
    ? `${message} Review the absence in Time off before trying again.`
    : message;
}

/** Render both sides of a history step with the board's own shift labels. */
export function historySummary(
  summary: NonNullable<Head["summary"]>,
  roster: AssignmentIndex,
) {
  if (typeof summary === "string") return summary;
  let text = "";
  for (const part of summary) {
    if (typeof part === "string") text += part;
    else if ("assignment_id" in part) {
      const row = roster.get(part.assignment_id);
      if (!row) return null;
      text += confirmedShift(row);
    } else {
      text += roster.label(
        part.assigned_employee_id,
        part.employee_display_name_snapshot,
      );
    }
  }
  return text;
}

/** Identify the exact shift before removing it or discarding its note. */
export function describeShift(row: Assignment, plan: PlanBefore): string {
  const who = holder(row) ? `${sentences(plan).name(row)}’s ` : "Open ";
  return who + confirmedShift(row);
}
