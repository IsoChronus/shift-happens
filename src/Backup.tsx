import { useBackupAnnouncements, useFileSave } from "./hooks/useFileSave";
import { BackupFailure, BackupWarnings } from "./components/BackupNotices";
import { CopyPath } from "./components/CopyPath";
import { useAsyncQuery } from "./hooks/useCommandQuery";
import { useLocalToday } from "./hooks/useLocalToday";
import { openModal, useModalDialog } from "./hooks/useModalDialog";
import { useRestore } from "./hooks/useRestore";
import { formatFileSize, formatLocalTimestamp } from "./lib/fileDetails";
import { Confirmation, LoadError } from "./RecordControls";
import { useLayoutEffect, useState } from "react";
import { useBlocker } from "react-router";
import {
  BACKUP_FAILED,
  NO_BACKUP,
  BACKUP_STALE_DAYS,
  backupAgeDays,
  chooseBackupDestination,
  createManualBackup,
  getBackupScreen,
  hasRestoreSizeWarning,
  useBackupTask,
  type BackupFile,
  type BackupRun,
  type RestorePreview,
  type WorkspaceSummary,
} from "./lib/backup";
import { onAppEvent } from "./lib/appEvents";
import { describeError } from "./lib/errors";
import { readCommandResult, type AppError } from "./lib/ipc";
import {
  displayLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "./lib/localDate";
import { useAnnouncement } from "./lib/announce";
import {
  savePreservationBackup,
  type RestoreOutcome,
  type StartupReport,
} from "./lib/startup";

function FileResult({ file }: { file: BackupFile }) {
  return (
    <div
      className="notice notice-success bk-result"
      aria-label="Completed backup"
    >
      <h3>Backup saved and verified</h3>
      <dl className="facts">
        <dt>File</dt>
        <dd className="cluster">
          <span className="literal">{file.destination_path}</span>
          <CopyPath path={file.destination_path} />
        </dd>
        <dt>Size</dt>
        <dd className="display">{formatFileSize(file.file_size_bytes)}</dd>
        <dt>Completed</dt>
        <dd className="display">{formatLocalTimestamp(file.completed_at)}</dd>
        <dt>Verification</dt>
        <dd>
          <span className="tag tag-ok">Passed</span> The backup was read back
          and confirmed intact.
        </dd>
      </dl>
    </div>
  );
}
function BackupFreshnessTag({
  run,
  today,
}: {
  run: BackupRun | BackupFile;
  today: string;
}) {
  if ("status" in run && run.status !== "success")
    return <span className="tag tag-danger">{BACKUP_FAILED}</span>;
  // The backend only returns runs whose completion time parses.
  const ageDays = backupAgeDays(run.completed_at, today);
  if (ageDays === null) return null;
  if (ageDays > BACKUP_STALE_DAYS) {
    return (
      <span className="tag tag-warn">
        {ageDays} days ago · Backup recommended
      </span>
    );
  }
  if (ageDays > 7) {
    return <span className="tag">{ageDays} days ago</span>;
  }
  return (
    <span className="tag tag-ok">
      {ageDays === 0
        ? "Backed up today"
        : `${ageDays === 1 ? "1 day" : `${ageDays} days`} ago`}
    </span>
  );
}

function History({
  run,
  saved,
  showError,
}: {
  run: BackupRun;
  saved: BackupRun | null;
  showError: boolean;
}) {
  return (
    <>
      <dl className="facts">
        <dt>Result</dt>
        <dd>
          <span
            className={`tag ${run.status === "success" ? "tag-ok" : "tag-danger"}`}
          >
            {run.status === "success" ? "Saved" : "Failed"}
          </span>
        </dd>
        <dt>Completed</dt>
        <dd className="display">{formatLocalTimestamp(run.completed_at)}</dd>
        {run.status !== "success" && (
          <>
            <dt>Last saved</dt>
            <dd className="display">
              {saved ? formatLocalTimestamp(saved.completed_at) : NO_BACKUP}
            </dd>
          </>
        )}
        <dt>File</dt>
        <dd className="cluster">
          <span className="literal">{run.destination_path}</span>
          {run.destination_path && <CopyPath path={run.destination_path} />}
        </dd>
        {run.file_size_bytes !== null && (
          <>
            <dt>Size</dt>
            <dd className="display">{formatFileSize(run.file_size_bytes)}</dd>
          </>
        )}
      </dl>
      {showError && run.error_message && (
        <p className="notice notice-error">
          {/* Stored as "error_code: message"; only the message is for people. */}
          {run.error_message.replace(/^[a-z_]+: /, "")}
        </p>
      )}
    </>
  );
}
export function Backup({
  preservationFilename,
  stepHeading,
  startup,
  reportedFailureId,
  reportedWarnings,
}: {
  preservationFilename?: string;
  stepHeading?: string;
  startup?: StartupReport;
  reportedFailureId?: string | null;
  reportedWarnings?: string | null;
}) {
  const today = useLocalToday();
  const createBackup = preservationFilename
    ? savePreservationBackup
    : createManualBackup;
  const history = useAsyncQuery(
    preservationFilename ? null : "backup",
    async () => {
      const result = await getBackupScreen();
      return {
        screen: readCommandResult(result),
        warnings: result.status === "success" ? (result.warnings ?? []) : [],
      };
    },
  );
  const { loading, reload } = history;
  useLayoutEffect(() => {
    if (preservationFilename) return;
    return onAppEvent("operation", ({ changesBackupHistory }) => {
      if (changesBackupHistory) reload();
    });
  }, [preservationFilename, reload]);
  const screen = history.data?.screen;
  const save = useFileSave<BackupFile>("Backup");
  const {
    busy,
    notice,
    failure,
    file,
    confirmation,
    warnings: operationWarnings,
  } = save;
  const latest = file ?? screen?.last_manual_backup;
  // Until history catches up, only the new receipt describes this file.
  const recordedWarning = file ? null : screen?.restore_size_warning;
  const tooLarge =
    !!recordedWarning || hasRestoreSizeWarning(operationWarnings);
  const showStatus =
    !tooLarge || (!file && screen?.last_manual_backup?.status === "failed");
  // A history read and a save can both report unavailable backup metadata.
  const historyWarnings = [
    ...(history.data?.warnings ?? []).filter(
      (warning) =>
        !operationWarnings.some((item) => item.code === warning.code),
    ),
    ...(recordedWarning ? [recordedWarning] : []),
  ];
  const warnings = [
    // A late backup may have reported this warning alongside others.
    ...historyWarnings.filter(
      (warning) => !reportedWarnings?.includes(describeError(warning)),
    ),
    ...operationWarnings,
  ];
  useBackupAnnouncements({ file, notice, failure, warnings });
  useAnnouncement(loading ? "Loading backup details…" : null);
  const task = useBackupTask();
  const backingUp = busy || task === "backup";
  const waiting =
    busy || !!task || (!preservationFilename && loading) || !!confirmation;
  async function start() {
    if (!preservationFilename && !screen) return;
    const status = confirmation
      ? await save.confirm()
      : await save.start(
          () => chooseBackupDestination(preservationFilename),
          createBackup,
        );
    // A missing desktop response has no operation event.
    if (status === "unavailable") reload();
  }
  return (
    <section
      className={preservationFilename ? "startup-card" : "page page-narrow"}
      aria-labelledby={
        preservationFilename ? "preservation-title" : "page-title"
      }
    >
      {preservationFilename ? (
        <div className="bk-intro">
          <h2 id="preservation-title">{stepHeading ?? "Save a safety copy"}</h2>
          <p className="muted">
            Save a full copy of your database file before trying anything else.
            Shift Happens will stay paused afterward and won&rsquo;t modify or
            repair your data.
          </p>
        </div>
      ) : (
        <header className="view-head">
          <div>
            <h1 id="page-title">Backup</h1>
            <p>
              Save a verified copy of your workspace or inspect and restore a
              saved file.
            </p>
          </div>
        </header>
      )}
      {!preservationFilename && startup?.restore && (
        <RestoreOutcomeNotice outcome={startup.restore} />
      )}
      {preservationFilename ? (
        <div className="bk-block bk-action">
          {file && <FileResult file={file} />}
          <BackupWarnings warnings={warnings} />
          <div className="bk-action-row">
            <p className="muted">
              Saves all staff, rules, and schedules in one verified file. Shared
              drives must support file locking.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={waiting}
              onClick={() => {
                if (!waiting) void start();
              }}
            >
              {backingUp ? "Backing up…" : "Save a safety copy…"}
            </button>
          </div>
          {backingUp && (
            <p className="status-line">
              Backing up and checking the copy… Keep Shift Happens open.
            </p>
          )}
          <p className="fine-print">
            Backup files are not encrypted. Store them in a hospital-approved
            location such as an access-controlled department drive or encrypted
            storage.
          </p>
          {notice && <p className="notice notice-info">{notice}</p>}
          {failure && (
            <BackupFailure failure={failure}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={waiting}
                onClick={() => void start()}
              >
                Try again
              </button>
            </BackupFailure>
          )}
        </div>
      ) : (
        <section className="fluent-card bk-card">
          <div className="fluent-card-head">
            <h2>Workspace backup</h2>
            {latest && showStatus && (
              <BackupFreshnessTag run={latest} today={today} />
            )}
          </div>
          <div className="fluent-card-body bk-action">
            {file && <FileResult file={file} />}
            <BackupWarnings warnings={warnings} />
            {notice && <p className="notice notice-info">{notice}</p>}
            {failure && (
              <BackupFailure failure={failure}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={waiting}
                  onClick={() => void start()}
                >
                  Try again
                </button>
              </BackupFailure>
            )}
            {screen &&
              !(
                file &&
                (!screen.last_manual_backup ||
                  (screen.last_manual_backup.completed_at ===
                    file.completed_at &&
                    screen.last_manual_backup.destination_path ===
                      file.destination_path))
              ) && (
                <div className="bk-last-run">
                  {screen.last_manual_backup ? (
                    <History
                      run={screen.last_manual_backup}
                      saved={screen.last_successful_backup}
                      showError={
                        screen.last_manual_backup.id !== failure?.context.id &&
                        screen.last_manual_backup.id !== reportedFailureId
                      }
                    />
                  ) : (
                    <p className="muted">
                      {screen.history_available
                        ? `${NO_BACKUP}.`
                        : "Backup history isn't available right now, but you can still save a safety copy."}
                    </p>
                  )}
                </div>
              )}
            <div className={`bk-action-row${screen ? " rule-top" : ""}`}>
              <p className="muted">
                Saves all staff, rules, and schedules in one verified file.
                Shared drives must support file locking.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!screen}
                // Stays focusable while it works, so focus is not lost.
                aria-disabled={waiting}
                onClick={() => {
                  // While a confirmation is open, start() would replace the file.
                  if (!waiting) void start();
                }}
              >
                {backingUp ? "Backing up…" : "Back up now…"}
              </button>
            </div>
            {loading && <p className="status-line">Loading backup details…</p>}
            {backingUp && (
              <p className="status-line">
                Backing up and checking the copy… Keep Shift Happens open.
              </p>
            )}
            <p className="fine-print">
              Backup files are not encrypted. Store them in a hospital-approved
              location such as an access-controlled department drive or
              encrypted storage.
            </p>
            {history.error && (
              <LoadError
                message={
                  screen
                    ? "Couldn’t refresh backup history. The backup result is unchanged."
                    : history.error
                }
                onRetry={history.reload}
              />
            )}
          </div>
        </section>
      )}
      {confirmation && (
        <Confirmation
          title="Replace this existing backup file?"
          confirmLabel="Replace backup file"
          danger
          busy={busy}
          onConfirm={() => void start()}
          onCancel={save.cancel}
        >
          <p>
            This replaces the selected file once the new backup is verified.
          </p>
          <p className="literal">{confirmation.destination_path}</p>
        </Confirmation>
      )}
      {!preservationFilename && <RestoreSection onStart={save.clearResult} />}
    </section>
  );
}

function formatSummaryMetric(
  summary: WorkspaceSummary,
  field: "schedules" | "staff" | "latest",
): string {
  if (field === "schedules") {
    return summary.schedule_count === null
      ? "Unavailable"
      : summary.schedule_count.toLocaleString();
  }
  if (field === "staff") {
    return summary.employee_count === null
      ? "Unavailable"
      : summary.employee_count.toLocaleString();
  }
  return summary.latest_schedule_end_date
    ? displayLocalDate(summary.latest_schedule_end_date)
    : summary.schedule_count === 0
      ? "None"
      : "Unavailable";
}

/** Shown after a confirmed restore until the window closes for the restart. A
 * failure after the data was closed also ends in a restart. */
function RestoringDialog({ failure }: { failure: AppError | null }) {
  // The database may already be closed. Keep Back and shell shortcuts
  // from opening another screen before the restart.
  useBlocker(true);
  const dialog = useModalDialog();
  return (
    <dialog
      closedby="none"
      data-restarting=""
      ref={dialog}
      tabIndex={-1}
      className="dialog"
      aria-labelledby="restoring-title"
      aria-describedby="restoring-detail"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "F1") event.preventDefault();
      }}
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => {
        // A repeated Escape can close it even though cancel was prevented.
        const modal = event.currentTarget;
        if (!modal.open) openModal(modal);
      }}
    >
      <h2 id="restoring-title">{failure ? "Restore failed" : "Restoring…"}</h2>
      <div id="restoring-detail">
        {failure ? (
          <BackupFailure failure={failure} />
        ) : (
          <p>Shift Happens will restart.</p>
        )}
      </div>
    </dialog>
  );
}

export function RestoreOutcomeNotice({ outcome }: { outcome: RestoreOutcome }) {
  const file = outcome.source_name ?? "a backup";
  const abandoned = outcome.status === "abandoned";
  const restored = `Restored from ${file}${
    outcome.completed_at
      ? ` on ${formatLocalTimestamp(outcome.completed_at)}`
      : ""
  }.${outcome.migrated ? " It was upgraded for this version." : ""}`;
  useAnnouncement(
    abandoned
      ? `The restore from ${file} could not be applied. Your data was not changed.`
      : restored,
    "polite",
    outcome,
  );
  if (abandoned)
    return (
      <p className="notice notice-warn">
        The restore from {file} could not be applied. Your data was not changed.
      </p>
    );
  const saved = outcome.safety_backup ?? outcome.replaced_dir;
  return (
    <div className="notice notice-success">
      <p>{restored}</p>
      <p>
        The restored history ends just before this copy was saved. New backups
        appear in the history as you save them.
      </p>
      {saved && (
        <div className="cluster">
          <p style={{ margin: 0 }}>
            Your previous data was saved to{" "}
            <span className="literal">{saved}</span>.
          </p>
          <CopyPath path={saved} />
        </div>
      )}
    </div>
  );
}

function countDeltaTag(backup: number | null, current: number | null) {
  if (backup === null || current === null || backup === current) return null;
  const diff = backup - current;
  return (
    <span className={`tag ${diff < 0 ? "tag-warn" : "tag-info"} display`}>
      {diff > 0 ? `+${diff}` : String(diff)}
    </span>
  );
}

function dateDeltaTag(backup: string | null, current: string | null) {
  if (!backup || !current || backup === current) return null;
  const a = parseLocalDate(backup);
  const b = parseLocalDate(current);
  if (!a.ok || !b.ok) return null;
  const diff = localDateOrdinal(a.value) - localDateOrdinal(b.value);
  if (diff === 0) return null;
  return (
    <span className={`tag ${diff < 0 ? "tag-warn" : "tag-info"} display`}>
      {diff < 0 ? `older by ${Math.abs(diff)}d` : `newer by ${diff}d`}
    </span>
  );
}

function RestoreConfirmation({
  preview,
  firstLaunch,
  blocked = false,
  onConfirm,
  onCancel,
}: {
  preview: RestorePreview;
  firstLaunch: boolean;
  blocked?: boolean | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [restoreAck, setRestoreAck] = useState(false);
  const current = blocked ? null : preview.current;
  return (
    <Confirmation
      title={
        firstLaunch ? "Restore this backup?" : "Inspect backup before restoring"
      }
      confirmLabel="Restore and restart"
      danger={!firstLaunch}
      busy={false}
      confirmDisabled={!firstLaunch && !restoreAck}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className="bk-restore-sub">
        <span className="literal">{preview.file_name}</span>{" "}
        <span className="muted">
          ({formatFileSize(preview.file_size_bytes)})
        </span>
        {preview.will_migrate && (
          <span className="tag tag-info">Will upgrade on restart</span>
        )}
      </p>
      <table
        className="data-table bk-compare-table"
        aria-label={firstLaunch ? "Backup contents" : "Backup comparison"}
      >
        <thead>
          <tr>
            <th scope="col">Contents</th>
            <th scope="col" className="num">
              This backup
            </th>
            {!firstLaunch && (
              <th scope="col" className="num">
                Current
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Active schedules</th>
            <td className="num display">
              {formatSummaryMetric(preview, "schedules")}{" "}
              {!firstLaunch &&
                current &&
                countDeltaTag(preview.schedule_count, current.schedule_count)}
            </td>
            {!firstLaunch && (
              <td className="num display">
                {current
                  ? formatSummaryMetric(current, "schedules")
                  : "Unreadable"}
              </td>
            )}
          </tr>
          <tr>
            <th scope="row">Active staff</th>
            <td className="num display">
              {formatSummaryMetric(preview, "staff")}{" "}
              {!firstLaunch &&
                current &&
                countDeltaTag(preview.employee_count, current.employee_count)}
            </td>
            {!firstLaunch && (
              <td className="num display">
                {current ? formatSummaryMetric(current, "staff") : "Unreadable"}
              </td>
            )}
          </tr>
          <tr>
            <th scope="row">Latest schedule end</th>
            <td className="num display">
              {formatSummaryMetric(preview, "latest")}{" "}
              {!firstLaunch &&
                current &&
                dateDeltaTag(
                  preview.latest_schedule_end_date,
                  current.latest_schedule_end_date,
                )}
            </td>
            {!firstLaunch && (
              <td className="num display">
                {current
                  ? formatSummaryMetric(current, "latest")
                  : "Moved aside safely"}
              </td>
            )}
          </tr>
        </tbody>
      </table>
      <p className="fine-print bk-compare-footnote">
        Counts exclude archived schedules and inactive or archived staff.
      </p>
      {preview.schedules.length > 0 && (
        <details className="bk-tm-staff">
          <summary>
            Schedules in backup ({preview.schedules.length}
            {preview.schedule_count !== null &&
            preview.schedule_count > preview.schedules.length
              ? ` of ${preview.schedule_count}`
              : ""}
            )
          </summary>
          <ul className="bk-tm-list" style={{ marginTop: 6 }}>
            {preview.schedules.map((sched, idx) => (
              <li key={`${sched.name}-${sched.start_date}-${idx}`}>
                <span className="bk-tm-sched-name">
                  <strong>{sched.name}</strong>
                  <span
                    className={`tag ${sched.status === "final" ? "tag-final" : "tag-draft"}`}
                  >
                    {sched.status === "final" ? "Final" : "Draft"}
                  </span>
                </span>
                <span className="bk-tm-sched-meta">
                  {displayLocalDate(sched.start_date)} to{" "}
                  {displayLocalDate(sched.end_date)} ·{" "}
                  {sched.total_shifts - sched.open_shifts}/{sched.total_shifts}{" "}
                  filled
                  {sched.open_shifts > 0 ? ` (${sched.open_shifts} open)` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {firstLaunch ? (
        <p>Shift Happens will restart and open with this data.</p>
      ) : (
        <div className="bk-restore-confirm-box">
          <div className="bk-safety-path-row">
            <p className="fine-print" style={{ margin: 0 }}>
              {preview.safety_backup
                ? "Automatic safety copy saved to "
                : "Existing database files moved to "}
              <span className="literal">{preview.restore_backups_path}</span>.
            </p>
            <CopyPath path={preview.restore_backups_path} label="Copy folder" />
          </div>
          <label className="choice-line bk-restore-ack">
            <input
              type="checkbox"
              checked={restoreAck}
              onChange={(e) => setRestoreAck(e.target.checked)}
            />
            <span>
              Replace my current workspace with{" "}
              <strong>{preview.file_name}</strong> and restart Shift Happens.
            </span>
          </label>
        </div>
      )}
    </Confirmation>
  );
}

/** What a restore shows after its button: a problem, the confirmation, then
 * the restart. */
export function RestoreSteps({
  restore,
  firstLaunch = false,
  blocked = false,
}: {
  restore: ReturnType<typeof useRestore>;
  /** No data exists yet, so nothing is replaced or saved first. */
  firstLaunch?: boolean;
  blocked?: boolean;
}) {
  const { phase, preview, failure, notice } = restore;
  return (
    <>
      {failure && phase !== "restarting" && <BackupFailure failure={failure} />}
      {notice && <p className="notice notice-info">{notice}</p>}
      {phase === "confirm" && preview && (
        <RestoreConfirmation
          preview={preview}
          firstLaunch={firstLaunch}
          blocked={blocked}
          onConfirm={() => void restore.confirm()}
          onCancel={restore.cancel}
        />
      )}
      {(phase === "restoring" || phase === "restarting") && (
        <RestoringDialog failure={failure} />
      )}
    </>
  );
}

/** Replace all data with a backup file. The backend checks a copy first, saves
 * the current data on confirmation, and the next startup installs the copy. */
export function RestoreSection({
  blocked = false,
  stepHeading,
  preservationFirst = false,
  outcome,
  onStart,
}: {
  /** Startup is blocked: the current files are moved aside, not copied. */
  blocked?: boolean;
  stepHeading?: string;
  /** Suggest saving a preservation backup before restoring. */
  preservationFirst?: boolean;
  /** On blocked startup the restore notice belongs beside the recovery actions. */
  outcome?: RestoreOutcome | null;
  onStart?: (() => void) | undefined;
}) {
  const restore = useRestore();
  const task = useBackupTask();
  const waiting = !!task || restore.phase !== "idle";
  const checking = task === "checking" || restore.phase === "checking";
  const chooseButton = (
    <button
      type="button"
      className="btn"
      // Stays focusable while it works, so focus returns here afterward.
      aria-disabled={waiting}
      onClick={() => {
        if (!waiting) {
          onStart?.();
          void restore.choose();
        }
      }}
    >
      {blocked
        ? checking
          ? "Checking the backup…"
          : "Restore from backup…"
        : checking
          ? "Inspecting backup…"
          : "Choose backup file…"}
    </button>
  );
  const steps = <RestoreSteps restore={restore} blocked={blocked} />;
  return blocked ? (
    <section className="startup-card" aria-labelledby="restore-title">
      <div className="bk-intro">
        <h2 id="restore-title">{stepHeading ?? "Restore from a backup"}</h2>
        <p className="muted">
          Replaces the current database with a backup file. Your existing files
          are kept in a separate folder, and Shift Happens restarts.
          {preservationFirst
            ? " Save a safety copy first if you may need them."
            : ""}
        </p>
      </div>
      <div className="bk-block bk-action">
        {outcome && <RestoreOutcomeNotice outcome={outcome} />}
        {chooseButton}
        {steps}
      </div>
    </section>
  ) : (
    <section className="fluent-card bk-card bk-restore">
      <div className="fluent-card-head">
        <h2>Restore from a backup</h2>
        <span className="tag tag-warn">Restarts app</span>
      </div>
      <div className="fluent-card-body bk-action">
        <div className="bk-action-row">
          <p className="muted" style={{ margin: 0 }}>
            Compare schedules and staff inside a saved backup before making any
            change. Shift Happens saves an automatic safety copy of your current
            workspace before restarting.
          </p>
          {chooseButton}
        </div>
        {steps}
      </div>
    </section>
  );
}
