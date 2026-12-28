import type { MouseEvent, ReactNode, Ref } from "react";
import { MenuChevron } from "../Popover";
import { PhoneIcon, RedoIcon, UndoIcon } from "../components/icons";
import { useUnkeptDrafts } from "../draft/unkeptDraftList";
import { displayLocalDate } from "../lib/localDate";
import type { BoardHistory } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import type { FindingCounts, ValidationResult } from "../lib/validation";
import { PlanPicker } from "./PlanPicker";
import { ScheduleStatusTag } from "./PlanTags";
import type { BoardView } from "./useBoardPreferences";
import type { IssuesStatus } from "./useIssues";

const VIEW_CHOICES: readonly (readonly [BoardView, string, string])[] = [
  ["employees", "Staff", "View schedule by staff member"],
  ["positions", "Positions", "View schedule by department position"],
  ["handoff", "Handoff", "View 24-hour clinical handoff console"],
  ["fairness", "Fairness", "View workload, weekend, night, and rest fairness"],
];

export function WorkspaceViewSwitcher({
  view,
  onChange,
}: {
  view: BoardView;
  onChange: (next: BoardView) => void;
}) {
  return (
    <div
      className="segmented ws-view-switcher"
      role="group"
      aria-label="Board view"
    >
      {VIEW_CHOICES.map(([value, text, title]) => (
        <button
          key={value}
          type="button"
          title={title}
          aria-pressed={view === value}
          onClick={() => onChange(value)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** The unified slim toolbar row above the schedule workspace. */
export function BoardTopBar({
  ref,
  plan,
  schedules,
  details,
  currentId,
  kind,
  onSwitch,
  onGenerate,
  onImport,
  view,
  history,
  callOff,
  status,
  onClickCapture,
  children,
}: {
  ref: Ref<HTMLHeadingElement>;
  plan: Schedule;
  schedules: readonly Schedule[];
  details: ReadonlyMap<string, string>;
  currentId: string | null;
  kind: "current" | "most_recent" | null;
  onSwitch: () => void;
  onGenerate: () => void;
  onImport: (() => void) | undefined;
  view: { value: BoardView; onChange: (next: BoardView) => void } | undefined;
  history: Parameters<typeof HistoryButtons>[0] | undefined;
  callOff: { open: boolean; onClick: () => void } | undefined;
  status: Parameters<typeof StatusButton>[0];
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const detail = details.get(plan.id);
  const dates = `${displayLocalDate(plan.start_date)} – ${displayLocalDate(plan.end_date)}`;
  const unkeptCount = useUnkeptDrafts(schedules).length;
  return (
    <header className="ws-top">
      <div className="ws-top-bar">
        <div className="ws-top-group">
          <h1
            id="page-title"
            ref={ref}
            tabIndex={-1}
            className="visually-hidden"
          >
            {plan.name}
            {detail && " · " + detail}
          </h1>
          <PlanPicker
            schedules={schedules}
            details={details}
            openId={plan.id}
            currentId={currentId}
            onSwitch={onSwitch}
            onGenerate={onGenerate}
            onImport={onImport}
            triggerClassName="btn btn-sm ws-top-picker"
            triggerTitle={[
              plan.name,
              detail,
              dates,
              unkeptCount > 0 ? `${unkeptCount} unkept draft waiting` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            triggerLabel={
              <>
                <span className="ws-top-picker-name">{plan.name}</span>
                <span className="ws-top-dates">{dates}</span>
                <ScheduleStatusTag schedule={plan} />
                {unkeptCount > 0 && (
                  <span
                    className="tag tag-warn"
                    title={`${unkeptCount} unkept ${unkeptCount === 1 ? "draft" : "drafts"} waiting for Keep or Discard`}
                  >
                    {unkeptCount} unkept
                  </span>
                )}
                <MenuChevron />
              </>
            }
          />
          {kind === "current" && (
            <span className="ws-top-tags">
              <span className="tag tag-current">Current</span>
            </span>
          )}
          {view && (
            <WorkspaceViewSwitcher view={view.value} onChange={view.onChange} />
          )}
        </div>
        <div
          className="ws-top-group is-actions"
          role="group"
          aria-label="Schedule actions"
          onClickCapture={onClickCapture}
        >
          {history && <HistoryButtons {...history} />}
          {callOff && (
            <button
              type="button"
              className="btn btn-sm ws-top-calloff"
              title="Someone cannot come in: find who can take the shift"
              data-call-off=""
              aria-pressed={callOff.open}
              disabled={status.disabled}
              onClick={callOff.onClick}
            >
              <PhoneIcon />
              Call-off
            </button>
          )}
          <StatusButton {...status} />
          {children}
        </div>
      </div>
    </header>
  );
}

function HistoryButtons({
  state,
  disabled,
  undo,
  redo,
}: {
  state: BoardHistory;
  recentLog?: readonly { action: string; time: string }[] | undefined;
  disabled: boolean;
  undo: () => void;
  redo: () => void;
}) {
  const undoTitle = state.undo?.summary
    ? `Undo: ${state.undo.summary} (Ctrl+Z)`
    : "Nothing to undo (Ctrl+Z)";
  const redoTitle = state.redo?.summary
    ? `Redo: ${state.redo.summary} (Ctrl+Y)`
    : "Nothing to redo (Ctrl+Y)";
  const undoOff = disabled || !state.undo;
  const redoOff = disabled || !state.redo;
  return (
    <div className="ws-top-history" role="group" aria-label="Edit history">
      <button
        type="button"
        className="btn btn-sm btn-quiet"
        aria-disabled={undoOff || undefined}
        aria-label={undoTitle}
        aria-keyshortcuts="Control+Z"
        title={undoTitle}
        onClick={() => {
          if (!undoOff) undo();
        }}
      >
        <UndoIcon />
      </button>
      <button
        type="button"
        className="btn btn-sm btn-quiet"
        aria-disabled={redoOff || undefined}
        aria-label={redoTitle}
        aria-keyshortcuts="Control+Y Control+Shift+Z"
        title={redoTitle}
        onClick={() => {
          if (!redoOff) redo();
        }}
      >
        <RedoIcon />
      </button>
    </div>
  );
}

function StatusButton({
  ref,
  openCount,
  isEmpty,
  check,
  counts,
  result,
  disabled,
  isDocked,
  issuesOpen,
  onNextOpen,
  onIssues,
}: {
  ref: Ref<HTMLButtonElement>;
  openCount: number | null;
  isEmpty: boolean;
  check: IssuesStatus;
  counts: FindingCounts | null;
  result: ValidationResult | null;
  disabled: boolean;
  isDocked: boolean;
  issuesOpen: boolean;
  onNextOpen: () => void;
  onIssues: () => void;
}) {
  const open = openCount ?? 0;
  const errors = counts?.toFix ?? 0;
  const others = counts?.toCheck ?? 0;
  const partial = result !== null && (!result.complete || result.truncated);
  let text: string;
  let title: string;
  switch (check) {
    case "checking":
      text = "Checking…";
      title = "Checking the schedule against the rules";
      break;
    case "failed":
      text = "Could not check";
      title = "The rule check failed. Open the issues to try again.";
      break;
    case "idle":
      text = "Check rules";
      title = "Check the schedule against the rules";
      break;
    case "done":
      if (errors + others > 0) {
        const more = partial ? "+" : "";
        text =
          errors > 0
            ? `${errors} fix${others > 0 ? `, ${others}${more} warn` : more}`
            : `${others}${more} ${others === 1 ? "warning" : "warnings"}`;
        title = `${errors > 0 ? `${plural(errors, "blocker")} must be fixed before finalizing. ` : ""}Open schedule check.`;
      } else {
        text = partial ? "Partial check" : "Checks OK";
        title = "Open schedule check";
      }
      if (partial) title = `Not everything could be checked. ${title}`;
      break;
  }
  const done = check === "done";
  const state = done
    ? errors > 0
      ? " is-error"
      : others > 0 || partial
        ? " is-warn"
        : ""
    : check === "failed"
      ? " is-error"
      : "";
  const showOpenBtn = openCount === null || open > 0 || isEmpty;
  return (
    <div
      className={`ws-top-status${open > 0 || state ? " has-work" : ""}`}
      role="group"
      aria-label="Schedule status"
    >
      {showOpenBtn && (
        <button
          type="button"
          className={open > 0 ? "is-open" : undefined}
          disabled={disabled}
          aria-disabled={open === 0}
          title={open > 0 ? "Go to the next open shift" : undefined}
          onClick={open > 0 ? onNextOpen : undefined}
        >
          {openCount === null ? "…" : open > 0 ? `${open} open` : "No shifts"}
        </button>
      )}
      <button
        ref={ref}
        type="button"
        className={state.trim() || undefined}
        disabled={disabled}
        aria-pressed={isDocked ? issuesOpen : undefined}
        aria-haspopup={isDocked ? undefined : "dialog"}
        title={title}
        onClick={onIssues}
      >
        {text}
      </button>
    </div>
  );
}
