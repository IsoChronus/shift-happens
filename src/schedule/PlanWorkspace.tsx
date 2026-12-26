import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import {
  hasPageDraft,
  hasPendingLeave,
  hasPendingWrite,
  useWindowDraft,
  useWriteGuard,
} from "../hooks/useWindowDraft";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  Activity,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Link, useSearchParams } from "react-router";
import { CloseIcon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";
import { Finalization } from "../Finalization";
import { displayLocalDate } from "../lib/localDate";
import { setShellContext } from "../lib/shellStatus";
import { rememberedInspectorWidth } from "../lib/theme";
import { usePlanData } from "./usePlanData";
import { useInspectorLayout } from "./useInspectorLayout";
import { Confirmation, LoadError } from "../RecordControls";
import { CopyButton } from "../components/CopyPath";
import { ScheduleBoard } from "../ScheduleBoard";
import {
  ScheduleOutputActions,
  type OutputDialogKind,
} from "../ScheduleOutput";
import type { GenerationWarning } from "../lib/generation";
import type { TimeOfDay } from "../lib/employees";
import {
  rankCandidates,
  shownWarningIds,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { GapBar } from "../gap/GapBar";
import { useGapFocus } from "../gap/useGapFocus";
import { StampBar } from "../stamps/StampBar";
import { useStamps } from "../stamps/useStamps";
import { TypeItBar } from "../typeIt/TypeItBar";
import { useTypeIt } from "../typeIt/useTypeIt";
import { localMinutes, minutesClock } from "../lib/localTime";
import { timeOfDayOf } from "../lib/timeOfDay";
import { assignmentsInRange } from "../lib/board";
import { errorText, type Feedback } from "../lib/recordFeedback";
import { normalizedNote } from "../lib/text";
import { announce, announceFeedback, useAnnouncement } from "../lib/announce";
import {
  type Direction,
  type EditorAction,
  type EditorOutcome,
  type RemovedShift,
} from "../lib/scheduleEditor";
import {
  isNoteEdit,
  useAssignmentEdits,
  type EditCommand,
  type EditFeedback,
} from "./useAssignmentEdits";
import { useWorkspaceOperation, type IsCurrent } from "./useWorkspaceOperation";
import {
  canDeleteSchedule,
  deleteSchedule,
  planChoiceDetails,
  type Assignment,
  type CurrentSchedule,
  type Schedule,
} from "../lib/schedules";
import { AssignmentSheet } from "./AssignmentSheet";
import { AddShift } from "./AddShift";
import { callOffLeftOpen, forgetCalls, useCallMemory } from "../callOff/calls";
import { DockSplitter } from "./DockSplitter";
import { ConfirmAdd, ConfirmAssign, ConfirmRemove } from "./ConfirmEdit";
import { changedIds, type SavedEdit } from "./editSentence";
import { IssuesPanel, type IssueView } from "./IssuesPanel";
import { PlanLifecycleDialog, type Lifecycle } from "./PlanLifecycleDialog";
import { noteConflict, useNotesAutosave, useShiftNotes } from "./useShiftNotes";
import { PlanMenu, type PlanMenuExtras } from "./PlanMenu";
import { BoardTopBar } from "./BoardTopBar";
import { BoardViewMenu } from "./BoardViewMenu";
import { HoursBalanceDialog } from "./HoursBalance";
import { ResultBar } from "./ResultBar";
import type { ScheduleTool } from "./ScheduleTools";
import { AvailableBenchDrawer } from "./AvailableBenchDrawer";
import { isTypingTarget } from "../lib/dialogFocus";
import type { BoardFocus } from "./boardFocus";
import { useBoardFocus } from "./useBoardFocus";
import { useBoardPreferences, type BoardView } from "./useBoardPreferences";
import { usePlanShortcuts } from "./usePlanShortcuts";
import { usePinForNotes } from "./usePinForNotes";
import { useTitleFocus } from "./useTitleFocus";
import { useCurrentSelection } from "./useCurrentSelection";
import {
  affectedAssignments,
  provisionalCoverage,
  indexAssignmentIssues,
  settledFindings,
} from "../lib/validation";
import { causeNames, OPEN_SHIFTS_CAUSE, shiftProblems } from "./causes";
import {
  TimeMachineScrubber,
  type EditCheckpoint,
} from "./TimeMachineScrubber";
import { scheduleHours } from "../lib/schedulingPolicy";
import { useAssignFocus } from "./useAssignFocus";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { useIssueReview } from "./quickCovers";
import { useStableHandler } from "./useStableHandler";
import { useIssues } from "./useIssues";

/** `returnTo` for a shift that was opened from the review page. */
const REVIEW = "review";
const initialIssueView: IssueView = { isListed: false, page: 0 };

// Keep note keystrokes and unrelated inspector updates off the board.
// Event handlers still use the latest committed selection and revisions.
const Board = memo(ScheduleBoard);

function sheetTitle() {
  return document.getElementById("sheet-title");
}
/** The first of these shifts that is on screen. */
function firstCard(ids: Iterable<string>) {
  for (const id of ids) {
    const shift = CSS.escape(id);
    const card = document.querySelector<HTMLElement>(
      `button[data-board-key="shift-${shift}"], .handoff-shell button[data-shift="${shift}"]:enabled`,
    );
    if (card) return card;
  }
  return null;
}

const CallOff = lazy(() =>
  import("./CallOff").then((m) => ({ default: m.CallOff })),
);
const FairnessHistory = lazy(() =>
  import("./FairnessHistory").then((m) => ({ default: m.FairnessHistory })),
);
const RosterChanges = lazy(() =>
  import("./RosterChanges").then((m) => ({ default: m.RosterChanges })),
);
const ScheduleTools = lazy(() =>
  import("./ScheduleTools").then((m) => ({ default: m.ScheduleTools })),
);

/**
 * One open plan: unified Schedule Command Header, full-bleed staffing board,
 * and non-blocking Docked Right Inspector (Shift | Issues) on desktop with
 * responsive slide-over drawer fallback on narrower screens.
 */
export function PlanWorkspace({
  scheduleId,
  initial,
  initialOpenShifts,
  kind,
  current,
  schedules,
  scheduleList,
  generationWarnings,
  onPlansChanged,
  onEdited,
  onDeleted,
  onGenerate,
  onSwitch,
}: {
  scheduleId: string;
  /** The plan as listed, shown until its details load. */
  initial: Schedule | null;
  initialOpenShifts: number | null;
  /** Why this plan is open without an explicit choice, if it is. */
  kind: "current" | "most_recent" | null;
  current: CurrentSchedule | null;
  /** Draft and final plans, for switching. */
  schedules: readonly Schedule[];
  scheduleList: "unavailable" | "refreshing" | "ready";
  /** Warnings retained from the most recent generation run for this plan. */
  generationWarnings?: readonly GenerationWarning[] | undefined;
  onPlansChanged: () => void;
  onEdited: (schedule: Schedule) => void;
  /** The plan no longer exists; the workspace moves on to another. */
  onDeleted: (schedule: Schedule, feedback: Feedback) => void;
  onGenerate: () => void;
  onSwitch: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [callOff, setCallOff] = useState(() =>
    params.get("open") === "calloff"
      ? {
          shift: params.get("assignment") ?? "",
          absent: params.get("absent"),
          // Counts the requests. An open panel starts over for a new one.
          request: 0,
        }
      : !params.has("open") &&
          !params.has("assignment") &&
          callOffLeftOpen(scheduleId)
        ? { shift: "", absent: null, request: 0 }
        : null,
  );
  const [linkedAssignmentId] = useState(() => params.get("assignment"));
  const linked = useRef(linkedAssignmentId);
  /** The linked shift was just added: focus it once it is on the board. */
  const focusLinked = useRef(false);
  const focusAfterRender = useFocusAfterRender();
  const [selectedId, setSelectedId] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [hoverId, setHoverId] = useState("");
  const [chosenId, setChosenId] = useState("");
  function clearCandidate() {
    setChosenId("");
    setHoverId("");
  }
  const {
    drafts,
    noteDrafts,
    hasDraftNotes,
    updateDraft,
    reconcileNotes,
    discardNotes,
  } = useShiftNotes();
  const { busy, run: runOperation } = useWorkspaceOperation(
    scheduleId,
    selectedId,
  );
  const [feedback, setFeedback] = useState<EditFeedback | null>(null);
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);

  // Inspector mode: null (closed), "shift" (assignment editor), "issues", or "bench".
  const [inspectorMode, setInspectorMode] = useState<
    "shift" | "issues" | "bench" | null
  >(() => (linkedAssignmentId && callOff === null ? "shift" : null));
  const [sheetFor, setSheetFor] = useState<string | null>(linkedAssignmentId);
  const [stepContext, setStepContext] = useState<"open" | "issue" | "shift">(
    "shift",
  );
  const [issueView, setIssueView] = useState(initialIssueView);
  const [issuesFocus, setIssuesFocus] = useState<string | null>(null);
  /** The finding to go back to, or `REVIEW` for the review page. */
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [isSwapping, setSwapping] = useState(false);
  const [swapPreviewTarget, setSwapPreviewTarget] = useState<Assignment | null>(
    null,
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [checkpoints, setCheckpoints] = useState<readonly EditCheckpoint[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  /** The print preview was opened from the review, so closing it returns there. */
  const [printsReview, setPrintsReview] = useState(false);
  const [showChanges, setShowChanges] = useState<"final" | "published" | null>(
    null,
  );
  const [output, setOutput] = useState<OutputDialogKind | null>(null);
  const [dockWidth, setDockWidth] = useState<number | null>(
    rememberedInspectorWidth,
  );
  const [resizingDock, setResizingDock] = useState(false);
  const boardPrefs = useBoardPreferences(linkedAssignmentId !== null);
  /** The dialog opened from the top row, apart from the open schedule's own. */
  const [tool, setTool] = useState<ScheduleTool | "hours" | "analytics" | null>(
    null,
  );
  // Tools set `boardFocus` through its `setBoardFocus`. The board draws `focus`.
  const {
    focus,
    boardFocus,
    setBoardFocus,
    hasChanged,
    markChanged,
    clearChanged,
  } = useBoardFocus();
  /** The open shift whose board shows who can take it. */
  const [gapId, setGapId] = useState<string | null>(null);
  // The cause that is open in the issues panel. Another tool's stays.
  const lightCause = useCallback(
    (next: BoardFocus | null) =>
      setBoardFocus(
        (shown) => next ?? (shown?.source === "causes" ? null : shown),
      ),
    [setBoardFocus],
  );
  // Highlight the day selected inside the Free staff bench drawer.
  const lightBenchDate = useCallback(
    (date: string | null) =>
      setBoardFocus((shown) =>
        date
          ? { source: "bench", date }
          : shown?.source === "bench"
            ? null
            : shown,
      ),
    [setBoardFocus],
  );

  // Keep links from Rules through the initial roster read. The address is
  // cleared once this screen receives the request.
  const [staffLink, setStaffLink] = useState<{
    employeeId: string;
    date: string;
  } | null>(null);
  function requestCallOff(shift: string, absent: string | null) {
    setCallOff((previous) => ({
      shift,
      absent,
      request: (previous?.request ?? 0) + 1,
    }));
  }

  const { title, titleRef } = useTitleFocus();
  function headerFocusTarget() {
    return (
      title.current
        ?.closest("header")
        ?.querySelector<HTMLElement>(".ws-top-picker:not(:disabled)") ??
      title.current ??
      document.getElementById("page-title")
    );
  }
  const planData = usePlanData(
    scheduleId,
    startRefresh,
    receiveRows,
    scheduleList === "ready"
      ? schedules
      : scheduleList === "refreshing"
        ? null
        : undefined,
  );
  const {
    detail,
    loading,
    error,
    errorCode,
    currentRefresh: candidateRefresh,
  } = planData;
  // A rejected Compare edit can reveal that the board itself is out of date.
  // Local edits already update both versions in the same render.
  const [requestedRevision, setRequestedRevision] = useState<number>();
  if (
    scheduleList === "ready" &&
    initial &&
    detail &&
    !loading &&
    initial.revision > detail.schedule.revision &&
    initial.revision !== requestedRevision
  ) {
    setRequestedRevision(initial.revision);
    planData.reload();
  }
  // Keep the form (and the names it used) through a failed reload.
  const [adding, setAdding] = useState<
    | (Pick<NonNullable<typeof detail>, "schedule" | "roster"> & {
        date: string;
        employeeId: string;
      })
    | null
  >(null);
  const {
    pending,
    cancelPending,
    isSavingNote,
    noteSaving,
    notesOutdated,
    failedNotes,
    editFor,
    batchEdit,
    applyDominoChain,
    performSwap,
    replay,
    undoSteps,
    redoSteps,
    addFor,
    askRemove,
    remove,
    confirm,
  } = useAssignmentEdits({
    plan: detail,
    noteDrafts,
    runOperation,
    setFeedback,
    onSaved: applyEdit,
    onChanged: markChanged,
    onChainSaved: applySaved,
    onRemoved: applyRemoval,
    onAdvance: advanceAfterSave,
    onOutdated: planData.reload,
  });

  // ScheduleWorkspace has already asked about unsaved dialog edits. End
  // these dialogs before Call-off or Review hides the board that opened them.
  function dismissLinkedDialogs() {
    setTool(null);
    setShowChanges(null);
    setLifecycle(null);
    setAdding(null);
    setOutput(null);
    setPrintsReview(false);
    cancelPending();
  }
  const openParam = params.get("open");
  const [seenOpenParam, setSeenOpenParam] = useState<string | null>(null);
  if (openParam !== seenOpenParam) {
    setSeenOpenParam(openParam);
    if (openParam) {
      dismissLinkedDialogs();
      setReviewOpen(openParam === REVIEW);
    }
    if (openParam === "issues" || openParam === REVIEW) {
      setSheetFor(null);
      setReturnTo(null);
      setIssuesFocus(null);
      setIssueView(initialIssueView);
      setCallOff(null);
      setInspectorMode(openParam === "issues" ? "issues" : null);
    } else if (openParam === "staff") {
      const employeeId = params.get("employee");
      if (employeeId) {
        closeTools();
        boardPrefs.showView("employees");
        boardPrefs.setQuickFilter("all");
        boardPrefs.setHideEmpty(false);
        setStaffLink({ employeeId, date: params.get("start") ?? "" });
      }
    } else if (openParam === "calloff") {
      setInspectorMode(null);
      requestCallOff(params.get("assignment") ?? "", params.get("absent"));
    }
  }

  function startRefresh() {
    issues.reset();
    clearCandidate();
    cancelPending();
    // A late save on another screen can refresh the board mid-edit.
    // Keep the draft and its original revision for the normal stale check.
    setLifecycle((current) => (current?.kind === "details" ? current : null));
  }

  function receiveRows(assignments: readonly Assignment[]) {
    const linkedId = linked.current;
    const focus = focusLinked.current;
    linked.current = null;
    focusLinked.current = false;
    reconcileNotes(assignments);
    const linkedRow = assignments.find((r) => r.id === linkedId);
    if (linkedId && linkedRow) {
      setSelectedId(linkedId);
      if (linkedRow.open_shift) setStepContext("open");
      // Without a card for it, focus stays where the add dialog returned it.
      focusAfterRender(focus ? () => firstCard([linkedId]) : sheetTitle);
    } else {
      if (linkedId) {
        setSheetFor(null);
        setInspectorMode((mode) => (mode === "shift" ? null : mode));
        setFeedback({
          message: "The linked shift could not be found on this schedule.",
          failed: true,
          stale: false,
        });
      }
      if (selectedId && !assignments.some((r) => r.id === selectedId)) {
        setSelectedId("");
        if (sheetFor === selectedId) {
          setSheetFor(null);
          setInspectorMode((mode) => (mode === "shift" ? null : mode));
          focusAfterRender(
            () =>
              document.querySelector<HTMLButtonElement>(
                `button[data-unsaved-note="${CSS.escape(selectedId)}"]`,
              ) ?? title.current,
            true,
          );
        }
      }
    }
  }

  const rowIndex = detail?.roster.indexOf(selectedId) ?? -1;
  const row = detail?.roster.rows[rowIndex];

  // Redo returns to the same ID. Branches and history eviction remove IDs.
  const historyTotal =
    (detail?.history.undo_count ?? 0) + (detail?.history.redo_count ?? 0);
  if (detail && checkpoints.length) {
    const retained = checkpoints.flatMap((cp) => {
      const pos = detail.history.step_ids.indexOf(cp.id);
      return pos < 0 ? [] : [pos === cp.pos ? cp : { ...cp, pos }];
    });
    if (
      retained.length !== checkpoints.length ||
      retained.some((cp, i) => cp !== checkpoints[i])
    )
      setCheckpoints(retained);
  }
  if (historyOpen && detail && historyTotal === 0) {
    setHistoryOpen(false);
  }
  const hours = useMemo(
    () =>
      detail
        ? scheduleHours(detail.roster, detail.policy)
        : { people: [], totalOtMinutes: 0, workweekOf: () => null },
    [detail],
  );

  useWindowDraft(
    hasDraftNotes,
    "shift notes for " + (detail?.schedule.name ?? "this schedule"),
  );
  const shiftOpen =
    inspectorMode === "shift" && sheetFor !== null && row?.id === sheetFor;
  // Anything else that opens puts the question away. So does another view, a
  // move to other weeks and an answer, here or elsewhere.
  const asked = gapId && detail?.roster.get(gapId);
  const gapRow =
    asked &&
    asked.open_shift &&
    !asked.locked &&
    detail?.schedule.status === "draft" &&
    !detail.schedule.archived_at &&
    boardPrefs.view === "employees" &&
    boardFocus === null &&
    inspectorMode === null &&
    callOff === null &&
    !reviewOpen
      ? asked
      : null;
  if (gapId && detail && !gapRow) setGapId(null);
  const issueReview = useIssueReview(
    inspectorMode === "issues" || (shiftOpen && returnTo && returnTo !== REVIEW)
      ? candidateRefresh
      : null,
  );
  const {
    data: candidates,
    previous: previousCandidates,
    loading: candidateLoading,
    error: candidateError,
    outdated: candidateOutdated,
    reload: retryCandidates,
  } = useAssignmentCandidates(
    detail?.schedule,
    shiftOpen ? row : gapRow,
    candidateRefresh,
    {
      staffingRevision: detail?.staffingRevision,
      reviewed: issueReview.reviewed,
    },
  );
  const shownCandidates = candidates ?? previousCandidates;
  const candidateRead = useMemo(() => {
    if (!shownCandidates || !detail) return null;
    return {
      ...shownCandidates,
      candidates: shownCandidates.candidates.map((c) => ({
        ...c,
        display_name: detail.roster.label(c.employee_id, c.display_name),
      })),
    };
  }, [shownCandidates, detail]);
  // The one order for everyone who could take the shift in question.
  const rankedFor = shiftOpen ? row : gapRow;
  const ranked = useMemo(
    () =>
      candidateRead && rankedFor && detail
        ? rankCandidates(
            candidateRead.candidates.filter(
              (c) => c.employee_id !== rankedFor.assigned_employee_id,
            ),
            rankedFor,
            detail.roster,
            detail.policy,
          )
        : null,
    [candidateRead, rankedFor, detail],
  );
  const savedNotes = row?.notes ?? "";
  const notes =
    row && detail?.schedule.status === "draft" && !detail.schedule.archived_at
      ? (noteDrafts.get(row.id) ?? savedNotes)
      : savedNotes;

  const issues = useIssues(
    scheduleId,
    candidateRefresh !== null && detail ? detail.schedule.revision : null,
    reviewOpen || inspectorMode === "issues",
    detail?.roster.rows.length ?? 0,
    detail !== null && loading,
  );

  const issueDetails = indexAssignmentIssues(issues.result, issues.settled);
  const roster = detail?.roster;
  const names = useMemo(() => causeNames(roster), [roster]);
  const inspectedId = shiftOpen ? row?.id : undefined;
  const problems =
    inspectedId && issueDetails.get(inspectedId)?.openOnly === false
      ? shiftProblems(issues.result, issues.settled, inspectedId, names)
      : [];

  const openShifts = detail?.roster.openRows.length ?? initialOpenShifts;

  function pinSchedule() {
    if (!params.has("id") && !hasPendingLeave())
      setParams({ id: scheduleId }, { replace: true });
  }

  function planChanged() {
    pinSchedule();
    onPlansChanged();
  }

  const selection = useCurrentSelection(
    current?.setting_revision ?? null,
    (result, changed) => {
      setFeedback(result);
      if (changed) planChanged();
    },
  );

  const reload = useStableHandler(() => {
    cancelPending();
    setFeedback(null);
    planData.reload();
  });

  // Keep a filtered pool only while the selection belongs to it. The
  // unfiltered board already has the selected row index.
  const effectiveStepNoun =
    stepContext === "open" && row?.open_shift
      ? "open"
      : stepContext === "issue" && row && issueDetails.has(row.id)
        ? "issue"
        : "shift";
  const stepPool = !detail
    ? []
    : effectiveStepNoun === "open"
      ? detail.roster.openRows
      : effectiveStepNoun === "issue"
        ? detail.roster.rows.filter((r) => issueDetails.has(r.id))
        : detail.roster.rows;
  const stepIdx =
    stepPool === detail?.roster.rows
      ? rowIndex
      : stepPool.findIndex((r) => r.id === selectedId);

  const canStep = stepPool.length > 1 && stepIdx >= 0;
  function stepShift(delta: number) {
    if (!canStep) return;
    const nextIdx = (stepIdx + delta + stepPool.length) % stepPool.length;
    const target = stepPool[nextIdx];
    if (target) selectStep(target);
  }
  // Each step replaces the sheet. Keep focus on the button that was used.
  function stepFromSheet(delta: -1 | 1) {
    stepShift(delta);
    focusAfterRender(() => {
      const button = document.querySelector<HTMLButtonElement>(
        `.dock-stepper button:${delta < 0 ? "first" : "last"}-of-type`,
      );
      return button && !button.disabled ? button : sheetTitle();
    });
  }
  function selectStep(target: Assignment) {
    clearCandidate();
    setSwapping(false);
    setSelectedId(target.id);
    setSheetFor(target.id);
    setInspectorMode("shift");
  }
  function applyEdit(command: EditCommand, data: EditorOutcome) {
    if (command.kind === "add") {
      onEdited(data.schedule);
      // A new row changes the board's order. Reload, then show the shift.
      setAdding(null);
      clearCandidate();
      setReturnTo(reviewOpen ? REVIEW : null);
      setReviewOpen(false);
      setCallOff(null);
      linked.current = data.assignment.id;
      focusLinked.current = true;
      setSheetFor(data.assignment.id);
      setStepContext("shift");
      setInspectorMode("shift");
      planData.reloadRows(data, command.request.expected_schedule_revision);
      return;
    }
    applySaved([{ command, outcome: data }]);
    // A note can finish saving after the manager opened another shift.
    if (isNoteEdit(command) || stamps.saved(command, data)) return;
    setSelectedId(data.assignment.id);
    if (inspectorMode === "shift") setSheetFor(data.assignment.id);
    if (gapRow?.id === data.assignment.id) {
      // The question is answered. Go on at the shift, now in its row.
      focusAfterRender(() => firstCard([data.assignment.id]) ?? title.current);
      return;
    }
    // The edit can remove the button that made it.
    focusAfterRender(
      () =>
        sheetTitle() ??
        document.getElementById("issues-title") ??
        document.getElementById("bench-title") ??
        firstCard([data.assignment.id]),
      true,
    );
  }
  // Rebuild the roster once per operation. Each save keeps its own undo step.
  function applySaved(edits: readonly SavedEdit[]) {
    const last = edits.at(-1);
    if (!last) return;
    onEdited(last.outcome.schedule);
    // A replay can touch the same note several times. Only the final value
    // can retire text the manager has typed but hasn't saved yet.
    const notes = new Map<string, Pick<Assignment, "id" | "notes">>();
    for (const { command, outcome } of edits) {
      const { assignment, secondary_assignment } = outcome;
      if (isNoteEdit(command)) reconcileNotes([assignment], true);
      else if (command.kind === "replay") {
        notes.set(assignment.id, assignment);
        if (secondary_assignment)
          notes.set(secondary_assignment.id, secondary_assignment);
        for (const row of outcome.replay?.rebuild?.other_assignments ?? [])
          notes.set(row.id, row);
      }
    }
    if (notes.size) reconcileNotes([...notes.values()]);
    if (edits.some(({ command }) => !isNoteEdit(command))) clearCandidate();
    typeIt.saved(edits);
    planData.applyEdits(edits);
  }

  const applyCompared = useStableHandler((edit: SavedEdit) => {
    const { command, outcome } = edit;
    const id = outcome.schedule.id;
    if (id === scheduleId) {
      // Compare reads its own copy of each draft. Only patch the board if
      // it still shows the revision the edit was based on.
      if (
        candidateRefresh !== null &&
        command.kind === "edit" &&
        detail?.schedule.revision ===
          command.request.expected_schedule_revision &&
        detail.roster.get(command.request.assignment_id)?.revision ===
          command.request.expected_assignment_revision
      ) {
        cancelPending();
        setFeedback(null);
        markChanged(changedIds(outcome));
        applySaved([edit]);
        pinSchedule();
        return;
      }
      reload();
    } else if (detail?.roster.neighborWindows.has(id)) {
      planData.reloadNeighbors();
    }
    planChanged();
  });

  function applyRemoval(data: RemovedShift) {
    const removed = data.assignment_id;
    clearChanged();
    onEdited(data.schedule);
    clearCandidate();
    // A removed shift cannot be opened again, so its unsaved note goes too.
    updateDraft(removed);
    setSelectedId((id) => (id === removed ? "" : id));
    // The shift can be removed from the board while another one is open.
    if (sheetFor === removed) {
      setSheetFor(null);
      setInspectorMode((mode) => (mode === "shift" ? null : mode));
    }
    focusAfterRender(() => sheetTitle() ?? title.current, true);
    planData.reloadRows(data);
  }

  async function advanceAfterSave(isCurrent: IsCurrent) {
    // A saved edit can resolve other findings, too. Only step to a remaining issue.
    if (effectiveStepNoun === "issue") {
      const updated = await issues.run();
      if (updated && detail && rowIndex >= 0 && isCurrent()) {
        const settled = settledFindings(updated, issues.accepts.accepted);
        const remaining = new Set(
          updated.findings
            .filter(({ id }) => !settled.has(id))
            .flatMap(affectedAssignments),
        );
        // Newly flagged shifts aren't in the old filtered pool. Edits
        // preserve the order and IDs of the full schedule.
        const rows = detail.roster.rows;
        for (let offset = 1; offset < rows.length; offset++) {
          const next = rows[(rowIndex + offset) % rows.length];
          if (next && remaining.has(next.id)) {
            selectStep(next);
            break;
          }
        }
      }
    } else stepShift(1);
    // The pressed button is gone now, with its sheet or with the candidate.
    focusAfterRender(sheetTitle, true);
  }

  function edit(action: EditorAction) {
    if (!row) return;
    editFor(row, action);
  }

  async function previewDelete(target: Schedule) {
    await runOperation(async (isCurrent) => {
      setFeedback(null);
      try {
        const result = await deleteSchedule(target.id, target.revision, false);
        if (!isCurrent()) return;
        if (result.status === "requires_confirmation")
          setLifecycle({
            kind: "delete",
            schedule: target,
            preview: result.data,
          });
        else
          setFeedback(
            "error" in result
              ? {
                  message: result.error.message,
                  stale: result.status === "stale_revision",
                  failed: true,
                }
              : {
                  message: "Reload this schedule before deleting it.",
                  stale: true,
                  failed: true,
                },
          );
      } catch (e) {
        if (isCurrent())
          setFeedback({ message: errorText(e), stale: false, failed: true });
      }
    });
  }

  const isReviewing =
    reviewOpen &&
    detail?.schedule.status === "draft" &&
    !detail.schedule.archived_at;
  if (
    !loading &&
    detail &&
    (detail.schedule.archived_at || detail.schedule.status !== "draft")
  ) {
    if (reviewOpen) setReviewOpen(false);
    if (returnTo === REVIEW) setReturnTo(null);
  }
  if (callOff && !loading && detail?.schedule.archived_at) {
    setCallOff(null);
    setFeedback({
      message: "Call-offs are unavailable on archived schedules.",
      stale: false,
      failed: true,
    });
  }
  const callOffOpen =
    callOff !== null && detail !== null && !detail.schedule.archived_at;
  const otherTool =
    inspectorMode !== null ||
    callOff !== null ||
    reviewOpen ||
    gapRow !== null ||
    adding !== null ||
    lifecycle !== null ||
    output !== null ||
    showChanges !== null ||
    tool !== null;
  const typeIt = useTypeIt({
    scheduleId,
    isLoaded: detail !== null,
    offered:
      detail !== null &&
      detail.roster.rows.length > 0 &&
      !isReviewing &&
      !callOffOpen,
    interrupted: otherTool,
    onStart: closeTools,
    focusAfterRender,
    title,
  });
  const { applyingBatch } = typeIt.batch;
  const paused =
    loading ||
    pending !== null ||
    lifecycle !== null ||
    issues.accepts.isAccepting;
  // A note saving by itself must not take focus or a click from the top row,
  // so its buttons stay enabled then. See holdForNote.
  const barDisabled = paused || (busy && !noteSaving) || applyingBatch;
  const disabled = busy || barDisabled;
  const canReloadNeighbors =
    !disabled && !selection.busy && scheduleList !== "refreshing";
  const reloadNeighbors = useStableHandler(() => {
    if (!canReloadNeighbors || hasPendingLeave()) return;
    planChanged();
    planData.reloadNeighbors();
  });
  const onReloadNeighbors = canReloadNeighbors ? reloadNeighbors : null;
  // Keep a batch together through the checks between writes. A new warning
  // needs an answer before the batch can continue, so release the leave prompt.
  useWriteGuard(
    busy || (applyingBatch && !pending),
    "changes to " + (detail?.schedule.name ?? "this schedule"),
    feedback?.failed || feedback?.needsAttention || pending !== null,
  );
  // Undoing a warning decision has to recover its note after the decision is gone.
  useWriteGuard(
    issues.accepts.isAccepting,
    "warning decisions",
    !!issues.accepts.acceptError || issues.outdated,
  );
  const readOnly =
    !detail ||
    detail.schedule.status !== "draft" ||
    detail.schedule.archived_at !== null;
  const [reviewNoteId, setReviewNoteId] = useState<string | null>(null);
  const unavailableNotes =
    hasDraftNotes && !loading
      ? [...drafts].filter(([id]) => readOnly || !detail?.roster.get(id))
      : [];
  const unavailableNote = unavailableNotes.find(([id]) => id === reviewNoteId);
  if (reviewNoteId && !unavailableNote) setReviewNoteId(null);
  function openExtraShift(date?: string, employeeId = "") {
    if (readOnly || loading) return;
    setFeedback(null);
    setAdding({
      schedule: detail.schedule,
      roster: detail.roster,
      date: date ?? row?.schedule_date ?? detail.schedule.start_date,
      employeeId,
    });
  }
  useWindowDraft(
    // Only a schedule that can no longer change has no field for the note.
    issues.hasNote && (!detail || !readOnly),
    "warning notes for " + (detail?.schedule.name ?? "this schedule"),
  );
  const { leaveNote, saveWaitingNote } = useNotesAutosave({
    noteDrafts: drafts,
    roster: detail?.roster,
    paused: readOnly || disabled || notesOutdated,
    onSave: (target, text) =>
      editFor(target, { kind: "note", notes: text || null }),
  });
  const { moves, pick, chain, isChosen, preview, assignFocus } = useAssignFocus(
    {
      row: shiftOpen ? row : null,
      ranked,
      candidateRead: candidates,
      roster: detail?.roster,
      policy: detail?.policy,
      chosenId,
      hoverId,
      swapPreviewTarget,
      isSwapping,
      changed: focus?.changed,
    },
  );
  // A link can request Issues before the roster has loaded. Wait for its
  // actual size before showing the manual-check prompt or opening a modal.
  const issuesOpen = inspectorMode === "issues" && detail !== null;
  const benchOpen =
    inspectorMode === "bench" &&
    detail !== null &&
    !detail.schedule.archived_at;
  const canShowTimeline =
    !readOnly && !isReviewing && !callOffOpen && historyTotal > 0;
  const timelineVisible = historyOpen && canShowTimeline;
  useCallMemory(scheduleId, detail?.roster, callOffOpen);

  // ScheduleBoard draws its grid under this condition too, and the styles size
  // the workspace around the grid.
  const hasGrid =
    detail !== null &&
    detail.roster.rows.length > 0 &&
    (boardPrefs.view === "employees" || boardPrefs.view === "positions");

  const { isDocked, dockedOpen, sheetOpen, inspector, issuesButton } =
    useInspectorLayout({
      shiftOpen,
      issuesOpen,
      benchOpen,
      issuesFocus,
      candidateId: isChosen && pick ? pick.employeeId : "",
      returnTo,
    });

  const plan = detail?.schedule ?? initial;
  const planDetails = useMemo(() => planChoiceDetails(schedules), [schedules]);
  const planDetail = planDetails.get(scheduleId);
  const final =
    plan !== null && plan.status === "final" && plan.archived_at === null;
  const isCurrent =
    current?.kind === "current" && current.schedule.id === scheduleId;

  // Publish active schedule context to the bottom Workspace Status Rail.
  useEffect(() => {
    if (!plan) {
      setShellContext(null);
      return;
    }
    const dates = `${displayLocalDate(plan.start_date)} – ${displayLocalDate(plan.end_date)}`;
    const badge =
      openShifts === null
        ? undefined
        : openShifts > 0
          ? `${openShifts} open`
          : plan.status === "final"
            ? "Final"
            : "All filled";
    const badgeTone =
      openShifts !== null && openShifts > 0
        ? "warn"
        : plan.status === "final"
          ? "ok"
          : "neutral";
    setShellContext({
      label: plan.name,
      detail: `${dates} · ${boardPrefs.horizon.toUpperCase()}`,
      badge,
      tone: badgeTone,
    });
  }, [plan, openShifts, boardPrefs.horizon]);
  // Clear only on exit so an unrelated edit can keep the same footer.
  useEffect(() => () => setShellContext(null), []);

  // The shortcut or top row button to run once a note has saved.
  const afterNote = useRef<Direction | "print" | HTMLButtonElement | null>(
    null,
  );
  function stepHistory(direction: Direction) {
    if (barDisabled || readOnly || !detail || isReviewing) return;
    // A note not saved yet is the newest edit. Save it first. Otherwise this
    // would undo an older edit, and saving the note would then clear Redo.
    if (busy || saveWaitingNote()) {
      afterNote.current = direction;
      return;
    }
    replay(detail.history[direction]);
  }
  const undo = useStableHandler(() => stepHistory("undo"));
  const redo = useStableHandler(() => stepHistory("redo"));
  function printReview() {
    setReviewOpen(false);
    setPrintsReview(true);
    setOutput("print");
  }
  function printPlan() {
    if (barDisabled || !detail || (isReviewing && hasPendingWrite())) return;
    if (busy || saveWaitingNote()) afterNote.current = "print";
    else if (isReviewing) printReview();
    else setOutput("print");
  }
  function changedCard() {
    return shiftOpen && !isDocked
      ? sheetTitle()
      : firstCard(focus?.changed ?? []);
  }
  /** The result bar's Undo takes back what its message reports, also while a
   * newer note waits to be saved. */
  function undoReported(steps: number) {
    undoSteps(steps);
    // The pressed button goes away. Continue at the shift it changed.
    focusAfterRender(() => changedCard() ?? title.current, true);
  }
  /** Finalize, Print and the rest need the saved note, so their click waits. */
  function holdForNote(event: MouseEvent<HTMLElement>) {
    const button =
      busy && noteSaving && event.target instanceof Element
        ? event.target.closest("button")
        : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    afterNote.current = button;
  }
  const runAfterNote = useEffectEvent(() => {
    const next = afterNote.current;
    afterNote.current = null;
    // If the note did not save, leave its message up and change nothing else.
    if (!next || (feedback?.failed && feedback.note)) return;
    if (next === "print") printPlan();
    else if (typeof next === "string") stepHistory(next);
    else next.click();
  });
  useEffect(() => {
    if (!busy) runAfterNote();
  }, [busy]);

  function selectInspectorTab(mode: "shift" | "issues" | "bench") {
    setCallOff(null);
    if (mode === "shift") {
      if (!row) return;
      setSheetFor(row.id);
      // In the new layout the tabs go away once the shift is open.
      focusAfterRender(sheetTitle, true);
    } else if (mode === "issues") {
      clearCandidate();
      if (returnTo) {
        setIssuesFocus(returnTo);
        setReturnTo(null);
      }
      if (issues.status === "idle") void issues.run();
    } else {
      clearCandidate();
      setReturnTo(null);
    }
    setInspectorMode(mode);
  }
  const inspectorTabOrder = useMemo<readonly ("shift" | "issues" | "bench")[]>(
    () =>
      detail && !detail.schedule.archived_at
        ? ["shift", "issues", "bench"]
        : ["shift", "issues"],
    [detail],
  );
  const onInspectorKey = useTablistKeys(
    inspectorTabOrder,
    inspectorMode ?? "issues",
    selectInspectorTab,
  );
  const inspectorTabsId = useId();

  const changeIssueView = useCallback((view: IssueView) => {
    setIssueView(view);
    setIssuesFocus(null);
  }, []);

  function showIssues(cause?: string) {
    clearCandidate();
    setCallOff(null);
    setReturnTo(null);
    setIssuesFocus(null);
    setIssueView({ ...initialIssueView, cause });
    setInspectorMode("issues");
    if (issues.status === "idle") void issues.run();
  }
  /** The review takes the place of the board. */
  function openReview() {
    clearCandidate();
    setCallOff(null);
    setReturnTo(null);
    setSheetFor(null);
    setInspectorMode(null);
    setFeedback(null);
    setReviewOpen(true);
    if (
      issues.status === "idle" ||
      (issues.status === "failed" && !issues.outdated)
    )
      void issues.run();
  }
  function changeOutput(next: OutputDialogKind | null) {
    setOutput(next);
    if (next || !printsReview) return;
    setPrintsReview(false);
    setReviewOpen(true);
  }
  function toggleIssues() {
    if (isDocked && inspectorMode === "issues") closeInspector();
    else showIssues();
  }

  /** Makes room for a tool that uses the board. */
  function closeTools() {
    clearCandidate();
    setCallOff(null);
    setReviewOpen(false);
    setHistoryOpen(false);
    setReturnTo(null);
    setSheetFor(null);
    setInspectorMode(null);
    setBoardFocus(null);
    setGapId(null);
  }
  function openCallOff(shift = "", absent: string | null = null) {
    setFeedback(null);
    setReviewOpen(false);
    setInspectorMode(null);
    requestCallOff(shift, absent);
  }
  function changeView(view: BoardView) {
    setCallOff(null);
    boardPrefs.setView(view);
  }
  function closeCallOff() {
    forgetCalls(scheduleId);
    setCallOff(null);
    // The board was hidden, so go on at the button that opens this.
    focusAfterRender(
      () =>
        document.querySelector<HTMLElement>("[data-call-off]") ??
        headerFocusTarget(),
      true,
    );
  }

  function openShift(
    item: Assignment,
    fromIssuesKey: string | null = null,
    employeeId?: string,
    isSwap = false,
  ) {
    // Opening another shift would drop the result of a save that is running.
    if (busy) return;
    setCallOff(null);
    setReviewOpen(false);
    setSwapping(isSwap);
    setHoverId("");
    setChosenId(employeeId ?? "");
    setReturnTo(fromIssuesKey);
    setStepContext(
      fromIssuesKey
        ? "issue"
        : item.open_shift
          ? "open"
          : issueDetails.has(item.id)
            ? "issue"
            : "shift",
    );
    // An explicit jump can wrap to the same shift after manual paging.
    setFocusRequest((request) => request + 1);
    setSelectedId(item.id);
    setSheetFor(item.id);
    setInspectorMode("shift");
    boardPrefs.showShifts();
  }

  function openFromIssues(
    focusKey: string,
    assignmentId: string,
    employeeId?: string,
    isSwap?: boolean,
  ) {
    const target = detail?.roster.get(assignmentId);
    if (!target || busy) return;
    openShift(target, focusKey, employeeId, isSwap);
    // The pressed button goes away with the list it was in.
    focusAfterRender(sheetTitle, true);
    // From the open shifts, Next and Assign & next stay with open shifts.
    if (target.open_shift && !focusKey.startsWith("minimum:"))
      setStepContext("open");
  }

  function jumpToIssue(
    kind: "error" | "warning" | "any" | "open",
    fromIssuesKey: string | null = null,
  ) {
    if (!detail || busy) return;
    const matches = (item: Assignment) =>
      kind === "any"
        ? issueDetails.has(item.id) || item.open_shift
        : kind === "open"
          ? item.open_shift
          : issueDetails.get(item.id)?.severity === kind;
    // Continue past the selected shift even after its finding was resolved.
    const start = rowIndex + 1;
    const { rows } = detail.roster;
    for (let i = 0; i < rows.length; i++) {
      const target = rows[(start + i) % rows.length];
      if (!target || !matches(target)) continue;
      openShift(target, fromIssuesKey);
      if (kind !== "any") setStepContext(kind === "open" ? "open" : "issue");
      return;
    }
    // No shift matches, so list what was asked for.
    showIssues(kind === "open" ? OPEN_SHIFTS_CAUSE : undefined);
  }
  // A link to a shift of the schedule that is already open, for example from
  // Compare drafts. ScheduleWorkspace then takes the shift out of the address.
  const linkParam = openParam === null ? params.get("assignment") : null;
  const [seenLink, setSeenLink] = useState(linkParam);
  const [waitingLink, setWaitingLink] = useState<string | null>(null);
  if (linkParam !== seenLink) {
    setSeenLink(linkParam);
    if (linkParam) {
      dismissLinkedDialogs();
      setWaitingLink(linkParam);
    }
  }
  // Compare may have just requested a newer revision containing this shift.
  if (waitingLink && openParam) setWaitingLink(null);
  else if (waitingLink && detail && !loading && !busy) {
    setWaitingLink(null);
    const target = detail.roster.get(waitingLink);
    if (target) openShift(target);
    else
      setFeedback({
        message: "The linked shift could not be found on this schedule.",
        failed: true,
        stale: false,
      });
  }
  // Clearing a one-time link puts focus back on main. Wait until both the
  // address and board have settled. Leave focus alone if the user moved on.
  const linkedPanel = useRef<"issues" | "shift" | null>(null);
  useEffect(() => {
    if (openParam || linkParam) {
      linkedPanel.current = linkParam
        ? "shift"
        : openParam === "issues"
          ? "issues"
          : null;
      return;
    }
    if (loading || waitingLink || !linkedPanel.current) return;
    const panel = linkedPanel.current;
    linkedPanel.current = null;
    const active = document.activeElement;
    if (
      !isDocked ||
      panel !== inspectorMode ||
      (active && active !== document.body && active.tagName !== "MAIN")
    )
      return;
    (panel === "shift"
      ? sheetTitle()
      : document.getElementById("issues-title")
    )?.focus();
  }, [openParam, linkParam, loading, waitingLink, isDocked, inspectorMode]);
  /** What stands against them was on screen, so it is not asked about again. */
  function assignShown(
    target: Assignment,
    { employeeId, candidate }: RankedCandidate,
    openNext = false,
  ) {
    editFor(
      target,
      { kind: "assign", employee_id: employeeId },
      openNext,
      shownWarningIds(candidate),
    );
  }

  function closeInspector() {
    clearCandidate();
    if (callOffOpen) {
      closeCallOff();
      return;
    }
    if (returnTo === REVIEW) {
      openReview();
      return;
    }
    if (returnTo) {
      setIssuesFocus(returnTo);
      setReturnTo(null);
      setInspectorMode("issues");
      return;
    }
    const hadFocus = inspector.current?.contains(document.activeElement);
    setSheetFor(null);
    setInspectorMode(null);
    // The button that opened it can be gone, as with the bar of the gap view.
    if (shiftOpen && selectedId)
      focusAfterRender(
        () => firstCard([selectedId]) ?? headerFocusTarget(),
        true,
      );
    else if (hadFocus)
      focusAfterRender(
        () => (issuesOpen ? issuesButton.current : null) ?? headerFocusTarget(),
        true,
      );
  }

  /** Unconditionally closes the docked right inspector (used by dock close button). */
  function dismissInspector() {
    clearCandidate();
    const hadFocus = inspector.current?.contains(document.activeElement);
    setReturnTo(null);
    setSheetFor(null);
    setInspectorMode(null);
    if (shiftOpen && selectedId)
      focusAfterRender(
        () => firstCard([selectedId]) ?? headerFocusTarget(),
        true,
      );
    else if (hadFocus)
      focusAfterRender(
        () => (issuesOpen ? issuesButton.current : null) ?? headerFocusTarget(),
        true,
      );
  }

  const stampsBoard =
    readOnly ||
    isReviewing ||
    callOffOpen ||
    boardPrefs.view !== "employees" ||
    (!hasGrid && detail.roster.rows.length > 0)
      ? null
      : "new";
  usePinForNotes(
    issues.hasNote ||
      issues.accepts.isAccepting ||
      hasDraftNotes ||
      typeIt.stagedCount > 0,
    pinSchedule,
  );
  const stamps = useStamps({
    plan: detail,
    board: stampsBoard,
    interrupted: otherTool || typeIt.isOpen,
    busy: disabled,
    refresh: candidateRefresh,
    boardFocus,
    setBoardFocus,
    setFeedback,
    focusAfterRender,
    title,
    onStart: () => {
      typeIt.end();
      closeTools();
    },
    onShowDay: () => setFocusRequest((request) => request + 1),
    onPlace: (shift, employeeId, shown) =>
      editFor(shift, { kind: "assign", employee_id: employeeId }, false, shown),
  });
  const toggleStamps = useStableHandler(() => stamps.toggle());

  function openTimeline() {
    typeIt.end();
    if (stamps.isOn) stamps.finish();
    setGapId(null);
    setHistoryOpen(true);
  }

  function closeTimeline() {
    setHistoryOpen(false);
    focusAfterRender(
      () =>
        document.querySelector<HTMLElement>("[data-timeline-toggle]") ??
        document.querySelector<HTMLElement>(".ws-top-history-list") ??
        headerFocusTarget(),
      true,
    );
  }

  usePlanShortcuts({
    canDismiss:
      typeIt.isOpen ||
      stamps.isOn ||
      timelineVisible ||
      ((callOffOpen || (isDocked && !!inspectorMode)) && !busy),
    closeInspector: typeIt.isOpen
      ? typeIt.leave
      : stamps.isOn
        ? stamps.finish
        : timelineVisible
          ? closeTimeline
          : closeInspector,
    clearResult: gapRow
      ? stopAsking
      : !isReviewing && (hasChanged || feedback)
        ? () => {
            clearChanged();
            setFeedback(null);
          }
        : null,
    undoInSheet: shiftOpen && !isDocked,
    print: printPlan,
    undo,
    redo,
  });

  const openHours = useCallback(() => setTool("hours"), []);
  const openAnalytics = useCallback(() => setTool("analytics"), []);
  const toggleHistory = useStableHandler(() => {
    setHistoryOpen((open) => {
      if (!open) {
        typeIt.end();
        stamps.finish();
        setGapId(null);
      }
      return !open;
    });
  });
  const toggleBench = useStableHandler(() => {
    // F also works inside the panel that it replaces or closes.
    if (inspector.current?.contains(document.activeElement))
      focusAfterRender(
        () => document.getElementById("bench-title") ?? headerFocusTarget(),
        true,
      );
    setCallOff(null);
    clearCandidate();
    setReturnTo(null);
    setInspectorMode((mode) => (mode === "bench" ? null : "bench"));
  });
  const closeBench = useCallback(() => {
    setInspectorMode(null);
  }, []);
  const inspectShift = useStableHandler(
    (item: Assignment, employeeId?: string) =>
      openShift(item, null, employeeId),
  );
  const quickAssign = useStableHandler((item: Assignment, employeeId: string) =>
    editFor(item, { kind: "assign", employee_id: employeeId }),
  );

  const [recentLog, setRecentLog] = useState<
    readonly { action: string; time: string }[]
  >([]);
  // The Add shift dialog and the modal Issues and Free staff drawers cover the
  // result bar, so they show and announce the message themselves.
  const feedbackInPanel =
    adding !== null || ((benchOpen || issuesOpen) && !isDocked);

  // Record every non-error board feedback message into the session Undo history log
  const lastLoggedRef = useRef<EditFeedback | null>(null);
  useEffect(() => {
    if (!feedback || feedback.failed || !feedback.message) return;
    if (feedback === lastLoggedRef.current) return;
    lastLoggedRef.current = feedback;
    const time = minutesClock(localMinutes()).replace(":", "");
    setRecentLog((prev) =>
      [{ action: feedback.message, time }, ...prev].slice(0, 12),
    );
  }, [feedback]);

  // Announce each new message once. A panel that shows the message also
  // announces it, and the details dialog does the same for its own errors; the
  // result bar only shows it.
  const announcedFeedback = useRef<EditFeedback | null>(null);
  useEffect(() => {
    if (!feedback || announcedFeedback.current === feedback) return;
    announcedFeedback.current = feedback;
    const shownElsewhere =
      feedbackInPanel || (lifecycle?.kind === "details" && feedback.failed);
    if (shownElsewhere) return;
    announceFeedback(feedback);
    if (feedback.then) announce(feedback.then);
  }, [feedback, feedbackInPanel, lifecycle]);

  // The shift sheet covers the board in a narrow window and holds the bar then.
  const barInSheet = shiftOpen && !isDocked;
  const feedbackHeading = () =>
    barInSheet ? sheetTitle() : headerFocusTarget();
  const dismissFeedback = useCallback(() => setFeedback(null), [setFeedback]);
  const resultBar = feedback && (
    <ResultBar
      feedback={feedback}
      then={stamps.isOn ? feedback.then : undefined}
      inSheet={barInSheet}
      hidden={feedbackInPanel}
      busy={disabled}
      canUndo={
        !readOnly &&
        detail.history.undo !== null &&
        (feedback.undoSteps ?? 0) <= detail.history.undo_count
      }
      onUndo={undoReported}
      onReload={() => {
        reload();
        onPlansChanged();
        focusAfterRender(feedbackHeading, true);
      }}
      onTimeout={dismissFeedback}
      onDismiss={() => {
        dismissFeedback();
        focusAfterRender(feedbackHeading, true);
      }}
    />
  );

  // Toggle Available Bench inspector tab with single key 'F'
  const canOpenBench = detail !== null && !detail.schedule.archived_at;
  useEffect(() => {
    if (!canOpenBench || disabled || isReviewing || callOffOpen) return;
    function onKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        isTypingTarget(e.target) ||
        (e.target instanceof Element && e.target.closest(".ws-tool-bar")) ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      if (e.key.toLowerCase() === "f" && !e.shiftKey) {
        e.preventDefault();
        toggleBench();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canOpenBench, disabled, isReviewing, callOffOpen, toggleBench]);

  const result = issues.result;
  const { toFix = 0, toCheck = 0, open: openLeft = 0 } = issues.counts ?? {};
  const issuesLeft = toFix + toCheck + openLeft;
  function commandBar(finalizeButton: ReactNode) {
    if (!plan || callOffOpen) return null;
    const menu = (extras?: PlanMenuExtras) => (
      <PlanMenu
        schedule={plan}
        extras={extras}
        isCurrent={isCurrent}
        canToggleCurrent={current !== null}
        canDelete={detail !== null && canDeleteSchedule(detail.schedule)}
        disabled={barDisabled || selection.busy || !detail}
        onGenerate={onGenerate}
        onRebuild={() => setParams({ open: "generate", id: scheduleId })}
        onSetCurrent={() => selection.set(scheduleId)}
        onClearCurrent={selection.clear}
        onChanges={setShowChanges}
        onAddShift={() => openExtraShift()}
        onDetails={() => {
          setFeedback(null);
          setLifecycle({ kind: "details", schedule: plan });
        }}
        onArchive={() => setLifecycle({ kind: "archive", schedule: plan })}
        onDelete={() => void previewDelete(plan)}
      />
    );
    const reopenButton = final && (
      <button
        type="button"
        className="btn btn-sm"
        disabled={barDisabled || !detail}
        onClick={() => setLifecycle({ kind: "reopen", schedule: plan })}
      >
        Reopen as draft…
      </button>
    );
    const outputActions = detail && (
      <ScheduleOutputActions
        unsavedNotes={noteDrafts.size}
        schedule={plan}
        roster={detail.roster}
        onReload={() => {
          setOutput(null);
          setPrintsReview(false);
          reload();
          onPlansChanged();
        }}
        weekStart={detail.policy.workweekStart}
        disabled={barDisabled}
        open={output}
        onOpenChange={changeOutput}
        compact={!final}
        dialogsOnly
        primary={final ? "print" : undefined}
      />
    );
    return (
      <BoardTopBar
        ref={titleRef}
        plan={plan}
        schedules={schedules}
        details={planDetails}
        currentId={current?.kind === "current" ? current.schedule.id : null}
        kind={kind}
        onSwitch={onSwitch}
        onGenerate={onGenerate}
        onImport={applyingBatch ? undefined : () => setTool("import")}
        view={
          detail ? { value: boardPrefs.view, onChange: changeView } : undefined
        }
        viewMenu={
          detail &&
          (boardPrefs.view === "employees" ||
            boardPrefs.view === "positions") ? (
            <BoardViewMenu
              preferences={boardPrefs}
              stamping={stamps.isOn}
              onToggleStamps={stampsBoard ? toggleStamps : undefined}
            />
          ) : undefined
        }
        history={
          detail && !readOnly
            ? {
                state: detail.history,
                recentLog,
                disabled: barDisabled,
                undo,
                redo,
                onOpenTimeline: canShowTimeline ? openTimeline : undefined,
              }
            : undefined
        }
        callOff={
          detail && !detail.schedule.archived_at
            ? {
                open: callOffOpen,
                onClick: toggleCallOffFromBoard,
              }
            : undefined
        }
        status={{
          ref: issuesButton,
          openCount: openShifts,
          isEmpty: detail?.roster.rows.length === 0,
          check: issues.status,
          counts: issues.counts,
          result,
          disabled: !detail || loading || applyingBatch,
          isDocked,
          issuesOpen,
          onNextOpen: () => jumpToIssue("open"),
          onIssues: toggleIssues,
        }}
        onClickCapture={holdForNote}
      >
        {reopenButton}
        {final && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={barDisabled || !detail}
            aria-keyshortcuts="Control+P"
            onClick={() => setOutput("print")}
          >
            Print…
          </button>
        )}
        {finalizeButton}
        {menu({
          onPrint: () => setOutput("print"),
          onExport: () => setOutput("export"),
          onPhone: () => setOutput("phone"),
          onFreeStaff: canOpenBench ? toggleBench : undefined,
          onHoursBalance: openHours,
          onCompare: () => setTool("compare"),
          onCopyWeek: () => setTool("copy"),
        })}
        {outputActions}
      </BoardTopBar>
    );
  }

  const issuesContent = issuesOpen && (
    <IssuesPanel
      review={issueReview}
      schedule={detail?.schedule ?? null}
      roster={detail?.roster}
      policy={detail?.policy}
      returnFocus={issuesFocus}
      view={issueView}
      onViewChange={changeIssueView}
      docked
      canClose={false}
      issues={issues}
      onBoardFocus={lightCause}
      onOpenAssignment={openFromIssues}
      onQuickAssign={!readOnly ? quickAssign : undefined}
      disabled={disabled}
      feedback={isDocked ? null : feedback}
      busy={busy}
      onReload={reload}
      onClose={dismissInspector}
    />
  );

  const shiftContent = shiftOpen && row && detail && (
    <AssignmentSheet
      key={row.id}
      row={row}
      staffingRevision={detail.staffingRevision}
      isSwapping={isSwapping}
      onSwapping={setSwapping}
      problems={problems}
      savedNotes={savedNotes}
      readOnly={readOnly}
      disabled={disabled}
      busy={busy}
      candidateRead={candidateRead}
      candidateLoading={candidateLoading}
      candidateError={candidateError}
      candidateOutdated={candidateOutdated}
      retryCandidates={retryCandidates}
      ranked={ranked}
      moves={moves}
      pick={pick}
      chain={chain}
      isChosen={isChosen}
      onPick={(id) => {
        setHoverId("");
        setChosenId(id);
      }}
      onPreview={setHoverId}
      onAssign={(person, openNext) => assignShown(row, person, openNext)}
      onCallOff={
        detail.schedule.archived_at
          ? undefined
          : () => openCallOff(row.id, row.assigned_employee_id)
      }
      onNextOpen={
        detail.roster.openRows.length
          ? () => {
              // Keeps the way back to the review or the checks.
              jumpToIssue("open", returnTo);
              focusAfterRender(sheetTitle, true);
            }
          : undefined
      }
      roster={detail.roster}
      policy={detail.policy}
      notes={notes}
      notesDisabled={barDisabled}
      onNotesChange={(text) =>
        updateDraft(
          row.id,
          // While a note saves, the saved text is about to change.
          normalizedNote(text) === normalizedNote(savedNotes) &&
            !isSavingNote(row.id)
            ? undefined
            : { text, row },
        )
      }
      onNotesBlur={(to) => leaveNote(row.id, to)}
      resultBar={barInSheet ? resultBar : null}
      noteFailed={failedNotes.get(row.id) === notes}
      notesOutdated={notesOutdated}
      reloadOffered={!!feedback?.stale && !!feedback.failed}
      conflict={noteConflict(drafts.get(row.id), row)}
      onEdit={edit}
      onRemove={() => askRemove(row)}
      onReload={reload}
      backLabel={
        returnTo === REVIEW
          ? "Back to review"
          : returnTo
            ? "Back to checks"
            : undefined
      }
      hideClose={!returnTo}
      onClose={closeInspector}
      generationWarnings={generationWarnings}
      onSwap={(other, shown) => {
        setSwapPreviewTarget(null);
        performSwap(row, other, shown);
      }}
      onPreviewSwap={setSwapPreviewTarget}
      onApplyDomino={(chain) => applyDominoChain(row, chain)}
      onPrevShift={canStep ? () => stepFromSheet(-1) : undefined}
      onNextShift={canStep ? () => stepFromSheet(1) : undefined}
      shiftIndexLabel={
        stepIdx >= 0 ? `${stepIdx + 1} of ${stepPool.length}` : undefined
      }
      stepNoun={effectiveStepNoun}
    />
  );
  const benchContent = benchOpen && detail && (
    <AvailableBenchDrawer
      hours={hours}
      roster={detail.roster}
      policy={detail.policy}
      schedule={detail.schedule}
      refresh={candidateRefresh}
      initialDate={row?.schedule_date ?? detail.schedule.start_date}
      readOnly={readOnly}
      disabled={disabled}
      docked={isDocked}
      hasGrid={hasGrid}
      feedback={isDocked ? null : feedback}
      busy={busy}
      onReload={reload}
      onAssign={quickAssign}
      onInspectSlot={inspectShift}
      onDateHighlight={isDocked ? lightBenchDate : undefined}
      onClose={closeBench}
    />
  );

  function askWho(item: Assignment) {
    if (busy) return;
    closeTools();
    setGapId(item.id);
    // The open card goes away with its row.
    focusAfterRender(() => document.getElementById("gap-title"));
  }
  function stopAsking() {
    setGapId(null);
    const id = gapRow?.id;
    if (id) focusAfterRender(() => firstCard([id]) ?? title.current);
  }
  const openNear = (date: string, period: TimeOfDay) =>
    assignmentsInRange(roster?.openRows ?? [], date, date).filter(
      (a) => timeOfDayOf(a) === period,
    );
  // The bottom rows' "3 open" buttons. The same one again goes back.
  const openGap = useStableHandler((date: string, period: TimeOfDay) => {
    const near = openNear(date, period);
    const [first] = near;
    if (!first || disabled) return;
    const free = near.find((a) => !a.locked);
    if (gapRow && near.includes(gapRow)) {
      setGapId(null);
      // Some week views show these buttons only while the question is open.
      const key = `band-${period}-${date}`;
      focusAfterRender(
        () =>
          document.querySelector<HTMLElement>(`[data-board-key="${key}"]`) ??
          firstCard([gapRow.id]) ??
          title.current,
      );
    } else if (!readOnly && free) askWho(free);
    else openShift(first);
  });
  const closeGap = useStableHandler(() => setGapId(null));
  // Another tool can take the yellow bar away while it holds the focus.
  const wasAsking = useRef(false);
  useEffect(() => {
    if (
      wasAsking.current &&
      !gapRow &&
      document.activeElement === document.body
    )
      (document.getElementById("bench-title") ?? title.current)?.focus();
    wasAsking.current = gapRow !== null;
  }, [gapRow, title]);
  const takeGap = useStableHandler((person: RankedCandidate) => {
    if (gapRow) assignShown(gapRow, person);
  });
  const gapFocus = useGapFocus({
    row: gapRow,
    ranked,
    roster: detail?.roster,
    disabled: disabled || candidateLoading,
    onAssign: takeGap,
  });
  const jumpFromBoard = useStableHandler(jumpToIssue);
  const reviewedCandidates = useStableHandler(() => candidates);
  const selectFromBoard = useStableHandler((item: Assignment) => {
    if (stamps.pick(item.id)) return;
    if (
      boardPrefs.view === "employees" &&
      item.open_shift &&
      !item.locked &&
      !readOnly
    )
      askWho(item);
    else {
      openShift(item);
      // Opening the shift replaces the Fairness table with the staff board.
      if (boardPrefs.view === "fairness") focusAfterRender(sheetTitle, true);
    }
  });
  const quickOpen = useStableHandler((item: Assignment) =>
    editFor(item, { kind: "open" }),
  );
  const toggleLock = useStableHandler((item: Assignment) => {
    editFor(item, { kind: item.locked ? "unlock" : "lock" });
  });
  const batchFromBoard = useStableHandler(
    (...[targets, kind]: Parameters<typeof batchEdit>) => {
      batchEdit(targets, kind);
      // The board's bar closes with the pressed button.
      focusAfterRender(
        () => firstCard(targets.map(({ id }) => id)) ?? title.current,
        true,
      );
    },
  );
  const swapFromBoard = useStableHandler(performSwap);
  const callOffFromBoard = useStableHandler(
    (employeeId: string, shiftId?: string) => openCallOff(shiftId, employeeId),
  );
  const addShiftFromBoard = useStableHandler(openExtraShift);
  const removeFromBoard = useStableHandler(askRemove);
  const toggleCallOffFromBoard = useStableHandler(() => {
    if (callOffOpen) closeCallOff();
    else openCallOff();
  });
  const callOffElement = callOffOpen && detail && (
    <Suspense fallback={<p className="status-line">Loading the call-off…</p>}>
      <CallOff
        key={callOff.request}
        candidateRefresh={candidateRefresh}
        onReloadNeighbors={onReloadNeighbors}
        besideFailed={!!detail.besideError}
        initialShift={callOff.shift}
        expectedEmployee={callOff.absent}
        roster={detail.roster}
        schedules={schedules}
        schedule={detail.schedule}
        policy={detail.policy}
        busy={disabled}
        onEdit={(row, action, shown, window) =>
          editFor(row, action, false, shown, window)
        }
        onApplyDomino={applyDominoChain}
        onReload={reload}
        onClose={closeCallOff}
        onReview={(a) => {
          openShift(a);
          focusAfterRender(sheetTitle, true);
        }}
        onReopen={() =>
          setLifecycle({ kind: "reopen", schedule: detail.schedule })
        }
      />
    </Suspense>
  );

  useAnnouncement(loading && !detail && !error ? "Loading schedule…" : null);

  // The yellow bar of the tool that is in use, between the top row and the board.
  const toolBar: ReactNode = gapRow ? (
    <GapBar
      row={gapRow}
      others={openNear(gapRow.schedule_date, timeOfDayOf(gapRow)).filter(
        (a) => a !== gapRow && !a.locked,
      )}
      ranked={ranked}
      error={candidateError}
      onRetry={reload}
      onChoose={askWho}
      onList={() => {
        openShift(gapRow);
        focusAfterRender(sheetTitle);
      }}
      onClose={stopAsking}
    />
  ) : stamps.isOn && detail ? (
    <StampBar
      stamps={stamps}
      roster={detail.roster}
      onWhy={(shift) => {
        openShift(shift);
        focusAfterRender(sheetTitle);
      }}
      onRetry={reload}
    />
  ) : typeIt.isOpen && detail ? (
    <TypeItBar
      plan={detail}
      batch={typeIt.batch}
      schedules={scheduleList === "ready" ? schedules : undefined}
      view={boardPrefs.view}
      busy={busy || paused}
      refresh={candidateRefresh}
      handle={typeIt.attachBar}
      field={typeIt.field}
      edits={{ editFor, batchEdit, performSwap, undoSteps }}
      runOperation={runOperation}
      setBoardFocus={setBoardFocus}
      setFeedback={setFeedback}
      onStep={stepHistory}
      onReload={reload}
      onView={changeView}
      onCallOff={openCallOff}
      onFound={typeIt.finish}
      onClose={typeIt.close}
    />
  ) : null;

  return (
    <>
      {tool === "hours" ? (
        detail && (
          <HoursBalanceDialog
            readOnly={readOnly}
            hours={hours}
            scheduleStart={detail.schedule.start_date}
            onSelectShift={inspectShift}
            onClose={() => setTool(null)}
          />
        )
      ) : tool === "analytics" ? (
        <Suspense fallback={<p className="status-line">Loading history…</p>}>
          <FairnessHistory
            mode="history"
            initialEnd={plan?.end_date}
            onClose={() => setTool(null)}
          />
        </Suspense>
      ) : (
        tool && (
          <Suspense fallback={<p className="status-line">Loading…</p>}>
            <ScheduleTools
              tool={tool}
              openId={scheduleId}
              available={
                tool === "compare" && scheduleList !== "unavailable"
                  ? schedules
                  : undefined
              }
              comparisonSource={planData.comparisonSource}
              onReloadPlans={(outdatedId) => {
                // A rejected comparison can also reveal a change to one of
                // the drafts used for rest checks on this board.
                if (
                  outdatedId &&
                  detail?.roster.neighborWindows.has(outdatedId)
                )
                  planData.reloadNeighbors();
                else if (
                  scheduleList === "unavailable" &&
                  outdatedId !== scheduleId
                )
                  return;
                planChanged();
              }}
              onCreated={() => {
                // A staged edit can keep this board open. The new plan can
                // replace a neighbor and an import can add staff and PTO.
                if (hasPageDraft()) {
                  pinSchedule();
                  if (tool === "import") reload();
                  else planData.reloadNeighbors();
                }
                onPlansChanged();
              }}
              onChanged={applyCompared}
              onReviewSaved={(draft) => {
                // Start the board's pending check alongside Compare, so
                // both read the same findings and accepted warnings.
                if (
                  draft.id === scheduleId &&
                  detail?.schedule.revision === draft.revision &&
                  candidateRefresh !== null &&
                  issues.status === "checking"
                )
                  void issues.run();
              }}
              onClose={() => setTool(null)}
            />
          </Suspense>
        )
      )}
      {showChanges && detail && (
        <Suspense fallback={<p className="status-line">Loading changes…</p>}>
          <RosterChanges
            source={showChanges}
            schedule={detail.schedule}
            detail={planDetail}
            onClose={() => setShowChanges(null)}
          />
        </Suspense>
      )}
      {detail ? (
        <Finalization
          onReload={reload}
          onReloadNeighbors={onReloadNeighbors}
          planDetail={planDetail}
          unsavedNotes={noteDrafts}
          staged={
            typeIt.stagedCount
              ? { count: typeIt.stagedCount, open: typeIt.open }
              : null
          }
          policy={detail.policy}
          schedules={schedules}
          schedule={detail.schedule}
          disabled={isReviewing ? disabled : barDisabled}
          roster={detail.roster}
          issues={issues}
          isReviewing={isReviewing}
          onReview={openReview}
          onLeaveReview={() => setReviewOpen(false)}
          onOpenAssignment={(id, isSwap) => {
            if (!detail.roster.get(id) && drafts.has(id)) {
              setReviewNoteId(id);
              return;
            }
            openFromIssues(REVIEW, id, undefined, isSwap);
            focusAfterRender(() => sheetTitle() ?? title.current);
          }}
          onQuickAssign={(assignmentId, employeeId) => {
            const target = detail.roster.get(assignmentId);
            if (target) quickAssign(target, employeeId);
          }}
          onAddShift={openExtraShift}
          onOpenPrintPreview={printReview}
          resultBar={isReviewing ? resultBar : null}
          onChanged={(schedule, historyUnavailable) => {
            setReviewOpen(false);
            cancelPending();
            clearCandidate();
            if (schedule.status === "draft") {
              reload();
              setFeedback({
                message:
                  "The schedule changed. Review the refreshed schedule before finalizing.",
                stale: true,
                failed: true,
              });
              return;
            }
            discardNotes();
            focusAfterRender(() => headerFocusTarget());
            setFeedback(null);
            planData.applyLifecycle(schedule, historyUnavailable);
            planChanged();
          }}
        >
          {commandBar}
        </Finalization>
      ) : (
        commandBar(null)
      )}

      {!barInSheet && !isReviewing && resultBar}

      {!isReviewing && unavailableNotes.length > 0 && (
        <div className="notice notice-warn">
          <p role="status">
            These notes can no longer be saved here. Review them before leaving.
          </p>
          {unavailableNotes.map(([id, draft]) => (
            <button
              key={id}
              type="button"
              className="btn btn-sm"
              data-unsaved-note={id}
              onClick={() => setReviewNoteId(id)}
            >
              Review unsaved note · {draft.shift}
            </button>
          ))}
        </div>
      )}
      {unavailableNote && (
        <Confirmation
          title="Unsaved shift note"
          busy={false}
          confirmLabel="Discard my draft"
          danger
          onCancel={() => setReviewNoteId(null)}
          onConfirm={() => {
            setReviewNoteId(null);
            updateDraft(unavailableNote[0]);
            focusAfterRender(
              () => title.current ?? document.getElementById("page-title"),
              true,
            );
          }}
        >
          <p>{unavailableNote[1].shift}</p>
          <p>The shift is no longer available to edit.</p>
          {unavailableNote[1].text.trim() ? (
            <>
              <p className="literal-text">{unavailableNote[1].text}</p>
              <CopyButton
                text={unavailableNote[1].text}
                label="Copy note"
                copied="Note copied"
              />
            </>
          ) : (
            <p>Your draft clears the note.</p>
          )}
        </Confirmation>
      )}

      {loading && !detail && !error && (
        <p className="status-line">Loading schedule…</p>
      )}
      {error && errorCode === "not_found" ? (
        <div className="empty">
          <h1 id="page-title" tabIndex={-1} className="ws-title">
            Schedule not found
          </h1>
          <p className="muted">
            This schedule may have been deleted or removed in another backup.
          </p>
          <div className="cluster" style={{ justifyContent: "center" }}>
            <Link className="btn btn-primary btn-sm" to="/">
              Open current schedule
            </Link>
            <Link className="btn btn-sm" to="/schedules">
              All schedules
            </Link>
          </div>
        </div>
      ) : (
        error && <LoadError message={error} onRetry={reload} />
      )}

      {toolBar && <div className="ws-tool-bar">{toolBar}</div>}
      {timelineVisible && detail && (
        <TimeMachineScrubber
          history={detail.history}
          recentLog={recentLog}
          checkpoints={checkpoints}
          openCount={detail.roster.openRows.length}
          otMinutes={hours.totalOtMinutes}
          disabled={barDisabled}
          onClickCapture={holdForNote}
          onAddCheckpoint={(cp) =>
            setCheckpoints((prev) => [
              ...prev.filter((c) => c.id !== cp.id),
              cp,
            ])
          }
          onStep={undoSteps}
          onRedoSteps={redoSteps}
          onUndo={undo}
          onRedo={redo}
          onClose={closeTimeline}
        />
      )}
      {!isReviewing && detail?.besideError && (
        <LoadError
          message={`The schedules beside this one could not be read. A rest that is too short at its first or last day may not show. ${detail.besideError}`}
          onRetry={reloadNeighbors}
          retryLabel="Reload schedules"
          disabled={!canReloadNeighbors}
        />
      )}
      {callOffElement}

      {detail && (
        // Hidden, not removed: the board keeps its place and loses its shortcuts.
        <Activity mode={isReviewing || callOffOpen ? "hidden" : "visible"}>
          <div
            className={`ws-dock-shell${hasGrid ? " has-grid" : ""}${dockedOpen ? " has-dock" : ""}${resizingDock ? " is-resizing-dock" : ""}`}
          >
            <div className={`ws-dock-main${hasGrid ? " has-grid" : ""}`}>
              {detail.history.unavailable && (
                <p className="notice notice-error">
                  Undo and redo aren&rsquo;t available right now. Your saved
                  changes are safe.
                </p>
              )}
              {detail.roster.rows.length > 0 ? (
                <Board
                  totalOtMinutes={hours.totalOtMinutes}
                  preferences={boardPrefs}
                  schedules={schedules}
                  schedule={detail.schedule}
                  candidateRefresh={candidateRefresh}
                  onReloadNeighbors={onReloadNeighbors}
                  reviewedCandidates={reviewedCandidates}
                  roster={detail.roster}
                  besideFailed={detail.besideError !== ""}
                  policy={detail.policy}
                  selectedId={shiftOpen ? selectedId : ""}
                  staffLink={staffLink}
                  focusRequest={focusRequest}
                  focusShift={(shiftOpen ? row : stamps.shift) ?? undefined}
                  focus={gapFocus ?? assignFocus ?? focus}
                  onOpenGap={openGap}
                  onGapHidden={closeGap}
                  reassignmentPreview={preview}
                  onJumpToNextIssue={jumpFromBoard}
                  issueDetails={result ? issueDetails : undefined}
                  coverageNotice={
                    boardPrefs.view === "handoff" && scheduleList !== "ready"
                      ? "Coverage is provisional until the adjacent schedules are known."
                      : issues.status === "checking"
                        ? "Checking rules… These counts may change."
                        : provisionalCoverage(result)
                          ? "These counts may be too high. The schedule check says why."
                          : undefined
                  }
                  readOnly={readOnly}
                  disabled={disabled}
                  label={`${detail.schedule.name} shifts`}
                  onSelect={selectFromBoard}
                  onQuickAssign={quickAssign}
                  stamping={stamps.isOn}
                  onToggleStamps={stampsBoard ? toggleStamps : undefined}
                  onQuickOpen={quickOpen}
                  onQuickLockToggle={toggleLock}
                  onBatchEdit={!readOnly ? batchFromBoard : undefined}
                  onSwapShifts={
                    isReviewing || callOffOpen || typeIt.isOpen
                      ? undefined
                      : swapFromBoard
                  }
                  onCallOff={
                    !detail.schedule.archived_at ? callOffFromBoard : undefined
                  }
                  onAddShiftAt={!readOnly ? addShiftFromBoard : undefined}
                  onRemoveShift={!readOnly ? removeFromBoard : undefined}
                  benchOpen={benchOpen}
                  onToggleBench={canOpenBench ? toggleBench : undefined}
                  onOpenHours={openHours}
                  onOpenAnalytics={openAnalytics}
                  onOpenTypeIt={typeIt.open}
                  stagedCount={typeIt.stagedCount}
                  historyOpen={historyOpen}
                  historyCount={
                    detail.history.undo_count + detail.history.redo_count
                  }
                  onToggleHistory={!readOnly ? toggleHistory : undefined}
                />
              ) : (
                <div className="empty">
                  <h2>This schedule has no shifts.</h2>
                  <p className="muted">
                    Add a shift directly or generate a fresh draft to populate
                    this schedule.
                  </p>
                  <div className="cluster" style={{ justifyContent: "center" }}>
                    {!readOnly && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={disabled}
                        onClick={() => openExtraShift()}
                      >
                        Add shift…
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={disabled}
                      onClick={onGenerate}
                    >
                      New schedule…
                    </button>
                  </div>
                </div>
              )}
            </div>

            {dockedOpen && (
              <>
                <DockSplitter
                  inspectorId={inspectorTabsId}
                  width={dockWidth}
                  onWidth={setDockWidth}
                  onResizing={setResizingDock}
                />
                <aside
                  ref={inspector}
                  id={inspectorTabsId}
                  className="dock-inspector"
                  style={{ width: dockWidth ?? undefined }}
                  aria-label="Schedule inspector"
                >
                  <div className="dock-header-rail">
                    <div
                      className="tabs dock-tabs"
                      role="tablist"
                      aria-label="Inspector mode"
                      onKeyDown={onInspectorKey}
                    >
                      <button
                        type="button"
                        className="tab"
                        {...tabProps(
                          inspectorMode === "shift",
                          `${inspectorTabsId}-shift`,
                        )}
                        disabled={!row}
                        onClick={() => selectInspectorTab("shift")}
                      >
                        Shift
                      </button>
                      <button
                        type="button"
                        className="tab"
                        {...tabProps(
                          inspectorMode === "issues",
                          `${inspectorTabsId}-issues`,
                        )}
                        onClick={() => selectInspectorTab("issues")}
                      >
                        Issues
                        {issuesLeft > 0 ? ` (${issuesLeft})` : ""}
                      </button>
                      {canOpenBench && (
                        <button
                          type="button"
                          className="tab"
                          {...tabProps(
                            inspectorMode === "bench",
                            `${inspectorTabsId}-bench`,
                          )}
                          onClick={() => selectInspectorTab("bench")}
                        >
                          Free staff
                        </button>
                      )}
                    </div>
                    <div className="dock-header-actions">
                      <button
                        type="button"
                        className="btn btn-quiet btn-sm"
                        onClick={dismissInspector}
                        aria-label="Close inspector"
                        title="Close inspector (Esc)"
                      >
                        <CloseIcon />
                      </button>
                    </div>
                  </div>
                  {inspectorMode && (
                    <div
                      className="tab-panel"
                      {...panelProps(`${inspectorTabsId}-${inspectorMode}`)}
                    >
                      {shiftContent}
                      {issuesContent}
                      {benchContent}
                    </div>
                  )}
                </aside>
              </>
            )}
          </div>
        </Activity>
      )}

      {/* Unified modal slide-over sheet used below 1200px viewport width */}
      {sheetOpen && (
        <ModalDialog
          variant="sheet"
          className={
            inspectorMode === "issues" ? "sheet issues-sheet" : "sheet"
          }
          aria-label="Schedule inspector"
          busy={busy}
          nonDismissible={shiftOpen && notes !== savedNotes}
          onClose={() => {
            if (shiftOpen) closeInspector();
            else dismissInspector();
          }}
        >
          <section
            ref={inspector}
            className="dock-sheet-wrap"
            aria-label="Schedule inspector"
          >
            <div className="dock-header-rail">
              <div
                className="tabs dock-tabs"
                role="tablist"
                aria-label="Inspector mode"
                onKeyDown={onInspectorKey}
              >
                <button
                  type="button"
                  className="tab"
                  {...tabProps(
                    inspectorMode === "shift",
                    `${inspectorTabsId}-sheet-shift`,
                  )}
                  disabled={!row}
                  onClick={() => selectInspectorTab("shift")}
                >
                  Shift
                </button>
                <button
                  type="button"
                  className="tab"
                  {...tabProps(
                    inspectorMode === "issues",
                    `${inspectorTabsId}-sheet-issues`,
                  )}
                  onClick={() => selectInspectorTab("issues")}
                >
                  Issues
                  {issuesLeft > 0 ? ` (${issuesLeft})` : ""}
                </button>
                {canOpenBench && (
                  <button
                    type="button"
                    className="tab"
                    {...tabProps(
                      inspectorMode === "bench",
                      `${inspectorTabsId}-sheet-bench`,
                    )}
                    onClick={() => selectInspectorTab("bench")}
                  >
                    Free staff
                  </button>
                )}
              </div>
              <div className="dock-header-actions">
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  disabled={busy}
                  onClick={dismissInspector}
                  aria-label="Close inspector"
                  title="Close inspector (Esc)"
                >
                  <CloseIcon />
                </button>
              </div>
            </div>
            {inspectorMode && (
              <div
                className="tab-panel"
                {...panelProps(`${inspectorTabsId}-sheet-${inspectorMode}`)}
              >
                {shiftContent}
                {issuesContent}
                {benchContent}
              </div>
            )}
          </section>
        </ModalDialog>
      )}

      {adding && (
        <AddShift
          schedule={detail?.schedule ?? adding.schedule}
          roster={detail?.roster ?? adding.roster}
          initialDate={adding.date}
          initialEmployeeId={adding.employeeId}
          loading={loading}
          error={error}
          busy={busy}
          feedback={feedback}
          onReload={reload}
          onClose={() => {
            setAdding(null);
            setFeedback(null);
          }}
          onAdd={addFor}
        />
      )}
      {pending?.kind === "add" && detail && (
        <ConfirmAdd
          pending={pending}
          plan={detail}
          hasUndo={detail.history.undo !== null}
          busy={busy}
          onConfirm={confirm}
          onCancel={cancelPending}
        />
      )}
      {pending &&
        pending.kind !== "add" &&
        pending.kind !== "remove" &&
        detail && (
          <ConfirmAssign
            pending={pending}
            plan={detail}
            busy={busy}
            onConfirm={confirm}
            onCancel={cancelPending}
          />
        )}
      {pending?.kind === "remove" && detail && !readOnly && (
        <ConfirmRemove
          onReload={reload}
          pending={pending}
          plan={detail}
          candidates={candidates}
          refresh={
            // The inspector is already checking this shift's hours.
            candidateLoading && rankedFor?.id === pending.shift.id
              ? null
              : candidateRefresh
          }
          hasUndo={detail.history.undo !== null}
          busy={busy}
          onConfirm={(warnings) => remove(pending.shift, warnings)}
          onCancel={cancelPending}
        />
      )}
      {lifecycle && (
        <PlanLifecycleDialog
          lifecycle={lifecycle}
          planDetail={planDetail}
          isCurrent={isCurrent}
          busy={busy}
          runOperation={runOperation}
          feedback={feedback}
          setFeedback={setFeedback}
          onClose={() => setLifecycle(null)}
          onReload={reload}
          onDeleted={onDeleted}
          onChanged={(schedule, historyUnavailable) => {
            if (lifecycle.kind === "archive") {
              discardNotes();
              typeIt.clearStaged();
            }
            // Archiving or reopening removes the button that started it. That
            // can be the one in the call-off, which stays open.
            if (lifecycle.kind !== "details")
              focusAfterRender(
                () =>
                  document.querySelector<HTMLElement>(".call-off h2") ??
                  headerFocusTarget(),
              );
            setLifecycle(null);
            if (lifecycle.kind === "details")
              planData.applyLifecycle(schedule, historyUnavailable);
            else planData.reload();
            planChanged();
          }}
        />
      )}
    </>
  );
}
