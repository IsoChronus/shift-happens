import { CopyPath } from "../components/CopyPath";
import { useAnnouncement } from "../lib/announce";
import { describeError } from "../lib/errors";
import type { ExportDiagnostic } from "../lib/exports";
import { formatFileSize } from "../lib/fileDetails";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import type { AppError, ErrorCode } from "../lib/ipc";
import { plural } from "../lib/text";

/** Names the stored column a diagnostic points at in words a manager knows. */
function fieldLabel(field: string, scheduleLevel: boolean): string {
  const base = field.replace(/_snapshot$/, "");
  if (base === "notes") return scheduleLevel ? "schedule notes" : "shift notes";
  if (base === "name") return "schedule name";
  if (base.startsWith("employee") || base === "assigned_employee_id")
    return "employee name";
  for (const part of ["position", "shift", "holiday", "coverage"]) {
    if (base.startsWith(part)) return `${part} details`;
  }
  return base.endsWith("date") ? "date" : "record details";
}

function diagnosticSummary(d: ExportDiagnostic): string {
  const prefix = d.row ? `Shift ${d.row}: ` : "";
  switch (d.code) {
    case "legacy_control_replaced":
      return `${prefix}Unprintable characters in the ${fieldLabel(d.field, d.row === null)} appear as placeholder codes.`;
    case "incomplete_employee_snapshot":
      return `${prefix}The saved employee name was incomplete, so the current name is shown.`;
    case "unknown_assigned_employee":
      return `${prefix}The assigned employee couldn’t be found and is shown as “Unknown employee”.`;
  }
}

function formatLimitCount(
  code: ErrorCode,
  value: number,
  limitKind?: string,
): string {
  if (limitKind === "pdf_pages") return plural(value, "page");
  switch (code) {
    case "export_text_budget_exceeded":
      return formatFileSize(value);
    case "export_too_large_for_format":
      return plural(value, "shift");
    case "xlsx_text_limit_exceeded":
      return plural(value, "character");
    default:
      return value.toLocaleString();
  }
}

interface UnrenderableExample {
  readonly row?: number | null;
  readonly field?: string;
  readonly char?: string;
  readonly codepoint?: string;
}

/** Text the file shows differently from the saved schedule. */
export function Diagnostics({
  values,
  omitted,
  announceKey = values,
}: {
  values: readonly ExportDiagnostic[];
  omitted: number;
  announceKey?: unknown;
}) {
  const totalNotes = values.length + omitted;
  useAnnouncement(
    totalNotes > 0
      ? `${plural(totalNotes, "export formatting note")}. Review the notes below.`
      : null,
    "polite",
    announceKey,
  );
  if (!totalNotes) return null;
  const shown = values.slice(0, 3);
  const rest = values.slice(3);
  return (
    <div className="notice notice-warn export-controls">
      <p>
        Export formatting notes ({totalNotes}; your saved schedule was not
        changed):
      </p>
      {shown.length > 0 && (
        <ul className="bullets">
          {shown.map((d, i) => (
            <li key={i}>{diagnosticSummary(d)}</li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <details>
          <summary>
            Show {rest.length} more formatting{" "}
            {rest.length === 1 ? "note" : "notes"}
          </summary>
          <ul className="bullets">
            {rest.map((d, i) => (
              <li key={i}>{diagnosticSummary(d)}</li>
            ))}
          </ul>
        </details>
      )}
      {omitted > 0 && <p>{plural(omitted, "additional note")} not shown.</p>}
    </div>
  );
}

/** Caused by the schedule's own text or size, so they fail the same each time. */
const lasting: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "pdf_text_not_renderable",
  "xlsx_text_limit_exceeded",
  "export_too_large_for_format",
  "export_text_budget_exceeded",
]);

/** Why a preview or a file could not be made. */
export function Failure({
  error,
  onRetry,
  retryLabel = "Try again",
}: {
  error: AppError;
  /** Runs the failed read or export again. Offered unless that can't help. */
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const context = error.context;
  const detail = context.diagnostics;
  const alternative =
    typeof detail === "object" &&
    detail !== null &&
    "xlsx_alternative" in detail &&
    detail.xlsx_alternative === true;
  const unrenderable =
    typeof detail === "object" &&
    detail !== null &&
    "unrenderable" in detail &&
    Array.isArray(detail.unrenderable)
      ? (detail.unrenderable as UnrenderableExample[])
      : [];
  useAnnouncement(describeError(error), "assertive", error);
  return (
    <div className="notice notice-error export-controls">
      <p>{error.message}</p>
      {context.observed_count !== undefined && (
        <p>
          Found:{" "}
          <span className="display">
            {formatLimitCount(
              error.code,
              context.observed_count,
              context.limit_kind,
            )}
          </span>
          {context.limit !== undefined && (
            <>
              ; limit:{" "}
              <span className="display">
                {formatLimitCount(
                  error.code,
                  context.limit,
                  context.limit_kind,
                )}
              </span>
            </>
          )}
        </p>
      )}
      {unrenderable.length > 0 && (
        <ul className="bullets">
          {unrenderable.map((item, i) => (
            <li key={i}>
              {item.row ? `Shift ${item.row}, ` : ""}
              {item.field
                ? fieldLabel(item.field, item.row == null)
                : "text field"}
              : character “{item.char ?? "?"}”
              {item.codepoint ? ` (${item.codepoint})` : ""}
            </li>
          ))}
        </ul>
      )}
      {alternative && (
        <p>
          You can export this schedule&rsquo;s shifts to Excel, which supports
          non-Latin characters and includes notes on a separate sheet.
        </p>
      )}
      {context.destination_path && (
        <div className="cluster">
          <span>
            Destination:{" "}
            <span className="literal">{context.destination_path}</span>
          </span>
          <CopyPath
            path={context.destination_path}
            label="Copy destination path"
          />
        </div>
      )}
      {context.recovery_path && (
        <div className="cluster">
          <span>
            Previous file saved at:{" "}
            <span className="literal">{context.recovery_path}</span>
          </span>
          <CopyPath
            path={context.recovery_path}
            label="Copy previous file path"
          />
        </div>
      )}
      {context.cleanup_warnings?.map((w, i) => (
        <div key={i} className="cluster">
          <span>
            {w.message}
            {w.context.destination_path && (
              <>
                {" "}
                <span className="literal">{w.context.destination_path}</span>
              </>
            )}
          </span>
          {w.context.destination_path && (
            <CopyPath path={w.context.destination_path} />
          )}
        </div>
      ))}
      {onRetry && !lasting.has(error.code) && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={(event) => {
            focusNearestHeading(event);
            onRetry();
          }}
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function UnsavedNotesNotice({ count }: { count: number }) {
  if (!count) return null;
  return (
    <p className="notice notice-warn export-controls">
      {count === 1
        ? "One shift has unsaved notes."
        : `${count} shifts have unsaved notes.`}{" "}
      This copy uses the last saved text. Save your changes on each shift to
      include them.
    </p>
  );
}

const scheduleChangedText =
  "The schedule changed. Reload it to review the latest shifts before sharing.";

export function ScheduleChanged({
  onReload,
  busy = false,
}: {
  onReload: () => void;
  busy?: boolean | undefined;
}) {
  useAnnouncement(scheduleChangedText, "assertive");
  return (
    <div className="notice notice-error export-controls">
      <p>{scheduleChangedText}</p>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy}
        onClick={(event) => {
          if (busy) return;
          focusNearestHeading(event);
          onReload();
        }}
      >
        Reload schedule
      </button>
    </div>
  );
}
