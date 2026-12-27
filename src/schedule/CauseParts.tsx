import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import {
  useFocusAfterRender,
  useFocusOnRemoval,
} from "../hooks/useFocusAfterRender";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { hoursChange } from "../lib/candidateRanking";
import { hoursText } from "../lib/duration";
import { hasFacts } from "../lib/findings";
import { displayLocalDateTime } from "../lib/localDateTime";
import { useQuickCovers, type IssueReview } from "./quickCovers";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { notesError, plural } from "../lib/text";
import {
  validationCodeLabel,
  type AcceptedFindings,
  type Finding,
} from "../lib/validation";
import {
  findingText,
  shortHoursTable,
  type Cause,
  type CauseNames,
} from "./causes";
import { FindingDetails } from "./FindingDetails";
import { useReviewPages } from "../hooks/useReviewPages";

/** Opens a shift. `returnTo` names the control to focus on the way back. */
export type OpenFinding = (
  returnTo: string,
  assignmentId: string,
  employeeId?: string,
  isSwap?: boolean,
) => void;

const FULL_WEEK = 40 * 60;
const SHORT_LIST = 12;

/** Who is short, and by how much, in each period. */
export function ShortHours({
  cause,
  names,
}: {
  cause: Cause;
  names: CauseNames;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const { columns, rows } = useMemo(() => shortHoursTable(cause), [cause]);
  if (!rows.length) return null;
  const visible = showsAll ? rows : rows.slice(0, SHORT_LIST);
  return (
    <div className="cause-weeks">
      <div className="cause-weeks-scroll">
        <table>
          <caption>Hours short, by period</caption>
          <thead>
            <tr>
              <td />
              {columns.map(({ key, label }) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.employeeId}>
                <th scope="row">{names.full(row.employeeId)}</th>
                {columns.map(({ key }) => {
                  const short = row.cells.get(key);
                  return (
                    <td key={key}>
                      {short !== undefined && (
                        <span
                          className="cause-short"
                          style={
                            {
                              "--v": Math.min(1, short / FULL_WEEK),
                            } as CSSProperties
                          }
                        >
                          {hoursText(short)}
                          <span className="visually-hidden"> h</span>
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > SHORT_LIST && (
        <button
          type="button"
          className="btn-link"
          aria-expanded={showsAll}
          onClick={() => setShowsAll(!showsAll)}
        >
          {showsAll ? "Show fewer" : `Show all ${rows.length} people`}
        </button>
      )}
    </div>
  );
}

/** A stale candidate read invalidates every decision on this review. */
export function ReviewReadError({
  message,
  outdated,
  onOutdated,
  onRetry,
  disabled,
}: {
  message: string;
  outdated: boolean;
  onOutdated: () => void;
  onRetry: () => void;
  disabled: boolean;
}) {
  useEffect(() => {
    if (outdated) onOutdated();
  }, [outdated, onOutdated]);
  return outdated ? null : (
    <LoadError message={message} disabled={disabled} onRetry={onRetry} />
  );
}

/** Shared 1-click quick-assign pills used across IssuesPanel, CauseParts, and ReviewRows. */
export function QuickAssignPills({
  options,
  disabled,
  buttonRef,
  onPick,
  moreCount = 0,
}: {
  options: readonly {
    readonly employeeId: string;
    readonly label: string;
    readonly hours?: string;
    readonly title?: string;
    readonly ariaLabel?: string;
  }[];
  disabled: boolean;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  onPick: (employeeId: string) => void;
  moreCount?: number;
}) {
  return (
    <div className="cause-quickfix-actions">
      {options.map((opt) => (
        <button
          key={opt.employeeId}
          ref={buttonRef}
          type="button"
          className="pill"
          title={opt.title}
          aria-label={opt.ariaLabel}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!disabled) onPick(opt.employeeId);
          }}
        >
          Assign {opt.label}
          {opt.hours ? ` (${opt.hours})` : ""}
        </button>
      ))}
      {moreCount > 0 && (
        <span className="fine-print">+{moreCount} more ready</span>
      )}
    </div>
  );
}

/** The best three people nothing speaks against, in the order used elsewhere. */
function QuickFixOpenShift({
  review,
  schedule,
  assignment,
  roster,
  policy,
  disabled,
  onOutdated,
  onQuickAssign,
}: {
  review: IssueReview;
  schedule: Schedule;
  assignment: Assignment;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  disabled: boolean;
  onOutdated: () => void;
  onQuickAssign: (assignment: Assignment, employeeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const {
    options,
    loading,
    error: err,
    reload,
    outdated,
  } = useQuickCovers(
    schedule,
    open ? assignment : null,
    roster,
    policy,
    review.refresh,
    review.reviewed,
    review.remember,
  );
  const panel = useRef<HTMLDivElement>(null);
  const candidateButton = useFocusOnRemoval(panel);
  const focusAfterRender = useFocusAfterRender();

  function load() {
    setOpen(true);
    focusAfterRender(() => panel.current);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-sm" onClick={load}>
        Who can take it
      </button>
    );
  }

  return (
    <div
      className="cause-quickfix"
      role="group"
      aria-label="Who can take it"
      ref={panel}
      tabIndex={-1}
    >
      {loading && <span className="fine-print">Checking who can take it…</span>}
      {err && (
        <ReviewReadError
          message={err}
          outdated={outdated}
          onOutdated={onOutdated}
          onRetry={reload}
          disabled={disabled}
        />
      )}
      {options && options.length === 0 && (
        <span className="fine-print">
          No one fits without a warning. Open the shift to see everyone.
        </span>
      )}
      {options && options.length > 0 && (
        <QuickAssignPills
          options={options.map((c) => ({
            employeeId: c.employeeId,
            label: c.name,
            hours: hoursChange(c),
            title: c.summary,
          }))}
          disabled={disabled}
          buttonRef={candidateButton}
          onPick={(employeeId) => onQuickAssign(assignment, employeeId)}
        />
      )}
    </div>
  );
}

/** The single findings behind a cause, each with its shift and its reasons. */
export function FindingList({
  review,
  findings,
  names,
  roster,
  schedule,
  page,
  onPage,
  hasText = true,
  disabled,
  onOpen,
  policy,
  onQuickAssign,
  onOutdated,
}: {
  review?: IssueReview;
  findings: readonly Finding[];
  names: CauseNames;
  roster: AssignmentIndex | undefined;
  schedule: Schedule | null;
  page: number;
  onPage: (page: number) => void;
  /** False when the cause already says what its one finding says. */
  hasText?: boolean;
  /** No shift can be opened or changed right now. */
  disabled: boolean;
  onOpen: OpenFinding;
  policy: SchedulingPolicy | undefined;
  onOutdated?: () => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
}) {
  const pages = useReviewPages(findings, page, onPage, "findings");
  const isEditable = schedule?.status === "draft" && !schedule.archived_at;
  function link(label: string, returnTo: string, id: string, isSwap = false) {
    return (
      <button
        type="button"
        className="btn-link"
        data-finding-id={returnTo}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (!disabled) onOpen(returnTo, id, undefined, isSwap);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <>
      {pages.top}
      <ul className="cause-findings">
        {pages.visible.map((f) => {
          const row = names.shift(f.assignment_id);
          return (
            <li key={f.id}>
              {hasText && <FindingSentence finding={f} names={names} />}
              {f.actual_datetime && !row && (
                <p className="fine-print">
                  {displayLocalDateTime(f.actual_datetime)}
                </p>
              )}
              {(f.assignment_id || f.counterpart_assignment_id) && (
                <div className="cause-links">
                  {f.assignment_id && link("View shift", f.id, f.assignment_id)}
                  {f.counterpart_assignment_id &&
                    link(
                      f.assignment_id ? "View related shift" : "View shift",
                      `${f.id}:related`,
                      f.counterpart_assignment_id,
                    )}
                  {f.assignment_id &&
                    isEditable &&
                    f.code === "preferred_time_mismatch" &&
                    row?.assigned_employee_id &&
                    !row.locked &&
                    link("Find a swap", `${f.id}:swap`, f.assignment_id, true)}
                  {isEditable &&
                    f.code === "open_shift" &&
                    review &&
                    onQuickAssign &&
                    onOutdated &&
                    roster &&
                    policy &&
                    row?.open_shift &&
                    !row.locked && (
                      <QuickFixOpenShift
                        review={review}
                        schedule={schedule}
                        assignment={row}
                        roster={roster}
                        policy={policy}
                        disabled={disabled}
                        onOutdated={onOutdated}
                        onQuickAssign={onQuickAssign}
                      />
                    )}
                </div>
              )}
              {hasFacts(f.context) && (
                <div className="cause-inline-facts">
                  <FindingDetails finding={f} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {pages.bottom}
    </>
  );
}

function FindingSentence({
  finding,
  names,
}: {
  finding: Finding;
  names: CauseNames;
}) {
  const text = findingText(finding, names);
  if (!text)
    return (
      <>
        <p>{finding.message}</p>
        {finding.employee_id && (
          <p className="fine-print">{names.full(finding.employee_id)}</p>
        )}
      </>
    );
  if (!finding.employee_id) return <p>{text}</p>;
  const isVerb = /^(?:works|has) /u.test(text);
  return (
    <p>
      <strong>{names.short(finding.employee_id)}</strong>
      {isVerb ? " " : ": "}
      {text}
      {isVerb && !text.endsWith(".") && "."}
    </p>
  );
}

/** Accepts every warning of a cause at once, with a note if one is wanted. */
export function CauseActions({
  isAccepted,
  isSaving,
  canAccept,
  note,
  onNote,
  label = "Accept",
  onAccept,
  onUndo,
  children,
}: {
  isAccepted: boolean;
  isSaving: boolean;
  /** False for problems, and on a schedule that can no longer change. */
  canAccept: boolean;
  /** Null while its field is closed. */
  note: string | null;
  onNote: (note: string) => void;
  label?: string;
  onAccept: (note: string) => void;
  onUndo: () => void;
  children?: ReactNode;
}) {
  if (!canAccept)
    return children ? <div className="cause-actions">{children}</div> : null;
  if (isAccepted)
    return (
      <div className="cause-actions">
        <button
          type="button"
          className="btn"
          data-cause-action
          aria-disabled={isSaving || undefined}
          onClick={() => {
            if (!isSaving) onUndo();
          }}
        >
          Undo accept
        </button>
      </div>
    );
  return (
    <AcceptanceForm
      isSaving={isSaving}
      note={note}
      onNote={onNote}
      onAccept={onAccept}
      label={label}
    >
      {children}
    </AcceptanceForm>
  );
}

/** Keep the entire draft, including line breaks and notes combined by Undo. */
export function AcceptanceForm({
  isSaving,
  note,
  onNote,
  onAccept,
  label,
  review = false,
  children,
}: {
  isSaving: boolean;
  note: string | null;
  onNote: (note: string) => void;
  onAccept: (note: string) => void;
  label: string;
  review?: boolean;
  children?: ReactNode;
}) {
  const labelId = useId();
  const helpId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const error = notesError(note);
  useAnnouncement(error);
  const submit = (
    <button
      type="submit"
      className="btn"
      data-cause-action
      aria-disabled={isSaving || !!error || undefined}
    >
      {label}
    </button>
  );
  return (
    <form
      className={review ? "review-decision" : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (isSaving) return;
        if (error) input.current?.focus();
        else onAccept(note ?? "");
      }}
    >
      {note !== null &&
        (review ? (
          <div className="review-decision-grid">
            <label htmlFor={labelId} className="review-decision-label">
              Note kept with the schedule
            </label>
            <textarea
              id={labelId}
              ref={input}
              className="input"
              rows={2}
              aria-describedby={helpId}
              aria-invalid={!!error || undefined}
              data-cause-action={!!error || undefined}
              value={note}
              readOnly={isSaving}
              onChange={(e) => onNote(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  e.defaultPrevented ||
                  e.nativeEvent.isComposing
                )
                  return;
                e.preventDefault();
                if (!isSaving && !e.repeat)
                  e.currentTarget.form?.requestSubmit();
              }}
            />
            {submit}
            <span
              id={helpId}
              className={`review-decision-help ${error ? "field-error" : "fine-print"}`}
            >
              {error || "Press Enter to accept. Shift+Enter adds a line."}
            </span>
          </div>
        ) : (
          <label className="cause-note">
            <span id={labelId}>Note kept with the schedule</span>
            <textarea
              ref={input}
              className="input"
              rows={2}
              aria-labelledby={labelId}
              aria-describedby={helpId}
              aria-invalid={!!error || undefined}
              data-cause-action={!!error || undefined}
              value={note}
              readOnly={isSaving}
              onChange={(e) => onNote(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  e.defaultPrevented ||
                  e.nativeEvent.isComposing
                )
                  return;
                e.preventDefault();
                if (!isSaving && !e.repeat)
                  e.currentTarget.form?.requestSubmit();
              }}
            />
            <span id={helpId} className={error ? "field-error" : "fine-print"}>
              {error || "Press Enter to accept. Shift+Enter adds a line."}
            </span>
          </label>
        ))}
      {!review ? (
        <div className="cause-actions">
          {children}
          {submit}
          {note === null && (
            <button
              type="button"
              className="btn btn-quiet"
              disabled={isSaving}
              onClick={() => {
                onNote("");
                focusAfterRender(() => input.current);
              }}
            >
              Add a note
            </button>
          )}
        </div>
      ) : note === null ? (
        submit
      ) : null}
    </form>
  );
}

/** The notes left while accepting, shown with a finalized schedule. */
export function AcceptedNotes({ accepted }: { accepted: AcceptedFindings }) {
  const notes = useMemo(() => {
    const notes = new Map<string, Map<string, number>>();
    for (const { note, code } of accepted.values()) {
      if (!note) continue;
      const codes = notes.get(note) ?? new Map<string, number>();
      const label = validationCodeLabel(code);
      codes.set(label, (codes.get(label) ?? 0) + 1);
      notes.set(note, codes);
    }
    return [...notes];
  }, [accepted]);
  if (!notes.length) return null;
  return (
    <details className="accepted-notes">
      <summary>{plural(notes.length, "note")} from finalizing</summary>
      <ul>
        {notes.map(([note, codes]) => (
          <li key={note}>
            <p>{note}</p>
            <p className="fine-print">
              {Array.from(codes, ([label, count]) =>
                count > 1 ? `${label} (${count})` : label,
              ).join(", ")}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}
