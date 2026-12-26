import { useRef, useState, useSyncExternalStore } from "react";
import { CopyPath } from "../components/CopyPath";
import { Confirmation } from "../RecordControls";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { onLocalMinute } from "../hooks/useLocalToday";
import { encodeQr } from "../lib/qrSvg";
import { useFileSave } from "../hooks/useFileSave";
import { useAnnouncement } from "../lib/announce";
import {
  buildRawShiftQrPayload,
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
import { errorText } from "../lib/recordFeedback";

/** Keep the exported events fixed while a destination or overwrite is chosen. */
export function useCalendarSave() {
  const file = useFileSave<TextExportFile>("Calendar export");
  const [target, setTarget] = useState<CalendarTarget>("apple");
  const preparing = useRef(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState("");
  const [download, setDownload] = useState("");
  const [lastAttempt, setLastAttempt] = useState<{
    filename: string;
    build: () => Promise<string>;
  } | null>(null);
  const saving = building || file.busy;
  const saveError =
    error ||
    (file.failure && describeError(file.failure)) ||
    (!file.file && !file.canceled && file.notice) ||
    "";
  const saveNote =
    download ||
    (file.file
      ? ["Calendar file saved.", describeWarnings(file.warnings)]
          .filter(Boolean)
          .join(" ")
      : file.canceled
        ? file.notice
        : "");
  useAnnouncement(saveError || saveNote, saveError ? "assertive" : "polite");

  function clearResult() {
    file.clearResult();
    setError("");
    setDownload("");
  }

  function selectTarget(next: CalendarTarget) {
    if (next === target || saving || file.confirmation) return;
    setTarget(next);
    clearResult();
  }

  async function saveCalendar(filename: string, build: () => Promise<string>) {
    if (preparing.current || file.busy || file.confirmation) return;
    preparing.current = true;
    setLastAttempt({ filename, build });
    clearResult();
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
      setError(errorText(cause));
    } finally {
      preparing.current = false;
      setBuilding(false);
    }
  }

  const savedPath = file.file?.destination_path;
  const feedback = saveError ? (
    <div className="notice notice-error">
      <p className="prewrap">{saveError}</p>
      {lastAttempt && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={saving}
          onClick={() =>
            void saveCalendar(lastAttempt.filename, lastAttempt.build)
          }
        >
          Try again
        </button>
      )}
    </div>
  ) : saveNote ? (
    <div
      className={
        file.canceled ? "notice notice-info" : "notice notice-success wp-saved"
      }
    >
      <p>
        <strong className="prewrap">{saveNote}</strong>{" "}
        {savedPath && <span className="literal">{savedPath}</span>}
      </p>
      {savedPath && <CopyPath path={savedPath} />}
    </div>
  ) : null;
  const confirmation = file.confirmation && (
    <Confirmation
      title="Replace this existing calendar file?"
      confirmLabel="Replace .ics file"
      danger
      busy={saving}
      onConfirm={() => void file.confirm()}
      onCancel={file.cancel}
    >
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
