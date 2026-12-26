import { useEffect, useRef, useState } from "react";
import { CopyPath } from "../components/CopyPath";
import { useFileSave } from "../hooks/useFileSave";
import { useAnnouncement } from "../lib/announce";
import {
  chooseCsvDestination,
  downloadTextFallback,
  textExportWriter,
  type TextExportFile,
} from "../lib/calendarExport";
import { describeError, describeWarnings } from "../lib/errors";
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
  }
  const failure = error || (file.failure && describeError(file.failure));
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
  useAnnouncement(message, failure ? "assertive" : "polite");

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
    setLastAttempt({ start, end, build });
    setSettledSource(null);
    file.clearResult();
    setDownload("");
    setError("");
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
    }
  }

  function retry() {
    if (lastAttempt)
      void save(lastAttempt.start, lastAttempt.end, lastAttempt.build);
  }

  const feedback = (
    <>
      {message && (
        <div
          className={
            failure
              ? "notice notice-error"
              : file.file || download
                ? "notice notice-success"
                : "notice"
          }
        >
          <p className="prewrap">
            {message}
            {file.file && (
              <>
                {" "}
                <span className="literal">{file.file.destination_path}</span>
              </>
            )}
          </p>
          <div className="cluster">
            {file.file && <CopyPath path={file.file.destination_path} />}
            {failure && lastAttempt && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={file.busy}
                onClick={retry}
              >
                Try again
              </button>
            )}
          </div>
        </div>
      )}
      {file.confirmation && (
        <Confirmation
          title="Replace existing CSV?"
          confirmLabel="Replace file"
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
  return { save, busy: file.busy, feedback };
}
