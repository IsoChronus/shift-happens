import { useId, useState } from "react";
import { CloseIcon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useLocalToday } from "../hooks/useLocalToday";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { desktopInvoke } from "../lib/ipc";
import { displayFriendlyDate } from "../lib/localDate";
import { needsScheduleReload, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { DirtySwitchDialog, LoadError } from "../RecordControls";
import { Publication } from "./Publication";

interface PublicationBaseline {
  readonly current_date: string | null;
  readonly published_on: string | null;
  readonly final_revision: number | null;
  readonly changes: readonly unknown[];
}

/** Dedicated dialog for recording, editing, or clearing a final schedule's publication date. */
export function PublicationDialog({
  schedule,
  detail,
  onSaved,
  onReviewChanges,
  onReload,
  onClose,
}: {
  schedule: Schedule;
  detail: string | undefined;
  onSaved: (date: string | null, previous: string | null) => void;
  onReviewChanges?: (() => void) | undefined;
  onReload?: (() => void) | undefined;
  onClose: () => void;
}) {
  const titleId = useId();
  const today = useLocalToday();
  const [busy, setBusy] = useState(false);
  const dateEdit = useDraftSwitch();
  useWindowDraft(dateEdit.dirty, "publication date", "dialog");
  const close = () => dateEdit.change(onClose);
  const reload = onReload ? () => dateEdit.change(onReload) : undefined;
  const setSaveBusy = (next: boolean) => {
    setBusy(next);
    dateEdit.setSaving(next);
  };

  const baseline = useCommandQuery(
    JSON.stringify(["publication-baseline", schedule.id, schedule.revision]),
    () =>
      desktopInvoke<PublicationBaseline>("get_published_changes", {
        request: { id: schedule.id, expected_revision: schedule.revision },
      }),
  );
  const outdated = needsScheduleReload(baseline.errorCode);
  const check = baseline.currentData;
  const currentDate = check ? check.current_date : schedule.published_on;
  const priorDate = check?.published_on ?? null;
  const hasPriorComparison = Boolean(
    check && check.final_revision !== null && priorDate,
  );
  const isRepublication = Boolean(
    check && !schedule.archived_at && !currentDate && hasPriorComparison,
  );
  const hasDate = Boolean(currentDate);

  return (
    <ModalDialog
      portal
      className="dialog"
      aria-labelledby={titleId}
      busy={busy}
      onClose={close}
    >
      <div className="dialog-head">
        <h2 id={titleId}>
          {hasDate
            ? "Publication date"
            : isRepublication
              ? "Record revised publication"
              : "Record publication"}
        </h2>
        <button
          type="button"
          className="btn btn-sm btn-quiet modal-close-btn"
          aria-label="Close (Esc)"
          title="Close (Esc)"
          disabled={busy}
          onClick={close}
        >
          <CloseIcon />
        </button>
      </div>
      {baseline.loading && !check ? (
        <p className="status-line">Checking publication comparison…</p>
      ) : baseline.error && !check ? (
        outdated ? (
          <div className="notice notice-error">
            <p>
              This schedule changed before publication details could be checked.
              Reload before recording a publication date.
            </p>
            {reload && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={reload}
              >
                Reload schedule
              </button>
            )}
          </div>
        ) : (
          <LoadError message={baseline.error} onRetry={baseline.reload} />
        )
      ) : check ? (
        <>
          <p className="fine-print">
            {hasDate
              ? "Staff received this final schedule on the recorded date. Editing the date keeps the saved roster comparison; clearing removes it."
              : "Record the date staff received this final schedule to track lead time and compare later edits."}
          </p>
          {isRepublication && priorDate && (
            <div className="notice notice-warn" role="status">
              <p>
                A saved staff comparison from{" "}
                <strong>{displayFriendlyDate(priorDate)}</strong> is still on
                file
                {check.changes.length > 0
                  ? ` (${plural(check.changes.length, "changed shift")} since that publication)`
                  : ""}
                . Print any changes first. Recording publication replaces the
                previous comparison.
              </p>
              {onReviewChanges && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => dateEdit.change(onReviewChanges)}
                >
                  Review &amp; print changes →
                </button>
              )}
            </div>
          )}
          <div className="publication-controls">
            <Publication
              key={`${schedule.id}:${schedule.revision}`}
              plan={schedule}
              detail={detail}
              today={today}
              initial={currentDate}
              onSaved={onSaved}
              onReload={reload}
              onBusy={setSaveBusy}
              onDirty={dateEdit.setDirty}
            />
          </div>
        </>
      ) : null}
      {dateEdit.pending && (
        <DirtySwitchDialog
          subject="the publication date"
          onCancel={dateEdit.cancel}
          onDiscard={dateEdit.discard}
        />
      )}
    </ModalDialog>
  );
}
