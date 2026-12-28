import type { Ref } from "react";
import { Link } from "react-router";
import type { RequestRow } from "../inbox/useRequestDecisions";
import type { Feedback } from "../lib/recordFeedback";
import { LoadError, RecordFeedback } from "../RecordControls";
import { entryPeriod } from "./intervalPreview";

export type Answer = "approved" | "denied";

export interface RequestStatusTag {
  readonly label: string;
  readonly tone: "tag-ok" | "tag-warn" | "tag-danger";
  readonly primary: boolean;
}

/** One card per request. An answered one stays, with its own Undo, until the
 * page closes. */
export function RequestList({
  listRef,
  titleRef,
  rows,
  loaded,
  error,
  onRetry,
  busy,
  canApprove = true,
  approveDisabledTitle,
  checkingApproveId = null,
  feedback,
  onReload,
  effectOf,
  statusTagOf,
  suggestionOf,
  onJumpWindow,
  onMoveWindow,
  scheduleHrefOf,
  selectedId,
  hideUndoForId = null,
  onSelect,
  onDecide,
  onUndo,
  onOpen,
  clear,
  onApproveClear,
  onDoneTriaging,
}: {
  listRef: Ref<HTMLElement>;
  titleRef: Ref<HTMLHeadingElement>;
  rows: readonly RequestRow[];
  loaded: boolean;
  error: string;
  onRetry: () => void;
  busy: boolean;
  canApprove?: boolean;
  approveDisabledTitle?: string | undefined;
  checkingApproveId?: string | null;
  /** Only failures; the card itself says what was decided. */
  feedback: Feedback | null;
  onReload: () => void;
  /** What approving would do, or did. */
  effectOf: (row: RequestRow) => string;
  /** Structured conflict status tag for pending requests. */
  statusTagOf?: (row: RequestRow) => RequestStatusTag | null;
  /** A shift-free alternative, preferring fewer coworkers away, then nearer dates. */
  suggestionOf?: (
    row: RequestRow,
  ) => { start: string; end: string; label: string } | null;
  onJumpWindow?: (row: RequestRow, start: string) => void;
  onMoveWindow?: (row: RequestRow, start: string, end: string) => void;
  /** Where to move the shifts of an approved request, when there are any. */
  scheduleHrefOf: (row: RequestRow) => string | null;
  selectedId: string | null;
  /** Suppress duplicate card Undo while AnswerBar shows Undo for this request. */
  hideUndoForId?: string | null;
  onSelect: (row: RequestRow) => void;
  onDecide: (row: RequestRow, status: Answer) => void;
  onUndo: (row: RequestRow) => void;
  onOpen: (row: RequestRow) => void;
  /** How many requests can be approved together without moving a shift. */
  clear: number;
  onApproveClear: () => void;
  onDoneTriaging?: (() => void) | undefined;
}) {
  const waiting = rows.filter((row) => row.status === "requested").length;
  return (
    <aside
      ref={listRef}
      className="off-requests"
      aria-labelledby="off-requests-title"
    >
      <div className="cluster-between">
        <h2 id="off-requests-title" ref={titleRef} tabIndex={-1}>
          {waiting
            ? `${waiting} waiting for an answer`
            : !loaded
              ? "Requests"
              : rows.length
                ? "All answered"
                : "No requests waiting"}
        </h2>
        {waiting === 0 && rows.length > 0 && onDoneTriaging && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy}
            onClick={onDoneTriaging}
          >
            Done triaging
          </button>
        )}
      </div>
      {error && <LoadError message={error} onRetry={onRetry} />}
      {!loaded && !error && <p className="off-quiet">Loading requests…</p>}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={onReload}
        reloadLabel="Reload the requests"
      />
      {rows.length > 0 && (
        <ul>
          {rows.map((row) => {
            const { entry, employeeName, status } = row;
            const dates = entryPeriod(entry);
            const about = `${employeeName}, ${dates}`;
            const href = scheduleHrefOf(row);
            const suggestion =
              status === "requested" ? (suggestionOf?.(row) ?? null) : null;
            const statusTag =
              status === "requested" ? (statusTagOf?.(row) ?? null) : null;
            const selected = entry.id === selectedId;
            return (
              <li
                key={entry.id}
                className={[
                  "off-card",
                  selected ? "is-selected" : "",
                  status === "requested" ? "" : "is-decided",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-request={entry.id}
              >
                <div className="cluster-between">
                  <button
                    type="button"
                    className="off-card-name"
                    aria-pressed={selected}
                    aria-label={`Show ${about} in the calendar`}
                    title="Show in the calendar"
                    onClick={() => onSelect(row)}
                  >
                    {employeeName}
                  </button>
                  {statusTag && (
                    <span className={`tag ${statusTag.tone}`}>
                      {statusTag.label}
                    </span>
                  )}
                </div>
                <p className="off-card-dates">{dates}</p>
                <p className="off-card-effect">
                  {status !== "requested" && (
                    <b>
                      <span aria-hidden="true">
                        {status === "approved" ? "✓" : "✕"}
                      </span>{" "}
                      {status === "approved" ? "Approved." : "Denied."}
                    </b>
                  )}{" "}
                  {effectOf(row)}{" "}
                  {href && <Link to={href}>Open the schedule</Link>}
                </p>
                {suggestion && (
                  <div className="off-open-window-bar">
                    <button
                      type="button"
                      className="off-open-window-chip"
                      title="Show the first alternative day in the calendar"
                      onClick={() => onJumpWindow?.(row, suggestion.start)}
                    >
                      <strong>Open window</strong> {suggestion.label}
                      <span className="visually-hidden">
                        {" "}
                        for {employeeName}
                      </span>
                    </button>
                    {onMoveWindow && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`Move here, from ${dates} to ${suggestion.label} for ${employeeName}`}
                        aria-disabled={busy}
                        onClick={() => {
                          if (!busy)
                            onMoveWindow(row, suggestion.start, suggestion.end);
                        }}
                      >
                        Move here
                      </button>
                    )}
                  </div>
                )}
                <div className="off-card-actions">
                  {status === "requested" ? (
                    <>
                      <button
                        type="button"
                        className={
                          statusTag?.primary ? "btn btn-primary" : "btn"
                        }
                        aria-label={`Approve time off for ${about}`}
                        aria-disabled={busy || !canApprove}
                        title={!canApprove ? approveDisabledTitle : undefined}
                        data-approve
                        onClick={() => {
                          if (!busy && canApprove) onDecide(row, "approved");
                        }}
                      >
                        {checkingApproveId === entry.id
                          ? "Checking…"
                          : "Approve"}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Deny time off for ${about}`}
                        aria-disabled={busy}
                        onClick={() => {
                          if (!busy) onDecide(row, "denied");
                        }}
                      >
                        Deny
                      </button>
                    </>
                  ) : hideUndoForId === entry.id ? null : (
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Undo ${status === "approved" ? "approving" : "denying"} time off for ${about}`}
                      aria-disabled={busy}
                      data-undo
                      onClick={() => {
                        if (!busy) onUndo(row);
                      }}
                    >
                      Undo
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-quiet"
                    aria-label={`Details of the request from ${about}`}
                    title="Reason, notes and who could cover"
                    aria-disabled={busy}
                    onClick={() => {
                      if (!busy) onOpen(row);
                    }}
                  >
                    Details
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {clear > 1 && (
        <button
          type="button"
          className="btn"
          aria-disabled={busy || !canApprove}
          title={
            !canApprove
              ? approveDisabledTitle
              : "Requests with no shift to move or overlap with approved time off"
          }
          onClick={() => {
            if (!busy && canApprove) onApproveClear();
          }}
        >
          Approve the {clear} with nothing to move
        </button>
      )}
    </aside>
  );
}
