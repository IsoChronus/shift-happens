import { useEffect, useRef, useState } from "react";
import { CopyPath } from "../components/CopyPath";
import { CloseIcon } from "../components/icons";
import { useFileSave } from "../hooks/useFileSave";
import { useAnnouncement } from "../lib/announce";
import {
  chooseCsvDestination,
  downloadTextFallback,
  textExportWriter,
  type TextExportFile,
} from "../lib/calendarExport";
import { describeError, describeWarnings } from "../lib/errors";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { errorText } from "../lib/recordFeedback";
import { Confirmation } from "../RecordControls";

export function useHistoryCsv(
  report: "Fairness" | "Coverage",
  source: object,
  onBusy: (busy: boolean) => void,
) {
  const file = useFileSave<TextExportFile>("Export");
  const [download, setDownload] = useState("");
  const [error, setError] = useState("");
  const [preparingBusy, setPreparingBusy] = useState(false);
  const [attemptKey, setAttemptKey] = useState(0);
  const [settledSource, setSettledSource] = useState<object | null>(null);
  const preparing = useRef(false);
  const latestSource = useRef(source);
  useEffect(() => {
    latestSource.current = source;
  }, [source]);
  const [lastAttempt, setLastAttempt] = useState<{
    start: string;
    end: string;
    build: () => string;
  } | null>(null);

  function clearFeedback() {
    setSettledSource(null);
    file.clearResult();
    setDownload("");
    setError("");
    setLastAttempt(null);
  }

  // Clear results only when source changes AFTER an export has settled.
  if (
    settledSource &&
    settledSource !== source &&
    !file.busy &&
    !file.confirmation
  ) {
    setSettledSource(null);
    file.clearResult();
    setDownload("");
    setError("");
    setLastAttempt(null);
  }
  const failure =
    error ||
    (file.failure && describeError(file.failure)) ||
    (!file.file && !file.canceled && file.notice) ||
    "";
  const message =
    failure ||
    download ||
    (file.file
      ? [
          `Saved ${report.toLowerCase()} history CSV.`,
          describeWarnings(file.warnings),
        ]
          .filter(Boolean)
          .join(" ")
      : file.notice);
  useAnnouncement(message, failure ? "assertive" : "polite", attemptKey);

  async function writing(task: Promise<unknown> | undefined) {
    onBusy(true);
    try {
      await task;
    } finally {
      setSettledSource(latestSource.current);
      onBusy(false);
    }
  }

  async function save(start: string, end: string, build: () => string) {
    if (preparing.current || file.busy || file.confirmation) return;
    preparing.current = true;
    setPreparingBusy(true);
    clearFeedback();
    setAttemptKey((n) => n + 1);
    setLastAttempt({ start, end, build });
    try {
      const filename = `${report} history ${start} to ${end}.csv`;
      if (
        await downloadTextFallback(filename, build, "text/csv;charset=utf-8")
      ) {
        setDownload(`Downloaded ${filename}`);
        setSettledSource(latestSource.current);
        return;
      }
      await writing(
        file.start(
          () => chooseCsvDestination(filename),
          textExportWriter("export_report_csv", build),
        ),
      );
    } catch (cause) {
      setError(errorText(cause));
      setSettledSource(latestSource.current);
    } finally {
      preparing.current = false;
      setPreparingBusy(false);
    }
  }

  function retry() {
    if (lastAttempt)
      void save(lastAttempt.start, lastAttempt.end, lastAttempt.build);
  }

  const busy = preparingBusy || file.busy || Boolean(file.confirmation);
  const failedDestination = file.failure?.context.destination_path;
  const failedRecovery = file.failure?.context.recovery_path;
  const nonRetryable = Boolean(
    file.failure &&
    (file.failure.code === "export_text_budget_exceeded" ||
      file.failure.code === "export_too_large_for_format" ||
      file.failure.code === "export_structure_invalid"),
  );
  const canRetry = Boolean(failure && lastAttempt && !nonRetryable);
  const hasActions = Boolean(file.file || canRetry);
  const feedback = (
    <>
      {message && (
        <div
          className={
            failure
              ? "notice notice-error"
              : file.file || download
                ? "notice notice-success is-dismissible"
                : "notice notice-info is-dismissible"
          }
        >
          <div className="stack">
            <p className="prewrap">
              {message}
              {file.file && (
                <>
                  {" "}
                  <span className="literal">{file.file.destination_path}</span>
                </>
              )}
            </p>
            {failedDestination && (
              <div className="cluster">
                <span className="literal">{failedDestination}</span>
                <CopyPath
                  path={failedDestination}
                  label="Copy destination path"
                />
              </div>
            )}
            {failedRecovery && (
              <div className="cluster">
                <span className="literal">{failedRecovery}</span>
                <CopyPath
                  path={failedRecovery}
                  label="Copy previous file path"
                />
              </div>
            )}
            {hasActions && (
              <div className="cluster">
                {file.file && <CopyPath path={file.file.destination_path} />}
                {canRetry && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={(event) => {
                      focusNearestHeading(event);
                      retry();
                    }}
                  >
                    Try again
                  </button>
                )}
              </div>
            )}
          </div>
          {!failure && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-label="Dismiss notice"
              onClick={clearFeedback}
            >
              <CloseIcon />
            </button>
          )}
        </div>
      )}
      {file.confirmation && (
        <Confirmation
          title="Replace existing CSV?"
          confirmLabel="Replace file"
          busyLabel="Replacing…"
          danger
          busy={file.busy}
          onCancel={() => {
            file.cancel();
            setSettledSource(latestSource.current);
          }}
          onConfirm={() => void writing(file.confirm())}
        >
          <p>
            A file already exists at{" "}
            <span className="literal">
              {file.confirmation.destination_path}
            </span>
            . Replace it with this {report.toLowerCase()} history export?
          </p>
        </Confirmation>
      )}
    </>
  );
  return { save, busy, feedback };
}
