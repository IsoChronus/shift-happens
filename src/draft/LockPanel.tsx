import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { LoadingLine } from "../components/LoadingLine";
import { RebuildIcon } from "../components/icons";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import {
  boardShiftClock,
  isOpen,
  positionTitleWithSlot,
  positionWithSlot,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import {
  exclusionLabels,
  rebuildReasonLabels,
  warningLabels,
  type GenerationResult,
  type RebuildChange,
  type RebuildProblem,
  type RebuildResult,
} from "../lib/generation";
import { dayTitle } from "../lib/handoffWeeks";
import { windowDate } from "../lib/localDate";
import { shiftBeforeDate } from "../lib/localDateTime";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { MenuChevron, Popover } from "../Popover";
import { LockIcon } from "../schedule/Magnet";
import { dayNumber } from "../year/yearPlan";
import { KEEP_DRAFT } from "./unkeptDraftList";
import type { DraftPlan } from "./useDraftPlan";

const MOST_LINES = 100;
const heading = () => document.getElementById("draft-locks");

const rulesOf = (exclusions: readonly string[]) =>
  exclusions.map((code) => exclusionLabels[code] ?? code.replaceAll("_", " "));

/** What a rebuild did, in one line. */
function rebuiltWords(result: RebuildResult): string {
  if (result.changed_count === 0)
    return result.kept_previous
      ? "The new plan was not better, so nothing changed."
      : "No assignments changed.";
  const { changes } = result;
  const filled = changes.filter((c) => c.before_employee_id === null).length;
  const moved = result.changed_count - filled;
  return [
    moved > 0 && `${plural(moved, "shift")} moved to someone else`,
    filled > 0 && `${plural(filled, "open shift")} filled`,
  ]
    .filter(Boolean)
    .join(", ")
    .concat(".");
}

function Lines<T extends { readonly assignment_id: string }>({
  items,
  children,
}: {
  items: readonly T[];
  children: (item: T) => ReactNode;
}) {
  return (
    <ul className="ruled-list draft-lines">
      {items.slice(0, MOST_LINES).map((item) => (
        <li key={item.assignment_id}>{children(item)}</li>
      ))}
      {items.length > MOST_LINES && (
        <li>
          {plural(items.length - MOST_LINES, "more shift")} not listed here.
        </li>
      )}
    </ul>
  );
}

/** The locked shifts, and rebuilding everything around them. */
export function LockPanel({
  plan,
  busy,
  built,
  first,
  today,
  issuesHref,
  ordinary = false,
  fresh = false,
  overtimeMinutes,
}: {
  plan: DraftPlan;
  busy: boolean;
  /** Set when the draft was built on this page. */
  built: GenerationResult | null;
  /** The draft is as it was built. */
  first: boolean;
  today: string;
  issuesHref: string;
  ordinary?: boolean;
  fresh?: boolean;
  overtimeMinutes?: number | undefined;
}) {
  const { roster, rebuilt, canUndo } = plan;
  const focusAfterRender = useFocusAfterRender();
  const lockMenuTrigger = useRef<HTMLButtonElement>(null);
  const [pendingUnlock, setPendingUnlock] = useState<{
    readonly scheduleId: string;
    readonly revision: number;
    readonly refresh: number;
    readonly openedFeedback: DraftPlan["feedback"];
    readonly targetIds: readonly string[];
  } | null>(null);
  const scheduleId = plan.detail?.schedule.id ?? "";
  const scheduleRevision = plan.detail?.schedule.revision ?? -1;
  const startDate = plan.detail?.schedule.start_date ?? "";
  const endDate = plan.detail?.schedule.end_date ?? "";
  const scheduleDays =
    startDate && endDate ? dayNumber(endDate) - dayNumber(startDate) + 1 : 0;
  const showWeek1 = scheduleDays > 7;
  const week1End = windowDate(startDate, 6);
  const counts = useMemo(() => {
    const rows = roster?.rows ?? [];
    const lockedRows: Assignment[] = [];
    const unlockedNights: Assignment[] = [];
    const unlockedWeek1: Assignment[] = [];
    const past: Assignment[] = [];
    const byHand: Assignment[] = [];
    for (const row of rows) {
      if (row.locked) {
        lockedRows.push(row);
        continue;
      }
      // Locking an open shift would keep it open during a rebuild.
      if (isOpen(row)) continue;
      const isPast = shiftBeforeDate(row, today);
      if (isPast) past.push(row);
      if (row.shift_night_snapshot) unlockedNights.push(row);
      if (showWeek1 && row.schedule_date <= week1End) unlockedWeek1.push(row);
      if (!isPast && row.assignment_source === "manual") byHand.push(row);
    }
    return {
      total: rows.length,
      open: roster?.openRows.length ?? 0,
      locked: lockedRows.length,
      lockedRows,
      unlockedNights,
      unlockedWeek1,
      past,
      byHand,
    };
  }, [roster, today, week1End, showWeek1]);
  const lockedIds = useMemo(
    () => counts.lockedRows.map((row) => row.id).sort(),
    [counts.lockedRows],
  );
  const canEdit = plan.canEdit;
  const editBlocked = busy || !canEdit;
  const unlockMatches =
    pendingUnlock !== null &&
    canEdit &&
    plan.currentRefresh === pendingUnlock.refresh &&
    !(
      plan.feedback?.failed && plan.feedback !== pendingUnlock.openedFeedback
    ) &&
    pendingUnlock.scheduleId === scheduleId &&
    pendingUnlock.revision === scheduleRevision &&
    pendingUnlock.targetIds.length > 1 &&
    pendingUnlock.targetIds.length === lockedIds.length &&
    pendingUnlock.targetIds.every((id, index) => id === lockedIds[index]);
  // Passively invalidate stale consent when locks, revision, reload, undo,
  // unavailable reads, or new failures occur, without stealing board focus.
  if (pendingUnlock !== null && !unlockMatches) setPendingUnlock(null);

  const open = plan.reading && rebuilt ? rebuilt.open_after : counts.open;
  const filled = `${counts.total - open}/${counts.total} filled.`;
  const said = rebuilt ? rebuiltWords(rebuilt) : null;
  useAnnouncement(said && `${said} ${filled}`, "polite", rebuilt);
  // The last step undone takes the button, and the focus on it, along.
  const couldUndo = useRef(false);
  useEffect(() => {
    if (
      couldUndo.current &&
      !canUndo &&
      document.activeElement === document.body
    )
      heading()?.focus();
    couldUndo.current = canUndo;
  }, [canUndo]);
  if (!roster) return null;

  const rest = counts.total - counts.locked;
  // Nothing to rebuild, or something has to finish or reload first.
  const still = rest === 0 || editBlocked;
  const noted = rebuilt?.changes.filter((change) => change.has_note) ?? [];
  const notes = rebuilt ?? built;
  /** As on the board, which tells people with the same name apart. */
  const nameOf = (id: string | null, sent: string | null) =>
    roster.employeeNames.get(id ?? "") ?? sent;

  function lockAll(shifts: readonly Assignment[]) {
    plan.lockAll(shifts);
    focusAfterRender(heading);
  }
  function unlockAll(shifts: readonly Assignment[]) {
    plan.unlockAll(shifts);
    focusAfterRender(heading);
  }

  const where = (item: RebuildChange | RebuildProblem) => {
    const shift = roster.get(item.assignment_id);
    return (
      <b>
        {dayTitle(item.schedule_date)}
        {shift && (
          <>
            {" "}
            <span title={positionTitleWithSlot(shift)}>
              {positionWithSlot(shift)}
            </span>{" "}
            {boardShiftClock(shift)}
          </>
        )}
      </b>
    );
  };
  const hasLockChoices =
    counts.past.length > 0 ||
    counts.byHand.length > 0 ||
    counts.unlockedNights.length > 0 ||
    counts.unlockedWeek1.length > 0;
  const hasBulkActions = hasLockChoices || counts.locked > 0;

  return (
    <section className="draft-locks" aria-labelledby="draft-locks">
      <div className="draft-locks-head">
        <h2 id="draft-locks" tabIndex={-1}>
          {counts.locked === 0
            ? "No shifts locked"
            : `${plural(counts.locked, "shift")} locked`}
        </h2>
        {hasBulkActions && (
          <Popover
            triggerRef={lockMenuTrigger}
            className="btn btn-sm"
            align="right"
            disabled={busy}
            panelLabel="Bulk lock actions"
            panelClassName="menu"
            label={
              <>
                Lock…
                <MenuChevron />
              </>
            }
          >
            {counts.past.length > 0 && (
              <button
                type="button"
                className="menu-item"
                disabled={editBlocked}
                onClick={() => lockAll(counts.past)}
              >
                Lock past shifts ({counts.past.length})
              </button>
            )}
            {counts.byHand.length > 0 && (
              <button
                type="button"
                className="menu-item"
                disabled={editBlocked}
                onClick={() => lockAll(counts.byHand)}
              >
                Lock manual edits ({counts.byHand.length})
              </button>
            )}
            {counts.unlockedNights.length > 0 && (
              <button
                type="button"
                className="menu-item"
                disabled={editBlocked}
                onClick={() => lockAll(counts.unlockedNights)}
              >
                Lock nights ({counts.unlockedNights.length})
              </button>
            )}
            {counts.unlockedWeek1.length > 0 && (
              <button
                type="button"
                className="menu-item"
                disabled={editBlocked}
                onClick={() => lockAll(counts.unlockedWeek1)}
              >
                Lock Week 1 ({counts.unlockedWeek1.length})
              </button>
            )}
            {counts.locked > 0 && (
              <>
                {hasLockChoices && <hr className="menu-sep" />}
                <button
                  type="button"
                  className="menu-item"
                  disabled={editBlocked}
                  title={
                    plan.needsReload
                      ? "Reload this draft before unlocking shifts"
                      : plan.currentRefresh === null
                        ? "Wait for the draft to finish loading"
                        : undefined
                  }
                  onClick={() => {
                    if (
                      counts.locked > 1 &&
                      scheduleId &&
                      canEdit &&
                      plan.currentRefresh !== null
                    ) {
                      setPendingUnlock({
                        scheduleId,
                        revision: scheduleRevision,
                        refresh: plan.currentRefresh,
                        openedFeedback: plan.feedback,
                        targetIds: lockedIds,
                      });
                    } else if (counts.locked === 1 && canEdit) {
                      unlockAll(counts.lockedRows);
                    }
                  }}
                >
                  Unlock all ({counts.locked})
                </button>
              </>
            )}
          </Popover>
        )}
      </div>
      {pendingUnlock && unlockMatches && (
        <div
          className="notice notice-warn"
          role="region"
          aria-label="Confirm unlock all"
        >
          <p>
            Unlock all {plural(pendingUnlock.targetIds.length, "locked shift")}?
            Everything can move on the next rebuild (Ctrl+Z undoes).
          </p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={editBlocked}
              onClick={() => {
                if (editBlocked || !unlockMatches) {
                  setPendingUnlock(null);
                  return;
                }
                const targetSet = new Set(pendingUnlock.targetIds);
                const targets = counts.lockedRows.filter((row) =>
                  targetSet.has(row.id),
                );
                setPendingUnlock(null);
                if (targets.length === pendingUnlock.targetIds.length) {
                  unlockAll(targets);
                }
              }}
            >
              Unlock {pendingUnlock.targetIds.length}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={busy}
              onClick={() => {
                setPendingUnlock(null);
                focusAfterRender(() => lockMenuTrigger.current ?? heading());
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <div className="draft-stats-row">
        <span>
          Filled <b>{counts.total - open}</b>/{counts.total}
        </span>
        <span>
          Open <b>{open}</b>
        </span>
        {overtimeMinutes !== undefined && (
          <span>
            OT <b>{formatHours(overtimeMinutes)}</b>
          </span>
        )}
        <span className="draft-key" aria-hidden="true">
          <span>
            <LockIcon /> Locked
          </span>
        </span>
      </div>
      {(counts.past.length > 0 || counts.byHand.length > 0) && (
        <div className="cluster">
          {counts.past.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={editBlocked}
              onClick={() => lockAll(counts.past)}
            >
              Lock {counts.past.length} past
            </button>
          )}
          {counts.byHand.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={editBlocked}
              onClick={() => lockAll(counts.byHand)}
            >
              Lock {counts.byHand.length} manual
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className={`btn${ordinary ? " btn-primary" : ""} draft-rebuild`}
        aria-disabled={still}
        onClick={() => {
          if (!still) plan.rebuild();
        }}
      >
        <RebuildIcon />
        {rest === 0
          ? counts.total > 0
            ? "Every shift is locked"
            : "No shifts to rebuild"
          : counts.locked === 0
            ? `Rebuild all ${plural(rest, "shift")}`
            : `Rebuild the other ${rest}`}
      </button>
      {plan.rebuilding ? (
        <LoadingLine text="Rebuilding…" />
      ) : (
        (said || first) && (
          <p className="draft-result">
            {plan.changed.size > 0 && (
              <span className="draft-swatch" aria-hidden="true" />
            )}
            <span>
              {said && `${said} `}
              {!said && first && "First version."}
            </span>
          </p>
        )
      )}
      {rebuilt && noted.length > 0 && (
        <p className="draft-result">
          {plural(
            noted.length,
            "changed shift has a note",
            "changed shifts have notes",
          )}
          . Read {noted.length === 1 ? "it" : "them"} under What changed.
        </p>
      )}
      {canUndo && (
        <div className="cluster">
          <button
            type="button"
            className="btn btn-sm"
            title={
              plan.undoes ? `Undo: ${plan.undoes} (Ctrl+Z)` : "Undo (Ctrl+Z)"
            }
            aria-label={plan.undoes ? `Undo: ${plan.undoes}` : "Undo"}
            aria-disabled={editBlocked}
            onClick={() => {
              if (editBlocked) return;
              plan.takeBack();
            }}
          >
            Undo <kbd>Ctrl+Z</kbd>
          </button>
        </div>
      )}
      {notes && notes.total_warning_count > 0 && (
        <details className="draft-more">
          <summary>Build notes ({notes.total_warning_count})</summary>
          <ul className="ruled-list draft-counts">
            {Object.entries(notes.warning_counts).map(([code, count]) => (
              <li key={code}>
                <span>{warningLabels[code as keyof typeof warningLabels]}</span>{" "}
                <span className="display">{count}</span>
              </li>
            ))}
          </ul>
          <p style={{ marginTop: 8 }}>
            <Link className="btn btn-sm" to={issuesHref} state={KEEP_DRAFT}>
              {fresh ? "Keep & open in Issues →" : "Open in Issues →"}
            </Link>
          </p>
        </details>
      )}
      {rebuilt && rebuilt.changes.length > 0 && (
        <details className="draft-more">
          <summary>What changed ({rebuilt.changes.length})</summary>
          <Lines items={rebuilt.changes}>
            {(change) => (
              <>
                {where(change)}
                <span>
                  {nameOf(
                    change.before_employee_id,
                    change.before_employee_name,
                  ) ?? "Open"}{" "}
                  →{" "}
                  {nameOf(change.after_employee_id, change.after_employee_name)}
                </span>
                {rebuildReasonLabels[change.reason] && (
                  <small>
                    {rebuildReasonLabels[change.reason]}
                    {change.exclusions.length > 0 &&
                      `: ${rulesOf(change.exclusions).join(", ")}`}
                  </small>
                )}
                {change.has_note && (
                  <small>
                    Note: {roster.get(change.assignment_id)?.notes ?? "kept"}
                  </small>
                )}
              </>
            )}
          </Lines>
        </details>
      )}
      {rebuilt && rebuilt.problems.length > 0 && (
        <details className="draft-more">
          <summary>
            {plural(
              rebuilt.problems.length,
              "shift still breaks a rule",
              "shifts still break a rule",
            )}
          </summary>
          <Lines items={rebuilt.problems}>
            {(problem) => (
              <>
                {where(problem)}
                <span>
                  {nameOf(problem.employee_id, problem.employee_name) ??
                    "Nobody"}
                </span>
                <small>
                  {[
                    ...(problem.inactive ? ["No longer active"] : []),
                    ...rulesOf(problem.exclusions),
                  ].join(", ")}
                  .{" "}
                  {problem.locked
                    ? "Left alone because it is locked."
                    : rebuilt.kept_previous
                      ? "Left as it was."
                      : "Auto-scheduling found no replacement."}
                </small>
              </>
            )}
          </Lines>
        </details>
      )}
    </section>
  );
}
