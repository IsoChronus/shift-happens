import { appendToGroup } from "../lib/grouping";
import { BackIcon, CloseIcon } from "../components/icons";
import { ImportFilePicker } from "../components/ImportFilePicker";
import { ModalDialog } from "../components/ModalDialog";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Link, useNavigate } from "react-router";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { DirtyPageGuard, DirtySwitchDialog } from "../RecordControls";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { IMPORT_BYTE_LIMIT, readWorkbook } from "../lib/fileDetails";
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
import { ReviewTable } from "./ReviewDialog";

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
  chosen: string[];
}

const reasons: Record<Reason, string> = {
  saved: "Remembered",
  same_name: "Same name",
  initials: "Matching initials",
  prefix: "Similar start",
  similar: "Similar spelling",
};
const kindText: Partial<Record<DayKind, string>> = {
  day_off: "Day off",
  unavailable: "Unavailable",
};

const importable = (day: Day) => day.kind !== "off";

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

function rowsHold(rows: number[]) {
  const runs = consecutiveRuns(rows).map((run) =>
    run.length === 1 ? `${run[0]}` : `${run[0]} to ${run.at(-1)}`,
  );
  return rows.length === 1
    ? `Row ${runs[0]} holds`
    : `Rows ${runs.join(", ")} hold`;
}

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

export function ImportSchedulePage() {
  const navigate = useNavigate();
  return <ImportSchedule onClose={() => void navigate("/schedules")} />;
}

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
  const [drafts, setDrafts] = useState<ReadonlyMap<number, NewPerson>>(
    () => new Map(),
  );
  const nextNew = useRef(0);
  // Active row index in the optional right-side Split Dates / New Employee drawer.
  const [splitIndex, setSplitIndex] = useState<number | null>(null);
  const [addingRow, setAddingRow] = useState<number | null>(null);
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [showMatched, setShowMatched] = useState(false);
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
  } | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const hasUnsavedImport = !!book && !createdId;
  useWriteGuard(busy === importing, "the schedule import", !!error);
  const [switching, setSwitching] = useState<{ sheet: string | null } | null>(
    null,
  );
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const stepStrip = useRef<HTMLOListElement>(null);
  const sheetPicker = useRef<HTMLSelectElement>(null);
  const staffPicker = useRef<HTMLSelectElement>(null);
  const selectAllButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusDialog = () => focusAfterRender(() => pageHeading.current, true);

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
  const skippedRows = statuses.filter(
    (s) => s.open === 0 && s.chosen.length === 0,
  ).length;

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
      const anyUnmatched = result.people.some(
        (p, i) => undecided(p, first[i] ?? {}).length > 0,
      );
      setShowMatched(!anyUnmatched);
      setSplitIndex(null);
      setAddingRow(null);
      setEditingRow(null);
      setTargets(first);
      setPreSkip(null);
      setNewPeople({});
      setDrafts(new Map());
      setPreview(null);
      setRequest(null);
      selectDays();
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
    setSplitIndex(null);
    setAddingRow(null);
    setEditingRow(null);
    setPreview(null);
    setRequest(null);
    setError("");
    focusDialog();
  }

  function selectDays(days: readonly Day[] = []) {
    anchor.current = null;
    setSelected(new Set(days.map((d) => d.date)));
  }

  function openSplit(index: number) {
    const person = book?.people[index];
    setSplitIndex(index);
    setAddingRow(null);
    setEditingRow(null);
    if (!person) return selectDays();
    const open = undecided(person, targets[index] ?? {});
    selectDays(open.length ? open : person.days.filter(importable));
  }

  function pruneUnusedNewPeople(nextTargets: Targets) {
    const used = new Set(nextTargets.flatMap((t) => Object.values(t)));
    setNewPeople((all) =>
      Object.fromEntries(Object.entries(all).filter(([k]) => used.has(k))),
    );
  }

  function matchWholeRow(index: number, key: string) {
    const person = book?.people[index];
    if (!book || !person) return;
    const dates = person.days.filter(importable).map((d) => d.date);
    if (!dates.length) return;
    const next = targets.map((t, i) =>
      i === index
        ? { ...t, ...Object.fromEntries(dates.map((d) => [d, key])) }
        : t,
    );
    if (dates.some((d) => targets[index]?.[d]?.startsWith("n:")))
      pruneUnusedNewPeople(next);
    setTargets(next);
    setPreSkip(null);
    if (addingRow === index) setAddingRow(null);
    if (editingRow === index) setEditingRow(null);
    if (splitIndex === index) setSplitIndex(null);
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
    setPreSkip({ targets, count });
    setTargets(next);
    setSplitIndex(null);
    setEditingRow(null);
    selectDays();
    focusAfterRender(() => reviewButton.current);
  }

  function undoSkipAll() {
    if (!book || !preSkip) return;
    const restored = preSkip;
    setPreSkip(null);
    setEditingRow(null);
    setTargets(restored.targets);
  }

  function clickDay(date: string, e: MouseEvent) {
    if (splitIndex === null) return;
    const person = book?.people[splitIndex];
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

  function connectSelected(key: string) {
    if (splitIndex === null) return;
    const person = book?.people[splitIndex];
    if (!book || !person || !selected.size) return;
    const dates = [...selected];
    const next = targets.map((t, i) =>
      i === splitIndex
        ? { ...t, ...Object.fromEntries(dates.map((d) => [d, key])) }
        : t,
    );
    if (dates.some((d) => targets[splitIndex]?.[d]?.startsWith("n:")))
      pruneUnusedNewPeople(next);
    setTargets(next);
    setPreSkip(null);
    const left = undecided(person, next[splitIndex] ?? {});
    if (left.length) return selectDays(left);
    selectDays();
    setSplitIndex(null);
  }

  function editPerson(index: number, person: NewPerson | null) {
    setDrafts((previous) => {
      if (!person && !previous.has(index)) return previous;
      const next = new Map(previous);
      if (person) next.set(index, person);
      else next.delete(index);
      return next;
    });
  }

  function addPersonForRow(
    index: number,
    person: NewPerson,
    wholeRow: boolean,
  ) {
    const key = "n:" + nextNew.current++;
    editPerson(index, null);
    setNewPeople((all) => ({ ...all, [key]: person }));
    if (wholeRow) matchWholeRow(index, key);
    else connectSelected(key);
  }

  function buildRequest(): ImportRequest | null {
    if (!book || !bytes) return null;
    const used = new Map<string, number>();
    const new_employees: NewPerson[] = [];
    const people = book.people.flatMap((person, index) => {
      const groups = new Map<string, string[]>();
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
  }

  function retireCompletedImport() {
    setBytes(null);
    setBook(null);
    setTargets([]);
    setNewPeople({});
    setDrafts(new Map());
    setSplitIndex(null);
    setAddingRow(null);
    setEditingRow(null);
    setShowMatched(false);
    setSelected(new Set());
    anchor.current = null;
    setName("");
    setRequest(null);
    setPreview(null);
    setPreSkip(null);
    setSwitching(null);
    setError("");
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
      if (!mounted.current) return;
      retireCompletedImport();
      setCreatedId(plan.id);
    } catch (e) {
      if (!mounted.current) return;
      setError(errorText(e));
      backToNames();
      focusAfterRender(() => reviewButton.current, true);
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy("");
    }
  }

  const { needsReview, matchedRows } = useMemo(() => {
    const needs: { person: Person; index: number; status: RowStatus }[] = [];
    const done: { person: Person; index: number; status: RowStatus }[] = [];
    if (!book) return { needsReview: needs, matchedRows: done };
    book.people.forEach((p, i) => {
      const status = statuses[i]!;
      if (status.open > 0) needs.push({ person: p, index: i, status });
      else done.push({ person: p, index: i, status });
    });
    return { needsReview: needs, matchedRows: done };
  }, [book, statuses]);

  const workbookWarnings = useMemo(() => {
    if (!book) return [];
    const list: string[] = [];
    if (book.unknown_codes.length > 0) {
      list.push(
        `Unrecognized codes: ${book.unknown_codes.join(", ")}. Days with only these codes appear in the Review step.`,
      );
    }
    if (book.shared_codes.length > 0) {
      list.push(
        `Skipped ambiguous codes (${book.shared_codes.join(", ")}). Give each position a distinct code in Weekly needs, then re-import.`,
      );
    }
    if (book.unread_rows.length > 0) {
      list.push(
        `${rowsHold(book.unread_rows)} unread codes. Each shift row needs a name in the first column before any blank-row break.`,
      );
    }
    return list;
  }, [book]);

  useAnnouncement(book && !preview ? null : busy || null);
  useAnnouncement(error || null, "assertive");

  const splitPerson =
    splitIndex !== null ? book?.people[splitIndex] : undefined;
  const resolvedCount = book ? book.people.length - waiting : 0;
  const step: 1 | 2 | 3 = !book ? 1 : preview ? 3 : 2;
  const errorNotice = error && <p className="notice notice-error">{error}</p>;

  const footer = (
    <div className="import-footer-bar">
      {book && !preview && (
        <>
          <span className="summary-line" role="status">
            {busy ||
              (waiting
                ? `${plural(waiting, "name")} still need${waiting === 1 ? "s" : ""} a match.`
                : connected === 0
                  ? `All ${plural(resolvedCount, "name")} skipped. Match at least one name to continue.`
                  : skippedRows > 0
                    ? `${connected} matched · ${skippedRows} skipped · ready to review.`
                    : `All ${plural(connected, "name")} matched · ready to review.`)}
          </span>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-quiet"
              disabled={!!busy}
              onClick={() => requestSwitch(null)}
            >
              Choose another file…
            </button>
            <button
              ref={reviewButton}
              type="button"
              className="btn btn-primary"
              disabled={!!busy || waiting > 0 || !connected}
              onClick={() => void review()}
            >
              Review import
            </button>
          </div>
        </>
      )}
      {preview && (
        <>
          <span className="summary-line">{busy}</span>
          <div className="cluster">
            <button
              type="button"
              className="btn"
              disabled={!!busy}
              onClick={() => {
                backToNames();
                focusDialog();
              }}
            >
              Back to staff matching
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!busy}
              onClick={() => void create()}
            >
              Import as a draft
            </button>
          </div>
        </>
      )}
      {!book && busy && <span className="summary-line">{busy}</span>}
    </div>
  );

  const stepStripEl = (
    <ol className="import-step-strip" aria-label="Import steps" ref={stepStrip}>
      <li
        className={step === 1 ? "is-current" : "is-done"}
        aria-current={step === 1 ? "step" : undefined}
      >
        1. File
      </li>
      <li
        className={step === 2 ? "is-current" : step > 2 ? "is-done" : undefined}
        aria-current={step === 2 ? "step" : undefined}
      >
        {step === 3 && !busy ? (
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              backToNames();
              focusDialog();
            }}
          >
            2. Match staff
          </button>
        ) : (
          "2. Match staff"
        )}
      </li>
      <li
        className={step === 3 ? "is-current" : undefined}
        aria-current={step === 3 ? "step" : undefined}
      >
        3. Review
      </li>
    </ol>
  );

  const importContent = (
    <>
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
      {!book ? (
        <div className="import-file-step">
          <ul className="import-checklist">
            <li>
              <strong>Grid layout:</strong> Staff names down the left column and
              dates across the top row.
            </li>
            <li>
              <strong>Codes &amp; shading:</strong> Position codes import as
              shifts; blue cells become days off; grey cells become unavailable.
            </li>
            <li>
              <strong>Reusing an existing week?</strong> Use{" "}
              <Link to="/schedules?tool=copy">Copy a week</Link> instead of
              importing a Shift Happens export.
            </li>
          </ul>
          <ImportFilePicker
            accept=".xlsx"
            maxBytes={IMPORT_BYTE_LIMIT}
            label="Drop an Excel schedule here, or click to browse"
            help="Accepts .xlsx workbooks up to 2 MB · Files stay on this computer"
            busy={!!busy}
            onFile={(file) => void load(file, null)}
          />
        </div>
      ) : preview ? (
        <>
          {drafts.size > 0 && (
            <p className="notice notice-warn" role="status">
              <span>
                Unsaved new-employee details for{" "}
                {[...drafts.keys()]
                  .map((i) => book.people[i]!.label)
                  .join(", ")}{" "}
                won&rsquo;t be included unless you click{" "}
                <strong>Add &amp; match</strong> first.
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
        <div className="import-step2">
          <div className="import-meta-bar">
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
            <div className="import-meta-summary">
              <span className="display">
                {displayLocalDate(book.start_date)} –{" "}
                {displayLocalDate(book.end_date)} ·{" "}
                {plural(book.people.length, "name")}
              </span>
            </div>
          </div>

          {workbookWarnings.length > 0 && (
            <details className="notice notice-warn import-warnings-fold">
              <summary>Workbook warnings ({workbookWarnings.length})</summary>
              <ul>
                {workbookWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
          )}

          {preSkip && (
            <div
              className="notice notice-info import-preskip-bar"
              role="status"
            >
              <span>Skipped {plural(preSkip.count, "unmatched name")}.</span>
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

          <div
            className={`import-workspace${splitPerson ? " has-split" : ""}`}
            inert={!!busy}
          >
            <div className="import-mapping-pane">
              {needsReview.length > 0 && (
                <section className="import-group">
                  <div className="cluster-between" style={{ marginBottom: 6 }}>
                    <h3 className="import-group-title" style={{ margin: 0 }}>
                      Needs review ({needsReview.length})
                    </h3>
                    {waiting > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        disabled={!!busy || connected === 0}
                        title={
                          connected === 0
                            ? "Match at least one staff member before skipping the rest."
                            : undefined
                        }
                        onClick={skipAllUnmatched}
                      >
                        Skip remaining ({waiting})
                      </button>
                    )}
                  </div>
                  <div className="import-row-list">
                    {needsReview.map(({ person, index, status }) => (
                      <MappingRow
                        key={index}
                        person={person}
                        index={index}
                        status={status}
                        staff={staff}
                        additions={additions}
                        targetName={targetName}
                        isSplitting={splitIndex === index}
                        isAdding={addingRow === index}
                        draft={drafts.get(index)}
                        onMatch={(key) => matchWholeRow(index, key)}
                        onSkip={() => matchWholeRow(index, SKIP)}
                        onToggleAdd={() =>
                          setAddingRow((cur) => (cur === index ? null : index))
                        }
                        onEditDraft={(d) => editPerson(index, d)}
                        onAddPerson={(p) => addPersonForRow(index, p, true)}
                        onSplit={() => openSplit(index)}
                      />
                    ))}
                  </div>
                </section>
              )}

              {matchedRows.length > 0 && (
                <details
                  className="import-group import-matched-fold"
                  open={showMatched}
                  onToggle={(e) => setShowMatched(e.currentTarget.open)}
                >
                  <summary className="import-group-title">
                    Matched &amp; skipped ({matchedRows.length})
                  </summary>
                  <div className="import-row-list">
                    {matchedRows.map(({ person, index, status }) =>
                      editingRow === index ? (
                        <MappingRow
                          key={index}
                          person={person}
                          index={index}
                          status={status}
                          staff={staff}
                          additions={additions}
                          targetName={targetName}
                          isSplitting={splitIndex === index}
                          isAdding={addingRow === index}
                          draft={drafts.get(index)}
                          onMatch={(key) => matchWholeRow(index, key)}
                          onSkip={() => matchWholeRow(index, SKIP)}
                          onToggleAdd={() =>
                            setAddingRow((cur) =>
                              cur === index ? null : index,
                            )
                          }
                          onEditDraft={(d) => editPerson(index, d)}
                          onAddPerson={(p) => addPersonForRow(index, p, true)}
                          onSplit={() => openSplit(index)}
                          onCancelEdit={() => {
                            setEditingRow(null);
                            if (addingRow === index) setAddingRow(null);
                          }}
                        />
                      ) : (
                        <div key={index} className="import-map-row is-done">
                          <div className="import-map-name">
                            <strong>{person.label}</strong>
                            <span className="fine-print">
                              {plural(status.days, "day")}
                            </span>
                          </div>
                          <div className="import-map-status">
                            <PersonStatus status={status} name={targetName} />
                          </div>
                          <div className="import-map-actions">
                            <button
                              type="button"
                              className="btn btn-sm btn-quiet"
                              onClick={() => {
                                setEditingRow(index);
                                setAddingRow(null);
                              }}
                            >
                              Change
                            </button>
                            {status.days > 1 && (
                              <button
                                type="button"
                                className="btn btn-sm btn-quiet"
                                aria-pressed={splitIndex === index}
                                onClick={() => openSplit(index)}
                              >
                                Split dates…
                              </button>
                            )}
                          </div>
                        </div>
                      ),
                    )}
                  </div>
                </details>
              )}
            </div>

            {splitPerson && splitIndex !== null && (
              <ModalDialog
                portal
                busy={!!busy}
                className="sheet import-split-sheet"
                aria-labelledby="import-split-title"
                onClose={() => setSplitIndex(null)}
              >
                <div className="sheet-header">
                  <div>
                    <h2 id="import-split-title">
                      Split dates · {splitPerson.label}
                    </h2>
                    <p className="fine-print">
                      Assign subsets of dates to different staff members.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet modal-close-btn"
                    aria-label="Close split dates (Esc)"
                    title="Close (Esc)"
                    onClick={() => setSplitIndex(null)}
                  >
                    <CloseIcon />
                  </button>
                </div>
                <div className="sheet-body import-split-body">
                  <Calendar
                    book={book}
                    person={splitPerson}
                    targets={targets[splitIndex] ?? {}}
                    selected={selected}
                    targetName={targetName}
                    onClick={clickDay}
                  />
                  <div className="cluster">
                    <span className="fine-print">
                      {plural(selected.size, "day")} selected
                    </span>
                    <button
                      ref={selectAllButton}
                      type="button"
                      className="btn btn-sm"
                      disabled={!splitPerson.days.some(importable)}
                      onClick={() =>
                        selectDays(splitPerson.days.filter(importable))
                      }
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      disabled={!selected.size}
                      onClick={() => {
                        selectDays();
                        focusAfterRender(() => selectAllButton.current);
                      }}
                    >
                      Clear
                    </button>
                  </div>
                  {selected.size > 0 ? (
                    <Connect
                      key={`${splitIndex}:${book.sheet}`}
                      person={splitPerson}
                      edited={drafts.get(splitIndex)}
                      onEdit={(d) => editPerson(splitIndex, d)}
                      staff={staff}
                      additions={additions}
                      picker={staffPicker}
                      onConnect={connectSelected}
                      onAdd={(p) => addPersonForRow(splitIndex, p, false)}
                    />
                  ) : (
                    <p className="fine-print">
                      Select one or more days above to match or skip them.
                    </p>
                  )}
                </div>
              </ModalDialog>
            )}
          </div>
        </div>
      )}
      {!book && errorNotice}
    </>
  );

  return (
    <section className="page schedule-import-page" aria-labelledby="page-title">
      <DirtyPageGuard dirty={hasUnsavedImport} subject="the schedule import" />
      {createdId && (
        <OpenCreated
          id={createdId}
          onCreated={onCreated}
          closeOnNavigate={false}
          onClose={() => setCreatedId("")}
        />
      )}
      <header className="import-page-header">
        <div className="import-page-header-left">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={!!busy || !!createdId}
            onClick={onClose}
          >
            <BackIcon /> All schedules
          </button>
          <h1 id="page-title" ref={pageHeading} tabIndex={-1}>
            Import schedule
          </h1>
        </div>
        {stepStripEl}
      </header>
      <div className="import-page-body">
        {createdId ? (
          <p className="status-line">Opening imported schedule…</p>
        ) : (
          importContent
        )}
      </div>
      {!createdId && (book || busy) && (
        <footer className="import-page-footer">
          {book && errorNotice}
          {footer}
        </footer>
      )}
    </section>
  );
}

function NewEmployeeInlineForm({
  legend,
  draft,
  problem,
  taken,
  takenNote,
  className,
  onChange,
  onAdd,
  onCancel,
}: {
  legend: string;
  draft: NewPerson;
  problem: string;
  taken: boolean;
  takenNote: string;
  className?: string | undefined;
  onChange: (patch: Partial<NewPerson>) => void;
  onAdd: () => void;
  onCancel: () => void;
}) {
  return (
    <fieldset className={className ? `import-new ${className}` : "import-new"}>
      <legend>{legend}</legend>
      <div className="import-new-fields">
        <label>
          First name
          <input
            value={draft.first_name}
            maxLength={240}
            onChange={(e) => onChange({ first_name: e.target.value })}
          />
        </label>
        <label>
          Last name
          <input
            value={draft.last_name}
            maxLength={240}
            onChange={(e) => onChange({ last_name: e.target.value })}
          />
        </label>
        <label>
          Employment type
          <select
            value={draft.employment_type}
            onChange={(e) =>
              onChange({
                employment_type: e.target.value as EmploymentType,
              })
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
          className="btn btn-sm"
          disabled={!!problem || taken}
          onClick={onAdd}
        >
          Add &amp; match
        </button>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
      {problem && <p className="field-help">{problem}</p>}
      {!problem && taken && <p className="field-help">{takenNote}</p>}
    </fieldset>
  );
}

/** Shared staff matching controls (suggestions, filter, picker, New, Skip)
 * used by both MappingRow and Split Dates Connect. */
function StaffMatchControls({
  personLabel,
  suggestions,
  staff,
  additions,
  autoCommit,
  pickerRef,
  isAdding,
  onSelect,
  onToggleAdd,
  onSkip,
  extraActions,
}: {
  personLabel: string;
  suggestions: readonly Person["matched"]["suggestions"][number][];
  staff: ReturnType<typeof indexStaff>;
  additions: readonly { key: string; name: string; normalized: string }[];
  autoCommit: boolean;
  pickerRef?: RefObject<HTMLSelectElement | null> | undefined;
  isAdding: boolean;
  onSelect: (key: string) => void;
  onToggleAdd: () => void;
  onSkip: () => void;
  extraActions?: ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const [choice, setChoice] = useState<string | null>(null);
  const needle = staffNameKey(filter);
  const filteredStaff = staff.find(filter);
  const filteredNew = needle
    ? additions.filter((p) => p.normalized.includes(needle))
    : additions;
  const firstMatch =
    filteredNew[0]?.key ?? (filteredStaff[0] ? "e:" + filteredStaff[0].id : "");
  const effectiveChoice = autoCommit
    ? ""
    : (choice ?? (needle ? firstMatch : ""));
  const showFilter = staff.names.size + additions.length >= 8;
  function commitSelection(key: string) {
    setFilter("");
    setChoice(null);
    onSelect(key);
  }
  function commitSkip() {
    setFilter("");
    setChoice(null);
    onSkip();
  }

  return (
    <>
      {suggestions.length > 0 && (
        <div
          className={
            autoCommit ? "import-row-suggestions" : "import-suggestions"
          }
        >
          {!autoCommit && <span className="fine-print">Suggestions:</span>}
          {suggestions
            .slice(0, autoCommit ? 2 : suggestions.length)
            .map((s) => (
              <button
                key={s.employee_id}
                type="button"
                className="pill"
                title={`${reasons[s.reason]}${autoCommit ? " — click to match all days" : ""}`}
                onClick={() => commitSelection("e:" + s.employee_id)}
              >
                Match {staff.names.get(s.employee_id)}
              </button>
            ))}
        </div>
      )}
      <div
        className={
          autoCommit ? "import-row-picker" : "cluster import-connect-row"
        }
      >
        {showFilter && (
          <input
            type="search"
            className="import-inline-search"
            aria-label={`Search staff for ${personLabel}`}
            placeholder="Filter…"
            value={filter}
            onChange={(e) => {
              if (!autoCommit) setChoice(null);
              setFilter(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              const target = autoCommit ? firstMatch : effectiveChoice;
              if (target && !e.repeat) {
                e.preventDefault();
                commitSelection(target);
              }
            }}
          />
        )}
        <select
          ref={pickerRef}
          aria-label={`Match ${personLabel} to staff member`}
          value={effectiveChoice}
          onChange={(e) => {
            if (autoCommit) {
              if (e.target.value) commitSelection(e.target.value);
            } else {
              setChoice(e.target.value);
            }
          }}
        >
          <option value="">
            {needle && filteredNew.length === 0 && filteredStaff.length === 0
              ? "No staff match"
              : "Match to staff…"}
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
        {!autoCommit && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={!effectiveChoice}
            onClick={() => commitSelection(effectiveChoice)}
          >
            Match
          </button>
        )}
        <div className="import-map-actions">
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={isAdding}
            onClick={onToggleAdd}
          >
            New…
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={commitSkip}
          >
            Skip
          </button>
          {extraActions}
        </div>
      </div>
    </>
  );
}

function MappingRow({
  person,
  index,
  status,
  staff,
  additions,
  targetName,
  isSplitting,
  isAdding,
  draft: edited,
  onMatch,
  onSkip,
  onToggleAdd,
  onEditDraft,
  onAddPerson,
  onSplit,
  onCancelEdit,
}: {
  person: Person;
  index: number;
  status: RowStatus;
  staff: ReturnType<typeof indexStaff>;
  additions: readonly { key: string; name: string; normalized: string }[];
  targetName: (key: string) => string;
  isSplitting: boolean;
  isAdding: boolean;
  draft: NewPerson | undefined;
  onMatch: (key: string) => void;
  onSkip: () => void;
  onToggleAdd: () => void;
  onEditDraft: (person: NewPerson | null) => void;
  onAddPerson: (person: NewPerson) => void;
  onSplit: () => void;
  onCancelEdit?: (() => void) | undefined;
}) {
  const suggestions = person.matched.suggestions.filter((s) =>
    staff.names.has(s.employee_id),
  );

  const initial = suggestedPerson(person.label);
  const draft = edited ?? initial;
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

  function changeDraft(patch: Partial<NewPerson>) {
    const next = { ...draft, ...patch };
    onEditDraft(
      next.first_name === initial.first_name &&
        next.last_name === initial.last_name &&
        next.employment_type === initial.employment_type
        ? null
        : next,
    );
  }

  return (
    <div className={`import-map-row${isSplitting ? " is-splitting" : ""}`}>
      <div className="import-map-main">
        <div className="import-map-name">
          <strong>{person.label}</strong>
          <span className="fine-print">{plural(status.days, "day")}</span>
          {status.chosen.length > 0 && (
            <PersonStatus status={status} name={targetName} />
          )}
        </div>
        <div className="import-map-controls">
          <StaffMatchControls
            personLabel={person.label}
            suggestions={suggestions}
            staff={staff}
            additions={additions}
            autoCommit
            isAdding={isAdding}
            onSelect={onMatch}
            onToggleAdd={onToggleAdd}
            onSkip={onSkip}
            extraActions={
              <>
                {status.days > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    aria-pressed={isSplitting}
                    onClick={onSplit}
                  >
                    Split dates…
                  </button>
                )}
                {onCancelEdit && (
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    onClick={onCancelEdit}
                  >
                    Cancel
                  </button>
                )}
              </>
            }
          />
        </div>
      </div>

      {isAdding && (
        <NewEmployeeInlineForm
          legend={`New employee for ${person.label}`}
          className="import-inline-new"
          draft={draft}
          problem={problem}
          taken={taken}
          takenNote={`Someone with this name is already on the staff list. Match to them instead (row ${index + 1}).`}
          onChange={changeDraft}
          onAdd={() => onAddPerson(draft)}
          onCancel={onToggleAdd}
        />
      )}
    </div>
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
          : "Needs match"}
      </span>
    );
  if (!status.chosen.length)
    return <span className="tag tag-muted">Skipped</span>;
  return (
    <span className="tag tag-ok">
      {status.chosen[0] && status.chosen.length === 1
        ? name(status.chosen[0])
        : `Split (${status.chosen.length} people)`}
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
          <caption className="visually-hidden">{person.label}</caption>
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
        <p className="fine-print">Click to select; Shift+click for a range.</p>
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
  const [adding, setAdding] = useState(!!edited);
  const done = (act: () => void) => {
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
  return (
    <section
      className="import-connect"
      aria-label={`Match the selected days for ${person.label}`}
    >
      <StaffMatchControls
        personLabel={person.label}
        suggestions={suggestions}
        staff={staff}
        additions={additions}
        autoCommit={false}
        pickerRef={picker}
        isAdding={adding}
        onSelect={(key) => done(() => onConnect(key))}
        onToggleAdd={() => setAdding((a) => !a)}
        onSkip={() => done(() => onConnect(SKIP))}
      />
      {adding && (
        <NewEmployeeInlineForm
          legend="New employee"
          draft={draft}
          problem={problem}
          taken={taken}
          takenNote="Someone with this name is already on the list. Match to them instead."
          onChange={change}
          onAdd={() => done(() => onAdd(draft))}
          onCancel={() => {
            onEdit(null);
            setAdding(false);
          }}
        />
      )}
    </section>
  );
}

function issueReason(issue: Issue) {
  const reasons = issue.codes
    .map((c) => exclusionLabels[c] ?? editorFindingLabel(c))
    .join("; ");
  switch (issue.kind) {
    case "not_imported":
      return `${issue.position}: ${reasons}`;
    case "no_shift_time":
      return `${issue.position}: no shift time is configured`;
    case "no_coverage":
      return `${issue.position}: no coverage is set up for this day`;
    case "unknown_code":
      return `Unrecognized code: ${issue.codes.join(", ")}`;
    case "shared_code":
      return `Ambiguous code: ${issue.codes.join(", ")}`;
    case "warning":
      return reasons;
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
  const tabsId = useId();
  const hasIssues = preview.issues.length > 0;
  const [tab, setTab] = useState<"people" | "issues">("people");
  const activeTab = hasIssues ? tab : "people";
  const tabIds: readonly ("people" | "issues")[] = hasIssues
    ? ["people", "issues"]
    : ["people"];
  const onTabsKeyDown = useTablistKeys(tabIds, activeTab, setTab);
  const importedAs = (row: number) =>
    (statuses[row]?.chosen ?? []).map(personName).join(", ");
  const issueName = (issue: Issue) => {
    const name = personName(targets[issue.person]?.[issue.date] ?? "");
    return issue.employee || name !== issue.label
      ? `${issue.label} (${name})`
      : issue.label;
  };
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
            {preview.extras} one-off {preview.extras === 1 ? "shift" : "shifts"}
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
            {preview.forgotten.map((name) => `“${name}”`).join(", ")}.
          </span>
        </p>
      )}
      {hasIssues && (
        <div
          className="segmented"
          role="tablist"
          aria-label="Import review tables"
          onKeyDown={onTabsKeyDown}
        >
          <button
            type="button"
            {...tabProps(activeTab === "people", `${tabsId}-people`)}
            aria-controls={`${tabsId}-panel`}
            onClick={() => setTab("people")}
          >
            People ({preview.people.length})
          </button>
          <button
            type="button"
            {...tabProps(activeTab === "issues", `${tabsId}-issues`)}
            aria-controls={`${tabsId}-panel`}
            onClick={() => setTab("issues")}
          >
            Issues ({preview.issues.length})
          </button>
        </div>
      )}
      <div
        id={`${tabsId}-panel`}
        {...(hasIssues ? panelProps(`${tabsId}-${activeTab}`) : {})}
      >
        {activeTab === "people" ? (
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
                <td className="num display">{p.shifts}</td>
                <td className="num display">{p.days_off}</td>
                <td className="num display">{p.unavailable}</td>
              </>
            )}
          />
        ) : (
          <ReviewTable
            headers={["Sheet name", "Date", "Cell", "Status", "Detail"]}
            rows={preview.issues}
            render={(i) => (
              <>
                <td>{issueName(i)}</td>
                <td>{dayTitle(i.date)}</td>
                <td>{i.text}</td>
                <td>
                  <span
                    className={
                      i.kind === "warning" ? "tag tag-warn" : "tag tag-danger"
                    }
                  >
                    {i.kind === "warning" ? "Warning" : "Not imported"}
                  </span>
                </td>
                <td>{issueReason(i)}</td>
              </>
            )}
          />
        )}
      </div>
      {preview.remembered.length > 0 && (
        <p className="fine-print">
          Saved for future imports:{" "}
          {preview.remembered
            .map((r) => {
              const row = byLabel.get(r.label);
              return `${r.label} → ${row === undefined ? r.employee : importedAs(row)}`;
            })
            .join(", ")}
          .
        </p>
      )}
      <p className="fine-print">
        Days off become approved time off and unavailable days become
        availability entries. Unfilled slots remain open.
      </p>
    </>
  );
}
