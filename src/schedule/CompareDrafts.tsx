import { appendToGroup } from "../lib/grouping";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { DirtySwitchDialog, HowItWorks, LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  beginWrite,
  hasPendingWrite,
  pendingDrafts,
  useDraftSave,
  useDraftSubject,
  usePendingDrafts,
} from "../hooks/useWindowDraft";
import { forgetUnkept, keepDraftState } from "../draft/unkeptDraftList";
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
  archiveSchedule,
  needsScheduleReload,
  planChoiceDetails,
  scheduleHref,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  blockingAssignments,
  byFinding,
  listAcceptedFindings,
  provisionalCoverage,
  loadReviewedAssignments,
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
  }: {
    rows: readonly Assignment[];
    validation: ValidationResult;
    accepted: AcceptedFindings;
  },
  policy: SchedulingPolicy,
): readonly DraftSummaryMetric[] {
  const complete = validation.complete && !validation.truncated;
  const summary = draftWorkload(rows, policy, blockingAssignments(validation));
  const { uncoveredMinutes: minutes } = summary;
  return [
    {
      label: "Open shifts",
      display: String(summary.openSlots),
      value: summary.openSlots,
      formatDelta: signedCount,
    },
    {
      label: "Uncovered hours",
      display:
        minutes !== null
          ? formatHours(minutes) +
            (provisionalCoverage(validation) ? " prov." : "")
          : "Unavailable",
      value: minutes,
      formatDelta: signedHours,
    },
    {
      label: "Blockers",
      display: String(validation.error_count) + (complete ? "" : " (partial)"),
      value: complete ? validation.error_count : null,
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

function diffCategory(
  left: Assignment | undefined,
  right: Assignment | undefined,
): "reassigned" | "open" | "meta" {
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

function diffDetailLine(
  a: Assignment | undefined,
  b: Assignment | undefined,
): string {
  if (!a || !b) return !a ? "Added in B" : "Only in A";
  const parts: string[] = [];
  if (a.locked !== b.locked)
    parts.push(b.locked ? "Locked in B" : "Locked in A");
  if (a.notes !== b.notes)
    parts.push(
      !b.notes ? "Note removed" : !a.notes ? "Note added" : "Note differs",
    );
  if (boardShiftClock(a) !== boardShiftClock(b))
    parts.push(`${boardShiftClock(a)} vs ${boardShiftClock(b)}`);
  else if (a.shift_name_snapshot !== b.shift_name_snapshot)
    parts.push(`${a.shift_name_snapshot} vs ${b.shift_name_snapshot}`);
  if (a.shift_paid_minutes_snapshot !== b.shift_paid_minutes_snapshot)
    parts.push(
      `Paid ${formatHours(a.shift_paid_minutes_snapshot)} vs ${formatHours(b.shift_paid_minutes_snapshot)}`,
    );
  if (a.assignment_source !== b.assignment_source)
    parts.push(
      b.assignment_source === "manual" ? "Manual in B" : "Manual in A",
    );
  if (holidayChanged(a, b)) parts.push("Holiday rule differs");
  if (a.coverage_template_name_snapshot !== b.coverage_template_name_snapshot)
    parts.push("Coverage plan differs");
  if (!parts.length && diffCategory(a, b) === "meta")
    parts.push("Metadata differs");
  return parts.join(" · ");
}

function shiftCell(row: Assignment | undefined, applying: boolean) {
  if (!row) {
    return <span className="diff-magnet is-missing">No slot</span>;
  }
  const open = isOpen(row);
  return (
    <Link
      className={`diff-magnet${open ? " is-open" : ""}`}
      style={open ? undefined : comparisonAccent(row.shift_color_snapshot)}
      to={shiftHref(row)}
      inert={applying}
    >
      <span className="diff-magnet-head">
        <strong>{open ? "Open shift" : employeeLabel(row)}</strong>
        {row.locked && <span className="tag">Locked</span>}
      </span>
      <span className="diff-magnet-meta">
        <span>
          {boardShiftClock(row)} ·{" "}
          {formatHours(row.shift_paid_minutes_snapshot)}
        </span>
      </span>
    </Link>
  );
}

const DIFF_PAGE_SIZE = 60;

interface PendingCherryPick {
  readonly direction: "b-to-a" | "a-to-b";
  readonly targetSchedule: Schedule;
  readonly sourceSchedule: Schedule;
  readonly targetRow: Assignment;
  readonly sourceRow: Assignment;
  readonly warnings: readonly EditorFinding[];
}

interface PendingArchiveKeep {
  readonly winner: Schedule;
  readonly other: Schedule;
  readonly discardConfirmed: boolean;
  readonly confirmedUnsaved: string;
}

function CompareLeavePrompt({
  onSaved,
  onSaveFailed,
  onDiscard,
  onCancel,
}: {
  onSaved: () => void;
  onSaveFailed: () => void;
  onDiscard: (confirmedUnsaved: string) => void;
  onCancel: () => void;
}) {
  const subject = usePendingDrafts(onSaved, onSaveFailed);
  const { saving, save, error } = useDraftSave();
  return subject ? (
    <DirtySwitchDialog
      subject={subject}
      busy={saving}
      error={error}
      onSaveAndContinue={save}
      onCancel={onCancel}
      onDiscard={() => onDiscard(pendingDrafts("page"))}
    />
  ) : null;
}

function TransferGutter({
  mergeTarget,
  leftRow,
  rightRow,
  applying,
  staleDraft,
  cherryBusyKey,
  onApply,
}: {
  mergeTarget: "none" | "a" | "b";
  leftRow?: Assignment | undefined;
  rightRow?: Assignment | undefined;
  applying: boolean;
  staleDraft: boolean;
  cherryBusyKey: string | null;
  onApply: (
    direction: PendingCherryPick["direction"],
    target: Assignment,
    source: Assignment,
  ) => void;
}) {
  if (
    mergeTarget === "none" ||
    !leftRow ||
    !rightRow ||
    leftRow.assigned_employee_id === rightRow.assigned_employee_id
  )
    return null;
  const direction: PendingCherryPick["direction"] =
    mergeTarget === "a" ? "b-to-a" : "a-to-b";
  const target = mergeTarget === "a" ? leftRow : rightRow;
  const source = mergeTarget === "a" ? rightRow : leftRow;
  const toA = direction === "b-to-a";
  const fromName = toA ? "Draft B" : "Draft A";
  const toName = toA ? "Draft A" : "Draft B";
  const rowDesc = `${positionWithSlot(target)} (${assignmentName(source)}) on ${displayFriendlyDate(target.schedule_date)}`;
  const isBusy = cherryBusyKey === `${direction}:${target.id}`;
  return (
    <div className="diff-transfer-gutter">
      <button
        type="button"
        className="btn btn-sm diff-transfer-btn"
        disabled={applying || staleDraft || target.locked}
        title={
          target.locked
            ? `Locked in ${toName}`
            : `Copy ${assignmentName(source)} into ${toName}`
        }
        aria-label={`Apply ${rowDesc} from ${fromName} to ${toName}`}
        onClick={() => onApply(direction, target, source)}
      >
        {isBusy ? "…" : toA ? "Use B ←" : "→ Use A"}
      </button>
    </div>
  );
}

export function CompareDrafts({
  plans,
  source,
  openId,
  openReady = true,
  currentScheduleId,
  onChanged,
  onReloadPlans,
  onReviewSaved,
  onOpenKeptDraft,
  onClose,
}: {
  plans: readonly Schedule[];
  source?: ComparisonSource | undefined;
  openId?: string | undefined;
  openReady?: boolean | undefined;
  currentScheduleId?: string | null | undefined;
  onChanged: (edit: SavedEdit) => void;
  onReloadPlans: (outdatedId?: string) => void;
  onReviewSaved?: ((draft: Schedule) => void) | undefined;
  onOpenKeptDraft?:
    | ((winner: Schedule, archivedOther?: Schedule) => Promise<void> | void)
    | undefined;
  onClose: () => void;
}) {
  const navigate = useNavigate();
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
  const [mergeTarget, setMergeTarget] = useState<"none" | "a" | "b">("none");
  const [liveSchedules, setLiveSchedules] = useState<
    Readonly<Record<string, Schedule>>
  >({});
  const [saved, setSaved] = useState<SavedDraft>();
  const [staffingFilter, setStaffingFilter] = useState<
    "staffing" | "reassigned" | "open"
  >("staffing");
  const [showMeta, setShowMeta] = useState(false);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(DIFF_PAGE_SIZE);
  const [cherryBusyKey, setCherryBusyKey] = useState<string | null>(null);
  const [archiveIntent, setArchiveIntent] = useState<{
    aId: string;
    aRev: number;
    bId: string;
    bRev: number;
  } | null>(null);
  const [pendingLeaveResolve, setPendingLeaveResolve] = useState<{
    readonly winner: Schedule;
    readonly other: Schedule;
  } | null>(null);
  const [pendingArchiveKeep, setPendingArchiveKeep] =
    useState<PendingArchiveKeep | null>(null);
  const [keepingId, setKeepingId] = useState<string | null>(null);
  const applyingRef = useRef(false);
  const applying = cherryBusyKey !== null || keepingId !== null;
  const unsavedDrafts = useDraftSubject();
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
  const effectivePairKey = `${a?.id ?? ""}|${b?.id ?? ""}`;
  const [seenPairKey, setSeenPairKey] = useState(effectivePairKey);
  if (effectivePairKey !== seenPairKey) {
    setSeenPairKey(effectivePairKey);
    if (a && b && (pair.first !== a.id || pair.second !== b.id)) {
      setPair({ first: a.id, second: b.id });
    }
    setMergeTarget("none");
    setPendingCherry(null);
    setArchiveIntent(null);
    setPendingArchiveKeep(null);
    setPendingLeaveResolve(null);
    setCherryMsg("");
    setCherryError("");
    setOutdated(undefined);
    setLimit(DIFF_PAGE_SIZE);
  }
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
    if (a && b) setPair({ first: a.id, second: b.id });
    const outdatedRead = needsScheduleReload(read.errorCode);
    onReloadPlans(outdatedRead ? plan.id : undefined);
    if (!outdatedRead) read.reload();
  }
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
    const c = { staffing: 0, reassigned: 0, open: 0, meta: 0 };
    if (!searchMatched) return c;
    for (const row of searchMatched) {
      const cat = diffCategory(row.left, row.right);
      c[cat]++;
      if (cat !== "meta") c.staffing++;
    }
    return c;
  }, [searchMatched]);
  const filteredChanges = useMemo(() => {
    if (!searchMatched) return [];
    return searchMatched.filter((row) => {
      const cat = diffCategory(row.left, row.right);
      if (cat === "meta") return showMeta && staffingFilter === "staffing";
      if (staffingFilter === "staffing") return true;
      return cat === staffingFilter;
    });
  }, [searchMatched, staffingFilter, showMeta]);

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
    if (pointer && filteredChanges.length > limit + DIFF_PAGE_SIZE) return;
    focusAfterRender(() => {
      rowsRef.current
        ?.querySelectorAll(".diff-table-row")
        [limit]?.querySelector("a")
        ?.focus({ preventScroll: pointer });
      return null;
    });
  }

  const checking = settings.loading || left.loading || right.loading;
  const bothLoaded = Boolean(
    a &&
    b &&
    left.data &&
    right.data &&
    !left.error &&
    !right.error &&
    !checking &&
    !staleDraft,
  );
  const archiveChecked = Boolean(
    bothLoaded &&
    a &&
    b &&
    archiveIntent &&
    archiveIntent.aId === a.id &&
    archiveIntent.aRev === a.revision &&
    archiveIntent.bId === b.id &&
    archiveIntent.bRev === b.revision,
  );
  const matchesLoadedPair = (winner: Schedule, other: Schedule) =>
    Boolean(
      bothLoaded &&
      a &&
      b &&
      ((winner.id === a.id &&
        winner.revision === a.revision &&
        other.id === b.id &&
        other.revision === b.revision) ||
        (winner.id === b.id &&
          winner.revision === b.revision &&
          other.id === a.id &&
          other.revision === a.revision)),
    );
  const validPendingLeaveResolve =
    pendingLeaveResolve &&
    matchesLoadedPair(pendingLeaveResolve.winner, pendingLeaveResolve.other)
      ? pendingLeaveResolve
      : null;
  if (pendingLeaveResolve && !validPendingLeaveResolve)
    setPendingLeaveResolve(null);
  const validPendingKeep =
    pendingArchiveKeep &&
    matchesLoadedPair(pendingArchiveKeep.winner, pendingArchiveKeep.other)
      ? pendingArchiveKeep
      : null;
  if (pendingArchiveKeep && !validPendingKeep) setPendingArchiveKeep(null);
  const matchesPendingCherry = (pending: PendingCherryPick) => {
    if (!bothLoaded || !a || !b || !left.data || !right.data) return false;
    const expectedMode = pending.direction === "b-to-a" ? "a" : "b";
    if (mergeTarget !== expectedMode) return false;
    const targetSchedule = pending.direction === "b-to-a" ? a : b;
    const sourceSchedule = pending.direction === "b-to-a" ? b : a;
    if (
      pending.targetSchedule.id !== targetSchedule.id ||
      pending.targetSchedule.revision !== targetSchedule.revision ||
      pending.sourceSchedule.id !== sourceSchedule.id ||
      pending.sourceSchedule.revision !== sourceSchedule.revision
    )
      return false;
    const targetRows =
      pending.direction === "b-to-a" ? left.data.rows : right.data.rows;
    const sourceRows =
      pending.direction === "b-to-a" ? right.data.rows : left.data.rows;
    const liveTarget = targetRows.find((r) => r.id === pending.targetRow.id);
    const liveSource = sourceRows.find((r) => r.id === pending.sourceRow.id);
    return Boolean(
      liveTarget &&
      liveSource &&
      !liveTarget.locked &&
      liveTarget.revision === pending.targetRow.revision &&
      liveSource.revision === pending.sourceRow.revision &&
      liveTarget.assigned_employee_id !== liveSource.assigned_employee_id,
    );
  };
  const validPendingCherry =
    pendingCherry && matchesPendingCherry(pendingCherry) ? pendingCherry : null;
  if (pendingCherry && !validPendingCherry) setPendingCherry(null);
  useAnnouncement(checking ? "Checking both drafts…" : null);

  function showApplyError(message: string) {
    setPendingCherry(null);
    setPendingLeaveResolve(null);
    setPendingArchiveKeep(null);
    setCherryMsg("");
    setCherryError(message);
    focusAfterRender(() => applyError.current);
  }

  async function finishKeep(winner: Schedule, archivedOther?: Schedule) {
    if (winner.id === openId && openReady) {
      forgetUnkept(winner.id);
      onClose();
      return;
    }
    if (!archivedOther) onClose();
    try {
      if (onOpenKeptDraft) {
        await onOpenKeptDraft(winner, archivedOther);
      } else {
        await navigate(scheduleHref(winner.id), {
          state: keepDraftState(
            archivedOther
              ? {
                  archivedName: archivedOther.name,
                  winnerId: winner.id,
                  winnerName: winner.name,
                }
              : undefined,
          ),
        });
      }
      if (archivedOther && winner.id === openId) onClose();
    } catch (err) {
      if (archivedOther) {
        showApplyError(
          `Archived ${archivedOther.name}, but could not open ${winner.name}: ${errorText(err)}. Open ${winner.name} from All schedules.`,
        );
      } else {
        showApplyError(`Could not open ${winner.name}: ${errorText(err)}`);
      }
    }
  }

  function requestKeepDraft(winner: Schedule, other: Schedule) {
    if (applyingRef.current || applying || !bothLoaded) return;
    setCherryError("");
    if (archiveChecked) {
      if (hasPendingWrite()) {
        showApplyError("Wait for the current save to finish before archiving.");
        return;
      }
      if (winner.id !== openId && pendingDrafts("page")) {
        setPendingLeaveResolve({ winner, other });
        return;
      }
      setPendingArchiveKeep({
        winner,
        other,
        discardConfirmed: false,
        confirmedUnsaved: "",
      });
      return;
    }
    void finishKeep(winner);
  }

  async function confirmArchiveAndKeep(request: PendingArchiveKeep) {
    const { winner, other, discardConfirmed, confirmedUnsaved } = request;
    if (applyingRef.current || applying || !bothLoaded || !a || !b) return;
    if (!matchesLoadedPair(winner, other)) {
      setPendingArchiveKeep(null);
      setArchiveIntent(null);
      showApplyError(
        "The drafts changed before archiving. Review the updated pair before archiving.",
      );
      return;
    }
    if (hasPendingWrite()) {
      setPendingArchiveKeep(null);
      showApplyError("Wait for the current save to finish before archiving.");
      return;
    }
    if (winner.id !== openId) {
      const liveUnsaved = pendingDrafts("page");
      if (
        liveUnsaved &&
        (!discardConfirmed || liveUnsaved !== confirmedUnsaved)
      ) {
        setPendingArchiveKeep(null);
        setPendingLeaveResolve({ winner, other });
        return;
      }
    }
    setCherryError("");
    applyingRef.current = true;
    setKeepingId(winner.id);
    const finish = beginWrite("archiving the replaced draft", "page");
    let released = false;
    const releaseWrite = (ok: boolean) => {
      if (released) return;
      released = true;
      finish(ok);
    };
    try {
      const res = await archiveSchedule(other.id, other.revision, {
        id: winner.id,
        expectedRevision: winner.revision,
      });
      if (res.status === "success") {
        setPendingArchiveKeep(null);
        setPendingLeaveResolve(null);
        setArchiveIntent(null);
        onReloadPlans();
        // Release the write guard BEFORE navigating so NavigationGuard does
        // not briefly block on the already-completed archive operation.
        releaseWrite(true);
        await finishKeep(winner, other);
      } else if (res.status === "no_change") {
        setPendingArchiveKeep(null);
        setArchiveIntent(null);
        setOutdated(other);
        onReloadPlans(other.id);
        showApplyError(
          `${other.name} was already archived. Review the updated drafts before continuing.`,
        );
      } else if ("error" in res) {
        setPendingArchiveKeep(null);
        setArchiveIntent(null);
        const winnerFailed = res.error.context.id === winner.id;
        const changedDraft = winnerFailed ? winner : other;
        if (
          res.status === "stale_revision" ||
          needsScheduleReload(res.error.code)
        ) {
          setOutdated(changedDraft);
          onReloadPlans(changedDraft.id);
        }
        showApplyError(
          winnerFailed
            ? `Could not keep ${winner.name} and archive ${other.name}: ${winner.name} changed. ${describeError(res.error)}`
            : `Could not archive ${other.name}: ${describeError(res.error)}`,
        );
      }
    } catch (err) {
      setPendingArchiveKeep(null);
      setArchiveIntent(null);
      showApplyError(`Could not archive ${other.name}: ${errorText(err)}`);
    } finally {
      applyingRef.current = false;
      setKeepingId(null);
      releaseWrite(false);
    }
  }

  async function applyCherryPick(
    direction: "b-to-a" | "a-to-b",
    targetRow: Assignment,
    sourceRow: Assignment,
    confirmation?: PendingCherryPick,
  ) {
    if (applyingRef.current || applying || staleDraft) return;
    const expectedMode = direction === "b-to-a" ? "a" : "b";
    const targetSchedule = direction === "b-to-a" ? a : b;
    const sourceSchedule = direction === "b-to-a" ? b : a;
    if (
      !bothLoaded ||
      !a ||
      !b ||
      !targetSchedule ||
      !sourceSchedule ||
      mergeTarget !== expectedMode ||
      targetSchedule.id !== targetRow.schedule_id ||
      sourceSchedule.id !== sourceRow.schedule_id ||
      (confirmation && !matchesPendingCherry(confirmation))
    ) {
      showApplyError(
        "The drafts changed. Review the differences again before applying a change.",
      );
      return;
    }
    setPair((cur) =>
      cur.first === a.id && cur.second === b.id
        ? cur
        : { first: a.id, second: b.id },
    );
    setCherryMsg("");
    setCherryError("");
    setPendingArchiveKeep(null);
    if (!confirmation) setPendingCherry(null);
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
        const target = direction === "b-to-a" ? left.data : right.data;
        if (target) {
          const rows = target.rows.map((row) =>
            row.id === assignment.id ? { ...row, ...assignment } : row,
          );
          setSaved({ schedule, rows });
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

  function selectPair(first: string, second: string) {
    if (a && b && first === a.id && second === b.id) return;
    setPair({ first, second });
    setSeenPairKey(`${first}|${second}`);
    setMergeTarget("none");
    setPendingCherry(null);
    setArchiveIntent(null);
    setPendingArchiveKeep(null);
    setPendingLeaveResolve(null);
    setCherryMsg("");
    setCherryError("");
    setOutdated(undefined);
    setLimit(DIFF_PAGE_SIZE);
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
            {[planLabel(p), details.get(p.id)].filter(Boolean).join(" · ")}
          </option>
        ))}
      </select>
    </label>
  );

  const footer =
    a && b ? (
      <div className="review-footer-bar">
        <label className="choice-line">
          <input
            type="checkbox"
            checked={archiveChecked}
            disabled={applying || !bothLoaded}
            onChange={(e) =>
              setArchiveIntent(
                e.target.checked
                  ? {
                      aId: a.id,
                      aRev: a.revision,
                      bId: b.id,
                      bRev: b.revision,
                    }
                  : null,
              )
            }
          />
          Archive the other draft when keeping
        </label>
        <div className="cluster">
          <button
            type="button"
            className="btn"
            disabled={applying || !bothLoaded}
            onClick={() => requestKeepDraft(a, b)}
          >
            {keepingId === a.id ? "Opening…" : "Keep & open Draft A"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={applying || !bothLoaded}
            onClick={() => requestKeepDraft(b, a)}
          >
            {keepingId === b.id ? "Opening…" : "Keep & open Draft B"}
          </button>
        </div>
      </div>
    ) : undefined;

  return (
    <ReviewDialog
      title="Compare drafts"
      subtitle="Compare active drafts with matching dates side by side, optionally copy shifts into one target draft, then keep a winner."
      busy={applying}
      footer={footer}
      onClose={onClose}
    >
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
          {settings.error && (
            <LoadError message={settings.error} onRetry={settings.reload} />
          )}
          {staleDraft && (
            <div className="notice notice-warn cluster">
              <span>
                {staleDraft.id === a.id ? "Draft A" : "Draft B"} changed since
                this comparison loaded. Refresh before applying changes.
              </span>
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
                  const tone =
                    delta === null || delta === 0
                      ? "is-same"
                      : delta < 0
                        ? "is-better"
                        : "is-worse";
                  return (
                    <div key={metricA.label} className="diff-kpi-card">
                      <span className="diff-kpi-label">{metricA.label}</span>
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
                            ? "Same"
                            : `B ${metricA.formatDelta(delta)}`}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {changes.length === 0 ? (
                <div className="empty">
                  <p>
                    These two drafts have identical assignments and details.
                  </p>
                </div>
              ) : (
                <>
                  <div className="diff-filter-bar">
                    <div className="cluster">
                      <div
                        className="segmented"
                        role="group"
                        aria-label="Merge mode"
                      >
                        {(
                          [
                            ["none", "Compare only"],
                            ["a", "Copy into Draft A"],
                            ["b", "Copy into Draft B"],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            disabled={applying}
                            aria-pressed={mergeTarget === mode}
                            onClick={() => {
                              setMergeTarget(mode);
                              setPendingCherry(null);
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div
                        className="segmented"
                        role="group"
                        aria-label="Filter staffing differences"
                      >
                        {(
                          [
                            ["staffing", `Staffing (${catCounts.staffing})`],
                            [
                              "reassigned",
                              `Reassigned (${catCounts.reassigned})`,
                            ],
                            ["open", `Open / added (${catCounts.open})`],
                          ] as const
                        ).map(([val, label]) => (
                          <button
                            key={val}
                            type="button"
                            aria-pressed={staffingFilter === val}
                            onClick={() => {
                              setStaffingFilter(val);
                              setLimit(DIFF_PAGE_SIZE);
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {catCounts.meta > 0 && (
                        <label className="choice-line">
                          <input
                            type="checkbox"
                            checked={showMeta}
                            disabled={staffingFilter !== "staffing"}
                            onChange={(e) => {
                              setShowMeta(e.target.checked);
                              setLimit(DIFF_PAGE_SIZE);
                            }}
                          />
                          Metadata &amp; notes ({catCounts.meta})
                        </label>
                      )}
                    </div>
                    <input
                      type="search"
                      className="diff-search-input"
                      aria-label="Filter changed slots by staff or position"
                      placeholder="Filter staff, position, or date…"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setLimit(DIFF_PAGE_SIZE);
                      }}
                    />
                  </div>
                  {filteredChanges.length === 0 ? (
                    <div className="empty">
                      <p>
                        {catCounts.staffing === 0 &&
                        catCounts.meta > 0 &&
                        !showMeta
                          ? `Assignments match across both drafts (${catCounts.meta} note or lock differences hidden).`
                          : "No changed slots match this filter."}
                      </p>
                      {(staffingFilter !== "staffing" ||
                        search !== "" ||
                        (!showMeta && catCounts.meta > 0)) && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            if (
                              catCounts.staffing === 0 &&
                              catCounts.meta > 0 &&
                              !showMeta
                            )
                              setShowMeta(true);
                            else {
                              setStaffingFilter("staffing");
                              setSearch("");
                            }
                            setLimit(DIFF_PAGE_SIZE);
                          }}
                        >
                          {catCounts.staffing === 0 &&
                          catCounts.meta > 0 &&
                          !showMeta
                            ? `Show metadata & notes (${catCounts.meta})`
                            : "Reset filters"}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="diff-groups" ref={rowsRef}>
                      <div className="diff-table-head" aria-hidden="true">
                        <span>Shift</span>
                        <span>Draft A</span>
                        <span>Copy</span>
                        <span>Draft B</span>
                      </div>
                      {groupedChanges.map((group) => (
                        <section key={group.date} className="diff-date-group">
                          <h4 className="diff-date-heading display">
                            {displayFriendlyDate(group.date)}
                          </h4>
                          <div className="diff-date-rows">
                            {group.rows.map((r) => {
                              const slot = r.left ?? r.right!;
                              const detail = diffDetailLine(r.left, r.right);
                              return (
                                <div
                                  key={
                                    r.left
                                      ? "a:" + r.left.id
                                      : "b:" + (r.right?.id ?? "")
                                  }
                                  className="diff-table-row"
                                >
                                  <div className="diff-shift-col">
                                    <strong title={positionTitleWithSlot(slot)}>
                                      {positionWithSlot(slot)}
                                    </strong>
                                    {detail && (
                                      <small className="diff-detail-note">
                                        {detail}
                                      </small>
                                    )}
                                  </div>
                                  <div className="diff-side-col">
                                    <span className="diff-mobile-badge">
                                      Draft A
                                    </span>
                                    {shiftCell(r.left, applying)}
                                  </div>
                                  <div className="diff-gutter-col">
                                    <TransferGutter
                                      mergeTarget={mergeTarget}
                                      leftRow={r.left}
                                      rightRow={r.right}
                                      applying={applying}
                                      staleDraft={Boolean(staleDraft)}
                                      cherryBusyKey={cherryBusyKey}
                                      onApply={(direction, target, source) =>
                                        void applyCherryPick(
                                          direction,
                                          target,
                                          source,
                                        )
                                      }
                                    />
                                  </div>
                                  <div className="diff-side-col">
                                    <span className="diff-mobile-badge">
                                      Draft B
                                    </span>
                                    {shiftCell(r.right, applying)}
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
                      onClick={(event) => showMore(event.detail > 0)}
                    >
                      Show more changes ({limit} of {filteredChanges.length}{" "}
                      shown)
                    </button>
                  )}
                </>
              )}
              <HowItWorks label="How totals are calculated">
                <p>
                  Uncovered hours count simultaneous gaps across actual shift
                  times, including shifts with blockers and double bookings.
                  Overtime uses paid minutes within these dates.
                </p>
              </HowItWorks>
            </>
          )}
        </>
      )}
      {validPendingLeaveResolve && (
        <CompareLeavePrompt
          onSaved={() => {
            const target = validPendingLeaveResolve;
            setPendingLeaveResolve(null);
            if (matchesLoadedPair(target.winner, target.other)) {
              setPendingArchiveKeep({
                winner: target.winner,
                other: target.other,
                discardConfirmed: false,
                confirmedUnsaved: "",
              });
            }
          }}
          onSaveFailed={() => {
            setPendingLeaveResolve(null);
            showApplyError(
              "Could not save unsaved changes. Review them before archiving.",
            );
          }}
          onDiscard={(confirmedUnsaved) => {
            const target = validPendingLeaveResolve;
            setPendingLeaveResolve(null);
            setPendingArchiveKeep({
              winner: target.winner,
              other: target.other,
              discardConfirmed: true,
              confirmedUnsaved,
            });
          }}
          onCancel={() => setPendingLeaveResolve(null)}
        />
      )}
      {validPendingKeep && (
        <div
          className="notice notice-warn"
          role="region"
          aria-label={`Confirm archiving ${validPendingKeep.other.name}`}
        >
          <p>
            <strong>Archive {validPendingKeep.other.name}?</strong> Keeping and
            opening <strong>{validPendingKeep.winner.name}</strong>.{" "}
            <strong>{validPendingKeep.other.name}</strong> moves to read-only{" "}
            <strong>Archived</strong> in All schedules (cannot be undone).
            {currentScheduleId === validPendingKeep.other.id &&
              " It also stops being the current schedule."}
            {validPendingKeep.winner.id !== openId &&
              (validPendingKeep.confirmedUnsaved || unsavedDrafts) &&
              ` Unsaved changes will be discarded (${validPendingKeep.confirmedUnsaved || unsavedDrafts}).`}
          </p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={applying}
              onClick={() => void confirmArchiveAndKeep(validPendingKeep)}
            >
              {applying ? "Archiving…" : "Archive & open winner"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={applying}
              onClick={() => setPendingArchiveKeep(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {validPendingCherry && (
        <div
          className="notice notice-warn"
          role="region"
          aria-label="Confirm change with warnings"
        >
          <p>
            <strong>
              Apply {positionWithSlot(validPendingCherry.targetRow)} (
              {assignmentName(validPendingCherry.sourceRow)}) to{" "}
              {validPendingCherry.direction === "b-to-a"
                ? "Draft A"
                : "Draft B"}
              ?
            </strong>{" "}
            Triggers:{" "}
            {validPendingCherry.warnings
              .map((w) => editorFindingLabel(w.code))
              .join(", ")}
            .
          </p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={applying}
              onClick={() =>
                void applyCherryPick(
                  validPendingCherry.direction,
                  validPendingCherry.targetRow,
                  validPendingCherry.sourceRow,
                  validPendingCherry,
                )
              }
            >
              Apply anyway
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={applying}
              onClick={() => setPendingCherry(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </ReviewDialog>
  );
}
