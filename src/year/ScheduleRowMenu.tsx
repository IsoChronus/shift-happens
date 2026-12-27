import { Link } from "react-router";
import { Popover } from "../Popover";
import {
  canDeleteSchedule,
  scheduleHref,
  type Schedule,
} from "../lib/schedules";
import type { ScheduleActions } from "./scheduleActions";

/** Compact row actions aligned with PlanMenu labels and sections. */
export function ScheduleRowMenu({
  schedule,
  label,
  isCurrent,
  hasTwin,
  inlineRecord = false,
  actions,
}: {
  schedule: Schedule;
  /** Tells this schedule apart from others in the same list. */
  label: string;
  isCurrent: boolean;
  /** Another active draft covers the same dates. */
  hasTwin: boolean;
  /** True when "Record…" is already shown inline beside this menu. */
  inlineRecord?: boolean;
  actions: ScheduleActions;
}) {
  const archived = schedule.archived_at !== null;
  const draft = schedule.status === "draft" && !archived;
  const final = schedule.status === "final" && !archived;
  const unpublished = final && !schedule.published_on;
  const canDelete = canDeleteSchedule(schedule);
  const item = (
    text: string,
    action: () => void,
    options: { danger?: boolean; dialog?: boolean } = {},
  ) => (
    <button
      type="button"
      role="menuitem"
      className={options.danger ? "menu-item is-danger" : "menu-item"}
      disabled={actions.busy}
      aria-haspopup={options.dialog ? "dialog" : undefined}
      onClick={action}
    >
      {text}
    </button>
  );
  return (
    <Popover
      label={<span aria-hidden="true">⋯</span>}
      ariaLabel={`More actions for ${label}`}
      className="btn btn-quiet yr-more"
      panelLabel={`Actions for ${label}`}
      panelClassName="menu"
    >
      <p className="menu-group-label">Share</p>
      <Link
        role="menuitem"
        className="menu-item"
        to={`${scheduleHref(schedule.id)}&open=print`}
      >
        Print &amp; export…
      </Link>
      {unpublished &&
        !inlineRecord &&
        item(
          "Record publication…",
          () => actions.changes(schedule, "published"),
          { dialog: true },
        )}
      {schedule.finalized_once &&
        item(
          "View changes…",
          () =>
            actions.changes(
              schedule,
              schedule.published_on ? "published" : "final",
            ),
          { dialog: true },
        )}
      <hr className="menu-sep" />
      <p className="menu-group-label">Schedule</p>
      <Link
        role="menuitem"
        className="menu-item"
        to={scheduleHref(schedule.id)}
      >
        {archived ? "View schedule" : "Open schedule"}
      </Link>
      {!archived &&
        (isCurrent
          ? item("Clear current", () => actions.clearCurrent())
          : item("Set as current", () => actions.setCurrent(schedule)))}
      {item(
        draft ? "Rename & notes…" : "Schedule details…",
        () => actions.open("details", schedule),
        { dialog: true },
      )}
      {draft && (
        <Link
          role="menuitem"
          className="menu-item"
          to={`/?open=generate&id=${encodeURIComponent(schedule.id)}`}
        >
          Lock &amp; rebuild…
        </Link>
      )}
      {draft &&
        hasTwin &&
        item("Compare drafts…", () => actions.compare(schedule), {
          dialog: true,
        })}
      {final &&
        item("Reopen as draft…", () => actions.open("reopen", schedule), {
          dialog: true,
        })}
      {(!archived || canDelete) && (
        <>
          <hr className="menu-sep" />
          <p className="menu-group-label">Lifecycle</p>
          {!archived &&
            item("Archive…", () => actions.open("archive", schedule), {
              danger: true,
              dialog: true,
            })}
          {canDelete &&
            item("Delete…", () => actions.remove(schedule), {
              danger: true,
              dialog: true,
            })}
        </>
      )}
    </Popover>
  );
}
