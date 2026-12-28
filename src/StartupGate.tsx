import { useCommandQuery } from "./hooks/useCommandQuery";
import { useWriteGuard } from "./hooks/useWindowDraft";
import { useEffect, useRef, useState } from "react";
import { App } from "./App";
import { Backup, RestoreSection } from "./Backup";
import { CopyButton, CopyPath } from "./components/CopyPath";
import { FirstLaunch } from "./FirstLaunch";
import { useNavigate } from "react-router";
import { useAnnouncement } from "./lib/announce";
import { beginBackupTask, useBackupTask } from "./lib/backup";
import { describeError } from "./lib/errors";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { readCommandResult } from "./lib/ipc";
import { clearWorkspacePreferences } from "./lib/preferences";
import { errorText } from "./lib/recordFeedback";
import { clearRecentChanges, forgetLostChanges } from "./lib/recentChanges";
import type { ThemePreference } from "./lib/themes";
import {
  classificationLabels,
  createDatabase,
  getStartupStatus,
  retryStartup,
  startupWarnings,
  type StartupReport,
} from "./lib/startup";

/** The last edits are kept outside the database, so a restore leaves them. Any
 * it took away are forgotten before a screen can show them. */
async function openWorkspace() {
  const result = await getStartupStatus();
  if (
    result.status === "success" &&
    result.data.ready &&
    (result.data.restore?.status === "applied" ||
      result.data.classification === "uninitialized_empty_database")
  ) {
    clearWorkspacePreferences();
    // The list only helps to carry on, so a failure must not stop the app.
    await forgetLostChanges().catch(() => undefined);
  }
  return result;
}

export function StartupGate() {
  const navigate = useNavigate();
  const [created, setCreated] = useState<{
    report: StartupReport;
    theme: ThemePreference;
  } | null>(null);
  const { currentData, error, reload } = useCommandQuery(
    created ? null : "startup",
    openWorkspace,
  );
  const report = created?.report ?? currentData;
  // Creation can replace FirstLaunch with a blocked report, even when the
  // command itself succeeded. Keep the guard in their shared owner.
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  useWriteGuard(
    creating,
    "the new workspace",
    !created?.report.ready,
    "window",
  );
  const backupTask = useBackupTask(!report?.ready);
  const [restartError, setRestartError] = useState("");
  const [showLoading, setShowLoading] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (report || error) return;
    const timer = window.setTimeout(() => setShowLoading(true), 120);
    return () => window.clearTimeout(timer);
  }, [report, error]);

  useEffect(() => {
    if (report?.ready) return;
    if (report?.needs_creation) {
      document.title = "Set up workspace · Shift Happens";
    } else if (report || error) {
      document.title = "Workspace paused · Shift Happens";
    } else {
      document.title = "Opening · Shift Happens";
    }
  }, [report, error]);

  useEffect(() => {
    if ((report && !report.ready && !report.needs_creation) || error) {
      titleRef.current?.focus();
    }
  }, [report, error]);

  // Deduplicate reasons that repeat the top-level classification label.
  const distinctReasons = report
    ? Array.from(
        new Set(
          report.reasons
            .map((reason) => classificationLabels[reason])
            .filter(
              (label) => label !== classificationLabels[report.classification],
            ),
        ),
      )
    : [];
  const paused = report && !report.ready && !report.needs_creation;
  const showRestore = paused && report.database_path !== null;
  // A failed backup usually stops startup with that same error. A later
  // workspace check can also fail independently, so compare the full details.
  const errors: string[] = [];
  for (const issue of [report?.error, report?.pre_migration_backup.error]) {
    if (!issue) continue;
    const message = describeError(issue);
    if (!errors.includes(message)) errors.push(message);
  }
  const warnings = paused
    ? startupWarnings(report.warnings, showRestore ? report.restore : null)
    : [];
  useAnnouncement(
    !report && !error && showLoading
      ? "Checking your local workspace before opening."
      : null,
  );
  useAnnouncement(error || restartError, "assertive");
  useAnnouncement(
    paused ? [...errors, ...distinctReasons, ...warnings].join(" ") : "",
    "assertive",
    report,
  );

  async function create(theme: ThemePreference) {
    if (creatingRef.current || backupTask !== null) return;
    creatingRef.current = true;
    setCreating(true);
    try {
      const next = readCommandResult(await createDatabase());
      if (next.ready) {
        clearWorkspacePreferences();
        clearRecentChanges();
        void navigate("/inbox", { replace: true });
      }
      setCreated({ report: next, theme });
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function restart() {
    const finish = beginBackupTask("restarting");
    if (!finish) return;
    setRestartError("");
    try {
      // On success the native backup lock stays held until the process exits.
      readCommandResult(await retryStartup());
    } catch (err) {
      setRestartError(errorText(err));
      finish();
    }
  }

  if (report?.ready)
    return (
      <App
        startup={report}
        firstTheme={
          report.classification === "new_database"
            ? (created?.theme ?? null)
            : null
        }
      />
    );
  if (report?.needs_creation)
    return (
      <FirstLaunch report={report} creating={creating} onCreate={create} />
    );
  if (!report && !error && !showLoading) return null;

  return (
    <main className="startup-screen" tabIndex={-1}>
      <div className="startup-recovery-stack">
        <section className="startup-card" aria-labelledby="startup-title">
          <div className="startup-brand-row">
            <div className="brand">
              <img src="./icon.svg" alt="" width="30" height="30" />
              <p className="brand-name">Shift Happens</p>
            </div>
            {report && <span className="tag tag-danger">Paused</span>}
            {!report && error && <span className="tag tag-danger">Error</span>}
          </div>
          <h1 id="startup-title" ref={titleRef} tabIndex={-1}>
            {report || error
              ? "Shift Happens couldn't open your workspace"
              : "Opening Shift Happens…"}
          </h1>
          {!report && !error && (
            <p className="status-line">
              Checking your local workspace before opening.
            </p>
          )}
          {error && (
            <div className="notice notice-error">
              <p>{error}</p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={(event) => {
                  focusNearestHeading(event);
                  // Keeps this page and its focus while the check runs again.
                  setShowLoading(true);
                  reload();
                }}
              >
                Try again
              </button>
            </div>
          )}
          {report && (
            <>
              {(errors.length > 0 || distinctReasons.length > 0) && (
                <div className="notice notice-error">
                  {errors.map((message) => (
                    <p className="prewrap" key={message}>
                      {message}
                    </p>
                  ))}
                  {distinctReasons.map((label) => (
                    <p key={label}>{label}</p>
                  ))}
                </div>
              )}
              <details className="startup-details rule-top">
                <summary>Workspace details</summary>
                <dl className="facts startup-facts">
                  <dt>Version</dt>
                  <dd>{report.version}</dd>
                  <dt>Workspace file</dt>
                  <dd className="cluster">
                    <span className="literal">
                      {report.database_path ??
                        "The data folder couldn't be found."}
                    </span>
                    {report.database_path && (
                      <CopyPath path={report.database_path} />
                    )}
                  </dd>
                  <dt>Status</dt>
                  <dd>{classificationLabels[report.classification]}</dd>
                  {report.pre_migration_backup.status !== "not_attempted" && (
                    <>
                      <dt>Pre-upgrade backup</dt>
                      <dd>
                        {report.pre_migration_backup.status === "success"
                          ? "Saved and verified"
                          : "Failed; upgrade did not run"}
                      </dd>
                    </>
                  )}
                  {report.pre_migration_backup.path && (
                    <>
                      <dt>Backup file</dt>
                      <dd className="cluster">
                        <span className="literal">
                          {report.pre_migration_backup.path}
                        </span>
                        <CopyPath path={report.pre_migration_backup.path} />
                      </dd>
                    </>
                  )}
                </dl>
              </details>
              <p className="fine-print rule-top">
                After fixing the problem, restart to check the workspace again.
                If you need help, copy the support info for IT.
              </p>
              {warnings.map((warning, index) => (
                <p className="notice notice-warn prewrap" key={index}>
                  {warning}
                </p>
              ))}
              {!report.preservation_available && (
                <p className="fine-print">
                  Safety copy unavailable:{" "}
                  {report.preservation_unavailable_reason}
                </p>
              )}
              {restartError && (
                <p className="notice notice-error">{restartError}</p>
              )}
              <div className="startup-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  aria-disabled={backupTask !== null}
                  onClick={() => void restart()}
                >
                  {backupTask === "restarting"
                    ? "Restarting…"
                    : "Restart and retry opening workspace"}
                </button>
                <CopyButton
                  label="Copy IT support info"
                  copied="Support info copied"
                  text={[
                    `Shift Happens ${report.version}`,
                    `Status: ${classificationLabels[report.classification]}`,
                    `Workspace file: ${report.database_path ?? "Unknown"}`,
                    ...errors.map((message) => `Error: ${message}`),
                    report.pre_migration_backup.path
                      ? `Backup file: ${report.pre_migration_backup.path}`
                      : "",
                    ...distinctReasons.map((r) => `Detail: ${r}`),
                  ]
                    .filter(Boolean)
                    .join("\n")}
                />
              </div>
              {(report.preservation_available || showRestore) && (
                <div className="stack rule-top" style={{ paddingTop: 12 }}>
                  {report.preservation_available && (
                    <details className="startup-details">
                      <summary>1. Save a safety copy</summary>
                      <div style={{ marginTop: 10 }}>
                        <Backup
                          stepHeading="Step 1: Save a safety copy"
                          preservationFilename={
                            report.preservation_filename ??
                            "shift-happens-preservation.sqlite"
                          }
                        />
                      </div>
                    </details>
                  )}
                  {showRestore && (
                    <details className="startup-details">
                      <summary>
                        {report.preservation_available
                          ? "2. Restore from a backup"
                          : "1. Restore from a backup"}
                      </summary>
                      <div style={{ marginTop: 10 }}>
                        <RestoreSection
                          blocked
                          stepHeading={
                            report.preservation_available
                              ? "Step 2: Restore from a backup"
                              : "Step 1: Restore from a backup"
                          }
                          outcome={report.restore}
                          preservationFirst={report.preservation_available}
                        />
                      </div>
                    </details>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
