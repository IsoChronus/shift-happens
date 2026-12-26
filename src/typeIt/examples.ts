import { isOpen } from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { windowDate } from "../lib/localDate";
import { shiftBeforeDate } from "../lib/localDateTime";
import { candidatesMatch, type Candidates } from "../lib/scheduleEditor";
import { createRestLookup } from "../lib/schedulingPolicy";
import { typedDays } from "./dates";
import { parse, type Book } from "./parse";
import { resolve, shiftWordsFor } from "./resolve";
import type { OpenPlan } from "./useSaving";

export interface TypeItExample {
  readonly label: string;
  readonly text: string;
}

/** The editor checks up to 6 distinct openings (or 2 on very large rosters)
 * so tight schedules still find clean assignment examples. */
export function exampleOpenings(book: Book) {
  const { openRows, employeesById } = book.roster;
  if (!employeesById.size) return [];
  const limit = employeesById.size > 500 ? 2 : 6;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const row of openRows) {
    if (
      row.locked ||
      (book.today <= book.last && shiftBeforeDate(row, book.today))
    )
      continue;
    const { typed } = book.callsOf(row);
    if (!typed) continue;
    const key = JSON.stringify([
      typed,
      row.schedule_date,
      row.actual_start_datetime,
      row.actual_end_datetime,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(row.id);
    if (ids.length === limit) break;
  }
  return ids;
}

const displayExample = (text: string) => text.replaceAll('"', "");

/**
 * A few lines that would work right now, made of this schedule's own people,
 * shifts and days. Each one is read the way the field reads it, so an example
 * never ends in a question.
 */
export function examplesFor(
  book: Book,
  editable: OpenPlan | null,
  lists: readonly Candidates[] | null,
) {
  const { roster, people } = book;
  const dayOf = (date: string) => typedDays({ first: date, last: date }, book);
  const start =
    book.today > book.first && book.today <= book.last
      ? book.today
      : book.first;
  const actionFor = (text: string) =>
    resolve(parse(text, book), book, []).action;
  const found: TypeItExample[] = [];
  const checked = new Map<string, RankedCandidate>();
  if (editable && lists) {
    const { schedule, policy } = editable;
    const lookup = createRestLookup(roster, policy);
    const shiftWords = shiftWordsFor(book);
    const used = new Set<string>();
    let cautionFallback: {
      readonly text: string;
      readonly rowId: string;
      readonly person: RankedCandidate;
    } | null = null;
    for (const list of lists) {
      if (found.length >= 2) break;
      const row = roster.get(list.assignment_id);
      if (
        !row ||
        !isOpen(row) ||
        row.locked ||
        !candidatesMatch(list, schedule, row)
      )
        continue;
      const eligible = list.candidates.filter(
        (one) =>
          one.status === "eligible" &&
          !one.details_deferred &&
          !used.has(one.employee_id) &&
          roster.employeesById.has(one.employee_id),
      );
      // A shift in the next schedule can still rule out a local candidate.
      const [best] = rankCandidates(eligible, row, roster, policy, lookup);
      if (!best || best.tone === "off") continue;
      const person = book.person(best.employeeId);
      const text =
        `${person.typed} ${shiftWords(row)} ${dayOf(row.schedule_date)}`.toLowerCase();
      const action = actionFor(text);
      if (
        action?.kind !== "assign" ||
        action.id !== person.id ||
        action.row.id !== row.id
      )
        continue;
      if (best.tone === "ready") {
        used.add(person.id);
        checked.set(row.id, best);
        found.push({ label: displayExample(text), text });
      } else if (!cautionFallback) {
        cautionFallback = { text, rowId: row.id, person: best };
      }
    }
    if (found.length === 0 && cautionFallback) {
      checked.set(cautionFallback.rowId, cautionFallback.person);
      found.push({
        label: displayExample(cautionFallback.text),
        text: cautionFallback.text,
      });
    }
  }
  if (editable) {
    // Keep this choice stable while the assignment checks arrive. Time off
    // follows the actual work date, including work carried into today.
    const first = start <= book.last ? start : book.first;
    for (const person of people) {
      if (!person.active) continue;
      const row = roster.byPerson
        .get(person.id)
        ?.find(
          (shift) =>
            !shiftBeforeDate(shift, first) &&
            shift.actual_start_datetime.slice(0, 10) <= book.last,
        );
      if (!row) continue;
      const actual = row.actual_start_datetime.slice(0, 10);
      const date = actual < first ? first : actual;
      const text = `${person.typed} off ${dayOf(date)}`.toLowerCase();
      const action = actionFor(text);
      if (
        action?.kind !== "off" ||
        action.id !== person.id ||
        action.first !== date ||
        action.last !== date
      )
        continue;
      found.push({ label: displayExample(text), text });
      break;
    }
  } else {
    const person = people.find(
      ({ id, active }) => active && roster.byPerson.has(id),
    );
    if (person) {
      const text = person.typed.toLowerCase();
      const action = actionFor(text);
      if (action?.kind === "person" && action.id === person.id)
        found.push({ label: displayExample(text), text });
    }
  }
  // A day to jump to inside the schedule range that moves away from the start.
  const far = windowDate(start, 14);
  const day =
    far <= book.last ? far : start < book.last ? book.last : book.first;
  const text = dayOf(day).toLowerCase();
  const action = actionFor(text);
  if (action?.kind === "go" && action.date === day)
    found.push({ label: displayExample(text), text });
  return { examples: found, checked };
}
