import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { BackupFailure, BackupWarnings } from "../components/BackupNotices";
import { useBackupAnnouncements, useFileSave } from "../hooks/useFileSave";
import type { AttentionSummary } from "../lib/attentionSignals";
import {
  BACKUP_FAILED,
  BACKUP_TOO_LARGE,
  NO_BACKUP,
  backupAgeDays,
  chooseBackupDestination,
  createManualBackup,
  hasRestoreSizeWarning,
  useBackupTask,
  type BackupFile,
} from "../lib/backup";
import { plural } from "../lib/text";
import { Confirmation } from "../RecordControls";

function reason({
  backupLastFailed,
  backupRestoreWarning,
  backupNeverSaved,
  backupAgeDays: age,
}: AttentionSummary) {
  const saved =
    age === null
      ? null
      : age === 0
        ? "The last verified copy on record is from today."
        : `The last verified copy on record is ${plural(age, "day")} old.`;
  if (backupRestoreWarning)
    return {
      title: backupLastFailed ? BACKUP_FAILED : BACKUP_TOO_LARGE,
      text: backupLastFailed
        ? "The last saved copy is too large to restore."
        : saved,
    };
  if (backupLastFailed)
    return {
      title: BACKUP_FAILED,
      text: saved ?? "Save a new copy to protect your workspace.",
    };
  if (backupNeverSaved || age === null)
    return {
      title: NO_BACKUP,
      text: "Save a copy to protect your schedules.",
    };
  return {
    title: `Last recorded backup was ${plural(age, "day")} ago`,
    text: "Save a fresh copy to include recent changes.",
  };
}

/** Stays mounted when nothing is due, so the result of a backup made here
 * is still shown after the summary loads again. */
export function BackupCard({
  summary,
  today,
  selectedKey,
}: {
  summary: AttentionSummary;
  today: string;
  selectedKey?: string | null | undefined;
}) {
  const save = useFileSave<BackupFile>("Backup");
  const { busy, notice, failure, confirmation } = save;
  const task = useBackupTask();
  const waiting = busy || !!task || !!confirmation;
  // Inbox can stay open across days. Passing `today` ensures yesterday's
  // receipt expires at midnight and never masks a newly due backup.
  const file =
    save.file && backupAgeDays(save.file.completed_at, today) === 0
      ? save.file
      : null;
  const warnings = file ? save.warnings : [];
  const tooLarge = file
    ? hasRestoreSizeWarning(warnings)
    : !!summary.backupRestoreWarning;
  const hasFkWarning = warnings.some(
    (w) => w.code === "foreign_key_violations_preserved",
  );
  const hasSavedWarnings = warnings.length > 0;
  const cleanSaved = Boolean(file && !tooLarge && !hasSavedWarnings);
  const title = useRef<HTMLHeadingElement>(null);
  // The button goes away once the copy is saved.
  useEffect(() => {
    const active = document.activeElement;
    if (file && (!active || active === document.body)) title.current?.focus();
  }, [file]);
  useBackupAnnouncements({ file, notice, failure, warnings });
  if (
    !summary.backupStale &&
    !file &&
    !busy &&
    !notice &&
    !failure &&
    !confirmation
  )
    return null;

  const start = () => save.start(chooseBackupDestination, createManualBackup);

  const { title: heading, text } = file
    ? {
        title: hasFkWarning
          ? "Backup saved with database warnings"
          : hasSavedWarnings
            ? "Backup saved with warnings"
            : "Backup saved",
        text: "Today",
      }
    : reason(summary);
  const tierClass = cleanSaved
    ? "is-tier-ok"
    : hasFkWarning || summary.backupLastFailed || summary.backupNeverSaved
      ? "is-tier-danger"
      : "is-tier-warn";
  return (
    <section
      className={`inbox-card ${tierClass}`}
      aria-labelledby="inbox-backup"
    >
      <h3 id="inbox-backup" ref={title} tabIndex={-1}>
        Backup
      </h3>
      <div
        className={`inbox-row${cleanSaved ? " is-decided" : ""}${selectedKey === "backup" ? " is-selected" : ""}`}
        data-inbox-row="backup"
        role="group"
        aria-labelledby="inbox-backup-row"
        tabIndex={-1}
      >
        <div className="inbox-row-text">
          <div className="inbox-row-titleline">
            <p id="inbox-backup-row">
              <b>{heading}</b>
            </p>
            {file && hasSavedWarnings && (
              <span
                className={`tag ${hasFkWarning ? "tag-danger" : "tag-warn"}`}
              >
                {hasFkWarning ? "Check links" : "Warning"}
              </span>
            )}
          </div>
          <small>
            {busy && !confirmation
              ? "Choose a place for the copy, then keep Shift Happens open until it is saved."
              : (notice ?? text)}
          </small>
        </div>
        <div className="inbox-row-actions">
          {tooLarge || hasSavedWarnings ? (
            <Link className="btn" to="/backup" data-inbox-open>
              Open Backup
            </Link>
          ) : cleanSaved ? (
            <span className="tag tag-ok">Done</span>
          ) : (
            <button
              type="button"
              className={`btn${summary.backupLastFailed || summary.backupNeverSaved ? " btn-primary" : ""}`}
              // Stays focusable while it works, so focus is not lost.
              aria-disabled={waiting}
              data-inbox-open
              onClick={() => {
                if (!waiting) void start();
              }}
            >
              {busy || task === "backup"
                ? "Backing up…"
                : task === "checking"
                  ? "Checking backup…"
                  : "Back up now"}
            </button>
          )}
        </div>
      </div>
      {failure && (
        <BackupFailure failure={failure}>
          <Link to="/backup">Open the Backup page</Link>
        </BackupFailure>
      )}
      <BackupWarnings warnings={warnings}>
        <Link to="/backup">Open the Backup page</Link>
      </BackupWarnings>
      {confirmation && (
        <Confirmation
          title="Replace this existing backup file?"
          confirmLabel="Replace backup file"
          danger
          busy={busy}
          onConfirm={() => void save.confirm()}
          onCancel={save.cancel}
        >
          <p>
            This replaces the selected file once the new backup is verified.
          </p>
          <p className="literal">{confirmation.destination_path}</p>
        </Confirmation>
      )}
    </section>
  );
}
