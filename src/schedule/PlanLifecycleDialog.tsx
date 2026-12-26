import { useState } from "react";
import { guardWrite, useDraftSubject } from "../hooks/useWindowDraft";
import { Confirmation } from "../RecordControls";
import { describeWarnings } from "../lib/errors";
import {
  CommandError,
  readCommandResult,
  type CommandResult,
} from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import { plural } from "../lib/text";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";
import {
  archiveSchedule,
  deleteSchedule,
  historyUnavailable,
  needsScheduleReload,
  reopenSchedule,
  updateSchedule,
  type Schedule,
  type ScheduleDeletion,
} from "../lib/schedules";
import { PlanDetailsDialog } from "./PlanDetailsDialog";
import { PlanTags } from "./PlanTags";
import type { RunOperation } from "./useWorkspaceOperation";

export type Lifecycle =
  | { kind: "archive" | "reopen" | "details"; schedule: Schedule }
  | { kind: "delete"; schedule: Schedule; preview: ScheduleDeletion };

/** "The draft and all 12 shifts" / "The draft and its 1 shift" / "The draft". */
function deletionSubject(shiftCount: number) {
  if (shiftCount === 0) return "The draft";
  if (shiftCount === 1) return "The draft and its 1 shift";
  return `The draft and all ${plural(shiftCount, "shift")}`;
}

// Always submit the revision captured when the manager opened the dialog.
export function PlanLifecycleDialog({
  lifecycle,
  planDetail,
  isCurrent,
  busy,
  runOperation,
  feedback,
  setFeedback,
  onClose,
  onReload,
  onChanged,
  onDeleted,
}: {
  lifecycle: Lifecycle;
  planDetail: string | undefined;
  isCurrent: boolean;
  busy: boolean;
  runOperation: RunOperation;
  feedback: Feedback | null;
  setFeedback: (feedback: Feedback | null) => void;
  onClose: () => void;
  onReload?: (() => void) | undefined;
  onChanged: (schedule: Schedule, historyUnavailable?: boolean) => void;
  onDeleted: (schedule: Schedule, feedback: Feedback) => void;
}) {
  const [lifecycleError, setLifecycleError] = useState("");
  const subject = "changes to " + lifecycle.schedule.name;
  async function confirmLifecycle() {
    const target = lifecycle.schedule;
    setLifecycleError("");
    await runOperation(async (isActive) => {
      try {
        if (lifecycle.kind === "delete") {
          const result = await guardWrite(subject, () =>
            deleteSchedule(target.id, target.revision, true),
          );
          if (!isActive()) return;
          readCommandResult(result);
          onClose();
          onDeleted(target, {
            message: [
              `Deleted ${target.name}.`,
              result.status === "success" && describeWarnings(result.warnings),
            ]
              .filter(Boolean)
              .join(" "),
            stale: false,
            failed: false,
          });
          return;
        }
        if (lifecycle.kind !== "reopen") return;
        const result = await guardWrite(
          subject,
          () => reopenSchedule(target.id, target.revision),
          "page",
          "saved",
        );
        if (!isActive()) return;
        onChanged(readCommandResult(result));
        setFeedback({
          message:
            result.status === "no_change"
              ? "This schedule is already a draft."
              : [
                  "Reopened as draft. Undo and redo start empty.",
                  result.status === "success"
                    ? describeWarnings(result.warnings)
                    : "",
                ]
                  .filter(Boolean)
                  .join(" "),
          stale: false,
          failed: false,
        });
      } catch (error) {
        if (!isActive()) return;
        const stale =
          error instanceof CommandError && needsScheduleReload(error.code);
        if (stale) {
          onClose();
          setFeedback({ message: errorText(error), stale: true, failed: true });
        } else {
          setLifecycleError(errorText(error));
        }
      }
    });
  }

  async function mutatePlan(
    run: () => Promise<CommandResult<Schedule>>,
    message: string,
  ) {
    await runOperation(async (isActive) => {
      setFeedback(null);
      try {
        const result = await guardWrite(subject, run, "page", "saved");
        if (!isActive()) return;
        mutationFeedback(
          result,
          (saved) => {
            if (lifecycle.kind === "details" && result.status === "no_change") {
              onClose();
              return;
            }
            onChanged(
              saved,
              result.status === "success" &&
                historyUnavailable(result.warnings),
            );
          },
          setFeedback,
          message,
        );
        if (
          lifecycle.kind !== "details" &&
          result.status !== "success" &&
          result.status !== "no_change"
        )
          onClose();
      } catch (e) {
        if (isActive()) {
          if (lifecycle.kind !== "details") onClose();
          setFeedback({ message: errorText(e), stale: false, failed: true });
        }
      }
    });
  }

  const schedule = lifecycle.schedule;
  const drafts = useDraftSubject();
  const discardWarning = drafts
    ? ` Unsaved changes will be discarded (${drafts}).`
    : "";
  const identityCard = (extra?: string) => (
    <div className="panel-quiet lifecycle-summary">
      <div className="lifecycle-summary-top">
        <strong>{schedule.name}</strong>
        <span className="cluster">
          <PlanTags schedule={schedule} current={isCurrent} />
        </span>
      </div>
      <p className="fine-print">
        <span className="display">
          {displayLocalDate(schedule.start_date)} –{" "}
          {displayLocalDate(schedule.end_date)}
        </span>
        {extra ? ` · ${extra}` : ""}
        {planDetail ? ` · ${planDetail}` : ""}
      </p>
    </div>
  );

  return (
    <>
      {lifecycle.kind === "reopen" && (
        <Confirmation
          title={`Reopen ${schedule.name}?`}
          tone="warning"
          busy={busy}
          onConfirm={() => void confirmLifecycle()}
          onCancel={onClose}
          confirmLabel="Reopen as draft"
          busyLabel="Reopening…"
        >
          {identityCard()}
          <ul className="compact-list">
            <li>
              Turns this final schedule back into an editable draft (Undo/Redo
              starts empty).
            </li>
            <li>
              Keeps a snapshot of the last final and published versions so you
              can review what changed before finalizing again.
            </li>
          </ul>
          {lifecycleError && (
            <p className="notice notice-error">{lifecycleError}</p>
          )}
        </Confirmation>
      )}
      {lifecycle.kind === "archive" && (
        <Confirmation
          title={`Archive ${schedule.name}?`}
          busy={busy}
          danger
          onConfirm={() => {
            const target = lifecycle.schedule;
            void mutatePlan(
              () => archiveSchedule(target.id, target.revision),
              "Schedule archived. Find it in All schedules under Archived.",
            );
          }}
          onCancel={onClose}
          confirmLabel="Archive schedule"
          busyLabel="Archiving…"
        >
          {identityCard()}
          <p>
            The schedule and its shifts stay available, read-only, under{" "}
            <strong>Archived</strong> in All schedules.
          </p>
          <div className="notice notice-error">
            <p>
              Archiving cannot be undone.
              {isCurrent && " It also stops being the current schedule."}
              {discardWarning}
            </p>
          </div>
        </Confirmation>
      )}
      {lifecycle.kind === "delete" && (
        <Confirmation
          title={`Delete ${lifecycle.preview.name}?`}
          busy={busy}
          danger
          onConfirm={() => void confirmLifecycle()}
          onCancel={onClose}
          confirmLabel="Delete draft"
          busyLabel="Deleting…"
        >
          {identityCard(plural(lifecycle.preview.assignment_count, "shift"))}
          <div className="notice notice-error">
            <p>
              <strong>Permanent deletion:</strong>{" "}
              {deletionSubject(lifecycle.preview.assignment_count)} will be
              removed and cannot be recovered.
              {discardWarning}
              {lifecycle.preview.is_current &&
                " Your current schedule selection will also be cleared."}
            </p>
          </div>
          {lifecycleError && (
            <p className="notice notice-error">{lifecycleError}</p>
          )}
        </Confirmation>
      )}
      {lifecycle.kind === "details" && (
        <PlanDetailsDialog
          schedule={lifecycle.schedule}
          error={feedback?.failed ? feedback.message : ""}
          stale={!!feedback?.stale}
          isCurrent={isCurrent}
          busy={busy}
          onClose={onClose}
          onReload={
            onReload
              ? () => {
                  onClose();
                  onReload();
                }
              : undefined
          }
          onSave={(name, notes) => {
            const target = lifecycle.schedule;
            void mutatePlan(
              () => updateSchedule(target.id, target.revision, name, notes),
              "Name and notes saved.",
            );
          }}
        />
      )}
    </>
  );
}
