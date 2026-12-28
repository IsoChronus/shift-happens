import { useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { CloseIcon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";
import { useReviewPages } from "../hooks/useReviewPages";
import { useAnnouncement } from "../lib/announce";
import {
  positionTitleWithSlot,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import {
  exclusionLabels,
  warningLabels,
  type GenerationResult,
  type GenerationWarning,
  type RebuildResult,
} from "../lib/generation";
import { formatHours } from "../lib/duration";
import { holidaysPath } from "../lib/holidays";
import type { AppError } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { capitalize } from "../lib/text";
import { dayTitle, scheduleClock } from "../lib/handoffWeeks";
import { KEEP_DRAFT } from "./unkeptDrafts";

const limitLabels: Readonly<Record<string, string>> = {
  assignments: "Shifts",
  candidate_evaluations: "Staff checks",
  daily_totals: "Daily totals",
  diagnostics: "Problems found",
  employee_rows: "Staff records",
  evaluation_windows: "Rule checks",
  expanded_intervals: "Time blocks",
  planned_slots: "Shifts to fill",
  position_days: "Position days",
  resolved_holidays: "Holidays",
  schedule_days: "Schedule days",
  source_rows: "Source records",
};
const words = (key: string) => capitalize(key.replaceAll("_", " "));
/** The context key is a schedule date or, for a bad setting, its key. */
function keyDetail(key: string): string {
  return parseLocalDate(key).ok
    ? `Date: ${dayTitle(key)}`
    : `Setting: ${words(key)}`;
}
/** Why a draft could not be built, with the way to what has to change. */
export function FatalDetails({ error }: { error: AppError }) {
  const c = error.context;
  useAnnouncement(error.message, "assertive", error);
  return (
    <div className="notice notice-error">
      <p>{error.message}</p>
      {c.key && <p>{keyDetail(c.key)}</p>}
      {c.limit_kind && (
        <p>
          {limitLabels[c.limit_kind] ?? words(c.limit_kind)}:{" "}
          <span className="display">{c.observed_count}</span> found; limit{" "}
          <span className="display">{c.limit}</span>.
        </p>
      )}
      {c.dependency_ids && (
        <ul className="bullets">
          {c.dependency_ids.map((id, i) => (
            <li key={id}>{c.dependency_names?.[i] ?? `Record ${i + 1}`}</li>
          ))}
        </ul>
      )}
      {c.omitted_source_id_count ? (
        <p>
          <span className="display">{c.omitted_source_id_count}</span> more
          records not shown.
        </p>
      ) : null}
      {error.code === "two_week_anchor_required" ? (
        <Link className="btn btn-sm" to="/rules">
          Set the two-week pay period start in Rules
        </Link>
      ) : error.code === "holiday_collision" ? (
        <Link className="btn btn-sm" to={holidaysPath(c.key)}>
          Open Holidays
        </Link>
      ) : c.key && parseLocalDate(c.key).ok ? (
        <Link className="btn btn-sm" to={`/positions-coverage?date=${c.key}`}>
          Open Coverage &amp; positions
        </Link>
      ) : (
        <div className="cluster">
          <Link className="btn btn-sm" to="/positions-coverage">
            Open Coverage &amp; positions
          </Link>
          <Link className="btn btn-sm" to="/employees">
            Open Staff
          </Link>
          <Link className="btn btn-sm" to="/rules">
            Open Rules
          </Link>
        </div>
      )}
    </div>
  );
}
const coverageKey = (date: string, item: string | null, index: number) =>
  JSON.stringify([date, item, index]);

function WarningDetail({
  warning,
  shift,
  employeeName,
  extra,
}: {
  warning: GenerationWarning;
  shift: Assignment | undefined;
  employeeName: string | null;
  extra: number | undefined;
}) {
  const { slot, facts } = warning.context;
  const excessMinutes = facts?.excess_minutes;
  return (
    <li>
      <strong>
        {warningLabels[warning.code]}
        {employeeName && ` · ${employeeName}`}
      </strong>
      {slot && (
        <p>
          {dayTitle(slot.schedule_date)},{" "}
          {shift && (
            <span title={positionTitleWithSlot(shift)}>
              {positionWithSlot(shift)}{" "}
            </span>
          )}
          {scheduleClock(
            slot.schedule_date,
            slot.actual_start,
            slot.actual_end,
          )}
          {extra !== undefined && `, extra shift ${extra}`}
          {!shift &&
            (slot.coverage_item_id === null
              ? ", extra shift"
              : `, slot ${slot.slot_index}`)}
        </p>
      )}
      {typeof excessMinutes === "number" && (
        <p>
          Over by <span className="display">{formatHours(excessMinutes)}</span>{" "}
          paid.
        </p>
      )}
      {facts?.exclusion_counts &&
        typeof facts.exclusion_counts === "object" &&
        !Array.isArray(facts.exclusion_counts) && (
          <dl className="finding-facts">
            {Object.entries(facts.exclusion_counts).map(([code, count]) => (
              <div key={code} className="finding-fact-chip">
                <dt>{exclusionLabels[code] ?? code.replaceAll("_", " ")}</dt>
                <dd>
                  {typeof count === "number"
                    ? `${count} ${count === 1 ? "person" : "staff"}`
                    : JSON.stringify(count)}
                </dd>
              </div>
            ))}
          </dl>
        )}
    </li>
  );
}

/** What the build had to choose, and why some shifts stayed open. */
export function BuildNotes({
  built,
  roster,
  issuesHref,
  fresh = false,
  onClose,
}: {
  built: GenerationResult | RebuildResult;
  roster: AssignmentIndex;
  issuesHref: string;
  fresh?: boolean | undefined;
  onClose: () => void;
}) {
  const titleId = useId();
  const [page, setPage] = useState(0);
  const { coverage, extras } = useMemo(() => {
    const coverage = new Map<string, Assignment>();
    const extras = new Map<string, number>();
    const perDay = new Map<string, number>();
    const rebuilt = "changes" in built;
    for (const row of roster.rows) {
      if (row.coverage_item_id === null) {
        if (!rebuilt) continue;
        const index = (perDay.get(row.schedule_date) ?? 0) + 1;
        perDay.set(row.schedule_date, index);
        extras.set(row.id, index);
      } else if (!rebuilt) {
        coverage.set(
          coverageKey(
            row.schedule_date,
            row.coverage_item_id,
            row.coverage_slot_index_snapshot,
          ),
          row,
        );
      }
    }
    return { coverage, extras };
  }, [built, roster.rows]);
  const details = useMemo(
    () =>
      built.details_truncated
        ? built.warnings.filter(
            (w) => w.code !== "generation_warning_output_limit_exceeded",
          )
        : built.warnings,
    [built],
  );
  const reasons = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { context } of details) {
      const counts = context.facts?.exclusion_counts;
      if (!counts || typeof counts !== "object" || Array.isArray(counts))
        continue;
      for (const [code, count] of Object.entries(counts))
        if (typeof count === "number" && count > 0)
          totals.set(code, (totals.get(code) ?? 0) + count);
    }
    return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [details]);
  const pages = useReviewPages(details, page, setPage, "notes");
  return (
    <ModalDialog aria-labelledby={titleId} busy={false} onClose={onClose}>
      <div className="dialog-head">
        <h2 id={titleId}>Notes from building</h2>
        <button
          type="button"
          className="btn btn-sm btn-quiet modal-close-btn"
          aria-label="Close"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <p className="fine-print">
        These notes explain choices made while building the draft. The schedule
        check compares the schedule with your rules as they are now.
      </p>
      {built.details_truncated && (
        <p className="notice notice-warn">
          Details are available for {details.length.toLocaleString()} of{" "}
          {built.total_warning_count.toLocaleString()} notes. All shifts were
          saved. Open the schedule check to see the whole schedule.
        </p>
      )}
      <ul className="ruled-list draft-counts">
        {Object.entries(built.warning_counts).map(([code, count]) => (
          <li key={code}>
            <span>{warningLabels[code as keyof typeof warningLabels]}</span>{" "}
            <span className="display">{count}</span>
          </li>
        ))}
      </ul>
      {reasons.length > 0 && (
        <>
          <h3 className="draft-notes-subhead">
            Why people could not take a shift
          </h3>
          {built.details_truncated && (
            <p className="fine-print">
              Counts below reflect the {details.length.toLocaleString()} shown
              notes only.
            </p>
          )}
          <ul className="ruled-list draft-counts">
            {reasons.map(([code, count]) => (
              <li key={code}>
                <span>
                  {exclusionLabels[code] ?? code.replaceAll("_", " ")}
                </span>{" "}
                <span className="display">
                  {count} {count === 1 ? "check" : "checks"}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {details.length > 0 && (
        <details className="draft-note-details">
          <summary>Shift by shift ({details.length})</summary>
          {pages.top}
          <ul className="finding-list is-warning">
            {pages.visible.map((warning) => {
              const { assignment_id, slot, employee_id } = warning.context;
              const shift = assignment_id
                ? roster.get(assignment_id)
                : slot &&
                  coverage.get(
                    coverageKey(
                      slot.schedule_date,
                      slot.coverage_item_id,
                      slot.slot_index,
                    ),
                  );
              const employeeName = employee_id
                ? (roster.employeeNames.get(employee_id) ??
                  roster.employeesById.get(employee_id)?.display_name ??
                  null)
                : null;
              return (
                <WarningDetail
                  key={
                    assignment_id
                      ? `${assignment_id}:${warning.code}`
                      : warning.warning_id
                  }
                  warning={warning}
                  shift={shift}
                  employeeName={employeeName}
                  extra={assignment_id ? extras.get(assignment_id) : undefined}
                />
              );
            })}
          </ul>
          {pages.bottom}
        </details>
      )}
      <div className="dialog-actions">
        <Link className="btn" to={issuesHref} state={KEEP_DRAFT}>
          {fresh
            ? "Keep draft & open schedule check"
            : "Open the schedule check"}
        </Link>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalDialog>
  );
}
