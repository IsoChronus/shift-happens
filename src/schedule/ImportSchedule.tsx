import { appendToGroup } from "../lib/grouping";
import { ImportFilePicker } from "../components/ImportFilePicker";
import {
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useDialogDraft, useWriteGuard } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { DirtySwitchDialog } from "../RecordControls";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { readWorkbook } from "../lib/fileDetails";
import { exclusionLabels } from "../lib/generation";
import { editorFindingLabel } from "../lib/editorText";
import { employmentLabels, type EmploymentType } from "../lib/employees";
import { dayTitle, monthDay, shortWeekdays } from "../lib/calendar";
import {
  displayLocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import { consecutiveRuns } from "../lib/schedulingPolicy";
import {
  staffLabels,
  staffNameKey,
  staffSearchIndex,
} from "../lib/staffLabels";
import { nameError, plural } from "../lib/text";
import { OpenCreated } from "./OpenCreated";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

type DayKind = "shift" | "day_off" | "unavailable" | "off" | "unknown";
type Reason = "saved" | "same_name" | "initials" | "prefix" | "similar";
interface Day {
  date: string;
  text: string;
  kind: DayKind;
}
interface Person {
  label: string;
  days: Day[];
  matched: {
    tier: "saved" | "same_name" | "suggested" | "possible" | "none";
    employee_id: string | null;
    suggestions: { employee_id: string; reason: Reason }[];
  };
}
interface StaffMember {
  id: string;
  first_name: string;
  last_name: string;
  display_name: string;
}
interface Workbook {
  sheets: string[];
  sheet: string;
  reference_date: string;
  start_date: string;
  end_date: string;
  people: Person[];
  unknown_codes: string[];
  shared_codes: string[];
  unread_rows: number[];
  employees: StaffMember[];
}
interface NewPerson {
  first_name: string;
  last_name: string;
  employment_type: EmploymentType;
}
interface Issue {
  person: number;
  label: string;
  /** Whose day it is, given only when the row is split between people. */
  employee: string | null;
  date: string;
  text: string;
  kind:
    | "not_imported"
    | "no_shift_time"
    | "no_coverage"
    | "unknown_code"
    | "shared_code"
    | "warning";
  position: string | null;
  codes: string[];
}
interface Preview {
  token: string;
  matched_employees: StaffMember[];
  start_date: string;
  end_date: string;
  assigned: number;
  open: number;
  extras: number;
  days_off: number;
  unavailable: number;
  new_employees: number;
  people: {
    person: number;
    label: string;
    employees: string[];
    shifts: number;
    days_off: number;
    unavailable: number;
  }[];
  issues: Issue[];
  remembered: { label: string; employee: string }[];
  forgotten: string[];
}
interface ImportRequest {
  workbook: number[];
  sheet: string;
  reference_date: string;
  name: string;
  people: {
    person: number;
    parts: {
      target: { employee: string } | { new: number };
      dates: string[];
    }[];
  }[];
  new_employees: NewPerson[];
}

/** Each sheet row's dates, keyed to "e:<employee id>", "n:<new person>" or "skip". */
type Targets = Record<string, string>[];
const SKIP = "skip";
interface RowStatus {
  days: number;
  open: number;
  /** The target of each person the row's days go to, without "skip". */
  chosen: string[];
}

const reasons: Record<Reason, string> = {
  saved: "Remembered from an earlier import",
  same_name: "Same name",
  initials: "Matching initials",
  prefix: "Name starts the same",
  similar: "Similar spelling",
};
const kindText: Partial<Record<DayKind, string>> = {
  day_off: "Day off",
  unavailable: "Unavailable",
};

const importable = (day: Day) => day.kind !== "off";

/**
 * The sheet label as a first and last name, without notes or a "-ABC" suffix.
 * An all-capitals label keeps its ending, because "MARY-ANN" is a name.
 */
function suggestedPerson(label: string): NewPerson {
  let text = label
    .replace(/\([^)]*\)/g, " ")
    .replace(/\(.*$/, " ")
    .trim();
  const [, head, code] = /^(.+?)\s*-\s*([A-Z0-9]{1,6})$/.exec(text) ?? [];
  if (head && code && /[A-Z]/.test(code) && /[a-z]/.test(head)) text = head;
  const words = text.split(/\s+/).filter(Boolean);
  return {
    first_name: words[0] ?? "",
    last_name: words.slice(1).join(" "),
    employment_type: "full_time",
  };
}

function newPersonDisplay(p: NewPerson) {
  return p.first_name.trim() + " " + p.last_name.trim();
}

// Keep the board's labels and the name checks across changes of sheet row.
function indexStaff(employees: readonly StaffMember[]) {
  const names = new Map(
    staffLabels(employees)
      .employees()
      .map((e) => [e.id, e.display_name]),
  );
  const full = new Set<string>();
  const shown = new Set<string>();
  for (const e of employees) {
    full.add(staffNameKey(e.first_name) + "\n" + staffNameKey(e.last_name));
    shown.add(staffNameKey(e.display_name));
  }
  const find = staffSearchIndex(employees, (id, name) => names.get(id) ?? name);
  return { names, full, shown, find };
}

function startingTargets(book: Workbook): Targets {
  return book.people.map((person) => {
    const { tier, employee_id } = person.matched;
    const known = (tier === "saved" || tier === "same_name") && employee_id;
    const targets: Record<string, string> = {};
    if (known)
      for (const day of person.days)
        if (importable(day)) targets[day.date] = "e:" + employee_id;
    return targets;
  });
}

function undecided(person: Person, targets: Record<string, string>) {
  return person.days.filter((d) => importable(d) && !targets[d.date]);
}

/** "Row 4 holds" or "Rows 18 to 25, 30 hold". */
function rowsHold(rows: number[]) {
  const runs = consecutiveRuns(rows).map((run) =>
    run.length === 1 ? `${run[0]}` : `${run[0]} to ${run.at(-1)}`,
  );
  return rows.length === 1
    ? `Row ${runs[0]} holds`
    : `Rows ${runs.join(", ")} hold`;
}

/** Every date a calendar row needs, Sunday first. */
function calendarWeeks(start: string, end: string): string[][] {
  const parsed = parseLocalDate(start);
  if (!parsed.ok) return [];
  let date = moveDate(start, -localWeekday(parsed.value));
  const weeks: string[][] = [];
  while (date && date <= end && weeks.length < 60) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(date);
      date = moveDate(date, 1);
    }
    weeks.push(week);
  }
  return weeks;
}

const importing = "Importing…";

export function ImportSchedule({
  onCreated,
  onClose,
}: {
  onCreated?: (() => void) | undefined;
  onClose: () => void;
}) {
  const [bytes, setBytes] = useState<number[] | null>(null);
  const [book, setBook] = useState<Workbook | null>(null);
  const [targets, setTargets] = useState<Targets>([]);
  const [newPeople, setNewPeople] = useState<Record<string, NewPerson>>({});
  // Unlinked details belong to the sheet row, even when no days are selected.
  // Only Add and connect moves them into the import.
  const [drafts, setDrafts] = useState<ReadonlyMap<number, NewPerson>>(
    () => new Map(),
  );
  const nextNew = useRef(0);
  const [current, setCurrent] = useState(0);
  const [unmatchedOnly, setUnmatchedOnly] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [name, setName] = useState("");
  const [request, setRequest] = useState<ImportRequest | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [createdId, setCreatedId] = useState("");
  const [preSkip, setPreSkip] = useState<{
    targets: Targets;
    count: number;
    current: number;
  } | null>(null);
  const inFlight = useRef(false);
  useWriteGuard(busy === importing, "the schedule import", !!error);
  const { requestClose, confirmation } = useDialogDraft(
    !!book && !createdId,
    "the schedule import",
    onClose,
  );
  /** Wait for confirmation before discarding matches or a workbook's draft name. */
  const [switching, setSwitching] = useState<{ sheet: string | null } | null>(
    null,
  );
  const stepStrip = useRef<HTMLOListElement>(null);
  const sheetPicker = useRef<HTMLSelectElement>(null);
  const staffPicker = useRef<HTMLSelectElement>(null);
  const unmatchedToggle = useRef<HTMLInputElement>(null);
  const selectAllButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  // Keeps focus in the dialog when the pressed button goes with its step.
  const focusDialog = () =>
    focusAfterRender(() => stepStrip.current?.closest("dialog"), true);

  const employees = book?.employees;
  const staff = useMemo(() => indexStaff(employees ?? []), [employees]);
  const additions = useMemo(
    () =>
      Object.entries(newPeople).map(([key, p]) => {
        const name = newPersonDisplay(p);
        return { key, name, normalized: staffNameKey(name) };
      }),
    [newPeople],
  );
  const personName = (key: string) => {
    const added = newPeople[key];
    return added
      ? newPersonDisplay(added)
      : (staff.names.get(key.slice(2)) ?? "Unknown");
  };
  const targetName = (key: string) =>
    key === SKIP
      ? "Skipped"
      : personName(key) + (key.startsWith("n:") ? " (new)" : "");

  const statuses = useMemo<RowStatus[]>(
    () =>
      book?.people.map((person, i) => {
        const own = targets[i] ?? {};
        const days = person.days.filter(importable);
        const open = days.filter((d) => !own[d.date]).length;
        const chosen = new Set(
          days
            .map((d) => own[d.date])
            .filter((t): t is string => !!t && t !== SKIP),
        );
        return { days: days.length, open, chosen: [...chosen] };
      }) ?? [],
    [book, targets],
  );
  const waiting = statuses.filter((s) => s.open > 0).length;
  const connected = statuses.filter((s) => s.chosen.length > 0).length;

  async function load(file: File | null, sheet: string | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    setBusy("Reading the workbook…");
    try {
      const data = file ? await readWorkbook(file) : bytes;
      if (!data) return;
      const response = await desktopInvoke<Workbook>("read_schedule_workbook", {
        request: { workbook: data, sheet },
      });
      if (response.status === "validation_error") {
        const detail = response.error.context.diagnostics as
          { sheet: string } | undefined;
        if (detail?.sheet)
          throw new Error(
            `Sheet “${detail.sheet}” · ${response.error.message}`,
          );
      }
      const result = readCommandResult(response);
      setBytes(data);
      setBook(result);
      const first = startingTargets(result);
      const firstUnmatched = result.people.findIndex(
        (p, i) => undecided(p, first[i] ?? {}).length > 0,
      );
      setUnmatchedOnly(firstUnmatched >= 0);
      setTargets(first);
      setPreSkip(null);
      setNewPeople({});
      setDrafts(new Map());
      setPreview(null);
      setRequest(null);
      choosePerson(Math.max(0, firstUnmatched), result, first);
    } catch (e) {
      setError(errorText(e));
    } finally {
      inFlight.current = false;
      setBusy("");
      if (file) focusDialog();
      else focusAfterRender(() => sheetPicker.current, true);
    }
  }

  function requestSwitch(sheet: string | null) {
    const first = book ? startingTargets(book) : [];
    const changed = targets.some((own, i) =>
      Object.entries(own).some(([date, key]) => first[i]?.[date] !== key),
    );
    if (changed || drafts.size || (sheet === null && name.trim()))
      setSwitching({ sheet });
    else switchTo(sheet);
  }

  function switchTo(sheet: string | null) {
    setSwitching(null);
    if (sheet !== null) {
      void load(null, sheet);
      return;
    }
    setBytes(null);
    setBook(null);
    setName("");
    setTargets([]);
    setPreSkip(null);
    setNewPeople({});
    setDrafts(new Map());
    setPreview(null);
    setRequest(null);
    setError("");
    focusDialog();
  }

  function selectDays(days: readonly Day[] = []) {
    anchor.current = null;
    setSelected(new Set(days.map((d) => d.date)));
  }

  function choosePerson(index: number, from = book, own = targets) {
    const person = from?.people[index];
    setCurrent(index);
    if (!person) return selectDays();
    const open = undecided(person, own[index] ?? {});
    selectDays(open.length ? open : person.days.filter(importable));
  }

  function showUnmatched(only: boolean) {
    setUnmatchedOnly(only);
    if (!only || statuses[current]?.open) return;
    const first = statuses.findIndex((s) => s.open > 0);
    if (first >= 0) choosePerson(first);
    else selectDays();
  }

  // Once every name is resolved, review the import or let the manager
  // revisit a skipped name if nobody was linked.
  function nextMatchControl() {
    if (staffPicker.current) return staffPicker.current;
    const review = reviewButton.current;
    return review && !review.disabled
      ? review
      : (selectAllButton.current ?? unmatchedToggle.current);
  }

  function skipAllUnmatched() {
    if (!book || waiting === 0 || connected === 0) return;
    const count = waiting;
    const next = targets.map((t, i) => {
      const person = book.people[i];
      if (!person) return t;
      const open = undecided(person, t);
      if (open.length === 0) return t;
      return {
        ...t,
        ...Object.fromEntries(open.map((d) => [d.date, SKIP])),
      };
    });
    // Undo must resume on a name the unmatched-only filter can still show.
    const resume = statuses[current]?.open
      ? current
      : statuses.findIndex((s) => s.open > 0);
    setPreSkip({ targets, count, current: resume });
    setTargets(next);
    selectDays();
    focusAfterRender(nextMatchControl);
  }

  function undoSkipAll() {
    if (!book || !preSkip) return;
    const restored = preSkip;
    setPreSkip(null);
    setTargets(restored.targets);
    choosePerson(restored.current, book, restored.targets);
    focusAfterRender(nextMatchControl);
  }

  function clickDay(date: string, e: MouseEvent) {
    const person = book?.people[current];
    if (!person) return;
    const next = new Set(selected);
    if (e.shiftKey && anchor.current) {
      const [a = date, b = date] = [anchor.current, date].sort();
      for (const day of person.days)
        if (importable(day) && day.date >= a && day.date <= b)
          next.add(day.date);
    } else if (next.has(date)) next.delete(date);
    else next.add(date);
    anchor.current = next.size ? date : null;
    setSelected(next);
  }

  function connect(key: string) {
    const person = book?.people[current];
    if (!book || !person || !selected.size) return;
    const dates = [...selected];
    const next = targets.map((t, i) =>
      i === current
        ? { ...t, ...Object.fromEntries(dates.map((d) => [d, key])) }
        : t,
    );
    // Only replacing a new employee's dates can leave them without a link.
    if (dates.some((d) => targets[current]?.[d]?.startsWith("n:"))) {
      const used = new Set(next.flatMap((t) => Object.values(t)));
      setNewPeople((all) =>
        Object.fromEntries(Object.entries(all).filter(([k]) => used.has(k))),
      );
    }
    setTargets(next);
    setPreSkip(null);
    // The pressed button usually leaves or turns off here, so move on to the
    // next choice.
    focusAfterRender(nextMatchControl);
    const left = undecided(person, next[current] ?? {});
    if (left.length) return selectDays(left);
    // Only the current row changed. Reuse the other rows' open counts.
    for (let offset = 1; offset < statuses.length; offset++) {
      const index = (current + offset) % statuses.length;
      if (statuses[index]!.open) return choosePerson(index, book, next);
    }
    selectDays();
  }

  function editPerson(person: NewPerson | null) {
    setDrafts((previous) => {
      if (!person && !previous.has(current)) return previous;
      const next = new Map(previous);
      if (person) next.set(current, person);
      else next.delete(current);
      return next;
    });
  }

  function addPerson(person: NewPerson) {
    const key = "n:" + nextNew.current++;
    editPerson(null);
    setNewPeople((all) => ({ ...all, [key]: person }));
    connect(key);
  }

  function buildRequest(): ImportRequest | null {
    if (!book || !bytes) return null;
    const used = new Map<string, number>();
    const new_employees: NewPerson[] = [];
    const people = book.people.flatMap((person, index) => {
      const groups = new Map<string, string[]>();
      // Use sheet order even when the dates were connected out of order.
      const own = targets[index];
      for (const { date } of person.days) {
        const key = own?.[date];
        if (!key || key === SKIP) continue;
        appendToGroup(groups, key, date);
      }
      if (!groups.size) return [];
      const parts = [...groups].map(([key, dates]) => {
        if (key.startsWith("e:"))
          return { target: { employee: key.slice(2) }, dates };
        let i = used.get(key);
        if (i === undefined) {
          const p = newPeople[key] ?? {
            first_name: "",
            last_name: "",
            employment_type: "full_time",
          };
          i = new_employees.length;
          used.set(key, i);
          new_employees.push({
            first_name: p.first_name.trim(),
            last_name: p.last_name.trim(),
            employment_type: p.employment_type,
          });
        }
        return { target: { new: i }, dates };
      });
      return [{ person: index, parts }];
    });
    return {
      workbook: bytes,
      sheet: book.sheet,
      reference_date: book.reference_date,
      name: name.trim() || book.sheet.trim(),
      people,
      new_employees,
    };
  }

  async function review() {
    if (inFlight.current) return;
    const next = buildRequest();
    if (!next) return;
    inFlight.current = true;
    setError("");
    setBusy("Checking the import…");
    try {
      const result = readCommandResult(
        await desktopInvoke<Preview>("preview_schedule_import", {
          request: next,
        }),
      );
      // Review the names that will be saved, including after a stale preview.
      const matched = new Map(result.matched_employees.map((e) => [e.id, e]));
      setBook(
        (current) =>
          current && {
            ...current,
            employees: current.employees.map((e) => matched.get(e.id) ?? e),
          },
      );
      setRequest(next);
      setPreview(result);
      focusDialog();
    } catch (e) {
      setError(errorText(e));
      focusAfterRender(() => reviewButton.current, true);
    } finally {
      inFlight.current = false;
      setBusy("");
    }
  }

  function backToNames() {
    setPreview(null);
    setRequest(null);
    // Review has no unmatched rows. Reveal the names and keep selected days.
    setUnmatchedOnly(false);
  }

  async function create() {
    if (inFlight.current || busy || !request || !preview) return;
    inFlight.current = true;
    setError("");
    setBusy(importing);
    try {
      const plan = readCommandResult(
        await desktopInvoke<Schedule>("create_schedule_import", {
          request: { request, token: preview.token },
        }),
      );
      // Retire the draft before the router checks for unsaved edits.
      setCreatedId(plan.id);
    } catch (e) {
      setError(errorText(e));
      backToNames();
      focusAfterRender(() => reviewButton.current, true);
    } finally {
      inFlight.current = false;
      setBusy("");
    }
  }

  const visiblePeople = useMemo(() => {
    if (!book) return [];
    return book.people
      .map((p, i) => ({ person: p, index: i, status: statuses[i] }))
      .filter(
        (item) => !unmatchedOnly || (item.status && item.status.open > 0),
      );
  }, [book, statuses, unmatchedOnly]);

  // While names are being matched, the footer's summary line is a lasting
  // status region that already reads progress out; announce it elsewhere.
  useAnnouncement(book && !preview ? null : busy || null);
  useAnnouncement(error || null, "assertive");

  if (createdId)
    return (
      <OpenCreated id={createdId} onCreated={onCreated} onClose={onClose} />
    );
  const person =
    unmatchedOnly && !statuses[current]?.open
      ? undefined
      : book?.people[current];
  const resolvedCount = book ? book.people.length - waiting : 0;
  const step: 1 | 2 | 3 = !book ? 1 : preview ? 3 : 2;
  const errorNotice = error && <p className="notice notice-error">{error}</p>;
  const footer = (
    <div className="import-footer-bar">
      {book && !preview && (
        <>
          <div className="cluster">
            <button
              ref={reviewButton}
              type="button"
              className="btn btn-primary"
              disabled={!!busy || waiting > 0 || !connected}
              onClick={() => void review()}
            >
              Review import
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              disabled={!!busy}
              onClick={() => requestSwitch(null)}
            >
              Choose another file…
            </button>
          </div>
          <span className="summary-line" role="status">
            {busy ||
              (waiting
                ? `${plural(waiting, "name")} still need${waiting === 1 ? "s" : ""} a match.`
                : connected
                  ? `Linked ${connected} of ${plural(resolvedCount, "name")}.`
                  : "Connect at least one name.")}
          </span>
        </>
      )}
      {preview && (
        <>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!busy}
              onClick={() => void create()}
            >
              Import as a draft
            </button>
            <button
              type="button"
              className="btn"
              disabled={!!busy}
              onClick={() => {
                backToNames();
                focusDialog();
              }}
            >
              Back to names
            </button>
          </div>
          {busy && <span className="summary-line">{busy}</span>}
        </>
      )}
      {!book && busy && <span className="summary-line">{busy}</span>}
    </div>
  );
  return (
    <ReviewDialog
      title="Import a schedule"
      className="schedule-import"
      busy={!!busy}
      footer={
        book || busy ? (
          <>
            {/* The names and calendar scroll, so an error below them could be
                out of sight. */}
            {book && errorNotice}
            {footer}
          </>
        ) : undefined
      }
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      {switching && (
        <DirtySwitchDialog
          subject={
            switching.sheet === null
              ? "this workbook import"
              : drafts.size
                ? "the name matches and new employee details on this sheet"
                : "the name matches on this sheet"
          }
          onCancel={() => setSwitching(null)}
          onDiscard={() => switchTo(switching.sheet)}
        />
      )}
      <ol
        className="import-step-strip"
        aria-label="Import steps"
        ref={stepStrip}
      >
        <li
          className={step === 1 ? "is-current" : "is-done"}
          aria-current={step === 1 ? "step" : undefined}
        >
          1. File
        </li>
        <li
          className={
            step === 2 ? "is-current" : step > 2 ? "is-done" : undefined
          }
          aria-current={step === 2 ? "step" : undefined}
        >
          2. Match staff
        </li>
        <li
          className={step === 3 ? "is-current" : undefined}
          aria-current={step === 3 ? "step" : undefined}
        >
          3. Review
        </li>
      </ol>
      {!book ? (
        <>
          <p>
            Choose an Excel schedule with names down the side and days across
            the top. Excel exports from Shift Happens list one shift per row. To
            reuse a saved week, choose <strong>Copy a week</strong>.
          </p>
          <p>
            Position codes become shifts. Blue cells become days off and grey
            cells become unavailable. Very pale tints count as decoration, and
            so does a pale shade along most of a row or column. Comments are
            never read.
          </p>
          <ImportFilePicker
            accept=".xlsx"
            label="Drop an Excel schedule here, or click to browse"
            help="Accepts .xlsx workbooks up to 2 MB · Files stay on this computer"
            busy={!!busy}
            onFile={(file) => void load(file, null)}
          />
        </>
      ) : preview ? (
        <>
          {drafts.size > 0 && (
            <p className="notice notice-warn" role="status">
              <span>
                The new employee details for{" "}
                {[...drafts.keys()]
                  .map((i) => book.people[i]!.label)
                  .join(", ")}{" "}
                won’t be imported. Use <strong>Back to names</strong>, select
                the days and choose <strong>Add and connect</strong> to include
                them.
              </span>
            </p>
          )}
          <ReviewStep
            preview={preview}
            targets={targets}
            statuses={statuses}
            personName={personName}
          />
        </>
      ) : (
        <>
          <fieldset className="review-fields" disabled={!!busy}>
            {book.sheets.length > 1 && (
              <label>
                Sheet
                <select
                  ref={sheetPicker}
                  value={book.sheet}
                  onChange={(e) => requestSwitch(e.target.value)}
                >
                  {book.sheets.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              New draft name
              <input
                value={name}
                maxLength={240}
                placeholder={book.sheet.trim()}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </fieldset>
          <p className="fine-print">
            {displayLocalDate(book.start_date)} to{" "}
            {displayLocalDate(book.end_date)} ·{" "}
            {plural(book.people.length, "name")} on this sheet. Connect each
            name to someone on the staff list, or select some of their days and
            connect those to someone else.
          </p>
          {book.unknown_codes.length > 0 && (
            <p className="notice notice-warn">
              <span>
                Codes not recognized: {book.unknown_codes.join(", ")}. Days with
                only these codes are listed in the review.
              </span>
            </p>
          )}
          {book.shared_codes.length > 0 && (
            <p className="notice notice-warn">
              <span>
                Skipped {book.shared_codes.join(", ")} because each code has
                more than one meaning.{" "}
                {book.shared_codes.some(
                  (code) => code === "OFF" || code === "PTO",
                ) && "OFF means no shift and PTO means time off. "}
                Give each position a distinct code in Weekly needs, then choose
                the file again.
              </span>
            </p>
          )}
          {book.unread_rows.length > 0 && (
            <p className="notice notice-warn">
              <span>
                {rowsHold(book.unread_rows)} codes that are not read. Each row
                needs a name in the employee column. Names end after two blank
                rows or at a row of other dates. If these are shifts, fix the
                sheet, then choose the file again.
              </span>
            </p>
          )}
          <div className="import-match" inert={!!busy}>
            <div className="import-names-col">
              <div className="import-names-head">
                <span className="display">
                  {resolvedCount} of {book.people.length} resolved
                </span>
                <label className="import-unmatched-toggle">
                  <input
                    ref={unmatchedToggle}
                    type="checkbox"
                    checked={unmatchedOnly}
                    onChange={(e) => showUnmatched(e.target.checked)}
                  />
                  <span>
                    Unmatched only{waiting > 0 ? ` (${waiting})` : ""}
                  </span>
                </label>
              </div>
              {preSkip && (
                <div
                  className="notice notice-info import-preskip-bar"
                  role="status"
                >
                  <span>
                    Skipped {plural(preSkip.count, "unmatched name")}.
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!!busy}
                    onClick={undoSkipAll}
                  >
                    Undo
                  </button>
                </div>
              )}
              {waiting > 0 && (
                <div className="import-skip-all">
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    style={{ width: "100%" }}
                    disabled={!!busy || connected === 0}
                    title={
                      connected === 0
                        ? "Link at least one staff member before skipping the rest."
                        : undefined
                    }
                    onClick={skipAllUnmatched}
                  >
                    Skip all {waiting} unmatched &amp; continue
                  </button>
                  {connected === 0 && (
                    <span className="fine-print">
                      Link at least one staff member before skipping the rest.
                    </span>
                  )}
                </div>
              )}
              <ul className="import-names" aria-label="Names on the sheet">
                {visiblePeople.length === 0 ? (
                  <li className="import-names-empty">
                    No names left to match.
                  </li>
                ) : (
                  visiblePeople.map(({ person: p, index: i, status: s }) => (
                    <li key={i}>
                      <button
                        type="button"
                        aria-current={i === current}
                        onClick={() => choosePerson(i)}
                      >
                        <strong>{p.label}</strong>
                        <PersonStatus status={s} name={targetName} />
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
            {person && (
              <div className="import-person">
                <Calendar
                  book={book}
                  person={person}
                  targets={targets[current] ?? {}}
                  selected={selected}
                  targetName={targetName}
                  onClick={clickDay}
                />
                <div className="cluster">
                  <span>{plural(selected.size, "day")} selected</span>
                  <button
                    ref={selectAllButton}
                    type="button"
                    className="btn btn-sm"
                    disabled={!person.days.some(importable)}
                    onClick={() => selectDays(person.days.filter(importable))}
                  >
                    Select all days
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!selected.size}
                    onClick={() => {
                      selectDays();
                      focusAfterRender(() => selectAllButton.current);
                    }}
                  >
                    Clear selection
                  </button>
                </div>
                {selected.size > 0 && (
                  <Connect
                    key={`${current}:${book.sheet}`}
                    person={person}
                    edited={drafts.get(current)}
                    onEdit={editPerson}
                    staff={staff}
                    additions={additions}
                    picker={staffPicker}
                    onConnect={connect}
                    onAdd={addPerson}
                  />
                )}
              </div>
            )}
          </div>
        </>
      )}
      {!book && errorNotice}
    </ReviewDialog>
  );
}

function PersonStatus({
  status,
  name,
}: {
  status: RowStatus | undefined;
  name: (key: string) => string;
}) {
  if (!status) return null;
  if (!status.days)
    return <span className="tag tag-muted">Nothing to import</span>;
  if (status.open)
    return (
      <span className="tag tag-warn">
        {status.open < status.days
          ? `${plural(status.open, "day")} left`
          : "Needs a match"}
      </span>
    );
  if (!status.chosen.length)
    return <span className="tag tag-muted">Skipped</span>;
  return (
    <span className="tag tag-ok">
      {status.chosen[0] && status.chosen.length === 1
        ? name(status.chosen[0])
        : `Split between ${status.chosen.length} people`}
    </span>
  );
}

function Calendar({
  book,
  person,
  targets,
  selected,
  targetName,
  onClick,
}: {
  book: Workbook;
  person: Person;
  targets: Record<string, string>;
  selected: ReadonlySet<string>;
  targetName: (key: string) => string;
  onClick: (date: string, e: MouseEvent) => void;
}) {
  const weeks = useMemo(
    () => calendarWeeks(book.start_date, book.end_date),
    [book.start_date, book.end_date],
  );
  const days = useMemo(
    () => new Map(person.days.map((d) => [d.date, d])),
    [person],
  );
  return (
    <>
      <div className="import-calendar">
        <table>
          <caption>{person.label}</caption>
          <thead>
            <tr>
              {shortWeekdays.map((d) => (
                <th scope="col" key={d}>
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week[0]}>
                {week.map((date) => {
                  const day = days.get(date);
                  const label = date.slice(8) === "01" || date === week[0];
                  const number = label
                    ? monthDay(date)
                    : String(Number(date.slice(8)));
                  if (!day || !importable(day))
                    return (
                      <td key={date}>
                        <span
                          className={day ? "import-day off" : "import-day out"}
                        >
                          <span>{number}</span>
                          <span>{day?.text}</span>
                        </span>
                      </td>
                    );
                  const target = targets[date];
                  const text = kindText[day.kind] ?? day.text;
                  const detail =
                    day.text && day.text !== text
                      ? `${text} (${day.text})`
                      : text;
                  return (
                    <td key={date}>
                      <button
                        type="button"
                        className={`import-day kind-${day.kind}${target === SKIP ? " skipped" : ""}`}
                        aria-pressed={selected.has(date)}
                        title={detail}
                        aria-label={`${dayTitle(date)}: ${detail}${target ? `, ${targetName(target)}` : ", not matched"}`}
                        onClick={(e) => onClick(date, e)}
                      >
                        <span>{number}</span>
                        <strong>{text}</strong>
                        <small>{target ? targetName(target) : "—"}</small>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="import-calendar-foot">
        <p className="fine-print">
          Click a day to select or clear it. Shift+click selects a run of days.
        </p>
        <div className="import-calendar-legend" aria-label="Cell color key">
          <span>
            <i className="import-swatch is-shift" aria-hidden="true" /> Shift
          </span>
          <span>
            <i className="import-swatch is-day-off" aria-hidden="true" /> Day
            off
          </span>
          <span>
            <i className="import-swatch is-unavail" aria-hidden="true" />{" "}
            Unavailable
          </span>
          <span>
            <i className="import-swatch is-unknown" aria-hidden="true" />{" "}
            Unknown
          </span>
        </div>
      </div>
    </>
  );
}

function Connect({
  person,
  edited,
  onEdit,
  staff,
  additions,
  picker,
  onConnect,
  onAdd,
}: {
  person: Person;
  edited: NewPerson | undefined;
  onEdit: (person: NewPerson | null) => void;
  staff: ReturnType<typeof indexStaff>;
  additions: readonly { key: string; name: string; normalized: string }[];
  picker: RefObject<HTMLSelectElement | null>;
  onConnect: (key: string) => void;
  onAdd: (person: NewPerson) => void;
}) {
  // A new filter suggests its first match. An explicit empty choice stays empty.
  const [choice, setChoice] = useState<string | null>(null);
  const [adding, setAdding] = useState(!!edited);
  // The panel stays open when days are left, so start each choice afresh.
  const done = (act: () => void) => {
    setChoice(null);
    setStaffFilter("");
    setAdding(false);
    act();
  };
  const initial = suggestedPerson(person.label);
  const draft = edited ?? initial;
  function change(patch: Partial<NewPerson>) {
    const next = { ...draft, ...patch };
    onEdit(
      next.first_name === initial.first_name &&
        next.last_name === initial.last_name &&
        next.employment_type === initial.employment_type
        ? null
        : next,
    );
  }
  const suggestions = person.matched.suggestions.filter((s) =>
    staff.names.has(s.employee_id),
  );
  const draftName = newPersonDisplay(draft);
  const problem =
    nameError(draft.first_name, "First name") ||
    nameError(draft.last_name, "Last name") ||
    nameError(draftName, "Display name");
  const display = staffNameKey(draftName);
  const taken =
    staff.full.has(
      staffNameKey(draft.first_name) + "\n" + staffNameKey(draft.last_name),
    ) ||
    staff.shown.has(display) ||
    additions.some((p) => p.normalized === display);
  const [staffFilter, setStaffFilter] = useState("");
  const needle = staffNameKey(staffFilter);
  const filteredStaff = staff.find(staffFilter);
  const filteredNew = needle
    ? additions.filter((p) => p.normalized.includes(needle))
    : additions;
  const first =
    filteredNew[0]?.key ?? (filteredStaff[0] ? "e:" + filteredStaff[0].id : "");
  const effectiveChoice = choice ?? (needle ? first : "");
  return (
    <section
      className="import-connect"
      aria-label={`Connect the selected days for ${person.label}`}
    >
      {suggestions.length > 0 && (
        <div className="import-suggestions">
          <span>Quick match (1 click to link)</span>
          {suggestions.map((s) => {
            const key = "e:" + s.employee_id;
            return (
              <button
                key={s.employee_id}
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => done(() => onConnect(key))}
              >
                Link {staff.names.get(s.employee_id)}
                <small>{reasons[s.reason]}</small>
              </button>
            );
          })}
        </div>
      )}
      <div className="cluster import-connect-row">
        {staff.names.size + additions.length >= 8 && (
          <label className="import-staff-filter">
            Filter staff
            <input
              type="search"
              placeholder="Name (Enter to link)…"
              value={staffFilter}
              onChange={(e) => {
                setChoice(null);
                setStaffFilter(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (!e.repeat && effectiveChoice)
                  done(() => onConnect(effectiveChoice));
              }}
            />
          </label>
        )}
        <label>
          Manual staff link
          <select
            ref={picker}
            value={effectiveChoice}
            onChange={(e) => setChoice(e.target.value)}
          >
            <option value="">
              {needle && filteredNew.length === 0 && filteredStaff.length === 0
                ? "No staff match"
                : "Choose staff member…"}
            </option>
            {filteredNew.length > 0 && (
              <optgroup label="New in this import">
                {filteredNew.map(({ key, name }) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
            {filteredStaff.length > 0 && (
              <optgroup label="Staff list">
                {filteredStaff.map(({ id }) => (
                  <option key={id} value={"e:" + id}>
                    {staff.names.get(id)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!effectiveChoice}
          onClick={() => done(() => onConnect(effectiveChoice))}
        >
          Link staff
        </button>
        <button
          type="button"
          className="btn"
          aria-expanded={adding}
          onClick={() => setAdding((a) => !a)}
        >
          New employee…
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          title="Omit these days without creating a permanent staff link"
          onClick={() => done(() => onConnect(SKIP))}
        >
          Skip linking (omit)
        </button>
      </div>
      {needle && filteredNew.length === 0 && filteredStaff.length === 0 && (
        <p className="fine-print">
          No staff match “{staffFilter.trim()}”. Clear the filter or add a new
          employee.
        </p>
      )}
      {adding && (
        <fieldset className="import-new">
          <legend>New employee</legend>
          <div className="import-new-fields">
            <label>
              First name
              <input
                value={draft.first_name}
                maxLength={240}
                onChange={(e) => change({ first_name: e.target.value })}
              />
            </label>
            <label>
              Last name
              <input
                value={draft.last_name}
                maxLength={240}
                onChange={(e) => change({ last_name: e.target.value })}
              />
            </label>
            <label>
              Employment type
              <select
                value={draft.employment_type}
                onChange={(e) =>
                  change({ employment_type: e.target.value as EmploymentType })
                }
              >
                {Object.entries(employmentLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!problem || taken}
              onClick={() => done(() => onAdd(draft))}
            >
              Add and connect
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              aria-disabled={!edited}
              onClick={edited ? () => onEdit(null) : undefined}
            >
              Reset details
            </button>
          </div>
          {problem && <p className="field-help">{problem}</p>}
          {!problem && taken && (
            <p className="field-help">
              Someone with this name is already on the list. Connect to them
              instead.
            </p>
          )}
        </fieldset>
      )}
    </section>
  );
}

function issueText(issue: Issue) {
  const reasons = issue.codes
    .map((c) => exclusionLabels[c] ?? editorFindingLabel(c))
    .join("; ");
  switch (issue.kind) {
    case "not_imported":
      return `${issue.position} not imported: ${reasons}`;
    case "no_shift_time":
      return `${issue.position} not imported: no shift time is set up for it`;
    case "no_coverage":
      return `${issue.position} not imported: no coverage is set up for this day`;
    case "unknown_code":
      return `Not recognized: ${issue.codes.join(", ")}`;
    case "shared_code":
      return `Skipped ${issue.codes.join(", ")} because the meaning is unclear`;
    case "warning":
      return `Imported with a warning: ${reasons}`;
  }
}

function ReviewStep({
  preview,
  targets,
  statuses,
  personName,
}: {
  preview: Preview;
  targets: Targets;
  statuses: RowStatus[];
  personName: (key: string) => string;
}) {
  // The preview's own names are display names, which two people can share.
  const importedAs = (row: number) =>
    (statuses[row]?.chosen ?? []).map(personName).join(", ");
  // The same label can also appear on separate rows linked to different staff.
  const issueName = (issue: Issue) => {
    const name = personName(targets[issue.person]?.[issue.date] ?? "");
    return issue.employee || name !== issue.label
      ? `${issue.label} (${name})`
      : issue.label;
  };
  // A new match is saved only when all its rows went to one person.
  const byLabel = new Map(preview.people.map((p) => [p.label, p.person]));
  return (
    <>
      <p className="import-review-range">
        <strong>
          {displayLocalDate(preview.start_date)} to{" "}
          {displayLocalDate(preview.end_date)}
        </strong>
        {preview.extras > 0 && (
          <span className="tag tag-muted">
            {preview.extras} as one-off{" "}
            {preview.extras === 1 ? "shift" : "shifts"}
          </span>
        )}
      </p>
      <div className="kpi-strip">
        <div className="kpi-tile">
          <span className="kpi-label">Shifts assigned</span>
          <strong className="kpi-value">{preview.assigned}</strong>
        </div>
        <div className={`kpi-tile${preview.open > 0 ? " is-warn" : ""}`}>
          <span className="kpi-label">Open slots</span>
          <strong className="kpi-value">{preview.open}</strong>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Days off</span>
          <strong className="kpi-value">{preview.days_off}</strong>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Unavailable</span>
          <strong className="kpi-value">{preview.unavailable}</strong>
        </div>
        {preview.new_employees > 0 && (
          <div className="kpi-tile">
            <span className="kpi-label">New employees</span>
            <strong className="kpi-value">{preview.new_employees}</strong>
          </div>
        )}
      </div>
      {preview.forgotten.length > 0 && (
        <p className="notice notice-warn">
          <span>
            Importing will remove the saved{" "}
            {preview.forgotten.length === 1 ? "match" : "matches"} for{" "}
            {preview.forgotten.map((name) => `“${name}”`).join(", ")}. A name
            that matches exactly one active employee can still connect
            automatically next time.
          </span>
        </p>
      )}
      <ReviewTable
        headers={[
          "Sheet name",
          "Imported as",
          "Shifts",
          "Days off",
          "Unavailable",
        ]}
        rows={preview.people}
        render={(p) => (
          <>
            <td>{p.label}</td>
            <td>{importedAs(p.person)}</td>
            <td>{p.shifts}</td>
            <td>{p.days_off}</td>
            <td>{p.unavailable}</td>
          </>
        )}
      />
      {preview.issues.length > 0 && (
        <details open>
          <summary>{plural(preview.issues.length, "issue")} to look at</summary>
          <ReviewTable
            headers={["Sheet name", "Date", "Cell", "What happens"]}
            rows={preview.issues}
            render={(i) => (
              <>
                <td>{issueName(i)}</td>
                <td>{dayTitle(i.date)}</td>
                <td>{i.text}</td>
                <td>
                  <span className="cluster" style={{ gap: 6 }}>
                    <span
                      className={
                        i.kind === "warning" ? "tag tag-warn" : "tag tag-danger"
                      }
                    >
                      {i.kind === "warning" ? "Warning" : "Not imported"}
                    </span>
                    <span>{issueText(i)}</span>
                  </span>
                </td>
              </>
            )}
          />
        </details>
      )}
      {preview.remembered.length > 0 && (
        <p className="fine-print">
          Next time, these names will match on their own:{" "}
          {preview.remembered
            .map((r) => {
              const row = byLabel.get(r.label);
              return `${r.label} as ${row === undefined ? r.employee : importedAs(row)}`;
            })
            .join(", ")}
          .
        </p>
      )}
      <p className="fine-print">
        Days off become approved time off and unavailable days become
        availability entries. Slots nobody could take stay open.
      </p>
    </>
  );
}
