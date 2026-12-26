import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { guardWrite } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import type { AssignmentIndex } from "./lib/board";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { unreachableResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import {
  historyUnavailable,
  needsScheduleReload,
  type Schedule,
} from "./lib/schedules";
import type { SchedulingPolicy } from "./lib/schedulingPolicy";
import { plural } from "./lib/text";
import { finalizeSchedule, type ValidationResult } from "./lib/validation";
import { AcceptedNotes } from "./schedule/CauseParts";
import {
  ReviewPage,
  type ReviewView,
  type StagedChanges,
} from "./schedule/ReviewPage";
import type { Issues } from "./schedule/useIssues";

const freshView: ReviewView = {
  selected: null,
  page: 0,
  opened: null,
};

/**
 * Finalizing one schedule: the button that starts it, the review that takes the
 * place of the board, and what came of it.
 */
export function Finalization({
  schedule,
  schedules,
  planDetail,
  policy,
  issues,
  unsavedNotes,
  staged,
  isReviewing,
  onReview,
  onLeaveReview,
  disabled = false,
  onChanged,
  onReload,
  onReloadNeighbors,
  roster,
  onOpenAssignment,
  onQuickAssign,
  onAddShift,
  onOpenPrintPreview,
  resultBar,
  children,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  planDetail: string | undefined;
  policy: SchedulingPolicy;
  issues: Issues;
  unsavedNotes: ReadonlyMap<string, string>;
  staged: StagedChanges | null;
  isReviewing: boolean;
  onReview: () => void;
  onLeaveReview: () => void;
  disabled?: boolean;
  onChanged: (schedule: Schedule, historyUnavailable?: boolean) => void;
  onReload: () => void;
  onReloadNeighbors: (() => void) | null;
  roster: AssignmentIndex;
  onOpenAssignment: (id: string, isSwap?: boolean) => void;
  onQuickAssign?:
    ((assignmentId: string, employeeId: string) => void) | undefined;
  onAddShift: (date: string) => void;
  onOpenPrintPreview: () => void;
  resultBar?: ReactNode;
  children: (finalizeButton: ReactNode) => ReactNode;
}) {
  const [view, setView] = useState(freshView);
  // The unsaved notes the manager agreed to discard. A note that was added or
  // changed since then asks again.
  const [agreedNotes, setAgreedNotes] = useState<ReadonlyMap<
    string,
    string
  > | null>(null);
  const discardNotes =
    agreedNotes !== null &&
    [...unsavedNotes].every(([id, text]) => agreedNotes.get(id) === text);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const sequence = useRef(0);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [celebrate, setCelebrate] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const isDraft = schedule.status === "draft" && !schedule.archived_at;
  const { accepted } = issues.accepts;

  useEffect(
    () => () => {
      sequence.current += 1;
    },
    [],
  );

  function fail(text: string) {
    setFailed(true);
    setMessage(text);
  }

  /** The review now shows what the last check did not know about. */
  function showChanges(found: ValidationResult) {
    issues.seed(found);
    setView((view) => ({ ...view, selected: null, page: 0 }));
    fail(
      "Something changed since the last check. Look at what is left, then finalize.",
    );
  }

  async function submit() {
    const { result, counts } = issues;
    if (
      inFlight.current ||
      issues.accepts.isAccepting ||
      disabled ||
      !result?.complete ||
      result.truncated ||
      !counts ||
      counts.toFix + counts.toCheck + counts.open > 0 ||
      staged ||
      (unsavedNotes.size && !discardNotes)
    )
      return;
    // Every warning goes along, the ones that time off explains too.
    const ids = result.findings
      .filter((f) => f.severity === "warning")
      .map((f) => f.id);
    const captured = schedule;
    const openCount = roster.openRows.length;
    const serial = ++sequence.current;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const result = await guardWrite(
        "finalizing " + captured.name,
        () => finalizeSchedule(captured.id, captured.revision, ids),
        "page",
        "saved",
      );
      if (sequence.current !== serial) return;
      switch (result.status) {
        case "success": {
          const { schedule: final, validation } = result.data;
          if (validation) issues.seed(validation, true);
          setView(freshView);
          setAgreedNotes(null);
          setMessage(
            [
              openCount
                ? `${captured.name} is final, with ${plural(openCount, "open shift")}.`
                : `${captured.name} is final and ready to share.`,
              ...(result.warnings ?? []).map((w) => w.message),
            ].join(" "),
          );
          setCelebrate(
            validation !== null &&
              validation.error_count === 0 &&
              validation.warning_count === 0 &&
              openCount === 0 &&
              validation.complete,
          );
          onChanged(final, historyUnavailable(result.warnings));
          break;
        }
        case "no_change":
          setMessage(`${captured.name} is already finalized.`);
          onChanged(result.data.schedule);
          break;
        case "requires_confirmation":
          if (result.data.validation) showChanges(result.data.validation);
          else fail("Something changed since the last check. Finalize again.");
          break;
        case "stale_revision":
        case "validation_error":
        case "failure":
        case "blocked": {
          if (needsScheduleReload(result.error.code)) {
            onChanged(captured);
            break;
          }
          const found =
            result.error.code === "finalization_blocked" &&
            (result.error.context.diagnostics as ValidationResult | undefined);
          if (found) showChanges(found);
          else fail(result.error.message);
          break;
        }
        case "canceled":
          break;
        case "requires_overwrite":
          fail(
            "Something unexpected happened while finalizing. Reload the app and try again.",
          );
          break;
        default:
          unreachableResult(result);
      }
    } catch (error) {
      if (sequence.current === serial) fail(errorText(error));
    } finally {
      inFlight.current = false;
      if (sequence.current === serial) setBusy(false);
    }
  }

  const showsReview = isReviewing && isDraft;
  const [wasReviewing, setWasReviewing] = useState(showsReview);
  if (showsReview !== wasReviewing) {
    setWasReviewing(showsReview);
    if (showsReview) {
      setMessage("");
      setFailed(false);
    }
  }
  const showsMessage =
    !!message && !showsReview && (failed || schedule.status === "final");
  useAnnouncement(
    showsMessage ? message : null,
    failed ? "assertive" : "polite",
  );
  function clearMessage() {
    setMessage("");
    setFailed(false);
    setCelebrate(false);
  }
  function openReview() {
    clearMessage();
    setView({ ...view, opened: null });
    onReview();
  }
  if (showsReview)
    return (
      <ReviewPage
        onReload={onReload}
        onReloadNeighbors={onReloadNeighbors}
        schedule={schedule}
        schedules={schedules}
        planDetail={planDetail}
        roster={roster}
        policy={policy}
        issues={issues}
        view={view}
        onViewChange={(update) => {
          // Moving on from a failed attempt retires its message.
          clearMessage();
          setView(update);
        }}
        unsavedNotes={unsavedNotes}
        staged={staged}
        discardNotes={discardNotes}
        onDiscardNotes={(on) => setAgreedNotes(on ? unsavedNotes : null)}
        busy={busy}
        disabled={disabled}
        message={failed ? message : ""}
        onFinalize={() => void submit()}
        onBack={() => {
          clearMessage();
          focusAfterRender(() => button.current);
          onLeaveReview();
        }}
        onOpenAssignment={onOpenAssignment}
        onQuickAssign={onQuickAssign}
        onAddShift={onAddShift}
        onOpenPrintPreview={onOpenPrintPreview}
        resultBar={resultBar}
      />
    );
  return (
    <div className="finalization-panel">
      {children(
        isDraft && (
          <button
            ref={button}
            type="button"
            className="btn btn-sm btn-primary"
            disabled={disabled}
            onClick={openReview}
          >
            Review and finalize
          </button>
        ),
      )}
      {showsMessage && (
        <div
          className={`notice finalize-notice ${failed ? "notice-error" : "notice-success"}`}
        >
          <p>
            {celebrate && schedule.status === "final" && (
              <span className="celebration-badge" aria-hidden="true">
                ✦
              </span>
            )}
            {message}
          </p>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={(event) => {
              focusNearestHeading(event);
              clearMessage();
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {schedule.status === "final" && <AcceptedNotes accepted={accepted} />}
    </div>
  );
}
