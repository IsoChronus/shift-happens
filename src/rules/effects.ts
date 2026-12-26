import { weekdayLabels } from "../lib/calendar";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { displayFriendlyDate, inclusiveEnd, moveDate } from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import {
  ruledRests,
  workRuns,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { peopleCount, plural } from "../lib/text";
import type { Finding, ValidationResult } from "../lib/validation";
import {
  periodLabelWithYear,
  periodOf,
  publishWords,
  type Reminder,
} from "../year/yearPlan";
import { hoursWords } from "./ruleDrafts";
import type { Person, Roster, WorkedShift } from "./useCurrentRoster";

export interface Rest {
  readonly person: Person;
  readonly prior: WorkedShift;
  readonly next: WorkedShift;
  readonly minutes: number;
}

/** Both rest rules in the current schedule and at its edges, shortest first. */
export function allRests(people: readonly Person[]) {
  const every: Rest[] = people
    .flatMap((person) =>
      ruledRests(person.shifts).map((rest) => ({
        person,
        ...rest,
      })),
    )
    .filter(
      ({ prior, next }) => prior.where === "here" || next.where === "here",
    )
    .sort(
      (a, b) =>
        a.minutes - b.minutes ||
        a.next.actual_start_datetime.localeCompare(
          b.next.actual_start_datetime,
        ) ||
        a.person.name.localeCompare(b.person.name),
    );
  // Manual shifts are already excluded. A marked shift wins equal end
  // times under either rule, so the same gaps apply in the same order.
  const marked = every.filter(({ prior }) => prior.shift_recovery_snapshot);
  return { every, marked };
}

function place(shift: WorkedShift) {
  const day = dayTitle(shift.date);
  if (shift.where === "before") return `the schedule before, on ${day}`;
  if (shift.where === "after") return `the schedule after, on ${day}`;
  return `${shift.position ?? "a shift"} on ${day}`;
}

/** "10 h from OR on Wed Jan 6 to T3 on Thu Jan 7" */
export const restText = ({ prior, next, minutes }: Rest) =>
  `${formatHours(minutes)} from ${place(prior)} to ${place(next)}`;

export interface Run {
  readonly person: Person;
  readonly start: string;
  readonly end: string;
  readonly days: number;
}

/** Each stretch of days in a row that touches the schedule, longest first. */
export function allRuns(
  people: readonly Person[],
  { start_date, end_date }: { start_date: string; end_date: string },
): Run[] {
  return people
    .flatMap((person) =>
      workRuns(person.days).map((run) => ({ person, ...run })),
    )
    .filter((run) => run.end >= start_date && run.start <= end_date)
    .sort(
      (a, b) =>
        b.days - a.days ||
        a.start.localeCompare(b.start) ||
        a.person.name.localeCompare(b.person.name),
    );
}

export const runText = ({ days, start, end }: Run) =>
  days === 1
    ? `1 day, ${dayTitle(start)}`
    : `${plural(days, "day")}, ${dayTitle(start)} – ${dayTitle(end)}`;

/** Someone over or under their hours in one week or pay period. */
export interface PeriodProblem {
  readonly id: string;
  readonly person: string;
  readonly kind: "overtime" | "over" | "under";
  readonly period: "week" | "two_week";
  readonly start: string;
  readonly text: string;
}

interface PeriodSummary {
  readonly problems: readonly PeriodProblem[];
  /** People in the headline, in the same order as the details. */
  readonly people: ReadonlySet<string>;
}

export interface PeriodCheck {
  readonly week: PeriodSummary;
  readonly two_week: PeriodSummary;
  readonly weeklyLimitCount: number;
  /** Someone has two-week hours, but no pay period start is set. */
  readonly startMissing: boolean;
  /** False when the check could not count every person or configured period. */
  readonly complete: boolean;
}

const problemKind: Partial<Record<Finding["code"], PeriodProblem["kind"]>> = {
  overtime_week_exceeded: "overtime",
  maximum_paid_minutes_exceeded: "over",
  full_time_week_minimum_not_met: "under",
  part_time_two_week_minimum_not_met: "under",
  custom_employee_minimum_not_met: "under",
};
const kindOrder = { overtime: 0, over: 1, under: 2 } as const;

const amount = (value: number, metric: unknown) =>
  metric === "assignment_count" ? plural(value, "shift") : formatHours(value);

function problem(finding: Finding): PeriodProblem | null {
  const kind = problemKind[finding.code];
  const { period, period_start, period_end_exclusive } = finding.context;
  const { metric, total, threshold } = finding.context;
  if (
    !kind ||
    !finding.employee_id ||
    (period !== "week" && period !== "two_week") ||
    typeof period_start !== "string" ||
    typeof period_end_exclusive !== "string" ||
    typeof total !== "number" ||
    typeof threshold !== "number"
  )
    return null;
  const when =
    period === "week"
      ? `the week from ${dayTitle(period_start)}`
      : `the two weeks ${dayTitle(period_start)} – ${dayTitle(inclusiveEnd(period_end_exclusive) ?? period_end_exclusive)}`;
  const limit =
    kind === "overtime"
      ? amount(threshold, metric)
      : kind === "over"
        ? `their own limit of ${amount(threshold, metric)}`
        : `the ${amount(threshold, metric)} they are due`;
  const difference = amount(Math.abs(total - threshold), metric);
  return {
    id: finding.id,
    person: finding.employee_id,
    kind,
    period,
    start: period_start,
    text: `${amount(total, metric)} in ${when}, ${difference} ${kind === "under" ? "under" : "over"} ${limit}`,
  };
}

/** What a check of the schedule says about weeks and pay periods. */
export function periodCheck(result: ValidationResult): PeriodCheck {
  const week: PeriodProblem[] = [];
  const twoWeek: PeriodProblem[] = [];
  const weeklyLimits = new Set<string>();
  let startMissing = false;
  let missing = false;
  for (const finding of result.findings) {
    startMissing ||= finding.code === "two_week_anchor_missing";
    if (finding.code === "hard_rule_data_incomplete") {
      // A missing two-week maximum anchor also produces a hard finding.
      // It does not prevent the weekly check from running.
      const facts = finding.context.missing_or_invalid_facts;
      missing ||=
        !Array.isArray(facts) ||
        facts.length !== 1 ||
        facts[0] !== "two_week_maximum_anchor";
    }
    missing ||= finding.code === "incomplete_schedule_slots";
    const found = problem(finding);
    if (!found) continue;
    if (found.period === "two_week") twoWeek.push(found);
    else {
      week.push(found);
      if (found.kind !== "overtime") weeklyLimits.add(found.person);
    }
  }
  // The summary and the preview share this check across unrelated rule edits.
  // Weekly limits appear in the list but only overtime goes in its headline.
  function summarize(problems: PeriodProblem[]): PeriodSummary {
    problems.sort(
      (a, b) =>
        kindOrder[a.kind] - kindOrder[b.kind] || a.start.localeCompare(b.start),
    );
    const people = new Set<string>();
    for (const { person, period, kind } of problems)
      if (period === "two_week" || kind === "overtime") people.add(person);
    return { problems, people };
  }
  return {
    week: summarize(week),
    two_week: summarize(twoWeek),
    weeklyLimitCount: weeklyLimits.size,
    startMissing,
    complete: result.complete && !result.truncated && !missing,
  };
}

/** The next unpublished schedule in start order, or the day after the last plan. */
export function publicationPreview(
  listed: readonly Schedule[],
  today: string,
  lead: number | null,
) {
  const reminder: Reminder =
    lead === null ? { kind: "off" } : { kind: "on", lead };
  const due = listed.find((s) => !s.published_on);
  const start =
    due?.start_date ??
    (listed.length
      ? moveDate(
          listed.reduce((end, s) => (s.end_date > end ? s.end_date : end), ""),
          1,
        )
      : null);
  const next = start
    ? {
        name: due
          ? periodLabelWithYear(periodOf(due))
          : `the schedule from ${displayFriendlyDate(start)}`,
        ...publishWords(start, reminder, today),
      }
    : null;
  return { listed, next, reminder };
}

// ---------- What to say about it ----------

/** "Femi, Isaac, Ben and 4 more" */
export function nameList(names: readonly string[], most = 5) {
  // Never "and 1 more" where the name itself takes the same room.
  if (names.length <= most + 1)
    return names.length < 2
      ? (names[0] ?? "")
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
  return `${names.slice(0, most).join(", ")} and ${names.length - most} more`;
}

type Names = Pick<Roster, "shortName">;

/** "3 people have", with who they are to close the sentence. */
function who(ids: ReadonlySet<string>, one: string, many: string, by: Names) {
  return {
    subject: `${peopleCount(ids.size)} ${ids.size === 1 ? one : many}`,
    names: nameList(Array.from(ids, by.shortName)),
  };
}

/** allRests sorts shortest first and allRuns longest first. Find the first
 * entry that meets the rule without filtering the list for each chart bar. */
function countLeading<T>(rows: readonly T[], fails: (row: T) => boolean) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (fails(rows[mid]!)) low = mid + 1;
    else high = mid;
  }
  return low;
}

export const shortRestCount = (rests: readonly Rest[], limit: number) =>
  countLeading(rests, ({ minutes }) => minutes < limit);
export const longRunCount = (runs: readonly Run[], limit: number) =>
  countLeading(runs, ({ days }) => days > limit);

function peopleIn(rows: readonly (Rest | Run)[], count: number) {
  const ids = new Set<string>();
  for (let i = 0; i < count; i++) ids.add(rows[i]!.person.id);
  return ids;
}

/** "At 12 hours, 3 people have 5 short rests: Femi, Isaac and Ben." */
export function restLine(rests: readonly Rest[], limit: number, by: Names) {
  const short = shortRestCount(rests, limit);
  const at = `At ${hoursWords(limit)}`;
  if (!short) return `${at}, nobody has a short rest.`;
  const { subject, names } = who(peopleIn(rests, short), "has", "have", by);
  return `${at}, ${subject} ${plural(short, "short rest")}: ${names}.`;
}

export function runLine(runs: readonly Run[], limit: number, by: Names) {
  const long = longRunCount(runs, limit);
  const at = `At ${plural(limit, "day")}`;
  if (!long) return `${at}, nobody works longer in a row.`;
  const { subject, names } = who(peopleIn(runs, long), "works", "work", by);
  return `${at}, ${subject} longer in a row: ${names}.`;
}

export function weekLine(
  { week, weeklyLimitCount, complete }: PeriodCheck,
  { workweekStart, weeklyOvertimeThresholdMinutes }: SchedulingPolicy,
  by: Names,
) {
  if (!complete) return "The weekly hours check is incomplete.";
  const overtime = week.people;
  const { subject, names } = who(overtime, "goes", "go", by);
  const over = `over ${hoursWords(weeklyOvertimeThresholdMinutes)}`;
  const line = `With weeks from ${weekdayLabels[workweekStart]}, ${overtime.size ? `${subject} ${over}: ${names}` : `nobody goes ${over}`}.`;
  return weeklyLimitCount
    ? `${line} ${peopleCount(weeklyLimitCount)} ${weeklyLimitCount === 1 ? "is" : "are"} over or under their own weekly hours.`
    : line;
}

export function payPeriodLine(
  { two_week, startMissing, complete }: PeriodCheck,
  { twoWeekAnchorDate }: SchedulingPolicy,
  by: Names,
) {
  if (startMissing || !twoWeekAnchorDate)
    return startMissing || !complete
      ? "Two-week hours are not checked until you enter a date."
      : "Nobody in this schedule has two-week hours.";
  if (!complete) return "The two-week hours check is incomplete.";
  const from = `Counted from ${displayFriendlyDate(twoWeekAnchorDate)}`;
  const found = two_week.people;
  if (!found.size)
    return `${from}, nobody is over or under their two-week hours.`;
  const { subject, names } = who(found, "is", "are", by);
  return `${from}, ${subject} over or under their two-week hours: ${names}.`;
}
