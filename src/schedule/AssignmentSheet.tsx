import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  CheckIcon,
  CloseIcon,
  LockIcon,
  MoreHorizontalIcon,
} from "../components/icons";
import { Popover } from "../Popover";
import { NotesInput } from "../components/RecordFields";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import {
  type AssignmentIndex,
  employeeLabel,
  positionLabel,
  positionTitleWithSlot,
  positionWithSlot,
  shiftKind,
  boardShiftClock,
} from "../lib/board";
import {
  minimumAfterRemoval,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { formatHours } from "../lib/duration";
import { groupPayWarnings, sharedPayText } from "../lib/editorText";
import { openReasons, type GenerationWarning } from "../lib/generation";
import { dayAndTime, dayTitle } from "../lib/handoffWeeks";
import type {
  Candidates,
  EditorAction,
  SwapWarning,
} from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { capitalize, normalizedNote, notesError } from "../lib/text";
import { AssignNames } from "./AssignNames";
import type { ShiftProblem } from "./causes";
import {
  AnalysisDetails,
  CandidateRest,
  DeferredAnalysis,
  Minimum,
} from "./CandidateAnalysis";
import { shiftPlace } from "./editSentence";
import { SwapPicker } from "./SwapPicker";
import type { TwoPersonMove, TwoPersonMoves } from "./useTwoPersonMoves";

const CHECKING_CANDIDATES = "Checking who can work this shift…";

/** Closed until it is asked for. What is inside loads only then. */
function Part({
  title,
  startOpen = false,
  children,
}: {
  title: ReactNode;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(startOpen);
  return (
    <details
      className="as-part"
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{title}</summary>
      {isOpen && <div className="as-part-body">{children}</div>}
    </details>
  );
}

function Facts({ row, isAdded }: { row: Assignment; isAdded: boolean }) {
  return (
    <dl className="facts">
      <dt>Assigned</dt>
      <dd>
        {row.assigned_employee_id ? (
          employeeLabel(row)
        ) : (
          <span className="tag tag-warn">Open shift</span>
        )}
      </dd>
      <dt>Shift</dt>
      <dd>{row.shift_name_snapshot}</dd>
      <dt>Starts</dt>
      <dd>{dayAndTime(row.actual_start_datetime)}</dd>
      <dt>Ends</dt>
      <dd>{dayAndTime(row.actual_end_datetime)}</dd>
      {row.shift_lunch_minutes_snapshot > 0 && (
        <>
          <dt>Lunch</dt>
          <dd>{formatHours(row.shift_lunch_minutes_snapshot)}, not paid</dd>
        </>
      )}
      <dt>Category</dt>
      <dd>
        {capitalize(row.shift_category_snapshot)} shift
        {row.shift_night_snapshot ? ", counts as a night" : ""}
        {row.shift_recovery_snapshot ? ", recovery" : ""}
      </dd>
      <dt>Placed</dt>
      <dd>
        {row.assignment_source === "manual"
          ? "By hand"
          : row.manually_edited
            ? "By the app, notes or lock changed since"
            : "By the app"}
      </dd>
      <dt>Shift slot</dt>
      <dd>
        {isAdded
          ? "Added to this draft"
          : `${row.coverage_slot_index_snapshot} of ${row.coverage_required_count_snapshot}`}
      </dd>
      <dt>Coverage</dt>
      <dd>
        {row.coverage_template_name_snapshot} (
        {capitalize(row.coverage_day_type_snapshot.replaceAll("_", " "))})
        {row.coverage_item_display_snapshot
          ? ` · ${row.coverage_item_display_snapshot}`
          : ""}
      </dd>
      {row.holiday_id && (
        <>
          <dt>Holiday</dt>
          <dd>
            {row.holiday_name_snapshot}
            {row.holiday_set_snapshot && row.holiday_set_snapshot !== "none"
              ? ` (Set ${row.holiday_set_snapshot.toUpperCase()})`
              : ""}
          </dd>
        </>
      )}
    </dl>
  );
}

/**
 * One shift: who could take it, or who has it and what can be done about that.
 * The board shows the choice before it is saved, see `useAssignFocus`.
 */
export function AssignmentSheet({
  row,
  staffingRevision,
  isSwapping,
  onSwapping,
  problems,
  roster,
  policy,
  savedNotes,
  readOnly,
  disabled,
  busy,
  candidateRead,
  candidateLoading,
  candidateError,
  candidateOutdated,
  retryCandidates,
  ranked,
  moves,
  pick,
  chain,
  isChosen,
  onPick,
  onPreview,
  onAssign,
  onApplyDomino,
  onSwap,
  onPreviewSwap,
  onCallOff,
  onNextOpen,
  notes,
  notesDisabled,
  onNotesChange,
  onNotesBlur,
  resultBar,
  noteFailed,
  notesOutdated,
  reloadOffered,
  conflict,
  onEdit,
  onRemove,
  onReload,
  backLabel,
  hideClose,
  onClose,
  generationWarnings,
  onPrevShift,
  onNextShift,
  shiftIndexLabel,
  stepNoun = "shift",
}: {
  row: Assignment;
  staffingRevision: number;
  /** Lists the shifts to trade places with, not the names. */
  isSwapping: boolean;
  onSwapping: (isSwapping: boolean) => void;
  /** Why the board flags this shift, what needs fixing first. */
  problems: readonly ShiftProblem[];
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  savedNotes: string;
  readOnly: boolean;
  disabled: boolean;
  busy: boolean;
  candidateRead: Candidates | null;
  candidateLoading: boolean;
  candidateError: string;
  candidateOutdated: boolean;
  retryCandidates: () => void;
  /** Everyone but whoever has it, best choice first. Null until the check is
   * back. */
  ranked: readonly RankedCandidate[] | null;
  moves: TwoPersonMoves;
  /** What is marked: a person, or a move of two people. */
  pick: RankedCandidate | null;
  chain: TwoPersonMove | null;
  /** The manager chose it, or the link that opened the panel did. */
  isChosen: boolean;
  /** Takes a person's id, the id of a move of two people, or "". */
  onPick: (id: string) => void;
  onPreview: (id: string) => void;
  /** Every reason against them was on screen. */
  onAssign: (person: RankedCandidate, openNext: boolean) => void;
  onApplyDomino: (chain: TwoPersonMove) => void;
  /** With the codes of the warnings that were on screen. */
  onSwap: (target: Assignment, shown: readonly SwapWarning[]) => void;
  onPreviewSwap?: ((target: Assignment | null) => void) | undefined;
  onCallOff?: (() => void) | undefined;
  /** Opens the next open shift of the schedule, when there is one. */
  onNextOpen?: (() => void) | undefined;
  notes: string;
  /**
   * Blocks typing in the note. A save in progress does not: the note saves
   * itself while the manager is still typing.
   */
  notesDisabled: boolean;
  onNotesChange: (notes: string) => void;
  /** Focus left the note box for `to`, or left the window when it is null. */
  onNotesBlur: (to: EventTarget | null) => void;
  /** The last edit's result, while this sheet covers the board. */
  resultBar: ReactNode;
  /** The shift note could not be saved. */
  noteFailed: boolean;
  notesOutdated: boolean;
  reloadOffered: boolean;
  /** A reload found a different saved note while this one was being edited. */
  conflict: boolean;
  onEdit: (action: EditorAction) => void;
  /** Removes a shift added to the draft. Coverage slots stay. */
  onRemove: () => void;
  onReload: () => void;
  /** "Back to checks", when closing goes there. */
  backLabel?: string | undefined;
  hideClose?: boolean | undefined;
  onClose: () => void;
  generationWarnings?: readonly GenerationWarning[] | undefined;
  onPrevShift?: (() => void) | undefined;
  onNextShift?: (() => void) | undefined;
  shiftIndexLabel?: string | undefined;
  stepNoun?: "open" | "issue" | "shift" | undefined;
}) {
  const focusAfterRender = useFocusAfterRender();
  const holderId = row.assigned_employee_id;
  // An open shift that was just given to someone says so, and asks nothing
  // more until the manager wants to change it.
  const [wasOpen, setWasOpen] = useState(row.open_shift);
  const [firstHolder] = useState(holderId);
  const [changingFrom, setChangingFrom] = useState<string | null>(null);
  if (row.open_shift && (!wasOpen || changingFrom !== null)) {
    setWasOpen(true);
    setChangingFrom(null);
  }
  const canChange = !readOnly && !row.locked;
  const isDone =
    wasOpen &&
    !row.open_shift &&
    canChange &&
    holderId !== firstHolder &&
    holderId !== changingFrom;
  // The other half of a move of two people, to say that both are done.
  const [move, setMove] = useState<TwoPersonMove | null>(null);
  const covered = move && roster.get(move.shiftA.id);
  const second =
    isDone && holderId === move?.empAId
      ? covered?.assigned_employee_id === move.empBId
        ? covered
        : null
      : null;

  const showsSwap = canChange && isSwapping && !isDone;
  const showsNames = canChange && !isSwapping && !isDone;
  // While the same shift is checked again, its last list stays on screen.
  const firstCheck = candidateLoading && !candidateRead;
  useAnnouncement(showsNames && firstCheck ? CHECKING_CANDIDATES : null);
  useAnnouncement(
    conflict && !notesOutdated
      ? savedNotes
        ? "The saved note changed while you were editing."
        : "The saved note was cleared while you were editing."
      : null,
    "assertive",
  );
  const candidateFailure = candidateError && (
    <LoadError
      message={candidateError}
      disabled={disabled}
      retryLabel={candidateOutdated ? "Reload schedule" : undefined}
      onRetry={candidateOutdated ? onReload : retryCandidates}
    />
  );

  const notesDirty = notes !== savedNotes;
  const noteInvalid = Boolean(notesError(notes));
  const noteHint = !notesDirty
    ? undefined
    : notesOutdated
      ? "Reload the schedule before saving this note"
      : noteInvalid
        ? "Correct the shift note first"
        : conflict
          ? "Choose which shift note to keep first"
          : "Wait until the shift note is saved";
  // Buttons that only have to wait use aria-disabled, so a note that saves
  // by itself does not take keyboard focus from them.
  const waiting = disabled || candidateLoading;
  // Saving trims the note. Until focus leaves the box, keep the space or new
  // line that was just typed.
  const [typedNotes, setTypedNotes] = useState<string | null>(null);
  function returnToNote(button: HTMLButtonElement) {
    const box = button.closest(".as-notes");
    setTypedNotes(null);
    focusAfterRender(
      () =>
        box?.querySelector<HTMLTextAreaElement>("textarea:enabled") ??
        document.getElementById("sheet-title"),
    );
  }
  const shownNotes =
    typedNotes !== null && normalizedNote(typedNotes) === normalizedNote(notes)
      ? typedNotes
      : notes;

  // Their analysis reports hours, but it doesn't check eligibility.
  const holder = holderId
    ? candidateRead?.candidates.find((c) => c.employee_id === holderId)
    : undefined;
  const leftOpen = useMemo(
    () => openReasons(row, generationWarnings),
    [row, generationWarnings],
  );
  const isAdded = row.coverage_item_id === null;
  const stepLabel =
    stepNoun === "open"
      ? "open shift"
      : stepNoun === "issue"
        ? "flagged shift"
        : "shift";
  const minimumLeft = minimumAfterRemoval(
    candidateRead?.open.source_minimum ?? null,
  );

  const hasOverflowActions = Boolean(
    (onCallOff && !row.open_shift) || (canChange && isAdded),
  );
  const actions = !isDone && (
    <div className="as-actions" role="group" aria-label="Change this shift">
      {canChange && !isSwapping && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            onSwapping(true);
            onPick("");
            focusAfterRender(() => document.getElementById("swap-title"));
          }}
        >
          Swap…
        </button>
      )}
      {canChange && !row.open_shift && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={!candidateRead || candidateRead.open.status === "blocked"}
          aria-disabled={waiting || undefined}
          title="Mark open (O)"
          onClick={() => {
            if (!waiting) onEdit({ kind: "open" });
          }}
        >
          Mark open
        </button>
      )}
      {!readOnly && (
        <button
          type="button"
          className="btn btn-sm as-lock-toggle"
          aria-pressed={row.locked}
          aria-disabled={disabled || (!row.locked && notesDirty) || undefined}
          title={
            row.locked ? "Unlock shift (L)" : (noteHint ?? "Lock shift (L)")
          }
          onClick={() => {
            if (disabled) return;
            if (row.locked) onEdit({ kind: "unlock" });
            else if (!notesDirty) onEdit({ kind: "lock" });
          }}
        >
          <LockIcon />
          {row.locked ? "Unlock" : "Lock"}
        </button>
      )}
      {hasOverflowActions && (
        <Popover
          label={<MoreHorizontalIcon />}
          ariaLabel="More shift actions"
          title="More shift actions"
          className="btn btn-sm"
          panelLabel="More shift actions"
          panelClassName="menu"
        >
          {onCallOff && !row.open_shift && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={busy}
              onClick={onCallOff}
            >
              Cover call-off…
            </button>
          )}
          {canChange && isAdded && (
            <button
              type="button"
              role="menuitem"
              className="menu-item is-danger"
              disabled={disabled || notesDirty}
              title={noteHint}
              onClick={onRemove}
            >
              Remove added shift…
            </button>
          )}
        </Popover>
      )}
    </div>
  );

  return (
    <>
      <div className="as-head">
        <div>
          <h2 id="sheet-title" tabIndex={-1} title={positionTitleWithSlot(row)}>
            {positionWithSlot(row)} {shiftKind(row)},{" "}
            {dayTitle(row.schedule_date)}
          </h2>
          <p>
            {boardShiftClock(row)},{" "}
            {formatHours(row.shift_paid_minutes_snapshot)} paid
            {row.locked && <span className="tag">Locked</span>}
            {isAdded && <span className="tag">Added</span>}
          </p>
        </div>
        {!hideClose && (
          <button
            type="button"
            className={`btn btn-quiet btn-sm${backLabel ? "" : " as-close"}`}
            aria-label={backLabel ? undefined : "Close"}
            title={backLabel ? undefined : "Close (Esc)"}
            onClick={onClose}
          >
            {backLabel ?? <CloseIcon />}
          </button>
        )}
      </div>

      {resultBar && <div className="sheet-feedback-pin">{resultBar}</div>}

      <div className="sheet-body as-body">
        {isDone ? (
          <div className="as-done">
            <b>
              <CheckIcon /> Filled
            </b>
            <p>
              {second
                ? `${employeeLabel(row)} has ${
                    second.schedule_date === row.schedule_date &&
                    second.coverage_start_offset_snapshot ===
                      row.coverage_start_offset_snapshot
                      ? positionLabel(row)
                      : shiftPlace(row)
                  } and ${employeeLabel(second)} has ${shiftPlace(second)}.`
                : `${employeeLabel(row)} works ${shiftPlace(row)}.`}
            </p>
            <div className="cluster">
              {onNextOpen && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) onNextOpen();
                  }}
                >
                  Next open shift
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setChangingFrom(holderId);
                  onSwapping(false);
                  focusAfterRender(() =>
                    document.getElementById("sheet-title"),
                  );
                }}
              >
                Change it
              </button>
            </div>
          </div>
        ) : row.open_shift ? (
          !canChange && <p className="as-lead">This shift is open.</p>
        ) : (
          <p className="as-lead">
            <b>{employeeLabel(row)}</b> works this shift
            {holder
              ? `, ${formatHours(holder.weekly_paid_minutes)} that week`
              : ""}
            .{minimumLeft && ` ${minimumLeft}`}
            {groupPayWarnings(candidateRead?.open.warnings ?? []).map(
              ({ finding, overtime }) => {
                const detail = sharedPayText(
                  finding,
                  employeeLabel(row),
                  overtime,
                );
                return detail && ` Without this shift, ${detail}.`;
              },
            )}
          </p>
        )}
        {problems.length > 0 && (
          <ul className="as-problems" aria-label="Why this shift is flagged">
            {problems.map(({ id, severity, text }) => (
              <li key={id}>
                <span
                  className={`tag ${severity === "error" ? "tag-danger" : "tag-warn"}`}
                >
                  {severity === "error" ? "Blocker" : "Warning"}
                </span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}

        {row.locked && !readOnly && (
          <div className="as-locked">
            <p>
              It is locked. Unlock it to reassign someone, swap, mark it open,
              or edit its note.
            </p>
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled) onEdit({ kind: "unlock" });
              }}
            >
              Unlock shift
            </button>
          </div>
        )}
        {actions}

        {showsSwap && (
          <section aria-labelledby="swap-title">
            <div className="as-swap-head">
              <h3 id="swap-title" tabIndex={-1}>
                Swap with another shift
              </h3>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => {
                  onPreviewSwap?.(null);
                  onSwapping(false);
                  focusAfterRender(() =>
                    document.getElementById("sheet-title"),
                  );
                }}
              >
                Back to names
              </button>
            </div>
            {candidateFailure || (
              <SwapPicker
                row={row}
                staffingRevision={staffingRevision}
                roster={roster}
                policy={policy}
                candidates={candidateLoading ? null : candidateRead}
                disabled={disabled}
                onReload={onReload}
                onSwap={onSwap}
                onPreviewSwap={onPreviewSwap}
              />
            )}
          </section>
        )}
        {showsNames && (
          <>
            {!row.open_shift && <h3>Give it to someone else</h3>}
            {firstCheck && <p className="as-lead">{CHECKING_CANDIDATES}</p>}
            {candidateFailure}
            {ranked &&
              (ranked.length ? (
                <AssignNames
                  row={row}
                  ranked={ranked}
                  moves={moves}
                  pick={pick}
                  chain={chain}
                  isChosen={isChosen}
                  roster={roster}
                  policy={policy}
                  waiting={waiting}
                  onReload={onReload}
                  onPick={onPick}
                  onPreview={onPreview}
                  onAssign={(person) => onAssign(person, false)}
                  onApplyDomino={(next) => {
                    setMove(next);
                    onApplyDomino(next);
                  }}
                />
              ) : holder ? (
                <p className="as-lead">No other active employees.</p>
              ) : (
                <p className="as-lead">
                  No active employees. Add staff in{" "}
                  <Link to="/employees">People</Link>.
                </p>
              ))}
          </>
        )}
        {showsNames && candidateRead && pick && (
          <Part title={`${pick.name}’s rest, hours and rules`}>
            <CandidateRest
              id={pick.employeeId}
              row={row}
              roster={roster}
              policy={policy}
            />
            {!pick.candidate.details_deferred ? (
              <AnalysisDetails value={pick.candidate} />
            ) : candidateLoading ? (
              <p className="status-line">Loading rule details…</p>
            ) : (
              <DeferredAnalysis
                list={candidateRead}
                candidate={pick.candidate}
                disabled={disabled}
                onReload={onReload}
              />
            )}
          </Part>
        )}
        {holder && (
          <Part title={`${employeeLabel(row)}’s rest, hours and rules`}>
            <CandidateRest
              id={holder.employee_id}
              row={row}
              roster={roster}
              policy={policy}
            />
            <AnalysisDetails value={holder} />
            {candidateRead?.open.source_minimum && (
              <Minimum value={candidateRead.open.source_minimum} source />
            )}
          </Part>
        )}
        {leftOpen.length > 0 && (
          <Part title="Why auto-scheduling left this open">
            <ul className="as-counts">
              {leftOpen.map((item) => (
                <li key={item.code}>
                  <span>{item.label}</span>
                  <span>{item.count} staff</span>
                </li>
              ))}
            </ul>
          </Part>
        )}
        <Part title="Shift details">
          <Facts row={row} isAdded={isAdded} />
        </Part>

        {readOnly ? (
          notes.trim() && (
            <Part title="Shift notes" startOpen>
              <p className="literal-text">{notes}</p>
            </Part>
          )
        ) : (
          <div
            className="as-notes"
            onBlur={(event) => {
              setTypedNotes(null);
              onNotesBlur(event.relatedTarget);
            }}
          >
            <div className="as-notes-head">
              <h3>Shift notes</h3>
              <div className="cluster" style={{ gap: 6 }}>
                {notesDirty && notesOutdated && !reloadOffered && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={disabled}
                    onClick={() => {
                      onReload();
                      focusAfterRender(() =>
                        document.getElementById("sheet-title"),
                      );
                    }}
                  >
                    Reload schedule
                  </button>
                )}
                {notesDirty &&
                  !notesOutdated &&
                  !conflict &&
                  !noteInvalid &&
                  !row.locked && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={notesDisabled}
                      onClick={(event) => {
                        returnToNote(event.currentTarget);
                        onNotesBlur(null);
                      }}
                    >
                      Save note
                    </button>
                  )}
                <span
                  className={!notesDirty && savedNotes ? "is-saved" : undefined}
                  aria-live="polite"
                >
                  {notesDirty && notesOutdated
                    ? "Reload to save"
                    : row.locked
                      ? notesDirty
                        ? "Unlock to save"
                        : "Locked"
                      : noteInvalid
                        ? "Invalid note"
                        : conflict
                          ? "Auto-save paused"
                          : notesDirty
                            ? !busy && noteFailed
                              ? "Not saved"
                              : "Unsaved"
                            : savedNotes
                              ? "✓ Saved · Ctrl+Z to undo"
                              : "Auto-saves"}
                </span>
              </div>
            </div>
            {conflict && !notesOutdated && (
              <div className="notice notice-warn">
                <p>
                  {savedNotes
                    ? "The saved note changed while you were editing."
                    : "The saved note was cleared while you were editing."}
                </p>
                {savedNotes && <p className="literal-text">{savedNotes}</p>}
                <div className="cluster">
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={disabled}
                    onClick={(event) => {
                      returnToNote(event.currentTarget);
                      onNotesChange(savedNotes);
                    }}
                  >
                    {savedNotes ? "Use saved note" : "Discard my draft"}
                  </button>
                  {!row.locked && (
                    <button
                      className="btn btn-sm btn-primary"
                      type="button"
                      disabled={disabled || noteInvalid}
                      onClick={(event) => {
                        returnToNote(event.currentTarget);
                        onEdit({ kind: "note", notes: notes || null });
                      }}
                    >
                      {savedNotes ? "Replace saved note" : "Save my draft"}
                    </button>
                  )}
                </div>
              </div>
            )}
            <NotesInput
              label="Shift notes"
              rows={2}
              value={shownNotes}
              disabled={notesDisabled || row.locked}
              onChange={(text) => {
                setTypedNotes(text);
                onNotesChange(text);
              }}
            />
          </div>
        )}
      </div>

      {shiftIndexLabel && (
        <div className="as-foot">
          <div
            className="dock-stepper"
            role="group"
            aria-label={`Step ${stepLabel}s`}
          >
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (!busy) onPrevShift?.();
              }}
              disabled={!onPrevShift}
              aria-disabled={busy || undefined}
              aria-label={`Previous ${stepLabel}`}
              title={`Previous ${stepLabel}`}
            >
              ‹
            </button>
            <span>
              {capitalize(stepLabel)} {shiftIndexLabel}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (!busy) onNextShift?.();
              }}
              disabled={!onNextShift}
              aria-disabled={busy || undefined}
              aria-label={`Next ${stepLabel}`}
              title={`Next ${stepLabel}`}
            >
              ›
            </button>
          </div>
          {showsNames && pick && pick.tone !== "off" && onNextShift && (
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={waiting || notesDirty || undefined}
              title={noteHint}
              aria-label={`Assign ${pick.name} and open next ${stepLabel}`}
              onClick={(event) => {
                if (!waiting && !notesDirty && event.detail <= 1)
                  onAssign(pick, true);
              }}
            >
              Assign {pick.name}, next ›
            </button>
          )}
        </div>
      )}
    </>
  );
}
