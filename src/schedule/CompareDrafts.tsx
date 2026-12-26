import { appendToGroup } from "../lib/grouping";
import { formatLocalTimestamp } from "../lib/fileDetails";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { Confirmation, LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { beginWrite } from "../hooks/useWindowDraft";
import { describeError, describeWarnings } from "../lib/errors";
import { editorFindingLabel } from "../lib/editorText";
import { getSettings, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import type { Finding as EditorFinding } from "../lib/scheduleEditor";
import { formatHours } from "../lib/duration";
import { displayFriendlyDate } from "../lib/localDate";
import { comparisonAccent } from "../lib/magnetColor";
import { staffLabels } from "../lib/staffLabels";
import { textSearchKey } from "../lib/text";
import {
  employeeLabel,
  positionCode,
  positionLabel,
  positionTitleWithSlot,
  positionWithSlot,
  printedEmployee,
  printedShift,
  boardShiftClock,
  isOpen,
} from "../lib/board";
import {
  draftWorkload,
  policyFromSettings,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import {
  needsScheduleReload,
  planChoiceDetails,
  scheduleHref,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  blockingAssignments,
  byFinding,
  countFindings,
  listAcceptedFindings,
  provisionalCoverage,
  loadReviewedAssignments,
  settledFindings,
  type AcceptedFindings,
  type SavedDraft,
  type ValidationResult,
} from "../lib/validation";
import { draftGroups, planLabel } from "../year/yearPlan";
import { ReviewDialog } from "./ReviewDialog";
import {
  blockedMessage,
  describeUndoBlock,
  type SavedEdit,
} from "./editSentence";
import { sendEdit } from "./useAssignmentEdits";
import type { ComparisonSource } from "./usePlanData";

function useDraft(
  plan: Schedule | undefined,
  policy: SchedulingPolicy | null,
  saved: SavedDraft | undefined,
  source: ComparisonSource | undefined,
  onReviewSaved: ((draft: Schedule) => void) | undefined,
) {
  const query = useAsyncQuery(
    plan ? plan.id + ":" + plan.revision : null,
    async () => {
      if (!plan) throw new Error("Choose a draft.");
      const justSaved =
        saved?.schedule.id === plan.id &&
        saved.schedule.revision === plan.revision;
      if (justSaved) onReviewSaved?.(plan);
      const [reviewed, accepted] = await Promise.all([
        loadReviewedAssignments(plan, justSaved ? saved : source),
        listAcceptedFindings(plan.id).then(readCommandResult),
      ]);
      return { ...reviewed, accepted: byFinding(accepted) };
    },
  );
  const data = query.currentData;
  const summary = useMemo(
    () => data && policy && summarize(data, policy),
    [data, policy],
  );
  return { ...query, data, summary };
}

interface DraftSummaryMetric {
  readonly label: string;
  readonly display: string;
  readonly value: number | null;
  /** Formats a nonzero B − A difference; a zero difference reads "No change". */
  readonly formatDelta: (delta: number) => string;
}

const signed = (format: (n: number) => string) => (d: number) =>
  (d > 0 ? "+" : "−") + format(Math.abs(d));
const signedHours = signed(formatHours);
const signedCount = signed(String);

function summarize(
  {
    rows,
    validation,
    accepted,
  }: {
    rows: readonly Assignment[];
    validation: ValidationResult;
    accepted: AcceptedFindings;
  },
  policy: SchedulingPolicy,
): readonly DraftSummaryMetric[] {
  const complete = validation.complete && !validation.truncated;
  const summary = draftWorkload(rows, policy, blockingAssignments(validation));
  const { totalScheduledMinutes, uncoveredMinutes: minutes } = summary;
  // The same number as in the Issues panel: open shifts have their own figure.
  const { toCheck } = countFindings(
    validation,
    settledFindings(validation, accepted),
  );
  return [
    {
      label: "Scheduled hours",
      display: formatHours(totalScheduledMinutes),
      value: totalScheduledMinutes,
      formatDelta: signedHours,
    },
    {
      label: "Uncovered hours",
      display:
        minutes !== null
          ? formatHours(minutes) +
            (provisionalCoverage(validation) ? " provisional" : "")
          : "Unavailable",
      value: minutes,
      formatDelta: signedHours,
    },
    {
      label: "Open shifts",
      display: String(summary.openSlots),
      value: summary.openSlots,
      formatDelta: signedCount,
    },
    {
      label: "To fix",
      display: String(validation.error_count) + (complete ? "" : " (partial)"),
      value: complete ? validation.error_count : null,
      formatDelta: signedCount,
    },
    {
      label: "To check",
      display: String(toCheck) + (complete ? "" : " (partial)"),
      value: complete ? toCheck : null,
      formatDelta: signedCount,
    },
    {
      label: "Weekly overtime",
      display: formatHours(summary.totalOvertimeMinutes),
      value: summary.totalOvertimeMinutes,
      formatDelta: signedHours,
    },
  ];
}

// Added shifts get fresh IDs in each draft. Only pair them for the same
// employee, position, template and actual interval. An extra never supplies
// a reassignment for a different employee or a regular coverage slot.
function slotKey(a: Assignment) {
  return JSON.stringify(
    a.coverage_item_id === null
      ? [
          a.schedule_date,
          null,
          a.assigned_employee_id,
          a.shift_position_id,
          a.shift_template_id,
          a.actual_start_datetime,
          a.actual_end_datetime,
        ]
      : [a.schedule_date, a.coverage_item_id, a.coverage_slot_index_snapshot],
  );
}
function holidayChanged(a: Assignment, b: Assignment) {
  return (
    a.holiday_name_snapshot !== b.holiday_name_snapshot ||
    a.holiday_set_snapshot !== b.holiday_set_snapshot ||
    a.holiday_coverage_behavior_snapshot !==
      b.holiday_coverage_behavior_snapshot
  );
}

function holidayLabel(a: Assignment) {
  if (!a.holiday_name_snapshot) return "No holiday";
  const set = a.holiday_set_snapshot;
  const rotation =
    set && set !== "none" ? "Set " + set.toUpperCase() : "No set";
  return `${a.holiday_name_snapshot} · ${rotation} · ${a.holiday_coverage_behavior_snapshot === "custom" ? "Custom" : "Normal"} coverage`;
}

function assignmentName(row: Assignment | undefined) {
  return !row ? "No slot" : isOpen(row) ? "Open" : employeeLabel(row);
}

function comparisonFields(a: Assignment) {
  return [
    a.assigned_employee_id,
    employeeLabel(a),
    printedEmployee(a),
    a.shift_position_id,
    a.position_name_snapshot,
    positionCode(a),
    positionLabel(a),
    a.coverage_required_count_snapshot,
    a.coverage_template_name_snapshot,
    a.holiday_name_snapshot,
    a.holiday_set_snapshot,
    a.holiday_coverage_behavior_snapshot,
    a.shift_template_id,
    a.shift_name_snapshot,
    printedShift(a),
    a.coverage_item_display_snapshot,
    a.shift_category_snapshot,
    a.shift_color_snapshot,
    a.shift_night_snapshot,
    a.shift_recovery_snapshot,
    a.assignment_source,
    a.actual_start_datetime,
    a.actual_end_datetime,
    a.shift_paid_minutes_snapshot,
    a.notes,
    a.locked,
  ];
}

function changedRows(
  left: readonly Assignment[],
  right: readonly Assignment[],
) {
  const result: {
    date: string;
    left?: Assignment;
    right?: Assignment | undefined;
  }[] = [];
  const slots = new Map<string, Assignment>();
  const copies = new Map<string, Assignment[]>();
  const extraKey = (row: Assignment) =>
    JSON.stringify([row.schedule_date, ...comparisonFields(row)]);
  for (const b of right) {
    if (b.coverage_item_id === null) appendToGroup(copies, extraKey(b), b);
    else slots.set(slotKey(b), b);
  }
  const pending: Assignment[] = [];
  for (const a of left) {
    if (a.coverage_item_id === null) {
      if (!copies.get(extraKey(a))?.pop()) pending.push(a);
      continue;
    }
    const key = slotKey(a);
    const b = slots.get(key);
    if (b) {
      slots.delete(key);
      const other = comparisonFields(b);
      if (comparisonFields(a).every((value, i) => value === other[i])) continue;
    }
    result.push({ date: a.schedule_date, left: a, right: b });
  }
  for (const b of slots.values())
    result.push({ date: b.schedule_date, right: b });

  // After matching identical extras one for one, pair any remaining
  // differences in notes, locks or labels without hiding repeat shifts.
  const extras = new Map<string, Assignment[]>();
  for (const bucket of copies.values())
    for (const b of bucket) appendToGroup(extras, slotKey(b), b);
  for (const a of pending)
    result.push({
      date: a.schedule_date,
      left: a,
      right: extras.get(slotKey(a))?.pop(),
    });
  for (const bucket of extras.values())
    for (const b of bucket) result.push({ date: b.schedule_date, right: b });
  return result.sort((a, b) => a.date.localeCompare(b.date));
}

function shiftHref(row: Assignment) {
  const params = new URLSearchParams({
    id: row.schedule_id,
    assignment: row.id,
  });
  return "/?" + params.toString();
}

function slotDetails(a: Assignment, other: Assignment | undefined) {
  const details: string[] = [];
  const label = positionLabel(a);
  const sameLabel = other && label === positionLabel(other);
  if (sameLabel && a.shift_position_id !== other.shift_position_id)
    details.push(`Different position · ${a.position_name_snapshot}`);
  else if (
    a.position_name_snapshot !== other?.position_name_snapshot &&
    a.position_name_snapshot !== label
  )
    details.push(`Position “${a.position_name_snapshot}”`);
  if (!other) return details;
  if (sameLabel && positionCode(a) !== positionCode(other))
    details.push(`Position code ${positionCode(a)}`);
  if (a.shift_color_snapshot !== other.shift_color_snapshot)
    details.push(
      a.shift_color_snapshot
        ? `Shift color ${a.shift_color_snapshot}`
        : "No shift color",
    );
  return details;
}

function shift(
  a: Assignment | undefined,
  other: Assignment | undefined,
  applying: boolean,
) {
  if (!a) {
    return (
      <span className="diff-magnet is-missing">No slot in this draft</span>
    );
  }
  // Identical clocks can come from different templates. Manual assignments
  // also change how rest rules apply even when the person stays the same.
  const details = slotDetails(a, other);
  if (other) {
    const name = printedEmployee(a);
    if (
      name &&
      name !== printedEmployee(other) &&
      (a.assigned_employee_id === other.assigned_employee_id ||
        name !== employeeLabel(a))
    )
      details.push(`Staff copy shows “${name}”`);
    if (
      a.coverage_template_name_snapshot !==
      other.coverage_template_name_snapshot
    )
      details.push(`Coverage plan “${a.coverage_template_name_snapshot}”`);
    if (printedShift(a) !== printedShift(other)) details.push(printedShift(a));
    else if (a.shift_name_snapshot !== other.shift_name_snapshot)
      details.push(a.shift_name_snapshot);
    else if (a.shift_template_id !== other.shift_template_id)
      details.push(`Different shift · ${a.shift_name_snapshot}`);
    if (
      a.coverage_item_display_snapshot !== other.coverage_item_display_snapshot
    )
      details.push(a.coverage_item_display_snapshot ?? "No coverage label");
    if (a.shift_category_snapshot !== other.shift_category_snapshot)
      details.push(`Category ${a.shift_category_snapshot}`);
    if (a.shift_night_snapshot !== other.shift_night_snapshot)
      details.push(
        a.shift_night_snapshot ? "Counts as night" : "Doesn’t count as night",
      );
    if (a.shift_recovery_snapshot !== other.shift_recovery_snapshot)
      details.push(
        a.shift_recovery_snapshot
          ? "Recovery required"
          : "No recovery requirement",
      );
    if (a.assignment_source !== other.assignment_source)
      details.push(
        a.assignment_source === "manual"
          ? "Placed by hand"
          : "Placed by the app",
      );
    if (a.notes !== other.notes)
      details.push(
        !a.notes ? "No note" : other.notes ? "Different note" : "Has note",
      );
  }
  if (other ? holidayChanged(a, other) : a.holiday_name_snapshot)
    details.push(holidayLabel(a));
  const open = isOpen(a);
  return (
    <Link
      className={`diff-magnet${open ? " is-open" : ""}`}
      style={open ? undefined : comparisonAccent(a.shift_color_snapshot)}
      to={shiftHref(a)}
      inert={applying}
    >
      <span className="diff-magnet-head">
        <strong>{open ? "Open shift" : employeeLabel(a)}</strong>
        <span className="diff-magnet-pos" title={positionTitleWithSlot(a)}>
          {positionWithSlot(a)}
        </span>
      </span>
      <span className="diff-magnet-meta">
        <span>
          {boardShiftClock(a)} · {formatHours(a.shift_paid_minutes_snapshot)}
        </span>
        {a.locked && <span className="tag">Locked</span>}
      </span>
      {details.length > 0 && (
        <span className="diff-magnet-notes">{details.join(" · ")}</span>
      )}
    </Link>
  );
}
type DiffCategory = "all" | "reassigned" | "open" | "meta";

function diffCategory(
  left: Assignment | undefined,
  right: Assignment | undefined,
): Exclude<DiffCategory, "all"> {
  if (!left || !right || isOpen(left) !== isOpen(right)) return "open";
  if (left.assigned_employee_id !== right.assigned_employee_id)
    return "reassigned";
  return "meta";
}

function diffSearchText(
  left: Assignment | undefined,
  right: Assignment | undefined,
): string {
  const parts: string[] = [];
  for (const item of [left, right]) {
    if (!item) continue;
    parts.push(
      isOpen(item) ? "open shift" : employeeLabel(item),
      positionWithSlot(item),
      positionCode(item),
      item.position_name_snapshot,
      item.shift_name_snapshot,
      item.schedule_date,
      displayFriendlyDate(item.schedule_date),
    );
    const printed = printedEmployee(item);
    if (printed && printed !== employeeLabel(item)) parts.push(printed);
  }
  return textSearchKey(parts.join(" "));
}

const DIFF_PAGE_SIZE = 60;

function slotHeading(row: Assignment, other: Assignment | undefined) {
  return [
    positionWithSlot(row),
    boardShiftClock(row),
    ...slotDetails(row, other),
  ].join(" · ");
}

function diffMetaReasons(
  a: Assignment,
  b: Assignment,
  visibleChange: boolean,
): string[] {
  const tags: string[] = [];
  if (
    a.assigned_employee_id &&
    a.assigned_employee_id === b.assigned_employee_id &&
    a.employee_display_name_snapshot !== b.employee_display_name_snapshot
  )
    tags.push("Name changed");
  const printedA = printedEmployee(a);
  const printedB = printedEmployee(b);
  if (
    printedA &&
    printedB &&
    printedA !== printedB &&
    (printedA !== employeeLabel(a) || printedB !== employeeLabel(b))
  )
    tags.push(`Staff copy “${printedA}” → “${printedB}”`);
  if (a.locked !== b.locked)
    tags.push(b.locked ? "Locked in B" : "Unlocked in B");
  if (a.notes !== b.notes)
    tags.push(
      !b.notes ? "Note removed" : !a.notes ? "Note added" : "Note changed",
    );
  if (
    a.shift_name_snapshot !== b.shift_name_snapshot &&
    boardShiftClock(a) === boardShiftClock(b)
  )
    tags.push(`${a.shift_name_snapshot} → ${b.shift_name_snapshot}`);
  if (a.shift_paid_minutes_snapshot !== b.shift_paid_minutes_snapshot)
    tags.push(
      `Paid ${formatHours(a.shift_paid_minutes_snapshot)} → ${formatHours(b.shift_paid_minutes_snapshot)}`,
    );
  if (a.shift_night_snapshot !== b.shift_night_snapshot)
    tags.push(
      b.shift_night_snapshot ? "Counts as night in B" : "Not night in B",
    );
  if (a.shift_recovery_snapshot !== b.shift_recovery_snapshot)
    tags.push(
      b.shift_recovery_snapshot ? "Recovery required in B" : "No recovery in B",
    );
  if (a.shift_category_snapshot !== b.shift_category_snapshot)
    tags.push(
      `Category ${a.shift_category_snapshot} → ${b.shift_category_snapshot}`,
    );
  if (a.coverage_item_display_snapshot !== b.coverage_item_display_snapshot)
    tags.push(
      `Label ${a.coverage_item_display_snapshot ?? "none"} → ${b.coverage_item_display_snapshot ?? "none"}`,
    );
  if (a.assignment_source !== b.assignment_source)
    tags.push(b.assignment_source === "manual" ? "Manual in B" : "Auto in B");
  if (holidayChanged(a, b)) tags.push("Holiday rule changed");
  if (a.coverage_template_name_snapshot !== b.coverage_template_name_snapshot)
    tags.push("Coverage plan changed");
  if (!tags.length && !visibleChange) tags.push("Slot details changed");
  return tags;
}

interface PendingCherryPick {
  readonly direction: "b-to-a" | "a-to-b";
  readonly targetSchedule: Schedule;
  readonly sourceSchedule: Schedule;
  readonly targetRow: Assignment;
  readonly sourceRow: Assignment;
  readonly warnings: readonly EditorFinding[];
}

export function CompareDrafts({
  plans,
  source,
  openId,
  onChanged,
  onReloadPlans,
  onReviewSaved,
  onClose,
}: {
  plans: readonly Schedule[];
  source?: ComparisonSource | undefined;
  openId?: string | undefined;
  onChanged: (edit: SavedEdit) => void;
  onReloadPlans: (outdatedId?: string) => void;
  onReviewSaved?: ((draft: Schedule) => void) | undefined;
  onClose: () => void;
}) {
  const groups = useMemo(() => draftGroups(plans), [plans]);
  const settings = useCommandQuery(
    groups.size && !source ? "policy" : null,
    getSettings,
  );
  const policy = useMemo(
    () =>
      source?.policy ??
      (settings.currentData ? policyFromSettings(settings.currentData) : null),
    [source?.policy, settings.currentData],
  );
  const details = useMemo(() => planChoiceDetails(plans), [plans]);
  const options = useMemo(
    () => plans.filter((p) => groups.has(p.id)),
    [plans, groups],
  );
  const [pair, setPair] = useState({ first: openId, second: "" });
  const [liveSchedules, setLiveSchedules] = useState<
    Readonly<Record<string, Schedule>>
  >({});
  const [saved, setSaved] = useState<SavedDraft>();
  const [category, setCategory] = useState<DiffCategory>("all");
  const [diffView, setDiffView] = useState<"split" | "unified">("split");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(DIFF_PAGE_SIZE);
  const [cherryBusyKey, setCherryBusyKey] = useState<string | null>(null);
  const applyingRef = useRef(false);
  const applying = cherryBusyKey !== null;
  const [cherryMsg, setCherryMsg] = useState("");
  const [cherryError, setCherryError] = useState("");
  const [outdated, setOutdated] = useState<Schedule>();
  const [pendingCherry, setPendingCherry] = useState<PendingCherryPick | null>(
    null,
  );
  const rowsRef = useRef<HTMLDivElement>(null);
  const applyError = useRef<HTMLParagraphElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const baseA = options.find((p) => p.id === pair.first) ?? options[0];
  const others = baseA
    ? groups.get(baseA.id)!.filter((p) => p.id !== baseA.id)
    : [];
  const baseB = others.find((p) => p.id === pair.second) ?? others[0];
  function latest(plan: Schedule | undefined) {
    if (!plan) return undefined;
    const edited = liveSchedules[plan.id];
    return edited && edited.revision >= plan.revision ? edited : plan;
  }
  const a = latest(baseA);
  const b = latest(baseB);
  const isOutdated = (plan: Schedule | undefined) =>
    Boolean(
      outdated &&
      plan?.id === outdated.id &&
      plan.revision === outdated.revision,
    );
  const staleDraft = isOutdated(a) ? a : isOutdated(b) ? b : undefined;
  const left = useDraft(a, policy, saved, source, onReviewSaved);
  const right = useDraft(b, policy, saved, source, onReviewSaved);
  function retryDraft(plan: Schedule, read: ReturnType<typeof useDraft>) {
    // Remember the default choices too. The list can change order.
    if (a && b) setPair({ first: a.id, second: b.id });
    const outdatedRead = needsScheduleReload(read.errorCode);
    onReloadPlans(outdatedRead ? plan.id : undefined);
    // A failed read can recover without either schedule changing revision.
    if (!outdatedRead) read.reload();
  }
  // Refresh the parent schedule list so updated revisions drive fresh reads
  // without sending stale revisions to the backend.
  useOtherScreenChanges(() => {
    settings.reload();
    onReloadPlans();
  });
  const summaryA = left.summary;
  const summaryB = right.summary;
  const changes = useMemo(() => {
    if (!left.data || !right.data) return null;
    const labels = staffLabels([], left.data.rows, right.data.rows);
    return changedRows(
      labels.assignments(left.data.rows, true),
      labels.assignments(right.data.rows, true),
    );
  }, [left.data, right.data]);

  const needle = textSearchKey(search);
  const searching = needle !== "";
  // Built once when a search starts. Rebuilding it for every key press would
  // slow typing on large drafts.
  const searchTexts = useMemo(
    () =>
      searching && changes
        ? changes.map((row) => diffSearchText(row.left, row.right))
        : null,
    [changes, searching],
  );
  const searchMatched = useMemo(() => {
    if (!changes) return null;
    if (!searchTexts) return changes;
    return changes.filter((_, i) => searchTexts[i]!.includes(needle));
  }, [changes, searchTexts, needle]);
  const catCounts = useMemo(() => {
    const c = { all: 0, reassigned: 0, open: 0, meta: 0 };
    if (!searchMatched) return c;
    c.all = searchMatched.length;
    for (const row of searchMatched) c[diffCategory(row.left, row.right)]++;
    return c;
  }, [searchMatched]);
  const filteredChanges = useMemo(() => {
    if (!searchMatched) return [];
    if (category === "all") return searchMatched;
    return searchMatched.filter(
      (row) => diffCategory(row.left, row.right) === category,
    );
  }, [searchMatched, category]);

  const groupedChanges = useMemo(() => {
    const groups: {
      date: string;
      rows: {
        date: string;
        left?: Assignment | undefined;
        right?: Assignment | undefined;
      }[];
    }[] = [];
    for (const row of filteredChanges.slice(0, limit)) {
      const last = groups.at(-1);
      if (last && last.date === row.date) last.rows.push(row);
      else groups.push({ date: row.date, rows: [row] });
    }
    return groups;
  }, [filteredChanges, limit]);

  function showMore(pointer: boolean) {
    setLimit(limit + DIFF_PAGE_SIZE);
    // Keyboard focus would move below the dialog with the paging button.
    if (pointer && filteredChanges.length > limit + DIFF_PAGE_SIZE) return;
    focusAfterRender(() => {
      rowsRef.current
        ?.querySelectorAll(".diff-pair-row, .diff-unified-card")
        [limit]?.querySelector("a")
        ?.focus({ preventScroll: pointer });
      return null;
    });
  }

  const checking = settings.loading || left.loading || right.loading;
  useAnnouncement(checking ? "Checking both drafts…" : null);

  function showApplyError(message: string) {
    setPendingCherry(null);
    setCherryMsg("");
    setCherryError(message);
    focusAfterRender(() => applyError.current);
  }

  async function applyCherryPick(
    direction: "b-to-a" | "a-to-b",
    targetRow: Assignment,
    sourceRow: Assignment,
    confirmation?: PendingCherryPick,
  ) {
    if (applyingRef.current || applying || staleDraft) return;
    const targetSchedule = direction === "b-to-a" ? a : b;
    const sourceSchedule = direction === "b-to-a" ? b : a;
    if (
      !a ||
      !b ||
      !targetSchedule ||
      !sourceSchedule ||
      targetSchedule.id !== targetRow.schedule_id ||
      sourceSchedule.id !== sourceRow.schedule_id ||
      (confirmation &&
        (confirmation.targetSchedule.revision !== targetSchedule.revision ||
          confirmation.sourceSchedule.revision !== sourceSchedule.revision))
    ) {
      showApplyError(
        "The drafts changed. Review the differences again before applying a change.",
      );
      return;
    }
    // Updating either draft can change the order of the schedule list.
    selectPair(a.id, b.id);
    const busyKey = `${direction}:${targetRow.id}`;
    applyingRef.current = true;
    setCherryBusyKey(busyKey);
    const finish = beginWrite("the draft comparison", "page");
    let completed = false;
    try {
      const action = isOpen(sourceRow)
        ? ({ kind: "open" } as const)
        : ({
            kind: "assign",
            employee_id: sourceRow.assigned_employee_id!,
          } as const);
      const command: SavedEdit["command"] = {
        kind: "edit",
        previousId: targetRow.assigned_employee_id,
        request: {
          schedule_id: targetSchedule.id,
          assignment_id: targetRow.id,
          expected_assignment_revision: targetRow.revision,
          expected_schedule_revision: targetSchedule.revision,
          action,
        },
      };
      const res = await sendEdit(
        command,
        confirmation?.warnings.map((w) => w.warning_id) ?? null,
      );
      if (res.status === "requires_confirmation") {
        setPendingCherry({
          direction,
          targetSchedule,
          sourceSchedule,
          targetRow,
          sourceRow,
          warnings: res.data.analysis.warnings,
        });
        return;
      }
      const fromName = direction === "b-to-a" ? "Draft B" : "Draft A";
      const toName = direction === "b-to-a" ? "Draft A" : "Draft B";
      const change = (name: string) =>
        `${positionWithSlot(targetRow)} (${name}) from ${fromName} to ${toName}`;
      if (res.status === "success") {
        setPendingCherry(null);
        const { schedule, assignment } = res.data;
        const id = assignment.assigned_employee_id;
        let name = isOpen(assignment)
          ? "Open"
          : (assignment.employee_display_name_snapshot ??
            employeeLabel(sourceRow));
        // This command edits exactly one slot. Keep the raw rows (not the
        // shared display labels) and recheck the report at the new revision.
        const target = direction === "b-to-a" ? left.data : right.data;
        if (target) {
          const rows = target.rows.map((row) =>
            row.id === assignment.id ? { ...row, ...assignment } : row,
          );
          setSaved({ schedule, rows });
          // A fresh capture can use a new spelling or change which names
          // need qualification. Keep the same roster order as the comparison.
          if (
            id &&
            (sourceRow.roster_label ||
              name !== sourceRow.employee_display_name_snapshot)
          )
            name = staffLabels(
              [],
              direction === "b-to-a" ? rows : (left.data?.rows ?? []),
              direction === "a-to-b" ? rows : (right.data?.rows ?? []),
            ).label(id, name);
        }
        onChanged({ command, outcome: res.data });
        setLiveSchedules((prev) => ({
          ...prev,
          [res.data.schedule.id]: res.data.schedule,
        }));
        const blocker = res.data.analysis.undo_blocker;
        setCherryMsg(
          [
            `Applied ${change(name)}.`,
            blocker && describeUndoBlock(blocker),
            describeWarnings(res.warnings),
          ]
            .filter(Boolean)
            .join(" "),
        );
        completed = !blocker && !res.warnings?.length;
      } else if (res.status === "no_change") {
        setPendingCherry(null);
        completed = true;
      } else if ("error" in res) {
        if (res.status === "stale_revision") {
          setOutdated(targetSchedule);
          onReloadPlans(targetSchedule.id);
        }
        showApplyError(
          res.error.code === "employee_ineligible"
            ? blockedMessage(
                `Could not apply ${change(assignmentName(sourceRow))}.`,
                res.error.context.dependency_ids ?? [],
              )
            : `Could not apply change: ${describeError(res.error)}`,
        );
      }
    } catch (err) {
      showApplyError(`Could not apply change: ${errorText(err)}`);
    } finally {
      applyingRef.current = false;
      setCherryBusyKey(null);
      finish(completed);
    }
  }

  function changeButtons(left?: Assignment, right?: Assignment) {
    if (
      !left ||
      !right ||
      left.assigned_employee_id === right.assigned_employee_id
    )
      return { personChanged: false, toA: null, toB: null };
    const split = diffView === "split";
    function button(
      direction: PendingCherryPick["direction"],
      target: Assignment,
      source: Assignment,
    ) {
      const toA = direction === "b-to-a";
      const fromName = toA ? "Draft B" : "Draft A";
      const toName = toA ? "Draft A" : "Draft B";
      if (target.locked) {
        return (
          <span className="fine-print diff-locked-note">
            Locked in {toName}
          </span>
        );
      }
      const label = toA ? "B → A" : "A → B";
      const rowDesc = `${positionWithSlot(target)} (${assignmentName(source)}) on ${displayFriendlyDate(target.schedule_date)}`;
      return (
        <button
          type="button"
          className={`btn btn-sm${toA ? "" : " btn-quiet"}${split ? " diff-cherry-btn" : ""}`}
          disabled={applying || Boolean(staleDraft)}
          aria-label={`Apply ${rowDesc} from ${fromName} to ${toName}`}
          onClick={() => void applyCherryPick(direction, target, source)}
        >
          {cherryBusyKey === `${direction}:${target.id}`
            ? "Applying…"
            : split
              ? `Apply ${label}`
              : label}
        </button>
      );
    }
    return {
      personChanged: true,
      toA: button("b-to-a", left, right),
      toB: button("a-to-b", right, left),
    };
  }

  function selectPair(first: string, second: string) {
    setPair({ first, second });
    setCherryMsg("");
    setCherryError("");
  }

  const choice = (
    value: Schedule,
    list: Schedule[],
    label: string,
    choose: (v: string) => void,
  ) => (
    <label>
      {label}
      <select
        disabled={applying}
        value={value.id}
        onChange={(e) => choose(e.target.value)}
      >
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {planLabel(p)} ·{" "}
            {details.get(p.id) ??
              `Created ${formatLocalTimestamp(p.created_at)}`}
          </option>
        ))}
      </select>
    </label>
  );
  const openLink = (plan: Schedule, label: string) => (
    <Link
      className="btn btn-sm"
      to={scheduleHref(plan.id)}
      inert={applying}
      onClick={(event) => {
        const modified =
          event.ctrlKey || event.shiftKey || event.altKey || event.metaKey;
        // This draft is already behind the dialog, so the link changes nothing.
        // Another one replaces the page, unless unsaved edits keep it here.
        if (plan.id === openId && !modified) onClose();
      }}
    >
      {label}
    </Link>
  );
  const unifiedLink = (row: Assignment, label: string, heading?: string) => (
    <Link
      className="diff-unified-link"
      to={shiftHref(row)}
      inert={applying}
      title={heading ? undefined : positionTitleWithSlot(row)}
      aria-label={
        heading
          ? `${label} · ${heading} · ${assignmentName(row)} · ${displayFriendlyDate(row.schedule_date)}`
          : undefined
      }
    >
      <strong>{label}</strong>
    </Link>
  );
  return (
    <ReviewDialog title="Compare drafts" busy={applying} onClose={onClose}>
      {cherryMsg && (
        <p className="notice notice-info" role="status">
          {cherryMsg}
        </p>
      )}
      {cherryError && (
        <p
          ref={applyError}
          tabIndex={-1}
          className="notice notice-error"
          role="alert"
        >
          {cherryError}
        </p>
      )}
      {!a || !b ? (
        <div className="empty">
          <p>
            Two active drafts with the same start and end dates are needed.
            Generate another draft for the same dates to compare alternatives.
          </p>
        </div>
      ) : (
        <>
          <div className="diff-picker-row">
            {choice(a, options, "Draft A", (id) =>
              selectPair(id, id === b.id ? a.id : b.id),
            )}
            <button
              type="button"
              className="btn btn-sm diff-swap-btn"
              title="Swap Draft A and Draft B"
              aria-label="Swap Draft A and Draft B"
              disabled={applying}
              onClick={() => selectPair(b.id, a.id)}
            >
              ⇄
            </button>
            {choice(b, others, "Draft B", (id) => selectPair(a.id, id))}
          </div>
          <p className="fine-print">
            Only drafts with matching dates appear. Apply copies the assignment
            or marks the shift open. Each draft keeps its own shift times.
          </p>
          {settings.error && (
            <LoadError message={settings.error} onRetry={settings.reload} />
          )}
          {staleDraft && (
            <div className="notice notice-warn">
              <p>
                {staleDraft.id === a.id ? "Draft A" : "Draft B"} changed since
                this comparison loaded. Refresh drafts before applying further
                changes.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={checking}
                onClick={() => {
                  onReloadPlans(staleDraft.id);
                  left.reload();
                  right.reload();
                }}
              >
                {checking ? "Refreshing…" : "Refresh drafts"}
              </button>
            </div>
          )}
          {checking && <p className="status-line">Checking both drafts…</p>}
          {left.error && (
            <LoadError
              message={left.error}
              onRetry={() => retryDraft(a, left)}
            />
          )}
          {right.error && (
            <LoadError
              message={right.error}
              onRetry={() => retryDraft(b, right)}
            />
          )}
          {changes && summaryA && summaryB && (
            <>
              <div className="diff-draft-links">
                {openLink(a, "Open Draft A")}
                {openLink(b, "Open Draft B")}
              </div>
              <div
                className="diff-kpi-strip"
                role="region"
                aria-label="Draft comparison summary"
              >
                {summaryA.map((metricA, i) => {
                  const metricB = summaryB[i]!;
                  const delta =
                    metricA.value !== null && metricB.value !== null
                      ? metricB.value - metricA.value
                      : null;
                  const neutralMetric = metricA.label === "Scheduled hours";
                  const tone =
                    delta === null || delta === 0 || neutralMetric
                      ? "is-same"
                      : delta < 0
                        ? "is-better"
                        : "is-worse";
                  // All three kinds of changes can affect the hours totals.
                  const filterForMetric: DiffCategory | null =
                    metricA.label === "Open shifts" ? "open" : null;
                  const body = (
                    <>
                      <span className="diff-kpi-label-row">
                        <span className="diff-kpi-label">{metricA.label}</span>
                        {filterForMetric && (
                          <span className="diff-kpi-filter-cue">
                            {category === filterForMetric
                              ? "Filtered"
                              : "Filter"}
                          </span>
                        )}
                      </span>
                      <div className="diff-kpi-values display">
                        <span title={`Draft A: ${metricA.display}`}>
                          {metricA.display}
                        </span>
                        <span className="diff-kpi-arrow" aria-hidden="true">
                          →
                        </span>
                        <strong title={`Draft B: ${metricB.display}`}>
                          {metricB.display}
                        </strong>
                      </div>
                      {delta !== null && (
                        <span className={`diff-kpi-delta ${tone}`}>
                          {delta === 0
                            ? "No change"
                            : `B ${metricA.formatDelta(delta)}`}
                        </span>
                      )}
                    </>
                  );
                  if (!filterForMetric) {
                    return (
                      <div
                        key={metricA.label}
                        className="diff-kpi-card is-static"
                      >
                        {body}
                      </div>
                    );
                  }
                  return (
                    <button
                      type="button"
                      key={metricA.label}
                      className={`diff-kpi-card is-clickable${category === filterForMetric ? " is-active" : ""}`}
                      aria-pressed={category === filterForMetric}
                      onClick={() => {
                        setCategory((cur) =>
                          cur === filterForMetric ? "all" : filterForMetric,
                        );
                        setLimit(DIFF_PAGE_SIZE);
                      }}
                      title="Filter by open or added shifts"
                    >
                      {body}
                    </button>
                  );
                })}
              </div>
              <p className="fine-print">
                Uncovered hours count simultaneous gaps across actual shift
                times, including shifts with something to fix and double
                bookings. Overtime uses paid minutes within these dates.
              </p>

              {changes.length === 0 ? (
                <div className="empty">
                  <p>
                    These two drafts have identical assignments and details.
                  </p>
                </div>
              ) : (
                <>
                  <div className="diff-filter-bar">
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Filter diff category"
                    >
                      {(
                        [
                          ["all", `All (${catCounts.all})`],
                          [
                            "reassigned",
                            `Reassigned (${catCounts.reassigned})`,
                          ],
                          ["open", `Open / added (${catCounts.open})`],
                          ["meta", `Details (${catCounts.meta})`],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          aria-pressed={category === val}
                          onClick={() => {
                            setCategory(val);
                            setLimit(DIFF_PAGE_SIZE);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="search"
                      className="diff-search-input"
                      aria-label="Filter changed slots by staff or position"
                      placeholder="Filter by staff, position, or date…"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setLimit(DIFF_PAGE_SIZE);
                      }}
                    />
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Diff layout"
                    >
                      <button
                        type="button"
                        aria-pressed={diffView === "split"}
                        onClick={() => setDiffView("split")}
                      >
                        Side-by-side
                      </button>
                      <button
                        type="button"
                        aria-pressed={diffView === "unified"}
                        onClick={() => setDiffView("unified")}
                      >
                        Visual diff
                      </button>
                    </div>
                  </div>
                  {filteredChanges.length === 0 ? (
                    <div className="empty">
                      <p>No changed slots match this filter.</p>
                      {(category !== "all" || search !== "") && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setCategory("all");
                            setSearch("");
                            setLimit(DIFF_PAGE_SIZE);
                          }}
                        >
                          Reset filters
                        </button>
                      )}
                    </div>
                  ) : diffView === "unified" ? (
                    <div className="diff-unified-grid" ref={rowsRef}>
                      {groupedChanges.map((group) => (
                        <section key={group.date} className="diff-date-group">
                          <h4 className="diff-date-heading display">
                            {displayFriendlyDate(group.date)}
                          </h4>
                          <div className="diff-unified-cards">
                            {group.rows.map((r) => {
                              const badge = !r.left
                                ? "+"
                                : !r.right
                                  ? "−"
                                  : "~";
                              const toneCls = !r.left
                                ? "is-added"
                                : !r.right
                                  ? "is-removed"
                                  : "is-changed";
                              const slot = r.left ?? r.right!;
                              const heading = slotHeading(
                                slot,
                                r.left && r.right,
                              );
                              const headingB =
                                r.left &&
                                r.right &&
                                slotHeading(r.right, r.left);
                              const headingChanged =
                                !!headingB && heading !== headingB;
                              const { personChanged, toA, toB } = changeButtons(
                                r.left,
                                r.right,
                              );
                              const nameA = assignmentName(r.left);
                              const nameB = assignmentName(r.right);
                              const showBoth =
                                personChanged ||
                                !r.left ||
                                !r.right ||
                                nameA !== nameB;
                              const metaTags =
                                r.left && r.right
                                  ? diffMetaReasons(
                                      r.left,
                                      r.right,
                                      headingChanged || showBoth,
                                    )
                                  : [];
                              return (
                                <div
                                  key={
                                    r.left
                                      ? "u-a:" + r.left.id
                                      : "u-b:" + (r.right?.id ?? "")
                                  }
                                  className={`diff-unified-card ${toneCls}`}
                                >
                                  <span
                                    className="diff-unified-badge"
                                    aria-hidden="true"
                                  >
                                    {badge}
                                  </span>
                                  <div className="diff-unified-body">
                                    {r.left && r.right ? (
                                      headingChanged ? (
                                        <>
                                          {unifiedLink(
                                            r.left,
                                            `A · ${heading}`,
                                          )}
                                          {unifiedLink(
                                            r.right,
                                            `B · ${headingB}`,
                                          )}
                                        </>
                                      ) : (
                                        <>
                                          <strong
                                            title={positionTitleWithSlot(slot)}
                                          >
                                            {heading}
                                          </strong>
                                          <div className="diff-unified-move">
                                            {unifiedLink(
                                              r.left,
                                              "Draft A",
                                              heading,
                                            )}
                                            {unifiedLink(
                                              r.right,
                                              "Draft B",
                                              heading,
                                            )}
                                          </div>
                                        </>
                                      )
                                    ) : (
                                      unifiedLink(slot, heading)
                                    )}
                                    <div className="diff-unified-move">
                                      {showBoth ? (
                                        <>
                                          <span className="is-from">
                                            {nameA}
                                          </span>
                                          <span aria-hidden="true">→</span>
                                          <span className="is-to">{nameB}</span>
                                        </>
                                      ) : (
                                        <span>{nameA}</span>
                                      )}
                                      {metaTags.map((tag) => (
                                        <span
                                          key={tag}
                                          className="tag"
                                          style={{ whiteSpace: "normal" }}
                                        >
                                          {tag}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                  {(toA || toB) && (
                                    <div className="diff-cherry-actions">
                                      {toA}
                                      {toB}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <div className="diff-groups" ref={rowsRef}>
                      <div className="diff-col-heads" aria-hidden="true">
                        <span>Draft A</span>
                        <span>Draft B</span>
                      </div>
                      {groupedChanges.map((group) => (
                        <section key={group.date} className="diff-date-group">
                          <h4 className="diff-date-heading display">
                            {displayFriendlyDate(group.date)}
                          </h4>
                          <div className="diff-date-rows">
                            {group.rows.map((r) => {
                              const { toA, toB } = changeButtons(
                                r.left,
                                r.right,
                              );
                              return (
                                <div
                                  key={
                                    r.left
                                      ? "a:" + r.left.id
                                      : "b:" + (r.right?.id ?? "")
                                  }
                                  className="diff-pair-row"
                                >
                                  <div className="diff-pair-side">
                                    <span className="diff-mobile-badge">
                                      Draft A
                                    </span>
                                    {shift(r.left, r.right, applying)}
                                    {toB}
                                  </div>
                                  <div className="diff-pair-side">
                                    <span className="diff-mobile-badge">
                                      Draft B
                                    </span>
                                    {shift(r.right, r.left, applying)}
                                    {toA}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ))}
                    </div>
                  )}
                  {filteredChanges.length > limit && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={applying}
                      // A click made with the keyboard has a count of 0.
                      onClick={(event) => showMore(event.detail > 0)}
                    >
                      Show more changes ({limit} of {filteredChanges.length}{" "}
                      shown)
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {pendingCherry && (
        <Confirmation
          title={`Apply change to ${pendingCherry.direction === "b-to-a" ? "Draft A" : "Draft B"} with warnings?`}
          confirmLabel="Apply anyway"
          busy={applying}
          onConfirm={() =>
            void applyCherryPick(
              pendingCherry.direction,
              pendingCherry.targetRow,
              pendingCherry.sourceRow,
              pendingCherry,
            )
          }
          onCancel={() => setPendingCherry(null)}
        >
          <p>
            Applying{" "}
            <strong>
              {positionWithSlot(pendingCherry.targetRow)} (
              {assignmentName(pendingCherry.sourceRow)})
            </strong>{" "}
            triggers{" "}
            {pendingCherry.warnings.length === 1
              ? "this warning"
              : "these warnings"}
            :
          </p>
          <ul>
            {pendingCherry.warnings.map((w) => (
              <li key={w.warning_id}>{editorFindingLabel(w.code)}</li>
            ))}
          </ul>
        </Confirmation>
      )}
    </ReviewDialog>
  );
}
