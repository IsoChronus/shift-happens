import { useMemo } from "react";
import { Link } from "react-router";
import { entryPeriod } from "../availability/intervalPreview";
import { RecordFeedback } from "../RecordControls";
import type { AttentionSummary } from "../lib/attentionSignals";
import { calendarHref } from "../lib/availabilityPto";
import { positionTitleWithSlot, positionWithSlot } from "../lib/board";
import { displayShiftInterval } from "../lib/localDateTime";
import { scheduleHref } from "../lib/schedules";
import { plural } from "../lib/text";
import { firstShiftHref, shiftsSentence } from "./requestText";
import { needsInboxCheck, type useRequestChecks } from "./useRequestChecks";
import type { RequestRow, useRequestDecisions } from "./useRequestDecisions";

export function RequestCard({
  decisions,
  planLabels,
  checkFor,
  checkingId = null,
  onCheckNow,
  onDecide,
  onUndo,
  onReload,
}: {
  decisions: ReturnType<typeof useRequestDecisions>;
  planLabels: AttentionSummary["planLabels"];
  checkFor: ReturnType<typeof useRequestChecks>["checkFor"];
  checkingId?: string | null | undefined;
  onCheckNow: ReturnType<typeof useRequestChecks>["checkNow"];
  onDecide: (row: RequestRow, status: "approved" | "denied") => void;
  onUndo: (row: RequestRow) => void;
  onReload: () => void;
}) {
  const { rows, busy, feedback } = decisions;
  const actionBusy = busy || checkingId !== null;
  const effects = useMemo(
    () =>
      new Map(
        rows.map((row) => {
          const check = checkFor(row.entry);
          const { entry, status } = row;
          if (status === "denied") return [entry.id, "Denied."];
          if (status === "approved")
            return [
              entry.id,
              !check || check === "skipped"
                ? "Approved. Checking the schedule…"
                : check.shifts?.length === 0
                  ? "Approved."
                  : `Approved. ${shiftsSentence(entry, check.shifts, true)}`,
            ];
          if (check === "skipped")
            return [entry.id, "Not checked. Look at the calendar first."];
          return [
            entry.id,
            check
              ? [
                  shiftsSentence(entry, check.shifts, false),
                  check.coworkers ?? "Couldn't check who else is off.",
                ].join(" ")
              : "Checking the schedule…",
          ];
        }),
      ),
    [rows, checkFor],
  );
  if (!rows.length && !feedback) return null;
  const waiting = rows.filter((row) => row.status === "requested");
  const hasConflicts = waiting.some((row) => {
    const c = checkFor(row.entry);
    return (
      c &&
      c !== "skipped" &&
      ((c.shifts?.length ?? 0) > 0 || c.hasOwnOverlap === true)
    );
  });
  return (
    <section
      className={`inbox-card${hasConflicts ? " is-tier-warn" : ""}`}
      aria-labelledby="inbox-requests"
    >
      <h3 id="inbox-requests">
        {waiting.length === 0
          ? "Time off requests"
          : `Time off requests (${waiting.length})`}
      </h3>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={onReload}
        reloadLabel="Reload the requests"
      />
      {rows.map((row) => {
        const { entry, employeeName, status } = row;
        const decided = status !== "requested";
        const dates = entryPeriod(entry);
        const check = checkFor(entry);
        const shifts =
          status !== "denied" && check && check !== "skipped"
            ? (check.shifts ?? [])
            : [];
        const shiftCount =
          check && check !== "skipped" ? (check.shifts?.length ?? null) : null;
        const hasOwnOverlap =
          check && check !== "skipped" ? check.hasOwnOverlap === true : false;
        const isCleanApproval =
          shiftCount === 0 &&
          check !== undefined &&
          check !== "skipped" &&
          !needsInboxCheck(check) &&
          check.hasOwnOverlap === false;
        const toMove =
          status === "approved" && shifts.length > 0
            ? firstShiftHref(shifts)
            : null;
        const noteText = entry.notes?.trim() ?? "";
        const about = `${employeeName}, ${dates}`;
        return (
          <div
            key={entry.id}
            className={`inbox-row${decided ? " is-decided" : ""}`}
            data-inbox-row={`request:${entry.id}`}
            role="group"
            aria-label={about}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <div className="inbox-row-titleline">
                <p>
                  <Link
                    className="inbox-name"
                    to={calendarHref(entry)}
                    title="Show on the time off calendar"
                    data-inbox-open
                  >
                    {employeeName}
                  </Link>
                  <span>{dates}</span>
                </p>
                {!decided &&
                  (shiftCount !== null && !needsInboxCheck(check) ? (
                    <span
                      className={`tag ${shiftCount > 0 || hasOwnOverlap ? "tag-warn" : "tag-ok"}`}
                    >
                      {shiftCount > 0
                        ? `${plural(shiftCount, "shift")} to move`
                        : hasOwnOverlap
                          ? "Overlapping time off"
                          : "No conflicts"}
                    </span>
                  ) : !check ? (
                    <span className="tag tag-muted">Checking…</span>
                  ) : check === "skipped" ? (
                    <span className="tag tag-muted">Not checked</span>
                  ) : (
                    <span className="tag tag-danger">Check failed</span>
                  ))}
                {status !== "denied" && needsInboxCheck(check) && (
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    onClick={() => onCheckNow(entry)}
                  >
                    {check === "skipped"
                      ? "Check impact"
                      : "Retry impact check"}
                    <span className="visually-hidden"> for {about}</span>
                  </button>
                )}
              </div>
              <small>
                {effects.get(entry.id)}{" "}
                {toMove && <Link to={toMove}>Open the schedule</Link>}
              </small>
              {noteText && <p className="inbox-note">Note: {noteText}</p>}
              {shifts.length > 0 && (
                <details className="inbox-inline-shifts">
                  <summary>Affected shifts ({shifts.length})</summary>
                  <ul>
                    {shifts.map((hit) => {
                      const plan = planLabels.get(hit.schedule_id);
                      return (
                        <li key={hit.id}>
                          <Link
                            to={`${scheduleHref(hit.schedule_id)}&assignment=${encodeURIComponent(hit.id)}`}
                          >
                            <span>
                              <strong>{displayShiftInterval(hit)}</strong> ·{" "}
                              <span title={positionTitleWithSlot(hit)}>
                                {positionWithSlot(hit)}
                              </span>
                              {plan && (
                                <span className="fine-print">
                                  {" "}
                                  · {plan.label}
                                </span>
                              )}
                            </span>
                            <em>Open on board →</em>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
            </div>
            <div className="inbox-row-actions">
              {decided ? (
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-label={`Undo ${status === "approved" ? "approving" : "denying"} time off for ${about}`}
                  title="Undo (Z undoes the last one)"
                  aria-disabled={actionBusy}
                  data-inbox-undo
                  onClick={() => {
                    if (!actionBusy) onUndo(row);
                  }}
                >
                  Undo
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Deny time off for ${about}`}
                    aria-keyshortcuts="d"
                    title="Deny (D)"
                    aria-disabled={actionBusy}
                    onClick={() => {
                      if (!actionBusy) onDecide(row, "denied");
                    }}
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    className={`btn${isCleanApproval ? " btn-primary" : ""}`}
                    aria-label={`Approve time off for ${about}`}
                    aria-keyshortcuts="a"
                    title="Approve (A)"
                    aria-disabled={actionBusy}
                    onClick={() => {
                      if (!actionBusy) onDecide(row, "approved");
                    }}
                  >
                    {checkingId === entry.id ? "Checking…" : "Approve"}
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
