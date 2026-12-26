import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { CloseIcon } from "../components/icons";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import { positionTitleWithSlot, type AssignmentIndex } from "../lib/board";
import { trapDialogFocus } from "../lib/dialogFocus";
import type { Feedback } from "../lib/recordFeedback";
import { hoursChange } from "../lib/candidateRanking";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { validationCodeLabel, type ValidationResult } from "../lib/validation";
import { HowItWorks, LoadError, RecordFeedback } from "../RecordControls";
import type { BoardFocus } from "./boardFocus";
import {
  CauseActions,
  FindingList,
  ReviewReadError,
  ShortHours,
  type OpenFinding,
} from "./CauseParts";
import { useQuickCovers, type IssueReview } from "./quickCovers";
import {
  causeFocus,
  causeKey,
  causeLink,
  causeNames,
  causeNotes,
  causeTexts,
  findCause,
  firstCause,
  saysEverything,
  shiftChip,
  type Cause,
  type CauseNames,
} from "./causes";
import { Shortfalls } from "./Shortfalls";
import type { Issues } from "./useIssues";

const clock = (value: Date) =>
  `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;

/** Causes with more findings than this show the first few. */
const LISTED = 6;
const FIRST_FEW = 5;
/** Open shifts shown as chips until all are asked for. */
const FIRST_CHIPS = 24;
const noNames: ReadonlyMap<string, string> = new Map();

export interface IssueView {
  /** The open cause. Null when all are closed; unset picks the first. */
  readonly cause?: string | null | undefined;
  /** Every finding of the open cause is listed. */
  readonly isListed: boolean;
  readonly page: number;
}

/**
 * What the rule check found, read by cause. It sits beside the board, or in a
 * drawer over it in a narrow window.
 */
export function IssuesPanel({
  review,
  schedule,
  roster,
  policy,
  returnFocus,
  view,
  onViewChange,
  dialogRef,
  docked = false,
  canClose,
  issues,
  onBoardFocus,
  onOpenAssignment,
  onQuickAssign,
  disabled,
  feedback,
  busy,
  onReload,
  onClose,
}: {
  review: IssueReview;
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  returnFocus: string | null;
  view: IssueView;
  onViewChange: (view: IssueView) => void;
  dialogRef?: RefObject<HTMLDialogElement | null> | undefined;
  docked?: boolean | undefined;
  /** False where the frame around a docked panel has its own close button. */
  canClose: boolean;
  issues: Issues;
  /** Lights a cause on the board, or puts the board back. Must be stable. */
  onBoardFocus: (focus: BoardFocus | null) => void;
  /** `returnTo` names the control to focus when the panel opens again. */
  onOpenAssignment: OpenFinding;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
  /** No shift can be opened or assigned right now. */
  disabled: boolean;
  /** Set when this is a modal drawer, which covers the workspace's message. */
  feedback: Feedback | null;
  busy: boolean;
  onReload: () => void;
  onClose: () => void;
}) {
  const {
    result,
    status,
    error,
    checkedAt,
    counts,
    accepts,
    causes,
    typedNotes,
    keepNote,
  } = issues;
  const { accepted } = accepts;
  const panelId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const isEditable = schedule?.status === "draft" && !schedule.archived_at;
  const names = useMemo(() => causeNames(roster), [roster]);
  const texts = useMemo(
    () => causeTexts(causes, result, names),
    [causes, result, names],
  );
  const openCause = useMemo(
    () =>
      view.cause === null
        ? undefined
        : (view.cause !== undefined && findCause(causes, view.cause)) ||
          firstCause(causes),
    [causes, view.cause],
  );
  const link = useMemo(
    () =>
      isEditable && openCause?.state === "open" ? causeLink(openCause) : null,
    [isEditable, openCause],
  );
  const notes = useMemo(
    () => (openCause ? causeNotes(openCause, accepted) : []),
    [openCause, accepted],
  );

  // A saved change drops the result, and the pressed button with it.
  const wasInside = useRef(false);
  const keepFocus = useEffectEvent(() => {
    if (wasInside.current && document.activeElement === document.body)
      title.current?.focus();
    wasInside.current = false;
  });
  useEffect(() => {
    if (!result) keepFocus();
  }, [result]);

  // Each check's counts are announced once. "Checking…" is not: a check
  // follows every edit, and the edit announces itself.
  useAnnouncement(
    result && counts
      ? `Schedule check: ${counts.toFix} blockers, ${counts.toCheck} warnings, ${plural(counts.open, "open shift")}.${
          result.complete
            ? ""
            : " The check could not finish, so finalizing is paused until you recheck."
        }`
      : null,
    "polite",
    result,
  );
  useAnnouncement(accepts.acceptError || null, "assertive");

  const total = result?.findings.length ?? 0;
  const heading = !result
    ? "Schedule check"
    : total > 0
      ? `${plural(total, "finding")}, ${plural(new Set(causes.map((cause) => causeKey(cause.id))).size, "cause")}`
      : result.complete
        ? "Nothing to check"
        : "Not fully checked";
  const [severityFilter, setSeverityFilter] = useState<
    "all" | "error" | "warning" | "accepted"
  >("all");
  const isChecking = status === "checking";
  const active = causes.filter((cause) => cause.state !== "accepted");
  const done = causes.filter((cause) => cause.state === "accepted");
  const blockerCauses = active.filter((c) => c.severity === "error");
  const warningCauses = active.filter((c) => c.severity !== "error");
  const shownActive =
    severityFilter === "accepted"
      ? []
      : severityFilter === "error"
        ? blockerCauses
        : severityFilter === "warning"
          ? warningCauses
          : active;
  const shownDone =
    severityFilter === "error" || severityFilter === "warning" ? [] : done;

  // Keep the expanded cause when filtering, but only light a visible one.
  const litCause =
    docked &&
    openCause &&
    (shownActive.includes(openCause) || shownDone.includes(openCause))
      ? openCause
      : null;
  const focus = useMemo(() => litCause && causeFocus(litCause), [litCause]);
  useEffect(() => onBoardFocus(focus), [focus, onBoardFocus]);
  useEffect(() => () => onBoardFocus(null), [onBoardFocus]);

  function section(cause: Cause) {
    if (!result) return null;
    const isOpen = cause === openCause;
    const bodyId = `${panelId}-${cause.id}`;
    const { title, lead } = texts.get(cause)!;
    return (
      <section key={cause.id} className={`cause${isOpen ? " is-open" : ""}`}>
        <h3>
          <button
            type="button"
            className="cause-head"
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            onClick={() =>
              onViewChange({
                cause: isOpen ? null : cause.id,
                isListed: false,
                page: 0,
              })
            }
          >
            <span className="cause-title">{title}</span>
            <CauseBadge cause={cause} />
          </button>
        </h3>
        {isOpen && (
          <div id={bodyId} className="cause-body">
            {body(cause, lead, result)}
          </div>
        )}
      </section>
    );
  }

  function body(cause: Cause, lead: string, result: ValidationResult) {
    const { findings, kind } = cause;
    const n = findings.length;
    const open: OpenFinding = (returnTo, ...rest) => {
      // Come back to this cause, also when it was only open by default.
      onViewChange({ ...view, cause: cause.id });
      onOpenAssignment(returnTo, ...rest);
    };
    const isGroup = kind === "open" || kind === "hours";
    const isLong = n > LISTED;
    const list = (visible = findings) => (
      <FindingList
        review={review}
        findings={visible}
        names={names}
        roster={roster}
        schedule={schedule}
        page={view.page}
        onPage={(page) => onViewChange({ ...view, cause: cause.id, page })}
        hasText={!saysEverything(cause)}
        disabled={disabled}
        policy={policy}
        onOpen={open}
        onOutdated={issues.markOutdated}
        onQuickAssign={onQuickAssign}
      />
    );
    const toggleList = (
      <button
        type="button"
        className="btn-link cause-more"
        aria-expanded={view.isListed}
        onClick={() =>
          onViewChange({
            cause: cause.id,
            isListed: !view.isListed,
            page: 0,
          })
        }
      >
        {isGroup
          ? kind === "open"
            ? `Each open shift (${n})`
            : `Each finding (${n})`
          : view.isListed
            ? "Show fewer"
            : `Show all ${n}`}
      </button>
    );
    const firstOpen =
      kind === "open"
        ? findings.find(({ assignment_id: id }) => names.shift(id)?.open_shift)
        : undefined;
    return (
      <>
        {lead && <p>{kind === "hours" ? <Figures text={lead} /> : lead}</p>}
        {notes.map((note) => (
          <p key={note} className="cause-kept-note">
            <span className="visually-hidden">Note: </span>
            {note}
          </p>
        ))}
        {kind === "open" && (
          <OpenShiftChips
            review={review}
            cause={cause}
            names={names}
            schedule={schedule}
            roster={roster}
            policy={policy}
            returnFocus={returnFocus}
            disabled={disabled}
            onOpen={open}
            onOutdated={issues.markOutdated}
            onQuickAssign={isEditable ? onQuickAssign : undefined}
          />
        )}
        {kind === "hours" && <ShortHours cause={cause} names={names} />}
        {isGroup ? (
          <>
            {toggleList}
            {view.isListed && list()}
          </>
        ) : (
          <>
            {list(
              isLong && !view.isListed
                ? findings.slice(0, FIRST_FEW)
                : findings,
            )}
            {isLong && toggleList}
          </>
        )}
        {(kind === "hours" || kind === "shift-count") &&
          isEditable &&
          !!roster?.openRows.length && (
            <OpenShiftsThatFit
              isInitiallyOpen={returnFocus?.startsWith("minimum:") ?? false}
            >
              <Shortfalls
                onOutdated={issues.markOutdated}
                shortfalls={findings}
                schedule={schedule}
                assignments={roster.openRows}
                returnFocus={returnFocus}
                result={result}
                employeeNames={roster.employeeNames ?? noNames}
                disabled={disabled}
                onOpenAssignment={open}
              />
            </OpenShiftsThatFit>
          )}
        <CauseActions
          isAccepted={cause.state === "accepted"}
          isSaving={disabled || accepts.isAccepting}
          canAccept={
            isEditable &&
            cause.severity === "warning" &&
            cause.state !== "explained"
          }
          note={typedNotes.get(cause.noteKey) ?? null}
          onNote={(note) => keepNote(cause, note)}
          label={kind === "hours" ? "Accept for this schedule" : "Accept"}
          onAccept={(note) => settle(cause, note)}
          onUndo={() => settle(cause, null)}
        >
          {isEditable && firstOpen?.assignment_id && (
            <button
              type="button"
              className="btn"
              data-finding-id="fill"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled && firstOpen.assignment_id)
                  open("fill", firstOpen.assignment_id);
              }}
            >
              Fill {n === 1 ? "it" : "them"}
            </button>
          )}
          {link && (
            <Link className="btn" to={link.to}>
              {link.label}
            </Link>
          )}
        </CauseActions>
      </>
    );
  }

  function settle(cause: Cause, note: string | null) {
    if (disabled || accepts.isAccepting) return;
    const saved =
      note === null
        ? accepts.undoAccept(cause)
        : accepts.accept([{ cause, note }]);
    // The cause moves between the groups with the button that was pressed.
    onViewChange({ ...view, cause: cause.id });
    void saved.then((isSaved) => {
      if (!isSaved) return;
      actionToFocus.current = true;
    });
  }
  const actionToFocus = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const focusAction = useEffectEvent(() => {
    if (!actionToFocus.current) return;
    actionToFocus.current = false;
    (
      root.current?.querySelector<HTMLElement>("[data-cause-action]") ??
      title.current
    )?.focus();
  });
  useEffect(() => focusAction(), [accepts.isAccepting, accepted]);

  const inner = (
    <div className="cause-panel" ref={root}>
      <header>
        <div>
          <h2 id="issues-title" tabIndex={-1} ref={title}>
            {heading}
          </h2>
          <p className="fine-print">
            {isChecking
              ? "Checking your rules…"
              : checkedAt && result
                ? `Checked ${clock(checkedAt)}`
                : "Not checked yet"}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          aria-disabled={disabled || isChecking || issues.outdated || undefined}
          onClick={() => {
            if (!disabled && !isChecking && !issues.outdated) void issues.run();
          }}
        >
          Recheck
        </button>
        {(canClose || !docked) && (
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            aria-label="Close"
            title="Close (Esc)"
            onClick={docked ? onClose : () => dialogRef?.current?.close()}
          >
            <CloseIcon />
          </button>
        )}
      </header>

      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={onReload}
            reloadLabel="Reload schedule"
          />
        </div>
      )}

      <div
        className="cause-scroll"
        onFocus={() => {
          wasInside.current = true;
        }}
        onBlur={(e) => {
          if (e.relatedTarget) wasInside.current = false;
        }}
      >
        <div className="cause-messages">
          {accepts.acceptError && (
            <p className="notice notice-error">{accepts.acceptError}</p>
          )}
          {status === "failed" && (
            <LoadError
              message={error}
              onRetry={issues.outdated ? onReload : () => void issues.run()}
              retryLabel={issues.outdated ? "Reload schedule" : undefined}
              disabled={disabled}
            />
          )}
          {status === "idle" && (
            <>
              <p className="muted">
                Schedules with more than 5,000 shifts are checked when you ask,
                so editing stays fast.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                onClick={() => {
                  title.current?.focus();
                  void issues.run();
                }}
              >
                Check rules now
              </button>
            </>
          )}
          {result && !result.complete && (
            <p className="notice notice-error">
              The check could not finish, so finalizing is paused until you
              recheck.
            </p>
          )}
          {result?.truncated && (
            <p className="fine-print">
              There is more than this list can hold. Fix some of these, then
              recheck.
            </p>
          )}
          {result?.complete && total === 0 && (
            <p className="notice notice-success">
              No errors or warnings found.
              {isEditable && " This schedule is ready to finalize."}
            </p>
          )}
        </div>

        {causes.length > 0 && (
          <div
            className="cause-filter-bar"
            role="group"
            aria-label="Filter schedule findings"
          >
            {(
              [
                ["all", `All (${causes.length})`],
                ["error", `Blockers (${blockerCauses.length})`],
                ["warning", `Warnings (${warningCauses.length})`],
                ["accepted", `Accepted (${done.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="cause-filter-pill"
                aria-pressed={severityFilter === key}
                onClick={() => setSeverityFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {shownActive.map(section)}
        {shownDone.length > 0 && (
          <>
            {severityFilter !== "accepted" && (
              <h3 className="cause-group">Accepted</h3>
            )}
            {shownDone.map(section)}
          </>
        )}
        {causes.length > 0 &&
          shownActive.length === 0 &&
          shownDone.length === 0 && (
            <p className="cause-filter-empty fine-print">
              No findings match this filter.
            </p>
          )}

        <details className="cause-guide">
          <summary>Rule guide</summary>
          <p className="field-help">
            Problems must be fixed before you finalize. You can accept a warning
            here or while you review.
          </p>
          {result ? (
            <ul className="ruled-list">
              {result.codes.map((c) => (
                <li key={c.code}>
                  <span
                    className={`tag ${c.severity === "error" ? "tag-danger" : "tag-warn"}`}
                  >
                    {c.severity === "error" ? "Error" : "Warning"}
                  </span>{" "}
                  <strong>{validationCodeLabel(c.code)}</strong>
                  <p>{c.message}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Run a check to see every rule it uses.</p>
          )}
          <HowItWorks label="How schedule checks work">
            <p>
              A check never changes your schedule. It runs again after each
              edit, and after a change to your settings or to a person’s rules.
              Totals count only this schedule.
            </p>
            <p>
              Overlap, rest and days in a row look at the dates inside this
              schedule. Minimums count full periods only. Maximums and overtime
              count every period. Paid hours use the scheduled clock times, also
              when the clocks change.
            </p>
          </HowItWorks>
        </details>
      </div>
    </div>
  );

  if (docked) return inner;

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="sheet issues-sheet"
      aria-labelledby="issues-title"
      onKeyDown={trapDialogFocus}
      onClose={onClose}
    >
      {inner}
    </dialog>
  );
}

function CauseBadge({ cause }: { cause: Cause }) {
  if (cause.state === "explained")
    return <span className="cause-chip">No action</span>;
  if (cause.state === "accepted")
    return <span className="cause-chip is-ok">Accepted</span>;
  return (
    <>
      {cause.severity === "error" && (
        <span className="tag tag-danger">Blocker</span>
      )}
      <span
        className={`cause-count${cause.severity === "error" ? " is-error" : ""}`}
      >
        {cause.findings.length}
        <span className="visually-hidden">
          {cause.findings.length === 1 ? " finding" : " findings"}
        </span>
      </span>
    </>
  );
}

/** Sets the two totals, the first hours in the sentence, in bold. */
function Figures({ text }: { text: string }) {
  return text
    .split(/([\d.,]*\d h\b)/u)
    .map((part, index) =>
      index === 1 || index === 3 ? <strong key={index}>{part}</strong> : part,
    );
}

/** Each open shift as a chip with optional inline 1-click QuickAssign. */
function OpenShiftChips({
  review,
  cause: { findings },
  names,
  schedule,
  roster,
  policy,
  returnFocus,
  disabled,
  onOpen,
  onOutdated,
  onQuickAssign,
}: {
  review: IssueReview;
  cause: Cause;
  names: CauseNames;
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  returnFocus: string | null;
  disabled: boolean;
  onOpen: OpenFinding;
  onOutdated: () => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
}) {
  const chips = useMemo(
    () =>
      findings.flatMap((f) => {
        const row = names.shift(f.assignment_id);
        return row ? [{ id: `chip:${f.id}`, row }] : [];
      }),
    [findings, names],
  );
  const [showsAll, setShowsAll] = useState(
    () => chips.findIndex(({ id }) => id === returnFocus) >= FIRST_CHIPS,
  );
  const focusAfterRender = useFocusAfterRender();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const pickedIndex = pickedId
    ? chips.findIndex((chip) => chip.id === pickedId && !chip.row.locked)
    : -1;
  const pickedChip =
    showsAll || pickedIndex < FIRST_CHIPS ? chips[pickedIndex] : undefined;
  const {
    options: quickCovers,
    loading: quickLoading,
    error: quickError,
    outdated,
    reload,
  } = useQuickCovers(
    schedule,
    onQuickAssign ? pickedChip?.row : null,
    roster,
    policy,
    review.refresh,
    review.reviewed,
    review.remember,
  );

  function inspectChip(chip: { id: string; row: Assignment }) {
    if (
      !onQuickAssign ||
      !schedule ||
      !roster ||
      !policy ||
      chip.row.locked ||
      pickedId === chip.id
    ) {
      onOpen(chip.id, chip.row.id);
      return;
    }
    setPickedId(chip.id);
    focusAfterRender(() => panel.current);
  }

  function dismiss() {
    const button = trigger.current;
    setPickedId(null);
    focusAfterRender(() => button, true);
  }

  return (
    <>
      {pickedChip && onQuickAssign && (
        <div
          className="cause-quickfix is-anchored"
          role="group"
          ref={panel}
          tabIndex={-1}
          aria-label={`Quick fill for ${shiftChip(pickedChip.row)}`}
        >
          <div className="cause-quickfix-head">
            <strong title={positionTitleWithSlot(pickedChip.row)}>
              {shiftChip(pickedChip.row)}
            </strong>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-label="Dismiss quick fill"
              onClick={dismiss}
            >
              ✕
            </button>
          </div>
          <div className="cause-quickfix-actions">
            {quickLoading && (
              <span className="fine-print">Checking clean covers…</span>
            )}
            {quickError && (
              <ReviewReadError
                message={quickError}
                outdated={outdated}
                onOutdated={onOutdated}
                onRetry={reload}
                disabled={disabled}
              />
            )}
            {quickCovers && quickCovers.length > 0 && (
              <>
                {quickCovers.map((c) => (
                  <button
                    key={c.employeeId}
                    type="button"
                    className="btn btn-sm btn-primary"
                    aria-disabled={disabled || undefined}
                    onClick={() => {
                      if (!disabled) {
                        onQuickAssign(pickedChip.row, c.employeeId);
                        dismiss();
                      }
                    }}
                  >
                    Assign {c.name} ({hoursChange(c)})
                  </button>
                ))}
              </>
            )}
            {quickCovers?.length === 0 && (
              <span className="fine-print">No clean cover found.</span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled) onOpen(pickedChip.id, pickedChip.row.id);
              }}
            >
              All options →
            </button>
          </div>
        </div>
      )}
      <p className="cause-chips">
        {(showsAll ? chips : chips.slice(0, FIRST_CHIPS)).map((chip) => {
          const isPicked = pickedChip === chip;
          return (
            <button
              key={chip.id}
              ref={isPicked ? trigger : undefined}
              type="button"
              className={`tod-chip is-open${isPicked ? " is-picked" : ""}`}
              data-finding-id={chip.id}
              title={positionTitleWithSlot(chip.row)}
              aria-pressed={
                onQuickAssign && !chip.row.locked ? isPicked : undefined
              }
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled) inspectChip(chip);
              }}
            >
              {shiftChip(chip.row)}
            </button>
          );
        })}
      </p>
      {chips.length > FIRST_CHIPS && (
        <button
          type="button"
          className="btn-link cause-more"
          aria-expanded={showsAll}
          onClick={() => {
            if (showsAll && pickedIndex >= FIRST_CHIPS) setPickedId(null);
            setShowsAll(!showsAll);
          }}
        >
          {showsAll ? "Show fewer" : `Show all ${chips.length} shifts`}
        </button>
      )}
    </>
  );
}

function OpenShiftsThatFit({
  isInitiallyOpen,
  children,
}: {
  isInitiallyOpen: boolean;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(isInitiallyOpen);
  return (
    <>
      <button
        type="button"
        className="btn-link cause-more"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        Find open shifts that fit
      </button>
      {isOpen && children}
    </>
  );
}
