import { Link } from "react-router";
import { useAnnouncement } from "../lib/announce";
import { holidaysPath } from "../lib/holidays";
import type { AppError } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import { capitalize } from "../lib/text";
import { dayTitle } from "../lib/handoffWeeks";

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
