import {
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Link } from "react-router";
import { CopyButton } from "../components/CopyPath";
import { LoadingLine } from "../components/LoadingLine";
import { RecordStatusTag } from "../components/RecordStatusTag";
import {
  positionRestrictions,
  templateRestrictions,
} from "../components/restrictionTargets";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useLocalToday } from "../hooks/useLocalToday";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useDraftSave, useWriteGuard } from "../hooks/useWindowDraft";
import { onAppEvent } from "../lib/appEvents";
import {
  calendarHref,
  loadSchedulingEntries,
  upcomingEntries,
} from "../lib/availabilityPto";
import { positionWithSlot } from "../lib/board";
import { formatHours } from "../lib/duration";
import {
  totalPaidMinutes,
  type SchedulingPolicy,
  type StaffMinimum,
} from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { timeOfDayTitle } from "../lib/timeOfDay";
import {
  archiveRestriction,
  createRestriction,
  employeeData,
  getEmployee,
  listRestrictions,
  restrictionData,
  updateEmployee,
  updateRestriction,
  type Employee,
  type EmployeeData,
  type EmployeeRestriction,
} from "../lib/employees";
import type { CommandResult, Weekday } from "../lib/ipc";
import { displayShiftInterval, shiftBeforeDate } from "../lib/localDateTime";
import { isActive, type RecordFilter, type RecordStatus } from "../lib/records";
import {
  listEmployeeAssignments,
  scheduleHref,
  type Schedule,
} from "../lib/schedules";
import { getSetSchedule } from "../lib/setSchedules";
import type { Position } from "../lib/positionsCoverage";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { Popover } from "../Popover";
import { LoadError, RecordFeedback, SaveStatusPill } from "../RecordControls";
import { ScheduleStatusTag } from "../schedule/PlanTags";
import { EmployeeRestrictions } from "./EmployeeRestrictions";
import { EmployeeShifts } from "./EmployeeShifts";
import {
  changeButtonId,
  factEditors,
  factTitles,
  isPanelFact,
  type EditableRecordFact,
  type Fact,
  type RecordFact,
} from "./facts";
import { FactForm, FactRow } from "./FactRow";
import { ImportNames } from "./ImportNames";
import { employeeError } from "./personRules";
import { scheduleStats } from "./scheduleStats";
import { ScheduleStrip } from "./ScheduleStrip";
import {
  availabilitySentence,
  blockedTargets,
  holidaySentence,
  hoursSentence,
  nameSentence,
  prefersSentence,
  setScheduleSentences,
  statsSentence,
  timeOffSentence,
  weekendSentence,
  worksSentence,
} from "./sentences";
import { SetScheduleSection } from "./SetScheduleSection";
import { UsualWeek } from "./UsualWeek";
import {
  bandHours,
  bandRule,
  hoursRule,
  restrictionWeek,
  sameRule,
  type Band,
  type Rule,
} from "./restrictionWeek";
import { restrictionDescription, WHOLE_DAY } from "./format";
import { rangeWithYear, weekdayLabels } from "../lib/calendar";

type SheetTab = "overview" | "rules" | "schedule";
const SHEET_TABS: readonly SheetTab[] = ["overview", "rules", "schedule"];
const SHEET_TAB_LABELS: Record<SheetTab, string> = {
  overview: "Overview",
  rules: "Availability & rules",
  schedule: "Schedule & time off",
};

function factTab(fact: Fact): SheetTab {
  if (fact === "never" || fact === "set") return "rules";
  return "overview";
}

type ListQuery<T> = ReturnType<typeof useCommandQuery<readonly T[]>>;

/** The sheet, keyed by employee, owns one read per category. Once requested,
 * history also supplies the current rows to the grid, counts and editor. */
function usePersonRestrictions<R extends RecordStatus>(
  id: string,
  list: (
    id: string,
    filter: RecordFilter,
  ) => Promise<CommandResult<readonly R[]>>,
  suspended = false,
) {
  const [scope, setScope] = useState<"current" | "all">("current");
  const rows = useCommandQuery(suspended ? null : `${id}:${scope}`, () =>
    list(id, scope),
  );
  const currentCount = useMemo(
    () =>
      rows.data?.reduce(
        (n, row) => (row.archived_at === null ? n + 1 : n),
        0,
      ) ?? null,
    [rows.data],
  );
  function onFilterChange(filter: RecordFilter) {
    if (filter === "archived" || filter === "all") setScope("all");
    else if (rows.error) setScope("current");
  }
  return {
    ...rows,
    currentCount: rows.error ? null : currentCount,
    onFilterChange,
  };
}

export interface PersonSheetHandle {
  /** Saves the open fact. False when it could not be saved. */
  save: () => Promise<boolean>;
  /** Closes the open fact and drops what was typed. */
  reset: () => void;
}

/** One person: their part of the schedule, then every fact in plain words. */
export function PersonSheet({
  ref,
  employee,
  label,
  headingRef,
  schedule,
  minutes,
  minimum,
  templates,
  positions,
  policy,
  opened,
  showShifts,
  edits,
  busy,
  notice,
  menu,
  onDirtyChange,
  onLeave,
  onEmployee,
  onBack,
}: {
  ref: Ref<PersonSheetHandle>;
  employee: Employee;
  /** Their name, told apart from anyone with the same one. */
  label: string;
  headingRef: Ref<HTMLHeadingElement>;
  /** The schedule people are planned in; undefined while it is not known. */
  schedule: Schedule | null | undefined;
  /** Their paid minutes in the schedule. Null while they are not known. */
  minutes: number | null;
  minimum: StaffMinimum | undefined;
  /** All of them, for the names in the facts. */
  templates: ListQuery<ShiftTemplate>;
  positions: ListQuery<Position>;
  policy: SchedulingPolicy | null;
  /** The fact a link asked for. */
  opened: Fact | null;
  showShifts: boolean;
  /** Guards the restriction and set schedule editors. */
  edits: DraftSwitch;
  /** A change to the whole record is running. */
  busy: boolean;
  /** The outcome of such a change. */
  notice: ReactNode;
  /** What the ⋯ menu offers. */
  menu: ReactNode;
  onDirtyChange: (dirty: boolean) => void;
  /** Asks about unsaved edits before the action, when there are any. */
  onLeave: (action: () => void) => void;
  onEmployee: (employee: Employee) => void;
  onBack: () => void;
}) {
  const sheetId = useId();
  const shiftsId = useId();
  const sheetTabsId = useId();
  const setScheduleSourceId = useId();
  const [resetEpoch, setResetEpoch] = useState(0);
  const setScheduleDirty = edits.isDirtyFor(setScheduleSourceId);
  const workweekStart = policy?.workweekStart ?? "sunday";
  const archived = employee.archived_at !== null;
  const [activeTab, setActiveTab] = useState<SheetTab>(() => {
    if (showShifts) return "schedule";
    if (opened && !archived) return factTab(opened);
    return "overview";
  });
  const [open, setOpen] = useState<Fact | null>(
    archived || opened === "works" || opened === "never" ? null : opened,
  );
  const worksRef = useRef<HTMLDivElement>(null);
  const restrictionsId = `${sheetId}-restrictions`;
  useEffect(() => {
    if (opened === "works") {
      const first =
        worksRef.current?.querySelector<HTMLElement>("button:enabled") ??
        worksRef.current;
      first?.focus({ preventScroll: true });
    } else if (opened === "never") {
      document.getElementById(restrictionsId)?.focus({ preventScroll: true });
    }
  }, [opened, restrictionsId]);
  const [wideRule, setWideRule] = useState<EmployeeRestriction | null>(null);
  const [patch, setPatch] = useState<Partial<EmployeeData>>({});
  /** The fact the last message is about. */
  const [saved, setSaved] = useState<RecordFact | null>(null);
  const [allShifts, setAllShifts] = useState(showShifts);
  const [savingDays, setSavingDays] = useState(false);
  const mutation = useRecordMutation();
  const weekMutation = useRecordMutation();
  useWriteGuard(
    mutation.busy,
    `the details of ${label}`,
    mutation.feedback?.failed,
  );
  useWriteGuard(
    weekMutation.busy,
    `the usual week for ${label}`,
    weekMutation.feedback?.failed,
  );
  const { saving } = useDraftSave();
  const focusAfterRender = useFocusAfterRender();
  const editor = useRef<HTMLDivElement>(null);
  const shiftsPanel = useRef<HTMLDivElement>(null);
  const today = useLocalToday();

  // Restrictions and set schedules show the sheet's name and save by ID.
  // Profile edits always start from the original employee.
  const panelEmployee = useMemo(
    () =>
      employee.display_name === label
        ? employee
        : { ...employee, display_name: label },
    [employee, label],
  );
  const record = useMemo(() => employeeData(employee), [employee]);
  const data = useMemo(() => ({ ...record, ...patch }), [record, patch]);
  const dirty = JSON.stringify(data) !== JSON.stringify(record);
  useLayoutEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const id = employee.id;
  const assigned = useCommandQuery(
    schedule ? JSON.stringify([schedule.id, schedule.revision, id]) : null,
    () => listEmployeeAssignments(schedule!, id),
  );
  const rules = usePersonRestrictions(id, listRestrictions, savingDays);
  const shiftBlocks = usePersonRestrictions(id, templateRestrictions.list);
  const positionBlocks = usePersonRestrictions(id, positionRestrictions.list);
  const setSchedule = useCommandQuery(id, () => getSetSchedule(id));
  const upcoming = useCommandQuery(id + today, () =>
    upcomingEntries(id, today),
  );
  const timeOff = useAsyncQuery(
    schedule ? [id, schedule.start_date, schedule.end_date].join() : null,
    () =>
      loadSchedulingEntries(
        {
          employee_id: id,
          filter: "active",
          start_date: schedule!.start_date,
          end_date: schedule!.end_date,
          omit_notes: true,
        },
        "blocking",
      ),
  );
  function reloadFacts() {
    assigned.reload();
    rules.reload();
    shiftBlocks.reload();
    positionBlocks.reload();
    if (open !== "set" || !setScheduleDirty) setSchedule.reload();
    upcoming.reload();
    timeOff.reload();
  }
  // Painting several restrictions should not refetch assignments, PTO and
  // unrelated restrictions for every saved cell.
  const refresh = useEffectEvent((command: string) => {
    if (command.endsWith("_employee_restriction")) {
      if (!savingDays) rules.reload();
    } else if (command.endsWith("_employee_shift_template_restriction"))
      shiftBlocks.reload();
    else if (command.endsWith("_employee_position_restriction"))
      positionBlocks.reload();
    else if (command === "update_set_schedule") {
      // The open editor accepts the revision returned by its own save.
      if (open !== "set" || !setScheduleDirty) setSchedule.reload();
    } else if (
      command !== "update_employee" &&
      command !== "reset_employment_defaults" &&
      command !== "archive_employee" &&
      command !== "create_employee" &&
      command !== "create_employee_batch" &&
      command !== "remove_import_name"
    )
      reloadFacts();
  });
  useEffect(
    () => onAppEvent("data-changed", ({ command }) => refresh(command)),
    [],
  );

  function switchSheetTab(next: SheetTab) {
    if (next === activeTab) return;
    onLeave(() => {
      setPatch({});
      setOpen(null);
      mutation.setFeedback(null);
      setActiveTab(next);
    });
  }
  const onSheetTabKey = useTablistKeys(SHEET_TABS, activeTab, switchSheetTab);

  function openFact(fact: Fact) {
    setPatch({});
    mutation.setFeedback(null);
    setActiveTab(factTab(fact));
    setOpen(fact);
    focusAfterRender(() => {
      const box = editor.current;
      return isPanelFact(fact)
        ? box
        : (box?.querySelector<HTMLElement>(
            "[aria-pressed='true'], input, textarea",
          ) ?? box);
    });
  }

  function show(fact: Fact) {
    if (fact === "never") {
      if (activeTab === "rules") {
        focusAfterRender(() => document.getElementById(restrictionsId));
        return;
      }
      onLeave(() => {
        setPatch({});
        setOpen(null);
        mutation.setFeedback(null);
        setActiveTab("rules");
        focusAfterRender(() => document.getElementById(restrictionsId));
      });
      return;
    }
    if (fact === "set" && activeTab === "rules" && !dirty) {
      if (open === "set") {
        focusAfterRender(() => editor.current);
        return;
      }
      edits.changeFor(setScheduleSourceId, () => openFact(fact));
      return;
    }
    onLeave(() => openFact(fact));
  }
  function close() {
    const fact = open;
    setPatch({});
    setOpen(null);
    if (fact)
      focusAfterRender(() =>
        document.getElementById(changeButtonId(sheetId, fact)),
      );
  }
  async function save(): Promise<boolean> {
    if (!open || isPanelFact(open)) return !dirty;
    if (!dirty) {
      close();
      return true;
    }
    setSaved(open);
    const problem = employeeError(data);
    if (problem) {
      mutation.setFeedback({ message: problem, stale: false, failed: true });
      return false;
    }
    const result = await mutation.run(() => updateEmployee(employee, data), {
      success: `${factTitles[open]} saved.`,
      onSuccess: (next) => {
        onEmployee(next);
        close();
      },
    });
    return result?.status === "success" || result?.status === "no_change";
  }
  useImperativeHandle(ref, () => ({
    save,
    reset: () => {
      setPatch({});
      setOpen(null);
      setResetEpoch((n) => n + 1);
      mutation.setFeedback(null);
    },
  }));
  function reloadEmployee() {
    void mutation.run(() => getEmployee(id), {
      success: dirty
        ? "This is the latest version, with your change still open. Save again to keep it."
        : "Loaded the latest saved version.",
      onSuccess: onEmployee,
    });
  }

  const shifts = assigned.stale ? null : assigned.data;
  const stats = useMemo(
    () => (shifts ? scheduleStats(shifts) : null),
    [shifts],
  );
  const span = schedule
    ? rangeWithYear(schedule.start_date, schedule.end_date)
    : "";
  const standing = (() => {
    if (!schedule || minutes === null) return null;
    if (!minimum)
      return { short: false, text: `${formatHours(minutes)} in this schedule` };
    if (!minimum.periods)
      return {
        short: false,
        text: minimum.missingAnchor
          ? "Set a pay period start in Rules to check this minimum"
          : `No complete ${minimum.weekly ? "week" : "pay period"} to check`,
      };
    const period = minimum.weekly ? "week" : "pay period";
    if (!minimum.firstShort)
      return { short: false, text: `Minimum met in every complete ${period}` };
    const amount = minimum.hours
      ? formatHours(minimum.shortfall)
      : plural(minimum.shortfall, "shift");
    const when =
      minimum.missed === 1
        ? `for ${rangeWithYear(minimum.firstShort.start, minimum.firstShort.endInclusive)}`
        : `across ${plural(minimum.missed, period)}`;
    return { short: true, text: `${amount} short ${when}` };
  })();

  // Preview changes to eligibility without rebuilding the grid as the
  // manager types a name, note or hour limit.
  const capabilities = open === "works" ? data : record;
  const weekData =
    open === "availability" || open === "weekends" || open === "holidays"
      ? data
      : capabilities;
  const timeBlocks = useMemo(() => rules.data?.filter(isActive), [rules.data]);
  const week = useMemo(
    () =>
      timeBlocks && templates.data
        ? restrictionWeek(
            timeBlocks,
            templates.data.filter(isActive),
            capabilities,
          )
        : null,
    [timeBlocks, templates.data, capabilities],
  );
  const paintBusy =
    busy ||
    mutation.busy ||
    weekMutation.busy ||
    !rules.currentData ||
    !templates.currentData ||
    (activeTab === "rules" && edits.dirty);

  const employeeActive = isActive(employee);
  const blockedShifts = useMemo(
    () =>
      blockedTargets(
        shiftBlocks.data,
        templateRestrictions.targetOf,
        templates.data,
        employeeActive,
      ),
    [shiftBlocks.data, templates.data, employeeActive],
  );
  const blockedPositions = useMemo(
    () =>
      blockedTargets(
        positionBlocks.data,
        positionRestrictions.targetOf,
        positions.data,
        employeeActive,
      ),
    [positionBlocks.data, positions.data, employeeActive],
  );
  // Names read before stay in use when reading them again fails.
  const templatesError = templates.data ? "" : templates.error;
  const setError = setSchedule.error || templatesError;
  const setLines = useMemo(
    () =>
      setSchedule.data && templates.data
        ? setScheduleSentences(setSchedule.data, templates.data, workweekStart)
        : null,
    [setSchedule.data, templates.data, workweekStart],
  );
  const more = (upcoming.data?.[0]?.total ?? 0) - (upcoming.data?.length ?? 0);
  const timeOffHref = calendarHref({ employee_id: id });
  const nextShift = useMemo(
    () =>
      shifts?.find((shift) => !shiftBeforeDate(shift, today)) ?? shifts?.[0],
    [shifts, today],
  );
  const handout = useMemo(() => {
    if (!schedule || !shifts || shifts.length === 0) return "";
    const total = minutes ?? totalPaidMinutes(shifts);
    return [
      `${schedule.name} (${formatHours(total)} scheduled)`,
      ...shifts.map(
        (a) => `${displayShiftInterval(a, true)}, ${positionWithSlot(a)}`,
      ),
    ].join("\n");
  }, [schedule, shifts, minutes]);

  function toggleRule(rule: Rule, removedLabel: string, blockedLabel: string) {
    if (archived || paintBusy || !rules.currentData) return;
    setWideRule(null);
    const existing = rules.currentData.find(
      (r) => isActive(r) && sameRule(r, rule),
    );
    const inactive = rules.currentData.find(
      (r) => !isActive(r) && !r.archived_at && sameRule(r, rule),
    );
    if (existing) {
      // Archive clean single-slot unpainted blocks so Current stays zombie-free;
      // pause rules that carry user notes so notes are preserved.
      void weekMutation.run(
        () =>
          existing.notes
            ? updateRestriction(existing, {
                ...restrictionData(existing),
                active_status: "inactive",
              })
            : archiveRestriction(existing),
        {
          success: removedLabel,
        },
      );
      return;
    }
    void weekMutation.run(
      () =>
        inactive
          ? updateRestriction(inactive, {
              ...restrictionData(inactive),
              active_status: "active",
            })
          : createRestriction(employee.id, {
              ...rule,
              active_status: "active",
              notes: null,
            }),
      {
        success: blockedLabel,
      },
    );
  }

  function pauseWideRule(rule: EmployeeRestriction) {
    if (archived || paintBusy) return;
    setWideRule(null);
    void weekMutation.run(
      () =>
        updateRestriction(rule, {
          ...restrictionData(rule),
          active_status: "inactive",
        }),
      {
        success: `Paused "${restrictionDescription(rule)}".`,
      },
    );
  }

  function toggleUsualWeekDay(weekday: Weekday) {
    toggleRule(
      hoursRule(weekday, WHOLE_DAY),
      `Removed the full-day block on ${weekdayLabels[weekday]}.`,
      `Blocked all of ${weekdayLabels[weekday]}.`,
    );
  }

  function toggleUsualWeekBand(band: Band) {
    const category = timeOfDayTitle[band.id];
    toggleRule(
      bandRule(band),
      `Removed the block on all ${category} shifts.`,
      `Blocked all ${category} shifts.`,
    );
  }

  const capShiftGroup = [
    ["can_work_day_shift", "Days", "day shifts"],
    ["can_work_evening_shift", "Evenings", "evening shifts"],
    ["can_work_night_shift", "Nights", "night shifts"],
  ] as const;
  const capDayGroup = [
    ["can_work_weekdays", "Weekdays", "weekdays"],
    ["can_work_weekends", "Weekends", "weekends"],
    ["can_work_holidays", "Holidays", "holidays"],
  ] as const;
  const capTrainingGroup = [
    ["can_work_ortho_or", "ORTHO & OR", "ORTHO & OR"],
  ] as const;
  type QuickCapField =
    | (typeof capShiftGroup)[number][0]
    | (typeof capDayGroup)[number][0]
    | (typeof capTrainingGroup)[number][0];

  function quickToggleCap(field: QuickCapField, noun: string) {
    if (archived || busy || dirty || mutation.busy) return;
    const nextVal = !record[field];
    const nextData: EmployeeData = { ...record, [field]: nextVal };
    setSaved("works");
    void mutation.run(() => updateEmployee(employee, nextData), {
      success: `${nextVal ? "Enabled" : "Disabled"} ${noun}.`,
      onSuccess: onEmployee,
    });
  }

  function toggleUsualWeekCell(weekday: Weekday, band: Band) {
    if (archived || paintBusy || !week) return;
    const cell = week.cell(weekday, band);
    // Offer a direct 1-click pause for the covering parent rule instead of
    // silently deleting a broader rule or forcing manual navigation.
    if (cell.own && cell.wide) {
      const slot = `${weekdayLabels[weekday]} ${timeOfDayTitle[band.id]}`;
      setWideRule(cell.own);
      weekMutation.setFeedback({
        message: `${slot} is blocked by a broader rule (${cell.blockedBy || "all-day or whole-band block"}). Pause that rule or edit it under Never works.`,
        stale: false,
        failed: false,
      });
      return;
    }
    const slot = `${weekdayLabels[weekday]} ${bandHours(band)}`;
    toggleRule(
      hoursRule(weekday, band),
      `Removed the time block on ${slot}.`,
      `Blocked shifts overlapping ${slot}.`,
    );
  }

  const changeButton = (fact: Fact) =>
    archived ? null : (
      <button
        id={changeButtonId(sheetId, fact)}
        type="button"
        className="btn-link"
        aria-label={`Change ${factTitles[fact].toLowerCase()}`}
        disabled={busy || mutation.busy}
        onClick={() => show(fact)}
      >
        Change
      </button>
    );

  /** A fact of the record itself: its sentence, or its editor. */
  function recordFact(fact: EditableRecordFact, sentence: ReactNode) {
    const Editor = factEditors[fact];
    if (open !== fact)
      return (
        <FactRow
          title={factTitles[fact]}
          action={
            <>
              {saved === fact && (
                <SaveStatusPill dirty={false} feedback={mutation.feedback} />
              )}
              {changeButton(fact)}
            </>
          }
        >
          {sentence}
        </FactRow>
      );
    const factBusy = mutation.busy || (fact === "name" && saving);
    return (
      <FactRow title={factTitles[fact]}>
        <div ref={editor} tabIndex={-1}>
          <FactForm
            title={`${factTitles[fact]} of ${label}`}
            dirty={dirty}
            busy={factBusy}
            onSave={() => void save()}
            onCancel={() =>
              onLeave(() => {
                mutation.setFeedback(null);
                close();
              })
            }
          >
            <RecordFeedback
              feedback={saved === fact ? mutation.feedback : null}
              busy={factBusy}
              onReload={reloadEmployee}
              reloadLabel="Load the latest version and keep my change"
            />
            <Editor
              data={data}
              disabled={mutation.busy}
              change={(next) => {
                setPatch((current) => ({ ...current, ...next }));
                if (mutation.feedback && !mutation.feedback.stale)
                  mutation.setFeedback(null);
              }}
            />
          </FactForm>
        </div>
      </FactRow>
    );
  }

  /** A fact kept in records of its own, with an editor that saves itself. */
  function panelFact(fact: "set", sentence: ReactNode) {
    const title = factTitles[fact];
    if (open !== fact)
      return (
        <FactRow title={title} action={changeButton(fact)}>
          {sentence}
        </FactRow>
      );
    return (
      <div className="person-fact is-panel">
        {/* The set schedule has the same words as its own heading. */}
        <dt className="visually-hidden">{title}</dt>
        <dd>
          <div
            ref={editor}
            className="person-panel"
            role="group"
            aria-label={`${title} for ${label}`}
            tabIndex={-1}
          >
            <SetScheduleSection
              employee={panelEmployee}
              edits={edits}
              sourceId={setScheduleSourceId}
              saved={setSchedule}
              templates={templates}
              missingAnchor={policy?.twoWeekAnchorDate === null}
              workweekStart={workweekStart}
              onDone={() => edits.changeFor(setScheduleSourceId, close)}
            />
          </div>
        </dd>
      </div>
    );
  }

  return (
    <article className="person" aria-labelledby={`${sheetId}-name`}>
      <header className="person-head">
        <button
          type="button"
          className="btn btn-quiet person-back"
          onClick={() => onLeave(onBack)}
        >
          ← All people
        </button>
        <h2 id={`${sheetId}-name`} ref={headingRef} tabIndex={-1}>
          {label}
        </h2>
        <RecordStatusTag record={employee} />
        <span className="push" />
        {schedule && (
          <Link
            className="btn"
            to={
              scheduleHref(schedule.id) +
              (nextShift
                ? `&assignment=${encodeURIComponent(nextShift.id)}`
                : "")
            }
          >
            See on the board
          </Link>
        )}
        <Popover
          label="⋯"
          ariaLabel={`More for ${label}`}
          title="More"
          disabled={busy || saving}
          panelLabel={`More for ${label}`}
          panelClassName="menu person-menu"
        >
          {menu}
        </Popover>
      </header>
      {standing && (
        <p className="person-summary-line">
          <span className={standing.short ? "is-short" : "muted"}>
            {standing.text}
          </span>
        </p>
      )}
      {notice}
      {archived && (
        <p className="notice">
          Archived people can’t be changed or scheduled. Past schedules keep
          their copy.
        </p>
      )}
      <div
        className="tabs person-sheet-tabs"
        role="tablist"
        aria-label={`Sections for ${label}`}
        onKeyDown={onSheetTabKey}
      >
        {SHEET_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            className="tab"
            disabled={busy || saving}
            {...tabProps(activeTab === tab, `${sheetTabsId}-${tab}`)}
            onClick={() => switchSheetTab(tab)}
          >
            {SHEET_TAB_LABELS[tab]}
          </button>
        ))}
      </div>

      <div
        className="person-tab-panel"
        {...panelProps(`${sheetTabsId}-${activeTab}`)}
      >
        {activeTab === "overview" && (
          <>
            <h3 className="person-section-head">Hours &amp; eligibility</h3>
            <dl className="person-facts">
              {recordFact("hours", hoursSentence(record))}
              <FactRow
                title={factTitles.works}
                action={
                  saved === "works" ? (
                    <SaveStatusPill
                      dirty={false}
                      feedback={mutation.feedback}
                    />
                  ) : null
                }
              >
                <div
                  ref={worksRef}
                  tabIndex={-1}
                  className="person-works-inline"
                >
                  {archived ? (
                    <span>{worksSentence(record)}</span>
                  ) : (
                    <div
                      className="person-cap-groups"
                      role="group"
                      aria-label={`Eligibility toggles for ${label}`}
                    >
                      {[capShiftGroup, capDayGroup, capTrainingGroup].map(
                        (group, gi) => (
                          <div key={gi} className="pill-row person-cap-pills">
                            {group.map(([field, text, noun]) => (
                              <button
                                key={field}
                                type="button"
                                className="pill"
                                aria-pressed={record[field]}
                                disabled={busy || dirty}
                                aria-disabled={mutation.busy || undefined}
                                title={
                                  dirty
                                    ? "Save or cancel the open edit first"
                                    : `Toggle ${noun}`
                                }
                                onClick={() => quickToggleCap(field, noun)}
                              >
                                {text}
                              </button>
                            ))}
                          </div>
                        ),
                      )}
                    </div>
                  )}
                  {saved === "works" && (
                    <RecordFeedback
                      errorsOnly
                      feedback={mutation.feedback}
                      busy={mutation.busy}
                      onReload={reloadEmployee}
                      reloadLabel="Reload latest record"
                    />
                  )}
                </div>
              </FactRow>
              {recordFact("availability", availabilitySentence(record))}
              {recordFact("prefers", prefersSentence(record))}
              {recordFact("weekends", weekendSentence(record, today))}
              {recordFact("holidays", holidaySentence(record))}
            </dl>
            <h3 className="person-section-head">Profile</h3>
            <dl className="person-facts">
              {recordFact(
                "notes",
                record.notes ? (
                  <span className="person-notes">{record.notes}</span>
                ) : (
                  "No notes"
                ),
              )}
              {recordFact("name", nameSentence(record))}
              <ImportNames employeeId={id} readOnly={archived} asRow />
              {recordFact(
                "status",
                archived
                  ? "Archived"
                  : isActive(employee)
                    ? "Active, included in new schedules"
                    : "Inactive, left out of new schedules",
              )}
            </dl>
          </>
        )}

        {activeTab === "rules" && (
          <>
            <UsualWeek
              data={weekData}
              shifts={shifts}
              week={week}
              blockedShifts={blockedShifts.active}
              blockedPositions={blockedPositions.active}
              workweekStart={workweekStart}
              holidayRotationStartYear={policy?.holidayRotationStartYear}
              busy={paintBusy}
              feedback={weekMutation.feedback}
              wideAction={
                wideRule && !archived
                  ? {
                      label: `Pause “${restrictionDescription(wideRule)}”`,
                      onRemove: () => pauseWideRule(wideRule),
                    }
                  : null
              }
              onClearFeedback={() => {
                setWideRule(null);
                weekMutation.setFeedback(null);
              }}
              onOpenNeverWorks={() => {
                const heading = document.getElementById(restrictionsId);
                heading?.scrollIntoView({ block: "nearest" });
                heading?.focus();
              }}
              onToggleCell={archived ? undefined : toggleUsualWeekCell}
              onToggleDay={archived ? undefined : toggleUsualWeekDay}
              onToggleBand={archived ? undefined : toggleUsualWeekBand}
              caption={
                schedule
                  ? `shifts on each day, ${span}`
                  : schedule === null
                    ? "no schedule yet, so only what they can work"
                    : "what they can work"
              }
            />
            <EmployeeRestrictions
              key={resetEpoch}
              headingId={restrictionsId}
              employee={panelEmployee}
              reloadEmployee={reloadEmployee}
              edits={edits}
              onSavingDays={setSavingDays}
              times={rules}
              shiftBlocks={shiftBlocks}
              positionBlocks={positionBlocks}
              templates={templates}
              positions={positions}
              week={week}
              workweekStart={workweekStart}
            />
            <h3 className="person-section-head">Set schedule</h3>
            <dl className="person-facts">
              {panelFact(
                "set",
                setError ? (
                  <LoadError
                    message={setError}
                    onRetry={() => {
                      if (setSchedule.error) setSchedule.reload();
                      if (templatesError) templates.reload();
                    }}
                  />
                ) : setLines ? (
                  <Lines lines={setLines} none="No set schedule" />
                ) : (
                  <LoadingLine text="Loading set schedule…" />
                ),
              )}
            </dl>
          </>
        )}

        {activeTab === "schedule" && (
          <>
            {schedule ? (
              <>
                <div className="person-schedule-head">
                  <div className="person-schedule-title">
                    <h3 className="person-section-head">{schedule.name}</h3>
                    <span className="fine-print">{span}</span>
                    <ScheduleStatusTag schedule={schedule} />
                    {stats && (
                      <span className="fine-print">{statsSentence(stats)}</span>
                    )}
                  </div>
                  {shifts && shifts.length > 0 && (
                    <div className="cluster">
                      <CopyButton
                        text={handout}
                        label="Copy personal schedule"
                        copied="Copied ✓"
                      />
                      <div
                        className="segmented"
                        role="group"
                        aria-label="Schedule display"
                      >
                        <button
                          type="button"
                          aria-pressed={!allShifts}
                          onClick={() => setAllShifts(false)}
                        >
                          Calendar
                        </button>
                        <button
                          type="button"
                          aria-pressed={allShifts}
                          aria-controls={shiftsId}
                          onClick={() => setAllShifts(true)}
                        >
                          Shift list ({shifts.length})
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                {assigned.error && (
                  <LoadError
                    message={assigned.error}
                    onRetry={assigned.reload}
                  />
                )}
                {timeOff.error && (
                  <LoadError message={timeOff.error} onRetry={timeOff.reload} />
                )}
                {allShifts && shifts && shifts.length > 0 ? (
                  <div
                    id={shiftsId}
                    ref={shiftsPanel}
                    className="employee-schedule"
                  >
                    <EmployeeShifts
                      schedule={schedule}
                      shifts={shifts}
                      minutes={minutes}
                      savingDays={savingDays}
                    />
                  </div>
                ) : (
                  <ScheduleStrip
                    schedule={schedule}
                    shifts={shifts}
                    timeOff={timeOff.data}
                    workweekStart={workweekStart}
                  />
                )}
              </>
            ) : (
              <p className="muted">No active schedule yet.</p>
            )}
            <dl className="person-facts">
              <FactRow
                title="Time off"
                action={
                  <Link
                    to={timeOffHref}
                    className="btn-link"
                    aria-label={`${archived ? "See" : "Change"} time off for ${label}`}
                  >
                    {archived ? "See" : "Change"}
                  </Link>
                }
              >
                {upcoming.error ? (
                  <LoadError
                    message={upcoming.error}
                    onRetry={upcoming.reload}
                  />
                ) : upcoming.data ? (
                  <>
                    {upcoming.data.length
                      ? upcoming.data.map((entry) => (
                          <div key={entry.id}>{timeOffSentence(entry)}</div>
                        ))
                      : "Nothing coming up"}
                    {more > 0 && (
                      <Link to={timeOffHref}>
                        {more} more on the Time off page
                      </Link>
                    )}
                  </>
                ) : (
                  <LoadingLine text="Loading time off…" />
                )}
              </FactRow>
            </dl>
          </>
        )}
      </div>
    </article>
  );
}

function Lines({ lines, none }: { lines: readonly string[]; none: string }) {
  return lines.length ? (
    <>
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </>
  ) : (
    none
  );
}
