import { Popover } from "../Popover";
import { MoreHorizontalIcon } from "../components/icons";
import { canCopyWeek, type Schedule } from "../lib/schedules";

/** Schedule-level actions grouped under the "⋯" menu. */
export interface PlanMenuExtras {
  onPrint: () => void;
  onExport: () => void;
  onPhone?: (() => void) | undefined;
  onFreeStaff?: (() => void) | undefined;
  onHoursBalance: () => void;
  onCompare: () => void;
  onCopyWeek: () => void;
}

/** Focused actions for the open schedule (cross-schedule creation lives in
 * PlanPicker/All schedules; Free staff and Overtime live on the board chrome). */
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
  onGenerate?: (() => void) | undefined;
  onRebuild: () => void;
  onSetCurrent: () => void;
  onClearCurrent: () => void;
  onDetails: () => void;
  onChanges: (source: "final" | "published") => void;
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
  return (
    <Popover
      label={<MoreHorizontalIcon />}
      ariaLabel="More schedule actions"
      title="More schedule actions"
      className="btn btn-sm"
      panelLabel="More schedule actions"
      panelClassName="menu ws-plan-menu"
    >
      {extras && (
        <>
          <span className="menu-group-label">Print and share</span>
          {item("Print…", extras.onPrint, {
            dialog: true,
            keys: "Ctrl+P",
          })}
          {item("Export to Excel or PDF…", extras.onExport, { dialog: true })}
          {extras.onPhone &&
            item("Phone calendar…", extras.onPhone, { dialog: true })}
          <hr className="menu-sep" />
        </>
      )}
      {(draft || (extras && canCopyWeek(schedule))) && (
        <>
          <span className="menu-group-label">Edit schedule</span>
          {draft && item("Add extra shift…", onAddShift, { dialog: true })}
          {draft && item("Lock and rebuild…", onRebuild)}
          {extras &&
            canCopyWeek(schedule) &&
            item("Copy a week…", extras.onCopyWeek, { dialog: true })}
          <hr className="menu-sep" />
        </>
      )}
      <span className="menu-group-label">Schedule</span>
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
      {extras && item("Compare drafts…", extras.onCompare, { dialog: true })}
      {schedule.finalized_once && (
        <>
          <hr className="menu-sep" />
          <span className="menu-group-label">Revision history</span>
          {item("Changes since publication…", () => onChanges("published"), {
            dialog: true,
          })}
          {item("Changes since last final…", () => onChanges("final"), {
            dialog: true,
          })}
        </>
      )}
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
