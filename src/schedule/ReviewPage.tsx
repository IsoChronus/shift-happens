import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { BackIcon, CheckIcon, PrintIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import type { Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { notesError, plural } from "../lib/text";
import { warningCount, type ValidationResult } from "../lib/validation";
import { Confirmation, LoadError } from "../RecordControls";
import { AcceptanceForm, FindingList, ShortHours } from "./CauseParts";
import {
  asSentence,
  causeKey,
  causeLink,
  causeNames,
  causeNotes,
  causeTexts,
  findCause,
  fineChecks,
  saysEverything,
  scheduleDates,
  type Cause,
  type CauseNames,
  type CauseText,
} from "./causes";
import { OpenRows, PreferenceRows, type OpenShift } from "./ReviewRows";
import { Shortfalls } from "./Shortfalls";
import {
  useBoundary,
  type Boundary,
  type NeighborChoices,
} from "./useBoundary";
import type { Issues } from "./useIssues";

const BoundaryReview = lazy(() =>
  import("./BoundaryReview").then((m) => ({ default: m.BoundaryReview })),
);

/** What the page shows. It outlives the page, so opening a shift and coming
 * back loses neither the place nor a typed note. */
export interface ReviewView {
  /** The chosen decision, or `ADJACENT`. Null picks the first. */
  readonly selected: string | null;
  /** The page of a long list of findings. */
  readonly page: number;
  /** The finding whose shift was opened from here. */
  readonly opened: string | null;
  /** Adjacent finals picked before opening a shift or print preview. */
  readonly neighbors?: NeighborChoices;
}

const ADJACENT = "adjacent";
const noChecks: readonly string[] = [];

const isOpen = (cause: Cause) => cause.state === "open";

function boundaryStatus({ checking, previous, next }: Boundary) {
  if (checking) return "Checking…";
  if (previous.error || next.error) return "Could not be checked";
  if ([previous, next].some((side) => side.options.length && !side.selected))
    return "Choose a schedule";
  return null;
}

/** What crosses the edges of the schedule, or null until a neighbor is read. */
function boundaryText(
  { alerts, longRuns, overtime, hasEdge, sides }: Boundary,
  policy: SchedulingPolicy,
) {
  if (!hasEdge) return null;
  const found = [
    alerts.length &&
      plural(alerts.length, "short rest or overlap", "short rests or overlaps"),
    longRuns &&
      `${plural(longRuns, "run")} over ${plural(policy.maxConsecutiveWorkdays, "day")}`,
    overtime &&
      `${plural(overtime, "person", "people")} over ${formatHours(policy.weeklyOvertimeThresholdMinutes)} in a week`,
  ].filter(Boolean);
  return found.length
    ? found.join(", ")
    : `No boundary alerts between ${sides}`;
}

/**
 * What must be settled before finalizing, with the largest groups first. A row
 * keeps its place when it is accepted. When only part of a group is accepted,
 * the rest stands above it.
 */
function decisionsOf(causes: readonly Cause[]) {
  const shown = causes.filter((cause) => cause.state !== "explained");
  const sizes = new Map<string, number>();
  for (const { id, findings } of shown) {
    const key = causeKey(id);
    sizes.set(key, (sizes.get(key) ?? 0) + findings.length);
  }
  const size = (cause: Cause) => sizes.get(causeKey(cause.id)) ?? 0;
  return shown.sort(
    (a, b) =>
      Number(b.severity === "error") - Number(a.severity === "error") ||
      size(b) - size(a) ||
      causeKey(a.id).localeCompare(causeKey(b.id)) ||
      Number(isOpen(b)) - Number(isOpen(a)),
  );
}

export interface StagedChanges {
  readonly count: number;
  readonly open: () => void;
}

/** Review of one draft before it is finalized, in place of the board. */
export function ReviewPage({
  schedule,
  schedules,
  planDetail,
  roster,
  policy,
  issues,
  view,
  onViewChange,
  unsavedNotes,
  staged,
  discardNotes,
  onDiscardNotes,
  busy,
  disabled,
  message,
  onReload,
  onReloadNeighbors,
  onFinalize,
  onBack,
  onOpenAssignment,
  onQuickAssign,
  onAddShift,
  onOpenPrintPreview,
  resultBar,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  planDetail: string | undefined;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  issues: Issues;
  view: ReviewView;
  onViewChange: (update: (view: ReviewView) => ReviewView) => void;
  unsavedNotes: ReadonlyMap<string, string>;
  staged: StagedChanges | null;
  discardNotes: boolean;
  onDiscardNotes: (value: boolean) => void;
  /** The schedule is being finalized. */
  busy: boolean;
  /** Something else is being saved. */
  disabled: boolean;
  /** Why the last attempt did not work. */
  message: string;
  onReload: () => void;
  onReloadNeighbors: (() => void) | null;
  onFinalize: () => void;
  onBack: () => void;
  onOpenAssignment: (id: string, isSwap?: boolean) => void;
  onQuickAssign?:
    ((assignmentId: string, employeeId: string) => void) | undefined;
  onAddShift: (date: string) => void;
  onOpenPrintPreview: () => void;
  resultBar?: ReactNode;
}) {
  const { result, accepts, status, outdated, causes, typedNotes, keepNote } =
    issues;
  const { accepted } = accepts;
  const names = useMemo(() => causeNames(roster), [roster]);
  const decisions = useMemo(() => decisionsOf(causes), [causes]);
  const texts = useMemo(
    () => causeTexts(decisions, result, names),
    [decisions, result, names],
  );
  const fine = useMemo(
    () => (result ? fineChecks(result) : noChecks),
    [result],
  );
  const boundary = useBoundary(schedule, schedules, roster.rows, policy, {
    choices: view.neighbors,
    onChoose: (side, id) =>
      onViewChange((view) => ({
        ...view,
        neighbors: { ...view.neighbors, [side]: id },
      })),
  });
  const adjacent = [...boundary.previous.options, ...boundary.next.options];
  const left = useMemo(() => decisions.filter(isOpen), [decisions]);
  const openKeys = useMemo(
    () => new Set(left.map((cause) => causeKey(cause.id))),
    [left],
  );
  const problems = left.filter((cause) => cause.severity === "error");
  const showsAdjacent = view.selected === ADJACENT && adjacent.length > 0;
  const current = showsAdjacent
    ? undefined
    : (view.selected && findCause(decisions, view.selected)) ||
      left[0] ||
      decisions[0];
  const currentText = current && texts.get(current);
  const kept = useMemo(
    () => (current?.state === "accepted" ? causeNotes(current, accepted) : []),
    [current, accepted],
  );
  const isLocked = busy || disabled;
  const checkDisabled = isLocked || accepts.isAccepting;

  const root = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const finalizeButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  /** Counts the moves to another decision or a shift. A save that ends after
   * one leaves the place and the focus alone. */
  const moves = useRef(0);
  useAnnouncement(status === "checking" ? "Checking rules…" : null);
  useAnnouncement(message, "assertive");
  useAnnouncement(accepts.acceptError, "assertive");

  const canFinalize =
    result !== null &&
    result.complete &&
    !result.truncated &&
    !left.length &&
    !staged &&
    (!unsavedNotes.size || discardNotes);

  // The control that led here is gone, and so is a row whose shift changed.
  const placeFocus = useEffectEvent(() => {
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== title.current &&
      active.checkVisibility()
    )
      return;
    const opened =
      result &&
      view.opened &&
      root.current?.querySelector<HTMLElement>(
        `[data-finding-id="${CSS.escape(view.opened)}"]`,
      );
    const target = opened
      ? opened
      : result && ((view.opened && left.length) || view.selected === ADJACENT)
        ? heading.current
        : canFinalize
          ? finalizeButton.current
          : title.current;
    target?.focus();
  });
  const hasResult = result !== null;
  // A reload can remove the selected final and its entire review section.
  useEffect(() => placeFocus(), [hasResult, showsAdjacent]);

  /** In a narrow window the page scrolls, so the decision goes to its top. */
  function showDecision() {
    article.current?.scrollIntoView();
    return heading.current;
  }
  function noteField() {
    return (
      article.current?.querySelector<HTMLTextAreaElement>(
        ".review-decision textarea",
      ) ?? heading.current
    );
  }
  function select(selected: string, moveFocus = false) {
    // In a narrow window the decision is below the list it was chosen from.
    const isBelow =
      nav.current &&
      article.current &&
      article.current.getBoundingClientRect().top >=
        nav.current.getBoundingClientRect().bottom - 1;
    if (moveFocus || isBelow) focusAfterRender(showDecision);
    moves.current += 1;
    onViewChange((view) => ({ ...view, selected, page: 0 }));
  }
  async function accept(cause: Cause, note: string) {
    if (isLocked || accepts.isAccepting) return;
    const at = decisions.indexOf(cause);
    const next =
      [...decisions.slice(at + 1), ...decisions.slice(0, at)].find(isOpen) ??
      null;
    const move = moves.current;
    if (!(await accepts.accept([{ cause, note }]))) return;
    if (moves.current !== move) return;
    focusAfterRender(() =>
      next ? showDecision() : (finalizeButton.current ?? heading.current),
    );
    onViewChange((view) => ({
      ...view,
      selected: next?.id ?? cause.id,
      page: 0,
    }));
  }
  async function undo(cause: Cause) {
    if (isLocked || accepts.isAccepting) return;
    const move = moves.current;
    if (!(await accepts.undoAccept(cause))) return;
    if (moves.current !== move) return;
    focusAfterRender(noteField);
    onViewChange((view) => ({ ...view, selected: cause.id }));
  }
  const openShift: OpenShift = (returnTo, id, isSwap = false) => {
    moves.current += 1;
    onViewChange((view) => ({
      ...view,
      selected: current?.id ?? view.selected,
      opened: returnTo,
    }));
    onOpenAssignment(id, isSwap);
  };

  const [confirmAcceptAll, setConfirmAcceptAll] = useState<
    readonly Cause[] | null
  >(null);
  const total = roster.rows.length;
  const firstUnsaved = unsavedNotes.keys().next().value;
  const checkComplete = result !== null && result.complete && !result.truncated;
  const openWarnings = left.filter((c) => c.severity === "warning");
  const acceptingAll = !!confirmAcceptAll && accepts.isAccepting;
  const sameWarnings =
    checkComplete &&
    !problems.length &&
    confirmAcceptAll?.length === openWarnings.length &&
    confirmAcceptAll.every((group, index) => group === openWarnings[index]);
  const openCause = decisions.find((c) => c.kind === "open");
  const settledCount = decisions.length - left.length;
  const blockedByEdits =
    Boolean(staged) || (unsavedNotes.size > 0 && !discardNotes);
  const rawPct = !checkComplete
    ? 0
    : decisions.length === 0
      ? 100
      : Math.round((settledCount * 100) / decisions.length);
  const readinessPct = !checkComplete
    ? 0
    : left.length === 0 && !blockedByEdits
      ? 100
      : Math.min(99, rawPct);
  const decisionsTone = !checkComplete
    ? " is-warn"
    : problems.length > 0
      ? " is-error"
      : left.length === 0
        ? " is-ok"
        : " is-warn";
  const boundaryIssues =
    boundary.alerts.length + boundary.longRuns + boundary.overtime;
  const pendingBoundary = boundaryStatus(boundary);

  function decisionNote(cause: Cause) {
    return typedNotes.get(cause.noteKey) ?? texts.get(cause)?.suggestion ?? "";
  }

  function requestAcceptAll() {
    if (isLocked || accepts.isAccepting) return;
    // A draft from Issues or a reopened decision can be off screen.
    const invalid = openWarnings.find((cause) =>
      notesError(decisionNote(cause)),
    );
    if (invalid) {
      select(invalid.id);
      focusAfterRender(noteField);
    } else setConfirmAcceptAll(openWarnings);
  }

  async function acceptAllWarnings() {
    if (isLocked || accepts.isAccepting || !sameWarnings || !result) return;
    const saved = await accepts.accept(
      openWarnings.map((cause) => ({
        cause,
        note: decisionNote(cause),
      })),
    );
    setConfirmAcceptAll(null);
    if (!saved) return;
    focusAfterRender(() => finalizeButton.current ?? heading.current);
  }

  return (
    <div
      className="review-page"
      ref={root}
      onKeyDown={(e) => {
        if (
          e.key !== "Escape" ||
          e.repeat ||
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          busy ||
          document.querySelector("dialog[open], :popover-open")
        )
          return;
        e.preventDefault();
        onBack();
      }}
    >
      <header className="review-head">
        <button
          type="button"
          className="btn"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onBack();
          }}
        >
          <BackIcon />
          Back to schedule
        </button>
        <h1 id="page-title" ref={title} tabIndex={-1}>
          Review {scheduleDates(schedule)}
          {planDetail && <small> {planDetail}</small>}
        </h1>
        <span className="tag tag-draft">Draft</span>
      </header>

      {/* Surface 12 Bold: Interactive 4-Pillar Launch Readiness Cockpit */}
      <div
        className="review-cockpit"
        role="region"
        aria-label="Launch readiness pillars"
      >
        <div className="review-pillars">
          <button
            type="button"
            className={`review-pillar${roster.openRows.length === 0 ? " is-ok" : " is-warn"}`}
            disabled={!openCause}
            onClick={() => {
              if (openCause) select(openCause.id, true);
            }}
          >
            <span>Coverage</span>
            <strong>
              {roster.openRows.length === 0
                ? "All filled"
                : `${roster.openRows.length} open`}
            </strong>
          </button>
          <button
            type="button"
            className={`review-pillar${!checkComplete ? " is-warn" : problems.length === 0 ? " is-ok" : " is-error"}`}
            disabled={!problems[0]}
            onClick={() => {
              if (problems[0]) select(problems[0].id, true);
            }}
          >
            <span>Rules</span>
            <strong>
              {!checkComplete
                ? status === "checking"
                  ? "Checking…"
                  : outdated
                    ? "Reload needed"
                    : "Recheck needed"
                : problems.length === 0
                  ? "0 blockers"
                  : `${problems.length} to fix`}
            </strong>
          </button>
          <button
            type="button"
            className={`review-pillar${!pendingBoundary && boundaryIssues === 0 ? " is-ok" : " is-warn"}`}
            disabled={adjacent.length === 0}
            onClick={() => {
              if (adjacent.length > 0) select(ADJACENT, true);
            }}
          >
            <span>Boundaries</span>
            <strong>
              {pendingBoundary ??
                (adjacent.length === 0
                  ? "No adjacent finals"
                  : boundaryIssues === 0
                    ? "Clean"
                    : plural(boundaryIssues, "alert"))}
            </strong>
          </button>
          <button
            type="button"
            className={`review-pillar${decisionsTone}`}
            disabled={!left[0]}
            onClick={() => {
              const target = problems[0] ?? openWarnings[0] ?? left[0];
              if (target) select(target.id, true);
            }}
          >
            <span>Decisions</span>
            <strong>
              {!checkComplete
                ? "Waiting…"
                : decisions.length === 0
                  ? "Ready"
                  : `${settledCount}/${decisions.length} settled`}
            </strong>
          </button>
        </div>
        <div className="review-cockpit-right">
          <div
            className="review-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={readinessPct}
            aria-valuetext={
              !checkComplete
                ? "Rule check incomplete"
                : blockedByEdits
                  ? `${readinessPct}% — resolve unsaved notes or staged changes`
                  : `${readinessPct}% ready`
            }
            aria-label="Launch readiness"
          >
            <span style={{ width: `${readinessPct}%` }} />
          </div>
          {checkComplete &&
            openWarnings.length > 1 &&
            problems.length === 0 && (
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={isLocked || accepts.isAccepting || undefined}
                onClick={requestAcceptAll}
              >
                {acceptingAll
                  ? "Accepting…"
                  : `Accept all ${warningCount(openWarnings)} warnings…`}
              </button>
            )}
        </div>
      </div>
      {resultBar && <div className="review-result-pin">{resultBar}</div>}
      {confirmAcceptAll && (
        <Confirmation
          title={`Accept all ${warningCount(confirmAcceptAll)} warnings?`}
          confirmLabel={`Accept all ${warningCount(confirmAcceptAll)}`}
          busy={acceptingAll}
          confirmDisabled={isLocked || !sameWarnings}
          onCancel={() => setConfirmAcceptAll(null)}
          onConfirm={() => void acceptAllWarnings()}
        >
          {!sameWarnings && !acceptingAll ? (
            <p>
              The rule check changed. Close this dialog and review the warnings
              again.
            </p>
          ) : (
            <p>
              Each of the {confirmAcceptAll.length} groups keeps its current or
              suggested note. You can undo each group before finalizing.
            </p>
          )}
        </Confirmation>
      )}

      <div className="review-body">
        <div className="review-side">
          <nav aria-label="Decisions" ref={nav}>
            {result && (
              <>
                <h2>
                  {left.length
                    ? [
                        problems.length && `${problems.length} to fix`,
                        left.length > problems.length &&
                          `${left.length - problems.length} to decide`,
                      ]
                        .filter(Boolean)
                        .join(", ")
                    : decisions.length
                      ? "All decided"
                      : "Nothing to decide"}
                </h2>
                <ul>
                  {decisions.map((cause) => {
                    const { label, summary } = texts.get(cause)!;
                    const isAccepted = cause.state === "accepted";
                    return (
                      <li key={cause.id}>
                        <button
                          type="button"
                          className={`review-item${isAccepted ? " is-accepted" : cause.severity === "error" ? " is-error" : ""}`}
                          aria-current={cause === current || undefined}
                          onClick={() => select(cause.id)}
                        >
                          <i>
                            {isAccepted ? <CheckIcon /> : cause.findings.length}
                          </i>
                          <span>
                            <b>{label}</b>
                            <small>
                              {!isAccepted
                                ? summary
                                : openKeys.has(causeKey(cause.id))
                                  ? `${cause.findings.length} accepted`
                                  : "Accepted"}
                            </small>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </nav>
          {adjacent.length > 0 && (
            <div className="review-adjacent">
              <h2>Good to know</h2>
              <button
                type="button"
                className="review-item"
                aria-current={showsAdjacent || undefined}
                onClick={() => select(ADJACENT)}
              >
                <span>
                  <b>Schedules before and after</b>
                  <small>
                    {pendingBoundary ??
                      boundaryText(boundary, policy) ??
                      adjacent.map(scheduleDates).join(", ")}
                  </small>
                </span>
              </button>
            </div>
          )}
          {fine.length > 0 && (
            <div className="review-fine">
              <h2>Already fine{adjacent.length > 0 && " in this schedule"}</h2>
              <ul>
                {fine.map((text) => (
                  <li key={text}>
                    <CheckIcon />
                    {text}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <article
          ref={article}
          key={current ? causeKey(current.id) : (view.selected ?? "")}
          aria-labelledby="review-subject"
        >
          <div className="review-scroll">
            {message && <p className="notice notice-error">{message}</p>}
            {accepts.acceptError && (
              <p className="notice notice-error">{accepts.acceptError}</p>
            )}
            {status === "failed" && (
              <LoadError
                message={issues.error}
                onRetry={outdated ? onReload : () => void issues.run()}
                retryLabel={outdated ? "Reload schedule" : undefined}
                disabled={checkDisabled}
              />
            )}
            {result && (!result.complete || result.truncated) && (
              <p className="notice notice-error">
                {result.truncated
                  ? "There is more than this list can hold. Fix some of these, then recheck."
                  : "The check could not finish, so finalizing is paused until you recheck."}{" "}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={checkDisabled}
                  onClick={() => void issues.run()}
                >
                  Recheck
                </button>
              </p>
            )}
            {firstUnsaved !== undefined && (
              <div className="notice notice-warn review-unsaved">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-disabled={isLocked || undefined}
                  onClick={() => {
                    if (!isLocked) onOpenAssignment(firstUnsaved);
                  }}
                >
                  Review unsaved notes ({unsavedNotes.size})
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={discardNotes}
                    disabled={busy}
                    onChange={(e) => onDiscardNotes(e.target.checked)}
                  />{" "}
                  Discard unsaved notes when finalizing
                </label>
              </div>
            )}
            {showsAdjacent ? (
              <>
                <h2 id="review-subject" ref={heading} tabIndex={-1}>
                  Schedules before and after
                </h2>
                <Suspense
                  fallback={<LoadingLine text="Loading adjacent schedules…" />}
                >
                  <BoundaryReview
                    schedule={schedule}
                    roster={roster}
                    policy={policy}
                    boundary={boundary}
                    onReloadNeighbors={checkDisabled ? null : onReloadNeighbors}
                    onOpenAssignment={(id) => onOpenAssignment(id)}
                  />
                </Suspense>
              </>
            ) : result && current && currentText ? (
              <Decision text={currentText} heading={heading}>
                {current.kind === "hours" ? (
                  <HoursBody
                    cause={current}
                    shortage={currentText.shortage}
                    result={result}
                    names={names}
                    roster={roster}
                    schedule={schedule}
                    opened={view.opened}
                    disabled={isLocked}
                    onOutdated={issues.markOutdated}
                    onOpen={openShift}
                    onAddShift={onAddShift}
                  />
                ) : current.kind === "open" ? (
                  <OpenRows
                    cause={current}
                    names={names}
                    roster={roster}
                    schedule={schedule}
                    policy={policy}
                    opened={view.opened}
                    disabled={isLocked}
                    onOutdated={issues.markOutdated}
                    onOpen={openShift}
                    onQuickAssign={onQuickAssign}
                  />
                ) : current.kind === "preference" ? (
                  <PreferenceRows
                    cause={current}
                    names={names}
                    opened={view.opened}
                    disabled={isLocked}
                    onOpen={openShift}
                  />
                ) : (
                  <OtherBody
                    cause={current}
                    names={names}
                    roster={roster}
                    schedule={schedule}
                    policy={policy}
                    page={view.page}
                    onPage={(page) =>
                      onViewChange((view) => ({ ...view, page }))
                    }
                    disabled={isLocked}
                    onOpen={openShift}
                  />
                )}
              </Decision>
            ) : (
              <>
                <h2 id="review-subject" ref={heading} tabIndex={-1}>
                  {result
                    ? "Nothing to decide"
                    : status === "checking"
                      ? "Checking rules…"
                      : outdated
                        ? "Review paused"
                        : "Not checked yet"}
                </h2>
                <p className="review-lead">
                  {result
                    ? result.complete
                      ? "The check found nothing that needs your say."
                      : "The check did not finish."
                    : status === "checking"
                      ? "This takes a moment on a long schedule."
                      : "The rules must be checked before you can finalize."}
                </p>
              </>
            )}
          </div>
          {current && currentText && (
            <DecisionBar
              cause={current}
              note={decisionNote(current)}
              kept={kept}
              isSaving={accepts.isAccepting || isLocked}
              onNote={(note) =>
                keepNote(
                  current,
                  note === (currentText.suggestion ?? "") ? null : note,
                )
              }
              onAccept={(note) => void accept(current, note)}
              onUndo={() => void undo(current)}
            />
          )}
        </article>
      </div>

      <footer className="review-foot">
        <p>
          <b>
            {total - roster.openRows.length}/{total} shifts filled.
          </b>{" "}
          {staged
            ? `Apply or clear ${plural(staged.count, "staged change")} in Type before finalizing.`
            : "Finalizing makes the schedule read-only. You can reopen it as a draft."}
        </p>
        <button
          type="button"
          className="btn"
          aria-disabled={isLocked || undefined}
          onClick={() => {
            if (!isLocked) onOpenPrintPreview();
          }}
        >
          <PrintIcon />
          Preview print
        </button>
        <FinalizeButton
          buttonRef={finalizeButton}
          status={status}
          outdated={outdated}
          result={result}
          problems={problems.length}
          left={left.length}
          hasUnsaved={unsavedNotes.size > 0 && !discardNotes}
          staged={staged}
          busy={busy}
          disabled={checkDisabled}
          onCheck={() => {
            focusAfterRender(() => title.current, true);
            if (outdated) onReload();
            else void issues.run();
          }}
          onNext={() => {
            const next = problems[0] ?? left[0];
            if (next) select(next.id, true);
          }}
          onNotes={() => {
            if (firstUnsaved !== undefined) onOpenAssignment(firstUnsaved);
          }}
          onFinalize={onFinalize}
        />
      </footer>
    </div>
  );
}

function Decision({
  text: { title, reviewTitle, lead },
  heading,
  children,
}: {
  text: CauseText;
  heading: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  return (
    <>
      <h2 id="review-subject" ref={heading} tabIndex={-1}>
        {reviewTitle ?? title}
      </h2>
      {lead && <p className="review-lead">{lead}</p>}
      {children}
    </>
  );
}

/** Too few hours: the two totals, who is short, and the ways out. */
function HoursBody({
  cause,
  shortage,
  result,
  names,
  roster,
  schedule,
  opened,
  disabled,
  onOutdated,
  onOpen,
  onAddShift,
}: {
  cause: Cause;
  shortage: CauseText["shortage"];
  result: ValidationResult;
  names: CauseNames;
  roster: AssignmentIndex;
  schedule: Schedule;
  opened: string | null;
  disabled: boolean;
  onOutdated: () => void;
  onOpen: OpenShift;
  onAddShift: (date: string) => void;
}) {
  const link = useMemo(() => causeLink(cause), [cause]);
  const hasOpenings = useMemo(
    () => roster.openRows.some((r) => !r.locked),
    [roster.openRows],
  );
  return (
    <>
      {shortage && (
        <dl className="review-bars">
          <div>
            <dt>Minimum hours</dt>
            <dd>{formatHours(shortage.minimum)}</dd>
          </div>
          <div className="is-schedule">
            <dt>Available shift hours</dt>
            <dd
              style={
                {
                  "--share": shortage.shifts / shortage.minimum,
                } as CSSProperties
              }
            >
              {formatHours(shortage.shifts)}
            </dd>
          </div>
        </dl>
      )}
      <div className="review-two">
        <ShortHours cause={cause} names={names} />
        <div>
          <h3>What you can do</h3>
          <ul className="review-options">
            {!shortage && <li>Give more shifts to the people who are short</li>}
            {link && (
              <li>
                <Link to={link.to}>Lower a minimum</Link> if these hours are out
                of date
              </li>
            )}
            <li>
              <button
                type="button"
                className="btn-link"
                aria-disabled={disabled || undefined}
                onClick={() => {
                  if (disabled) return;
                  const first =
                    shortage?.start ??
                    cause.findings.reduce((earliest, { context }) => {
                      const start = context.period_start;
                      return typeof start === "string" && start < earliest
                        ? start
                        : earliest;
                    }, schedule.end_date);
                  onAddShift(first);
                }}
              >
                Add shifts
              </button>{" "}
              such as a project day
            </li>
            <li>Accept it and keep a note with the schedule</li>
          </ul>
        </div>
      </div>
      {hasOpenings && (
        <div className="review-shortfalls">
          <Shortfalls
            shortfalls={cause.findings}
            result={result}
            employeeNames={roster.employeeNames}
            assignments={roster.rows}
            schedule={schedule}
            disabled={disabled}
            onOutdated={onOutdated}
            returnFocus={opened}
            onOpenAssignment={(focus, id) => onOpen(focus, id)}
          />
        </div>
      )}
    </>
  );
}

function OtherBody({
  cause,
  names,
  roster,
  schedule,
  policy,
  page,
  onPage,
  disabled,
  onOpen,
}: {
  cause: Cause;
  names: CauseNames;
  roster: AssignmentIndex;
  schedule: Schedule;
  policy: SchedulingPolicy;
  page: number;
  onPage: (page: number) => void;
  disabled: boolean;
  onOpen: OpenShift;
}) {
  const link = useMemo(() => causeLink(cause), [cause]);
  return (
    <>
      <FindingList
        findings={cause.findings}
        names={names}
        roster={roster}
        schedule={schedule}
        page={page}
        onPage={onPage}
        hasText={!saysEverything(cause)}
        disabled={disabled}
        policy={policy}
        onOpen={(returnTo, id, _employee, isSwap) =>
          onOpen(returnTo, id, isSwap)
        }
      />
      {link && (
        <p className="review-link">
          <Link to={link.to}>{link.label}</Link>
        </p>
      )}
    </>
  );
}

/** Accepts a decision with its note, or says that it was accepted. */
function DecisionBar({
  cause,
  note,
  kept,
  isSaving,
  onNote,
  onAccept,
  onUndo,
}: {
  cause: Cause;
  note: string;
  kept: readonly string[];
  isSaving: boolean;
  onNote: (note: string) => void;
  onAccept: (note: string) => void;
  onUndo: () => void;
}) {
  if (cause.severity === "error")
    return (
      <p className="review-decision is-error">
        {cause.findings.length === 1
          ? "Fix this before finalizing. It can’t be accepted."
          : "Fix these before finalizing. They can’t be accepted."}
      </p>
    );
  if (cause.state === "accepted")
    return (
      <div className="review-decision is-accepted">
        <CheckIcon />
        <p>
          <b>Accepted.</b> {kept.map(asSentence).join(" ")}
        </p>
        <button
          type="button"
          className="btn"
          aria-disabled={isSaving || undefined}
          onClick={() => {
            if (!isSaving) onUndo();
          }}
        >
          Undo
        </button>
      </div>
    );
  const count = cause.findings.length;
  return (
    <AcceptanceForm
      review
      isSaving={isSaving}
      note={note}
      onNote={onNote}
      onAccept={onAccept}
      label={count > 1 ? `Accept all ${count}` : "Accept"}
    />
  );
}

/** The last step. Until it can be taken, it says what is in the way. */
function FinalizeButton({
  buttonRef,
  status,
  outdated,
  result,
  problems,
  left,
  hasUnsaved,
  staged,
  busy,
  disabled,
  onCheck,
  onNext,
  onNotes,
  onFinalize,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  status: Issues["status"];
  outdated: boolean;
  result: ValidationResult | null;
  problems: number;
  left: number;
  hasUnsaved: boolean;
  staged: StagedChanges | null;
  busy: boolean;
  disabled: boolean;
  onCheck: () => void;
  onNext: () => void;
  onNotes: () => void;
  onFinalize: () => void;
}) {
  let blockerLabel = "";
  let blockerAction: (() => void) | null = null;
  let isReady = false;
  if (busy) {
    blockerLabel = "";
  } else if (outdated) {
    blockerLabel = "Reload schedule";
    blockerAction = onCheck;
  } else if (!result) {
    blockerLabel =
      status === "checking" ? "Checking rules…" : "Check the rules first";
    blockerAction = status === "checking" ? null : onCheck;
  } else if (problems) {
    blockerLabel = `Review ${plural(problems, "problem")} to fix`;
    blockerAction = onNext;
  } else if (!result.complete || result.truncated) {
    blockerLabel = "Recheck rules";
    blockerAction = onCheck;
  } else if (left) {
    blockerLabel = `Review ${left} remaining`;
    blockerAction = onNext;
  } else if (hasUnsaved) {
    blockerLabel = "Review unsaved notes";
    blockerAction = onNotes;
  } else if (staged) {
    blockerLabel = "Review staged changes";
    blockerAction = staged.open;
  } else isReady = true;
  if (disabled) blockerAction = null;
  return (
    <div className="cluster">
      {!isReady && blockerLabel && (
        <button
          type="button"
          className="btn review-finalize is-waiting"
          aria-disabled={blockerAction === null || undefined}
          onClick={() => blockerAction?.()}
        >
          {blockerLabel}
        </button>
      )}
      <button
        ref={buttonRef}
        type="button"
        className="btn btn-primary review-finalize"
        disabled={!isReady || disabled || busy}
        onClick={() => {
          if (isReady && !disabled && !busy) onFinalize();
        }}
      >
        {busy ? "Finalizing…" : "Finalize schedule"}
      </button>
    </div>
  );
}
