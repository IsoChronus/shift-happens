import { useRef, useState, useSyncExternalStore } from "react";
import { CopyPath } from "../components/CopyPath";
import { CloseIcon } from "../components/icons";
import { Confirmation } from "../RecordControls";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { onLocalMinute } from "../hooks/useLocalToday";
import { encodeQr } from "../lib/qrSvg";
import { useFileSave } from "../hooks/useFileSave";
import { useAnnouncement } from "../lib/announce";
import {
  buildRawShiftQrPayload,
  CalendarSizeError,
  calendarTimeHint,
  localTimezone,
  type CalendarShift,
  chooseIcsDestination,
  downloadTextFallback,
  textExportWriter,
  type CalendarTarget,
  type TextExportFile,
} from "../lib/calendarExport";
import { describeError, describeWarnings } from "../lib/errors";
import { fileNameText } from "../lib/fileDetails";
import { errorText } from "../lib/recordFeedback";

function pathBaseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function savedLabel(
  destinationPath: string,
  suggestedName: string,
  subject?: string | null,
): string {
  const actualName = pathBaseName(destinationPath) || suggestedName;
  const trimmedSubject = subject?.trim() ?? "";
  if (!trimmedSubject) return `Saved ${actualName}.`;
  const sanitizedSubject = fileNameText(trimmedSubject).toLowerCase();
  const matchedSuggested =
    Boolean(sanitizedSubject) &&
    actualName.toLowerCase() === suggestedName.toLowerCase() &&
    suggestedName.toLowerCase().startsWith(sanitizedSubject);
  return matchedSuggested
    ? `Saved ${actualName}.`
    : `Saved ${actualName} for ${trimmedSubject}.`;
}

/** Keep the exported events fixed while a destination or overwrite is chosen. */
export function useCalendarSave(
  options:
    | boolean
    | {
        stale?: boolean | undefined;
        source?: unknown;
        busy?: boolean | undefined;
      } = false,
) {
  const stale =
    typeof options === "boolean" ? options : (options.stale ?? false);
  const externalBusy =
    typeof options === "object" ? (options.busy ?? false) : false;
  const hasSource = typeof options === "object" && "source" in options;
  const source = typeof options === "object" ? options.source : undefined;
  const file = useFileSave<TextExportFile>("Calendar export");
  const [target, setTarget] = useState<CalendarTarget>("apple");
  const preparing = useRef(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState("");
  const [retryable, setRetryable] = useState(true);
  const [download, setDownload] = useState("");
  const [attemptKey, setAttemptKey] = useState(0);
  const [lastAttempt, setLastAttempt] = useState<{
    filename: string;
    subject?: string | null | undefined;
    source?: unknown;
    build: () => Promise<string>;
  } | null>(null);
  const attemptObsolete = Boolean(
    hasSource && lastAttempt && !Object.is(lastAttempt.source, source),
  );
  const isStale = stale || attemptObsolete;
  const saving = building || file.busy;
  const saveError =
    error ||
    (file.failure && describeError(file.failure)) ||
    (!file.file && !file.canceled && file.notice) ||
    "";
  const sizeExceeded =
    !retryable || file.failure?.code === "export_text_budget_exceeded";
  const saveNote =
    download ||
    (file.file
      ? [
          savedLabel(
            file.file.destination_path,
            lastAttempt?.filename ?? "calendar file",
            lastAttempt?.subject,
          ),
          describeWarnings(file.warnings),
        ]
          .filter(Boolean)
          .join(" ")
      : file.canceled
        ? file.notice
        : "");
  useAnnouncement(
    saveError || saveNote,
    saveError ? "assertive" : "polite",
    attemptKey,
  );

  function clearResult() {
    file.clearResult();
    setError("");
    setRetryable(true);
    setDownload("");
    setLastAttempt(null);
  }

  function selectTarget(next: CalendarTarget) {
    if (next === target || saving || externalBusy || file.confirmation) return;
    setTarget(next);
    clearResult();
  }

  async function saveCalendar(
    filename: string,
    build: () => Promise<string>,
    subject?: string | null,
  ) {
    if (
      stale ||
      externalBusy ||
      preparing.current ||
      file.busy ||
      file.confirmation
    )
      return;
    preparing.current = true;
    clearResult();
    setLastAttempt({ filename, subject, source, build });
    setAttemptKey((n) => n + 1);
    setBuilding(true);
    try {
      if (
        await downloadTextFallback(
          filename,
          build,
          "text/calendar;charset=utf-8",
        )
      ) {
        setDownload(`Downloaded ${filename}`);
        return;
      }
      await file.start(
        () => chooseIcsDestination(filename),
        textExportWriter("export_schedule_ics", build),
      );
    } catch (cause) {
      setRetryable(!(cause instanceof CalendarSizeError));
      setError(errorText(cause));
    } finally {
      preparing.current = false;
      setBuilding(false);
    }
  }

  function retryLastAttempt() {
    if (!lastAttempt || sizeExceeded || isStale || externalBusy) return;
    void saveCalendar(
      lastAttempt.filename,
      lastAttempt.build,
      lastAttempt.subject,
    );
  }

  const savedPath = file.file?.destination_path;
  const failedDestination = file.failure?.context.destination_path;
  const failedRecovery = file.failure?.context.recovery_path;
  const feedback = saveError ? (
    <div className="notice notice-error">
      <p className="prewrap">{saveError}</p>
      {failedDestination && (
        <p className="cluster">
          <span className="literal">{failedDestination}</span>
          <CopyPath path={failedDestination} label="Copy destination path" />
        </p>
      )}
      {failedRecovery && (
        <p className="cluster">
          <span className="literal">{failedRecovery}</span>
          <CopyPath path={failedRecovery} label="Copy previous file path" />
        </p>
      )}
      {lastAttempt && !sizeExceeded && !isStale && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={saving || externalBusy}
          onClick={retryLastAttempt}
        >
          Try again
        </button>
      )}
    </div>
  ) : saveNote ? (
    <div
      className={
        file.canceled
          ? "notice notice-info is-dismissible"
          : "notice notice-success is-dismissible wp-saved"
      }
    >
      <div className="cluster">
        <p>
          <strong className="prewrap">{saveNote}</strong>{" "}
          {savedPath && <span className="literal">{savedPath}</span>}
        </p>
        {savedPath && <CopyPath path={savedPath} />}
      </div>
      <button
        type="button"
        className="btn btn-sm btn-quiet"
        aria-label="Dismiss notice"
        onClick={clearResult}
      >
        <CloseIcon />
      </button>
    </div>
  ) : null;
  const confirmation = file.confirmation && (
    <Confirmation
      title="Replace this existing calendar file?"
      confirmLabel="Replace .ics file"
      busyLabel="Replacing…"
      danger
      busy={saving}
      confirmDisabled={isStale}
      onConfirm={() => {
        if (!isStale) void file.confirm();
      }}
      onCancel={file.cancel}
    >
      {isStale && (
        <p className="notice notice-error">
          The schedule changed while this dialog was open. Cancel and reload the
          schedule before saving.
        </p>
      )}
      <p>The existing file at this location will be overwritten:</p>
      <p className="literal">{file.confirmation.destination_path}</p>
    </Confirmation>
  );
  return {
    target,
    selectTarget,
    saving,
    hasConfirmation: Boolean(file.confirmation),
    saveCalendar,
    feedback,
    clearResult,
    confirmation,
  };
}

/** A prior QR must never appear beside a different shift while its UID loads. */
export function useShiftQr(
  shift: CalendarShift | null,
  target: CalendarTarget,
) {
  // Recheck on focus after a change in Windows settings. Apple uses
  // floating times, so only a UTC export depends on the computer's zone.
  const zone = useSyncExternalStore(onLocalMinute, () =>
    target === "standard" ? localTimezone() : null,
  );
  const query = useAsyncQuery(
    shift ? JSON.stringify([shift, target, zone]) : null,
    async () => encodeQr(await buildRawShiftQrPayload(shift!, target)),
  );
  const qr = query.currentData;
  const message = query.loading
    ? "Preparing QR code…"
    : query.error
      ? "Could not prepare this QR code. Save the calendar file instead."
      : shift && !qr
        ? "This shift label is too long for a QR code. Save the calendar file instead."
        : "";
  return {
    qr,
    loading: query.loading,
    error: query.error,
    reload: query.reload,
    message,
    timeHint: calendarTimeHint(zone),
  };
}
