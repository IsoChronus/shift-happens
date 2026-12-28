import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { BackIcon, CheckIcon, PrintIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import type { Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { notesError, plural } from "../lib/text";
import { warningCount } from "../lib/validation";
import { LoadError } from "../RecordControls";
import {
  causeKey,
  causeNames,
  causeTexts,
  fineChecks,
  scheduleDates,
  type Cause,
} from "./causes";
import {
  useBoundary,
  type Boundary,
  type NeighborChoices,
} from "./useBoundary";
import type { Issues } from "./useIssues";

const BoundaryReview = lazy(() =>
  import("./BoundaryReview").then((m) => ({ default: m.BoundaryReview })),
);

/** Persists adjacent final selections while previewing print or inspecting shifts. */
export interface ReviewView {
  readonly selected: string | null;
  readonly page: number;
  readonly opened: string | null;
  readonly neighbors?: NeighborChoices;
}

const noChecks: readonly string[] = [];
const isOpen = (cause: Cause) => cause.state === "open";

function boundaryStatus({ checking, previous, next }: Boundary) {
  if (checking) return "Checking…";
  if (previous.error || next.error) return "Could not be checked";
  if ([previous, next].some((side) => side.options.length && !side.selected))
    return "Choose a schedule";
  return null;
}

function boundarySummary(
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

/** Focused pre-finalization checklist. Resolution of individual shifts and
 * warning notes lives in the docked Issues panel on the board. */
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
  onOpenIssue,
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
  busy: boolean;
  disabled: boolean;
  message: string;
  onReload: () => void;
  onReloadNeighbors: (() => void) | null;
  onFinalize: () => void;
  onBack: () => void;
  onOpenAssignment: (id: string, isSwap?: boolean) => void;
  onOpenIssue?: ((causeId: string, invalidNote?: string) => void) | undefined;
  onOpenPrintPreview: () => void;
  resultBar?: ReactNode;
}) {
  const { result, accepts, status, outdated, causes, typedNotes } = issues;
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
      onViewChange((prev) => ({
        ...prev,
        neighbors: { ...prev.neighbors, [side]: id },
      })),
  });
  const adjacent = [...boundary.previous.options, ...boundary.next.options];
  const left = useMemo(() => decisions.filter(isOpen), [decisions]);
  const accepted = useMemo(
    () => decisions.filter((c) => c.state === "accepted"),
    [decisions],
  );
  const problems = left.filter((cause) => cause.severity === "error");
  const openWarnings = left.filter((cause) => cause.severity === "warning");
  const blockerCount = warningCount(problems);
  const openShiftCount = warningCount(
    openWarnings.filter((cause) => cause.kind === "open"),
  );
  const openWarningCount = warningCount(openWarnings);
  const otherWarningCount = openWarningCount - openShiftCount;
  const acceptedCount = warningCount(accepted);

  const isLocked = busy || disabled;
  const checkDisabled = isLocked || accepts.isAccepting;
  const checkComplete = result !== null && result.complete && !result.truncated;
  const total = roster.rows.length;
  const filled = total - roster.openRows.length;
  const firstUnsaved = unsavedNotes.keys().next().value;
  const canFinalize =
    checkComplete &&
    !left.length &&
    !staged &&
    (!unsavedNotes.size || discardNotes);

  const [confirmAcceptAll, setConfirmAcceptAll] = useState<
    readonly Cause[] | null
  >(null);
  const confirmWarningCount = confirmAcceptAll
    ? warningCount(confirmAcceptAll)
    : 0;
  const [noteWarning, setNoteWarning] = useState("");
  const sameWarnings =
    checkComplete &&
    !problems.length &&
    confirmAcceptAll !== null &&
    confirmAcceptAll.length === openWarnings.length &&
    confirmAcceptAll.every((group, index) => group === openWarnings[index]);
  if (confirmAcceptAll !== null && !sameWarnings && !accepts.isAccepting)
    setConfirmAcceptAll(null);

  const title = useRef<HTMLHeadingElement>(null);
  const finalizeButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  useAnnouncement(status === "checking" ? "Checking rules…" : null);
  useAnnouncement(message, "assertive");
  useAnnouncement(accepts.acceptError || noteWarning || null, "assertive");

  const placeFocus = useEffectEvent(() => {
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== title.current &&
      active.checkVisibility()
    )
      return;
    (canFinalize ? finalizeButton.current : title.current)?.focus();
  });
  const hasResult = result !== null;
  useEffect(() => placeFocus(), [hasResult]);

  function decisionNote(cause: Cause) {
    return typedNotes.get(cause.noteKey) ?? texts.get(cause)?.suggestion ?? "";
  }

  function requestAcceptAll() {
    if (isLocked || accepts.isAccepting || !checkComplete || problems.length)
      return;
    setNoteWarning("");
    const invalid = openWarnings.find((cause) =>
      notesError(decisionNote(cause)),
    );
    if (invalid) {
      const errorMessage = notesError(decisionNote(invalid));
      const label = texts.get(invalid)?.title ?? "a warning group";
      setNoteWarning(
        `Fix the note on "${label}" in Issues first: ${errorMessage}`,
      );
      if (onOpenIssue) onOpenIssue(invalid.id, errorMessage);
      return;
    }
    setConfirmAcceptAll(openWarnings);
  }

  async function acceptAllWarnings() {
    if (isLocked || accepts.isAccepting || !sameWarnings || !confirmAcceptAll)
      return;
    const invalid = confirmAcceptAll.find((cause) =>
      notesError(decisionNote(cause)),
    );
    if (invalid) {
      setConfirmAcceptAll(null);
      const errorMessage = notesError(decisionNote(invalid));
      const label = texts.get(invalid)?.title ?? "a warning group";
      setNoteWarning(
        `Fix the note on "${label}" in Issues first: ${errorMessage}`,
      );
      if (onOpenIssue) onOpenIssue(invalid.id, errorMessage);
      return;
    }
    setNoteWarning("");
    const saved = await accepts.accept(
      confirmAcceptAll.map((cause) => ({
        cause,
        note: decisionNote(cause),
      })),
    );
    setConfirmAcceptAll(null);
    if (saved) focusAfterRender(() => finalizeButton.current ?? title.current);
  }

  const pendingBoundary = boundaryStatus(boundary);
  const boundaryNote =
    pendingBoundary ??
    boundarySummary(boundary, policy) ??
    (adjacent.length ? adjacent.map(scheduleDates).join(", ") : null);
  const boundaryAlertCount =
    boundary.alerts.length + boundary.longRuns + boundary.overtime;

  return (
    <div
      className="review-page"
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
          className="btn btn-sm btn-quiet"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onBack();
          }}
        >
          <BackIcon />
          Back to schedule
        </button>
        <h1 id="page-title" ref={title} tabIndex={-1}>
          Finalize checklist · {scheduleDates(schedule)}
          {planDetail && <small> {planDetail}</small>}
        </h1>
        <span className="tag tag-draft">Draft</span>
      </header>

      {resultBar && <div className="review-result-pin">{resultBar}</div>}

      <div className="review-checklist-body">
        <div className="review-checklist-inner">
          <div className="review-counts-strip" role="status">
            <span>
              <strong>
                {filled}/{total}
              </strong>{" "}
              shifts filled
            </span>
            <span
              className={blockerCount > 0 ? "tag tag-danger" : "tag tag-ok"}
            >
              {plural(blockerCount, "blocker")}
            </span>
            {openShiftCount > 0 && (
              <span className="tag tag-warn">
                {plural(openShiftCount, "open shift")}
              </span>
            )}
            <span
              className={otherWarningCount > 0 ? "tag tag-warn" : "tag tag-ok"}
            >
              {openShiftCount > 0
                ? plural(otherWarningCount, "other warning")
                : plural(openWarningCount, "warning")}
            </span>
            {accepted.length > 0 && (
              <span className="tag">
                {plural(acceptedCount, "warning")} accepted (
                {plural(accepted.length, "group")})
              </span>
            )}
            {adjacent.length > 0 && (
              <span
                className={`tag ${boundaryAlertCount > 0 ? "tag-warn" : ""}`}
              >
                {boundaryAlertCount > 0
                  ? plural(boundaryAlertCount, "boundary alert")
                  : "Boundaries checked"}
              </span>
            )}
          </div>

          {message && <p className="notice notice-error">{message}</p>}
          {accepts.acceptError && (
            <p className="notice notice-error">{accepts.acceptError}</p>
          )}
          {noteWarning && (
            <p className="notice notice-error" role="alert">
              {noteWarning}
            </p>
          )}

          {staged && (
            <div className="notice notice-warn cluster">
              <p>
                Quick edit has {plural(staged.count, "staged change")}. Apply or
                clear them before finalizing.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={isLocked}
                onClick={() => {
                  onBack();
                  staged.open();
                }}
              >
                Open Quick edit
              </button>
            </div>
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

          {status === "failed" && (
            <LoadError
              message={issues.error}
              onRetry={outdated ? onReload : () => void issues.run()}
              retryLabel={outdated ? "Reload schedule" : undefined}
              disabled={checkDisabled}
            />
          )}

          {!result && status !== "failed" && (
            <section className="review-section-card">
              <div className="review-section-head">
                <h2>
                  {status === "checking"
                    ? "Checking schedule rules…"
                    : outdated
                      ? "Schedule changed"
                      : "Rule check required"}
                </h2>
                {status !== "checking" && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={checkDisabled}
                    onClick={() => {
                      if (outdated) onReload();
                      else void issues.run();
                    }}
                  >
                    {outdated ? "Reload schedule" : "Check rules now"}
                  </button>
                )}
              </div>
              <p className="fine-print">
                Run a complete rule check before finalizing this draft.
              </p>
            </section>
          )}

          {result && (!result.complete || result.truncated) && (
            <div className="notice notice-error cluster">
              <p>
                {result.truncated
                  ? "Too many findings to show in one pass. Resolve items in Issues, then recheck."
                  : "The check could not finish, so finalizing is paused until you recheck."}
              </p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={checkDisabled}
                onClick={() => void issues.run()}
              >
                Recheck
              </button>
            </div>
          )}

          {result && (
            <section className="review-section-card">
              <div className="review-section-head">
                <h2>
                  {left.length === 0
                    ? "Checks & warnings"
                    : `Unresolved groups (${left.length})`}
                </h2>
                {checkComplete &&
                  openWarnings.length > 0 &&
                  problems.length === 0 &&
                  !confirmAcceptAll && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-disabled={
                        isLocked || accepts.isAccepting || undefined
                      }
                      onClick={requestAcceptAll}
                    >
                      {openWarningCount === 1
                        ? "Accept 1 warning…"
                        : openWarnings.length === 1
                          ? `Accept ${openWarningCount} warnings (1 group)…`
                          : `Accept all ${openWarningCount} warnings (${openWarnings.length} groups)…`}
                    </button>
                  )}
              </div>

              {sameWarnings && confirmAcceptAll && (
                <div className="notice notice-warn" role="status">
                  <p>
                    {confirmWarningCount === 1
                      ? "Accept 1 warning (1 group)?"
                      : confirmAcceptAll.length === 1
                        ? `Accept all ${confirmWarningCount} warnings in 1 group?`
                        : `Accept all ${confirmWarningCount} warnings across ${confirmAcceptAll.length} groups?`}{" "}
                    Each group keeps its current or suggested note and can be
                    undone before finalizing.
                  </p>
                  <div className="cluster">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={isLocked || accepts.isAccepting}
                      onClick={() => setConfirmAcceptAll(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={isLocked || accepts.isAccepting}
                      onClick={() => void acceptAllWarnings()}
                    >
                      {accepts.isAccepting
                        ? "Accepting…"
                        : confirmWarningCount === 1
                          ? "Accept 1 warning"
                          : confirmAcceptAll.length === 1
                            ? `Accept ${confirmWarningCount} warnings`
                            : `Accept all ${confirmWarningCount} warnings`}
                    </button>
                  </div>
                </div>
              )}

              {left.length === 0 ? (
                <p className="fine-print">
                  No unresolved blockers or warnings remain.
                </p>
              ) : (
                <ul className="review-checklist-rows">
                  {left.map((cause) => {
                    const text = texts.get(cause);
                    const isError = cause.severity === "error";
                    return (
                      <li key={cause.id} className="review-checklist-row">
                        <div className="review-checklist-row-text">
                          <span className="cluster">
                            <span
                              className={`tag ${isError ? "tag-danger" : "tag-warn"}`}
                            >
                              {cause.findings.length}{" "}
                              {isError ? "blocker" : "warning"}
                              {cause.findings.length === 1 ? "" : "s"}
                            </span>
                            <strong>{text?.label ?? cause.id}</strong>
                          </span>
                          {text?.summary && <small>{text.summary}</small>}
                        </div>
                        {onOpenIssue && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={isLocked}
                            onClick={() => onOpenIssue(cause.id)}
                          >
                            Resolve in Issues →
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {accepted.length > 0 && (
                <details className="as-fold">
                  <summary>
                    Accepted warnings ({plural(acceptedCount, "warning")} in{" "}
                    {plural(accepted.length, "group")})
                  </summary>
                  <ul className="review-checklist-rows">
                    {accepted.map((cause) => {
                      const text = texts.get(cause);
                      return (
                        <li key={cause.id} className="review-checklist-row">
                          <div className="review-checklist-row-text">
                            <span className="cluster">
                              <CheckIcon />
                              <strong>{text?.label ?? cause.id}</strong>
                              <span className="fine-print">
                                ({plural(cause.findings.length, "warning")})
                              </span>
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm btn-quiet"
                            disabled={isLocked || accepts.isAccepting}
                            onClick={() => void accepts.undoAccept(cause)}
                          >
                            Undo
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}

              {fine.length > 0 && (
                <div className="review-fine">
                  <ul className="cluster" style={{ gap: "4px 12px" }}>
                    {fine.map((item) => (
                      <li key={item}>
                        <CheckIcon />
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {adjacent.length > 0 && (
            <section className="review-section-card">
              <div className="review-section-head">
                <h2>Schedules before &amp; after</h2>
                {boundaryNote && (
                  <span className="fine-print">{boundaryNote}</span>
                )}
              </div>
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
            </section>
          )}
        </div>
      </div>

      <footer className="review-foot">
        <div className="review-foot-status">
          <p>
            <b>
              {filled}/{total} shifts filled.
            </b>{" "}
            {staged
              ? `Apply or clear ${plural(staged.count, "staged change")} in Quick edit before finalizing.`
              : blockerCount > 0
                ? `${plural(blockerCount, "blocker")} must be fixed before finalizing.`
                : openWarningCount > 0
                  ? openWarningCount === 1
                    ? "1 warning (1 group) still needs a decision."
                    : `${plural(openWarningCount, "warning")} across ${plural(openWarnings.length, "group")} still need a decision.`
                  : unsavedNotes.size > 0 && !discardNotes
                    ? `${plural(unsavedNotes.size, "unsaved shift note")} must be reviewed or discarded.`
                    : "Finalizing makes the schedule read-only. You can reopen it as a draft."}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-quiet"
          aria-disabled={isLocked || undefined}
          onClick={() => {
            if (!isLocked) onOpenPrintPreview();
          }}
        >
          <PrintIcon />
          Preview print
        </button>
        <button
          ref={finalizeButton}
          type="button"
          className="btn btn-primary review-finalize"
          disabled={!canFinalize || checkDisabled || busy}
          onClick={() => {
            if (canFinalize && !checkDisabled && !busy) onFinalize();
          }}
        >
          {busy ? "Finalizing…" : "Finalize schedule"}
        </button>
      </footer>
    </div>
  );
}
