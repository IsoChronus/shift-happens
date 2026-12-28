import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { CloseIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { REVIEW_PAGE_SIZE } from "../hooks/useReviewPages";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import type { Feedback } from "../lib/recordFeedback";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { notesError, plural } from "../lib/text";
import type { ValidationResult } from "../lib/validation";
import { LoadError, RecordFeedback } from "../RecordControls";
import type { BoardFocus } from "./boardFocus";
import {
  AcceptedNotes,
  CauseActions,
  FindingList,
  type OpenFinding,
} from "./CauseParts";
import type { IssueReview } from "./quickCovers";
import {
  causeFocus,
  causeKey,
  causeLink,
  causeNames,
  causeNotes,
  causeTexts,
  findCause,
  firstCause,
  saysEverything,
  type Cause,
} from "./causes";
import { OpenShiftCoverList } from "./OpenShiftCoverRow";
import { Shortfalls } from "./Shortfalls";
import { useBoundary, type NeighborChoices } from "./useBoundary";
import type { IssuesReturnFocus } from "./useInspectorLayout";
import type { Issues } from "./useIssues";

const BoundaryReview = lazy(() =>
  import("./BoundaryReview").then((m) => ({ default: m.BoundaryReview })),
);

const clock = (value: Date) =>
  `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;

/** Causes with more findings than this show the first few. */
const LISTED = 6;
const FIRST_FEW = 5;
const noNames: ReadonlyMap<string, string> = new Map();
const noSchedules: readonly Schedule[] = [];

export interface IssueView {
  /** The open cause. Null when all are closed; unset picks the first. */
  readonly cause?: string | null | undefined;
  /** Every finding of the open cause is listed. */
  readonly isListed: boolean;
  readonly page: number;
}

export interface InvalidNoteHandoff {
  readonly id: number;
  readonly causeId: string;
  readonly message: string;
}

/**
 * What the rule check found, read by cause. It sits beside the board, or in a
 * drawer over it in a narrow window.
 */
export function IssuesPanel({
  review,
  schedule,
  schedules = noSchedules,
  roster,
  policy,
  returnFocus,
  onConsumeReturnFocus,
  onSyncReturnView,
  pendingInvalidNote = null,
  onConsumeInvalidNote,
  view,
  onViewChange,
  docked = true,
  canClose,
  issues,
  onBoardFocus,
  onOpenAssignment,
  onQuickAssign,
  onReloadNeighbors = null,
  disabled,
  feedback,
  busy,
  onReload,
  onClose,
}: {
  review: IssueReview;
  schedule: Schedule | null;
  schedules?: readonly Schedule[] | undefined;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  returnFocus: IssuesReturnFocus | null;
  onConsumeReturnFocus?: ((id: number) => void) | undefined;
  onSyncReturnView?: ((view: IssueView) => void) | undefined;
  pendingInvalidNote?: InvalidNoteHandoff | null | undefined;
  onConsumeInvalidNote?: ((id: number) => void) | undefined;
  view: IssueView;
  onViewChange: (view: IssueView) => void;
  docked?: boolean | undefined;
  /** False where the frame around a docked panel has its own close button. */
  canClose: boolean;
  issues: Issues;
  /** Lights a cause on the board, or puts the board back. Must be stable. */
  onBoardFocus: (focus: BoardFocus | null) => void;
  /** `returnTo` names the control to focus when the panel opens again. */
  onOpenAssignment: OpenFinding;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
  onReloadNeighbors?: (() => void) | null | undefined;
  /** No shift can be opened or assigned right now. */
  disabled: boolean;
  /** Set when this is a modal drawer, which covers the workspace's message. */
  feedback: Feedback | null;
  busy: boolean;
  onReload: () => void;
  onClose: () => void;
}) {
  const {
    result,
    status,
    error,
    checkedAt,
    counts,
    accepts,
    causes,
    typedNotes,
    keepNote,
  } = issues;
  const { accepted } = accepts;
  const panelId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const isEditable = schedule?.status === "draft" && !schedule.archived_at;
  const names = useMemo(() => causeNames(roster), [roster]);
  const texts = useMemo(
    () => causeTexts(causes, result, names),
    [causes, result, names],
  );
  const openCause = useMemo(
    () =>
      view.cause === null
        ? undefined
        : (view.cause !== undefined && findCause(causes, view.cause)) ||
          firstCause(causes),
    [causes, view.cause],
  );
  const link = useMemo(
    () =>
      isEditable && openCause?.state === "open" ? causeLink(openCause) : null,
    [isEditable, openCause],
  );
  const notes = useMemo(
    () => (openCause ? causeNotes(openCause, accepted) : []),
    [openCause, accepted],
  );

  // A saved change drops the result, and the pressed button with it.
  const wasInside = useRef(false);
  const keepFocus = useEffectEvent(() => {
    if (wasInside.current && document.activeElement === document.body)
      title.current?.focus();
    wasInside.current = false;
  });
  useEffect(() => {
    if (!result) keepFocus();
  }, [result]);

  // Each check's counts are announced once. "Checking…" is not: a check
  // follows every edit, and the edit announces itself.
  useAnnouncement(
    result && counts
      ? `Schedule check: ${counts.toFix} blockers, ${counts.toCheck} warnings, ${plural(counts.open, "open shift")}.${
          result.complete
            ? ""
            : " The check could not finish, so finalizing is paused until you recheck."
        }`
      : null,
    "polite",
    result,
  );
  useAnnouncement(accepts.acceptError || null, "assertive");

  const total = result?.findings.length ?? 0;
  const heading = !result
    ? "Schedule check"
    : total > 0
      ? `${plural(total, "finding")}, ${plural(new Set(causes.map((cause) => causeKey(cause.id))).size, "cause")}`
      : result.complete
        ? "Nothing to check"
        : "Not fully checked";
  const [severityFilter, setSeverityFilter] = useState<
    "all" | "error" | "warning" | "accepted" | "explained"
  >("all");
  const [confirmAcceptAll, setConfirmAcceptAll] = useState<
    readonly Cause[] | null
  >(null);
  const [bulkNoteError, setBulkNoteError] = useState("");
  const focusAfterRender = useFocusAfterRender();
  const isChecking = status === "checking";
  const active = causes.filter((cause) => cause.state !== "accepted");
  const done = causes.filter((cause) => cause.state === "accepted");
  const blockerCauses = active.filter((c) => c.severity === "error");
  const warningCauses = active.filter(
    (c) => c.severity !== "error" && c.state === "open",
  );
  const explainedCauses = active.filter((c) => c.state === "explained");
  const countFindings = (list: readonly Cause[]) =>
    list.reduce((sum, cause) => sum + cause.findings.length, 0);
  const allFindingCount = countFindings(causes);
  const blockerFindingCount = countFindings(blockerCauses);
  const totalOpenWarnings = countFindings(warningCauses);
  const openShiftWarningCount = countFindings(
    warningCauses.filter((c) => c.kind === "open"),
  );
  const otherWarningCount = totalOpenWarnings - openShiftWarningCount;
  const acceptedFindingCount = countFindings(done);
  const explainedFindingCount = countFindings(explainedCauses);
  const filterBucketCount =
    (blockerCauses.length > 0 ? 1 : 0) +
    (warningCauses.length > 0 ? 1 : 0) +
    (done.length > 0 ? 1 : 0) +
    (explainedCauses.length > 0 ? 1 : 0);
  const showFilterBar = filterBucketCount > 1;
  const [lastIssueView, setLastIssueView] = useState(view);
  let nextSeverityFilter = severityFilter;
  if (!showFilterBar && nextSeverityFilter !== "all") {
    nextSeverityFilter = "all";
  }
  if (view !== lastIssueView) {
    setLastIssueView(view);
    if (
      view.cause &&
      (!openCause ||
        openCause.id !== view.cause ||
        !matchesSeverityFilter(openCause, nextSeverityFilter))
    ) {
      nextSeverityFilter = "all";
    }
  }
  if (nextSeverityFilter !== severityFilter) {
    setSeverityFilter(nextSeverityFilter);
  }
  const effectiveFilter = showFilterBar ? nextSeverityFilter : "all";
  const canAcceptAllWarnings = Boolean(
    isEditable &&
    result?.complete &&
    !result.truncated &&
    blockerCauses.length === 0 &&
    warningCauses.length > 1,
  );
  const sameWarnings =
    canAcceptAllWarnings &&
    confirmAcceptAll !== null &&
    confirmAcceptAll.length === warningCauses.length &&
    confirmAcceptAll.every((group, index) => group === warningCauses[index]);
  if (confirmAcceptAll !== null && !sameWarnings) setConfirmAcceptAll(null);

  function decisionNote(cause: Cause) {
    return typedNotes.get(cause.noteKey) ?? texts.get(cause)?.suggestion ?? "";
  }

  function revealInvalidNote(cause: Cause, message: string) {
    setConfirmAcceptAll(null);
    const label = texts.get(cause)?.title ?? "a warning group";
    setBulkNoteError(`Fix the note on "${label}" first: ${message}`);
    if (typedNotes.get(cause.noteKey) === undefined)
      keepNote(cause, decisionNote(cause));
    if (effectiveFilter !== "all" && effectiveFilter !== "warning")
      setSeverityFilter("all");
    onViewChange({ cause: cause.id, isListed: false, page: 0 });
    focusAfterRender(
      () =>
        root.current?.querySelector<HTMLElement>(
          `[data-cause-id="${CSS.escape(cause.id)}"] textarea`,
        ) ?? title.current,
    );
  }

  const handledInvalidNoteRef = useRef<number | null>(null);
  const applyPendingInvalidNote = useEffectEvent(
    (handoff: InvalidNoteHandoff) => {
      onConsumeInvalidNote?.(handoff.id);
      const target = findCause(causes, handoff.causeId);
      if (target) {
        const currentError = notesError(decisionNote(target));
        if (currentError) {
          revealInvalidNote(target, currentError);
        }
      } else {
        setBulkNoteError(`Fix the note first: ${handoff.message}`);
        focusAfterRender(() => title.current);
      }
    },
  );
  useEffect(() => {
    if (!pendingInvalidNote) {
      handledInvalidNoteRef.current = null;
      return;
    }
    if (handledInvalidNoteRef.current === pendingInvalidNote.id) return;
    handledInvalidNoteRef.current = pendingInvalidNote.id;
    applyPendingInvalidNote(pendingInvalidNote);
  }, [pendingInvalidNote]);

  function requestAcceptAll() {
    if (disabled || accepts.isAccepting || !canAcceptAllWarnings) return;
    setBulkNoteError("");
    const invalid = warningCauses.find((cause) =>
      notesError(decisionNote(cause)),
    );
    if (invalid) {
      revealInvalidNote(invalid, notesError(decisionNote(invalid)));
      return;
    }
    setConfirmAcceptAll(warningCauses);
  }

  async function acceptAllWarnings() {
    if (disabled || accepts.isAccepting || !sameWarnings || !confirmAcceptAll)
      return;
    const invalid = confirmAcceptAll.find((cause) =>
      notesError(decisionNote(cause)),
    );
    if (invalid) {
      revealInvalidNote(invalid, notesError(decisionNote(invalid)));
      return;
    }
    setBulkNoteError("");
    const items = confirmAcceptAll.map((cause) => ({
      cause,
      note: decisionNote(cause),
    }));
    const saved = await accepts.accept(items);
    setConfirmAcceptAll(null);
    if (saved) actionToFocus.current = true;
  }
  const shownActive =
    effectiveFilter === "accepted"
      ? []
      : effectiveFilter === "error"
        ? blockerCauses
        : effectiveFilter === "warning"
          ? warningCauses
          : effectiveFilter === "explained"
            ? explainedCauses
            : active;
  const shownDone =
    effectiveFilter === "error" ||
    effectiveFilter === "warning" ||
    effectiveFilter === "explained"
      ? []
      : done;

  const clearReturnFocus = useCallback(() => {
    if (returnFocus) onConsumeReturnFocus?.(returnFocus.id);
  }, [returnFocus, onConsumeReturnFocus]);

  // If a returning `FindingList` link moved to a different page after refresh
  // (or sits past FIRST_FEW), align `view` before paint so the target button
  // mounts in time for `useInspectorLayout` to focus and reveal it.
  const syncedFindingReturnRef = useRef<number | null>(null);
  const syncReturnView = useEffectEvent((next: IssueView) =>
    onSyncReturnView?.(next),
  );
  useLayoutEffect(() => {
    if (!returnFocus) {
      syncedFindingReturnRef.current = null;
      return;
    }
    if (syncedFindingReturnRef.current === returnFocus.id) return;
    if (
      !openCause ||
      openCause.kind === "open" ||
      returnFocus.target === "fill" ||
      returnFocus.target.startsWith("chip:") ||
      returnFocus.target.startsWith("minimum:")
    ) {
      return;
    }
    const baseId = returnFocus.target.replace(/:(?:related|swap)$/u, "");
    const idx = openCause.findings.findIndex((f) => f.id === baseId);
    if (idx < 0) return;
    syncedFindingReturnRef.current = returnFocus.id;
    const isGroupCause =
      (openCause.kind === "hours" || openCause.kind === "shift-count") &&
      Boolean(roster);
    const neededListed = isGroupCause
      ? true
      : openCause.findings.length > LISTED
        ? idx >= FIRST_FEW || view.isListed
        : view.isListed;
    const neededPage =
      neededListed || !isGroupCause ? Math.floor(idx / REVIEW_PAGE_SIZE) : 0;
    if (
      view.cause !== openCause.id ||
      view.isListed !== neededListed ||
      view.page !== neededPage
    ) {
      syncReturnView({
        cause: openCause.id,
        isListed: neededListed,
        page: neededPage,
      });
    }
  }, [returnFocus, openCause, roster, view.cause, view.isListed, view.page]);

  // Keep the expanded cause when filtering, but only light a visible one.
  const litCause =
    docked &&
    openCause &&
    (shownActive.includes(openCause) || shownDone.includes(openCause))
      ? openCause
      : null;
  const focus = useMemo(() => litCause && causeFocus(litCause), [litCause]);
  useEffect(() => onBoardFocus(focus), [focus, onBoardFocus]);
  useEffect(() => () => onBoardFocus(null), [onBoardFocus]);

  function section(cause: Cause) {
    if (!result) return null;
    const isOpen = cause === openCause;
    const bodyId = `${panelId}-${cause.id}`;
    const { title, lead } = texts.get(cause)!;
    return (
      <section
        key={cause.id}
        data-cause-id={cause.id}
        className={`cause${isOpen ? " is-open" : ""}${cause.severity === "error" && cause.state === "open" ? " is-error" : ""}`}
      >
        <h3>
          <button
            type="button"
            className="cause-head"
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            onClick={() =>
              onViewChange({
                cause: isOpen ? null : cause.id,
                isListed: false,
                page: 0,
              })
            }
          >
            <span className="cause-title">{title}</span>
            <CauseBadge cause={cause} />
          </button>
        </h3>
        {isOpen && (
          <div id={bodyId} className="cause-body">
            {body(cause, lead, result)}
          </div>
        )}
      </section>
    );
  }

  function body(cause: Cause, lead: string, result: ValidationResult) {
    const { findings, kind } = cause;
    const n = findings.length;
    const open: OpenFinding = (returnTo, ...rest) => {
      // Come back to this cause, also when it was only open by default.
      onViewChange({ ...view, cause: cause.id });
      onOpenAssignment(returnTo, ...rest);
    };
    const isGroup =
      kind === "open" ||
      ((kind === "hours" || kind === "shift-count") && Boolean(roster));
    const isLong = n > LISTED;
    const list = (visible = findings) => (
      <FindingList
        review={review}
        findings={visible}
        names={names}
        roster={roster}
        schedule={schedule}
        page={view.page}
        onPage={(page) => onViewChange({ ...view, cause: cause.id, page })}
        hasText={!saysEverything(cause)}
        disabled={disabled}
        policy={policy}
        onOpen={open}
        onOutdated={issues.markOutdated}
        onQuickAssign={onQuickAssign}
      />
    );
    const toggleList = (
      <button
        type="button"
        className="btn-link cause-more"
        aria-expanded={view.isListed}
        onClick={() =>
          onViewChange({
            cause: cause.id,
            isListed: !view.isListed,
            page: 0,
          })
        }
      >
        {isGroup
          ? kind === "open"
            ? `Each open shift (${n})`
            : `Each finding (${n})`
          : view.isListed
            ? "Show fewer"
            : `Show all ${n}`}
      </button>
    );
    const firstOpen =
      kind === "open"
        ? findings.find(({ assignment_id: id }) => names.shift(id)?.open_shift)
        : undefined;
    return (
      <>
        {lead && <p>{kind === "hours" ? <Figures text={lead} /> : lead}</p>}
        {notes.map((note) => (
          <p key={note} className="cause-kept-note">
            <span className="visually-hidden">Note: </span>
            {note}
          </p>
        ))}
        {kind === "open" && (
          <OpenShiftCoverList
            review={review}
            cause={cause}
            names={names}
            schedule={schedule}
            roster={roster}
            policy={policy}
            returnFocus={returnFocus}
            onClearReturnFocus={clearReturnFocus}
            disabled={disabled}
            onOpen={open}
            onOutdated={issues.markOutdated}
            onQuickAssign={isEditable ? onQuickAssign : undefined}
          />
        )}
        {(kind === "hours" || kind === "shift-count") && roster && (
          <Shortfalls
            onOutdated={issues.markOutdated}
            shortfalls={findings}
            schedule={schedule}
            assignments={roster.openRows}
            returnFocus={returnFocus}
            onConsumeReturnFocus={onConsumeReturnFocus}
            onClearReturnFocus={clearReturnFocus}
            result={result}
            employeeNames={roster.employeeNames ?? noNames}
            disabled={disabled}
            onOpenAssignment={open}
          />
        )}
        {kind === "open" ? null : isGroup ? (
          <>
            {toggleList}
            {view.isListed && list()}
          </>
        ) : (
          <>
            {list(
              isLong && !view.isListed
                ? findings.slice(0, FIRST_FEW)
                : findings,
            )}
            {isLong && toggleList}
          </>
        )}
        <CauseActions
          isAccepted={cause.state === "accepted"}
          isSaving={disabled || accepts.isAccepting}
          canAccept={
            isEditable &&
            cause.severity === "warning" &&
            cause.state !== "explained"
          }
          note={typedNotes.get(cause.noteKey) ?? null}
          onNote={(note) => {
            clearReturnFocus();
            if (bulkNoteError) setBulkNoteError("");
            keepNote(cause, note);
          }}
          label={kind === "hours" ? "Accept for this schedule" : "Accept"}
          onAccept={(note) => settle(cause, note)}
          onUndo={() => settle(cause, null)}
        >
          {isEditable && firstOpen?.assignment_id && (
            <button
              type="button"
              className="btn btn-primary"
              data-finding-id="fill"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled && firstOpen.assignment_id)
                  open("fill", firstOpen.assignment_id);
              }}
            >
              Fill {n === 1 ? "it" : "them"}
            </button>
          )}
          {link && (
            <Link className="btn" to={link.to}>
              {link.label}
            </Link>
          )}
        </CauseActions>
      </>
    );
  }

  function settle(cause: Cause, note: string | null) {
    if (disabled || accepts.isAccepting) return;
    const saved =
      note === null
        ? accepts.undoAccept(cause)
        : accepts.accept([{ cause, note }]);
    // The cause moves between the groups with the button that was pressed.
    onViewChange({ ...view, cause: cause.id });
    void saved.then((isSaved) => {
      if (!isSaved) return;
      actionToFocus.current = true;
    });
  }
  const actionToFocus = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const focusAction = useEffectEvent(() => {
    if (!actionToFocus.current) return;
    actionToFocus.current = false;
    (
      root.current?.querySelector<HTMLElement>("[data-cause-action]") ??
      title.current
    )?.focus();
  });
  useEffect(() => focusAction(), [accepts.isAccepting, accepted]);

  const openCauseHasInlineNoteError = Boolean(
    openCause &&
    isEditable &&
    openCause.severity === "warning" &&
    openCause.state !== "explained" &&
    notesError(typedNotes.get(openCause.noteKey) ?? null),
  );

  const inner = (
    <div className="cause-panel" ref={root}>
      <header>
        <div>
          <h2 id="issues-title" tabIndex={-1} ref={title}>
            {heading}
          </h2>
          <p className="fine-print">
            {isChecking
              ? "Checking your rules…"
              : checkedAt && result
                ? `Checked ${clock(checkedAt)}`
                : "Not checked yet"}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          aria-disabled={disabled || isChecking || issues.outdated || undefined}
          onClick={() => {
            clearReturnFocus();
            if (!disabled && !isChecking && !issues.outdated) void issues.run();
          }}
        >
          Recheck
        </button>
        {canClose && (
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        )}
      </header>

      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={onReload}
            reloadLabel="Reload schedule"
          />
        </div>
      )}

      <div
        className="cause-scroll"
        onFocus={() => {
          wasInside.current = true;
        }}
        onBlur={(e) => {
          if (e.relatedTarget) wasInside.current = false;
        }}
      >
        <div className="cause-messages">
          {accepts.acceptError && (
            <p className="notice notice-error">{accepts.acceptError}</p>
          )}
          {bulkNoteError && (
            <p
              className="notice notice-error"
              role={openCauseHasInlineNoteError ? undefined : "alert"}
            >
              {bulkNoteError}
            </p>
          )}
          {status === "failed" && (
            <LoadError
              message={error}
              onRetry={issues.outdated ? onReload : () => void issues.run()}
              retryLabel={issues.outdated ? "Reload schedule" : undefined}
              disabled={disabled}
            />
          )}
          {status === "idle" && (
            <>
              <p className="muted">
                Schedules with more than 5,000 shifts are checked when you ask,
                so editing stays fast.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                onClick={() => {
                  title.current?.focus();
                  void issues.run();
                }}
              >
                Check rules now
              </button>
            </>
          )}
          {result && !result.complete && (
            <p className="notice notice-error">
              The check could not finish, so finalizing is paused until you
              recheck.
            </p>
          )}
          {result?.truncated && (
            <p className="fine-print">
              There is more than this list can hold. Fix some of these, then
              recheck.
            </p>
          )}
          {result?.complete && total === 0 && (
            <p className="notice notice-success">
              No blockers or warnings found.
              {isEditable && " This schedule is ready to finalize."}
            </p>
          )}
        </div>

        {showFilterBar && (
          <div
            className="cause-filter-bar"
            role="group"
            aria-label="Filter schedule findings"
          >
            {(
              [
                [
                  "all",
                  `All (${allFindingCount})`,
                  allFindingCount,
                  `${plural(allFindingCount, "finding")} across ${plural(causes.length, "group")}`,
                ],
                [
                  "error",
                  `Blockers (${blockerFindingCount})`,
                  blockerFindingCount,
                  `${plural(blockerFindingCount, "blocker")} in ${plural(blockerCauses.length, "group")}`,
                ],
                [
                  "warning",
                  `Warnings (${totalOpenWarnings})`,
                  totalOpenWarnings,
                  openShiftWarningCount > 0 && otherWarningCount > 0
                    ? `${plural(openShiftWarningCount, "open shift")} and ${plural(otherWarningCount, "other warning")} across ${plural(warningCauses.length, "group")}`
                    : openShiftWarningCount > 0
                      ? `${plural(openShiftWarningCount, "open shift")} in ${plural(warningCauses.length, "group")}`
                      : `${plural(totalOpenWarnings, "warning")} across ${plural(warningCauses.length, "group")}`,
                ],
                [
                  "accepted",
                  `Accepted (${acceptedFindingCount})`,
                  acceptedFindingCount,
                  `${plural(acceptedFindingCount, "accepted warning")} in ${plural(done.length, "group")}`,
                ],
                [
                  "explained",
                  `No action (${explainedFindingCount})`,
                  explainedFindingCount,
                  `${plural(explainedFindingCount, "explained finding")} in ${plural(explainedCauses.length, "group")}`,
                ],
              ] as const
            )
              .filter(
                ([key, , count]) =>
                  key === "all" || count > 0 || effectiveFilter === key,
              )
              .map(([key, label, , detail]) => (
                <button
                  key={key}
                  type="button"
                  className="pill"
                  title={detail}
                  aria-pressed={effectiveFilter === key}
                  onClick={() => {
                    clearReturnFocus();
                    setSeverityFilter(key);
                  }}
                >
                  {label}
                  <span className="visually-hidden">, {detail}</span>
                </button>
              ))}
          </div>
        )}

        {canAcceptAllWarnings &&
          (sameWarnings && confirmAcceptAll ? (
            <div className="cause-messages">
              <div className="notice notice-warn" role="status">
                <p>
                  Accept all{" "}
                  {confirmAcceptAll.reduce(
                    (sum, c) => sum + c.findings.length,
                    0,
                  )}{" "}
                  warnings across {confirmAcceptAll.length} groups? You can undo
                  any group before finalizing.
                </p>
                <div className="cluster">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={disabled || accepts.isAccepting}
                    onClick={() => setConfirmAcceptAll(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={disabled || accepts.isAccepting}
                    onClick={() => void acceptAllWarnings()}
                  >
                    {accepts.isAccepting
                      ? "Accepting…"
                      : `Accept all ${confirmAcceptAll.reduce((sum, c) => sum + c.findings.length, 0)}`}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="cause-messages" style={{ paddingBlock: "8px 0" }}>
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={disabled || accepts.isAccepting || undefined}
                onClick={requestAcceptAll}
              >
                Accept all {totalOpenWarnings} warnings…
              </button>
            </div>
          ))}

        {!isEditable && <AcceptedNotes accepted={accepted} />}

        {shownActive.map(section)}
        {shownDone.length > 0 && (
          <>
            {effectiveFilter !== "accepted" && (
              <h3 className="cause-group">Accepted</h3>
            )}
            {shownDone.map(section)}
          </>
        )}
        {causes.length > 0 &&
          shownActive.length === 0 &&
          shownDone.length === 0 && (
            <div className="cause-filter-empty cluster">
              <p className="fine-print" style={{ margin: 0 }}>
                No findings match this filter.
              </p>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => {
                  clearReturnFocus();
                  setSeverityFilter("all");
                }}
              >
                Show all ({plural(allFindingCount, "finding")})
              </button>
            </div>
          )}

        {schedule && roster && policy && schedules.length > 0 && (
          <IssuesBoundarySection
            schedule={schedule}
            schedules={schedules}
            roster={roster}
            policy={policy}
            disabled={disabled}
            onReloadNeighbors={onReloadNeighbors}
            onOpenAssignment={onOpenAssignment}
          />
        )}

        {causes.length > 0 && (
          <p className="fine-print" style={{ marginTop: 8, paddingInline: 16 }}>
            <Link to="/rules">Scheduling rules →</Link>
          </p>
        )}
      </div>
    </div>
  );

  return inner;
}

function IssuesBoundarySection({
  schedule,
  schedules,
  roster,
  policy,
  disabled,
  onReloadNeighbors,
  onOpenAssignment,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  disabled: boolean;
  onReloadNeighbors: (() => void) | null;
  onOpenAssignment: OpenFinding;
}) {
  const [choices, setChoices] = useState<NeighborChoices>({});
  const [open, setOpen] = useState(false);
  const boundary = useBoundary(schedule, schedules, roster.rows, policy, {
    choices,
    onChoose: (side, id) => setChoices((prev) => ({ ...prev, [side]: id })),
  });
  if (boundary.previous.options.length + boundary.next.options.length === 0)
    return null;
  const alertCount =
    boundary.alerts.length + boundary.longRuns + boundary.overtime;
  return (
    <section className={`cause${open ? " is-open" : ""}`}>
      <h3>
        <button
          type="button"
          className="cause-head"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="cause-title">Adjacent schedules</span>
          {alertCount > 0 ? (
            <span className="cause-count">{alertCount}</span>
          ) : (
            <span className="cause-chip">Boundary</span>
          )}
        </button>
      </h3>
      {open && (
        <div className="cause-body">
          <Suspense fallback={<LoadingLine text="Loading boundary alerts…" />}>
            <BoundaryReview
              schedule={schedule}
              roster={roster}
              policy={policy}
              boundary={boundary}
              onReloadNeighbors={disabled ? null : onReloadNeighbors}
              onOpenAssignment={(id) => onOpenAssignment("boundary", id)}
            />
          </Suspense>
        </div>
      )}
    </section>
  );
}

function matchesSeverityFilter(
  cause: Cause,
  filter: "all" | "error" | "warning" | "accepted" | "explained",
): boolean {
  if (filter === "all") return true;
  if (filter === "accepted") return cause.state === "accepted";
  if (filter === "explained") return cause.state === "explained";
  if (filter === "error")
    return cause.state === "open" && cause.severity === "error";
  return cause.state === "open" && cause.severity !== "error";
}

function CauseBadge({ cause }: { cause: Cause }) {
  if (cause.state === "explained")
    return (
      <span className="cause-chip">
        No action · {cause.findings.length}
        <span className="visually-hidden">
          {" "}
          {cause.findings.length === 1 ? "finding" : "findings"}
        </span>
      </span>
    );
  if (cause.state === "accepted")
    return (
      <span className="cause-chip is-ok">
        Accepted · {cause.findings.length}
        <span className="visually-hidden">
          {" "}
          {cause.findings.length === 1 ? "warning" : "warnings"}
        </span>
      </span>
    );
  return (
    <span
      className={`cause-count${cause.severity === "error" ? " is-error" : ""}`}
    >
      {cause.findings.length}
      {cause.severity === "error" && (
        <> {cause.findings.length === 1 ? "blocker" : "blockers"}</>
      )}
      {cause.severity !== "error" && (
        <span className="visually-hidden">
          {cause.findings.length === 1 ? " warning" : " warnings"}
        </span>
      )}
    </span>
  );
}

/** Sets the two totals, the first hours in the sentence, in bold. */
function Figures({ text }: { text: string }) {
  return text
    .split(/([\d.,]*\d h\b)/u)
    .map((part, index) =>
      index === 1 || index === 3 ? <strong key={index}>{part}</strong> : part,
    );
}
