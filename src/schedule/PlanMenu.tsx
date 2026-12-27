import { Popover } from "../Popover";
import { MoreHorizontalIcon } from "../components/icons";
import { canCopyWeek, type Schedule } from "../lib/schedules";

/** Schedule-level actions grouped under the "⋯" menu. */
export interface PlanMenuExtras {
  onPrint: () => void;
  onHoursBalance: () => void;
  onCompare: () => void;
  onCopyWeek: () => void;
}

/** Focused schedule menu grouped into Share, Schedule, and Lifecycle. */
export function PlanMenu({
  schedule,
  isCurrent,
  canToggleCurrent = true,
  canDelete,
  disabled,
  extras,
  onRebuild,
  onSetCurrent,
  onClearCurrent,
  onDetails,
  onChanges,
  onAddShift,
  onArchive,
  onDelete,
}: {
  schedule: Schedule;
  isCurrent: boolean;
  /** False while dashboard current-schedule revision hasn't loaded yet. */
  canToggleCurrent?: boolean | undefined;
  /** Only a never-finalized draft can be deleted. */
  canDelete: boolean;
  disabled: boolean;
  extras?: PlanMenuExtras | undefined;
  onRebuild: () => void;
  onSetCurrent: () => void;
  onClearCurrent: () => void;
  onDetails: () => void;
  onChanges: (source: "final" | "published" | "record") => void;
  onAddShift: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const archived = schedule.archived_at !== null;
  const draft = schedule.status === "draft" && !archived;
  const item = (
    label: string,
    action: () => void,
    options: {
      danger?: boolean;
      dialog?: boolean;
      keys?: string;
      disabled?: boolean;
    } = {},
  ) => (
    <button
      type="button"
      role="menuitem"
      className={options.danger ? "menu-item is-danger" : "menu-item"}
      disabled={disabled || options.disabled}
      aria-haspopup={options.dialog ? "dialog" : undefined}
      onClick={action}
    >
      {options.keys ? (
        <>
          <span className="menu-item-label">{label}</span>
          <kbd>{options.keys}</kbd>
        </>
      ) : (
        label
      )}
    </button>
  );
  const showShare = Boolean(extras || schedule.finalized_once);
  return (
    <Popover
      label={<MoreHorizontalIcon />}
      ariaLabel="More schedule actions"
      title="More schedule actions"
      className="btn btn-sm"
      panelLabel="More schedule actions"
      panelClassName="menu ws-plan-menu"
    >
      {showShare && (
        <>
          <span className="menu-group-label">Share</span>
          {extras &&
            item("Print & export…", extras.onPrint, {
              dialog: true,
              keys: "Ctrl+P",
            })}
          {schedule.status === "final" &&
            !archived &&
            item("Record publication…", () => onChanges("record"), {
              dialog: true,
            })}
          {schedule.finalized_once && (
            <>
              {item(
                "Changes since publication…",
                () => onChanges("published"),
                {
                  dialog: true,
                },
              )}
              {item("Changes since last final…", () => onChanges("final"), {
                dialog: true,
              })}
            </>
          )}
          <hr className="menu-sep" />
        </>
      )}
      <span className="menu-group-label">Schedule</span>
      {draft && item("Add extra shift…", onAddShift, { dialog: true })}
      {draft && item("Lock and rebuild…", onRebuild)}
      {extras &&
        canCopyWeek(schedule) &&
        item("Copy a week…", extras.onCopyWeek, { dialog: true })}
      {extras &&
        item("Hours balance…", extras.onHoursBalance, { dialog: true })}
      {extras && item("Compare drafts…", extras.onCompare, { dialog: true })}
      {!archived &&
        (isCurrent
          ? item("Clear current", onClearCurrent, {
              disabled: !canToggleCurrent,
            })
          : item("Set as current", onSetCurrent, {
              disabled: !canToggleCurrent,
            }))}
      {draft
        ? item("Rename and notes…", onDetails, { dialog: true })
        : item("Schedule details…", onDetails, { dialog: true })}
      {(!archived || canDelete) && (
        <>
          <hr className="menu-sep" />
          <span className="menu-group-label">Lifecycle</span>
          {!archived &&
            item("Archive…", onArchive, { danger: true, dialog: true })}
          {canDelete &&
            item("Delete…", onDelete, { danger: true, dialog: true })}
        </>
      )}
    </Popover>
  );
}
