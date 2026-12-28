import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { LoadError } from "../RecordControls";
import {
  absenceFrom,
  absenceWindow,
  affectedShifts,
  duringAbsence,
  enterCallOff,
  localNow,
  movedTo,
  needsCover,
  nextShift,
  personName,
} from "../callOff/absence";
import { AbsenceControls } from "../callOff/AbsenceControls";
import { CallList } from "../callOff/CallList";
import {
  callsStillNeeded,
  loadContacts,
  rememberCalls,
  rememberedCalls,
  withReply,
  type Reply,
} from "../callOff/calls";
import { DayClock } from "../callOff/DayClock";
import { DominoArcCanvas } from "../callOff/DominoArcCanvas";
import { dayGap, withoutCover } from "../callOff/dayGap";
import { TimeOffLink } from "../callOff/TimeOffLink";
import { WhoIsOut } from "../callOff/WhoIsOut";
import { BackIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useAnnouncement } from "../lib/announce";
import {
  assignmentsInRange,
  boardShiftClock,
  employeeLabel,
  positionLabel,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { rankCandidates, shownWarningIds } from "../lib/candidateRanking";
import { groupBy } from "../lib/grouping";
import { clockAt, dayTitle } from "../lib/handoffWeeks";
import { moveDate, windowDate } from "../lib/localDate";
import type { EditorAction, CallOffWindow } from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment, Schedule } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { neighboringSchedules, type StripWeek } from "./boardWeeks";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { neighborRetry, useNeighborShifts } from "./useNeighborShifts";
import { useTwoPersonMoves, type TwoPersonMove } from "./useTwoPersonMoves";

const noReplies: ReadonlyMap<string, Reply> = new Map();
const openPositions = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * Someone cannot come in. It takes the place of the board: the day without
 * them on the left, and who to call, in order, on the right.
 */
export function CallOff({
  candidateRefresh,
  onReloadNeighbors,
  besideFailed,
  initialShift,
  expectedEmployee,
  roster,
  schedules,
  schedule,
  policy,
  busy,
  onEdit,
  onApplyDomino,
  onReload,
  onClose,
  onReview,
  onReopen,
}: {
  candidateRefresh: number | null;
  onReloadNeighbors: (() => void) | null;
  besideFailed: boolean;
  /** Empty when the call-off does not start from a shift. */
  initialShift: string;
  expectedEmployee: string | null;
  roster: AssignmentIndex;
  schedules: readonly Schedule[];
  schedule: Schedule;
  policy: SchedulingPolicy;
  busy: boolean;
  onEdit: (
    target: Assignment,
    action: EditorAction,
    /** Ids of the warnings that are on screen. A new one is asked about. */
    shown?: readonly string[],
    window?: CallOffWindow,
  ) => void;
  onApplyDomino?:
    | ((
        target: Assignment,
        chain: TwoPersonMove,
        window?: CallOffWindow,
      ) => void)
    | undefined;
  onReload: () => void;
  onClose: () => void;
  onReview: (assignment: Assignment) => void;
  onReopen: () => void;
}) {
  const [now, setNow] = useState(() => localNow());
  // "Who is out?" can stay on screen overnight.
  const today = useLocalToday();
  const [lastToday, setLastToday] = useState(today);
  if (today !== lastToday) {
    setLastToday(today);
    setNow(localNow());
  }
  const [entry] = useState(() =>
    enterCallOff(
      roster,
      rememberedCalls(schedule.id).absence,
      initialShift,
      expectedEmployee,
      now,
    ),
  );
  const [absence, setAbsence] = useState(entry.absence);
  const [notice, setNotice] = useState(entry.notice);
  const [savedCalls, setCalls] = useState(
    () => rememberedCalls(schedule.id).calls,
  );
  const [rescueTab, setRescueTab] = useState<"direct" | "domino">("direct");
  const [recordSickPto, setRecordSickPto] = useState(false);
  const [showClock, setShowClock] = useState(false);
  // A shift that someone has taken, in whatever way, loses its record.
  const calls = callsStillNeeded(savedCalls, roster);
  if (calls !== savedCalls) setCalls(calls);

  const person = absence?.person ?? "";
  const canRecord = roster.employeesById.has(person);
  const recording = canRecord && recordSickPto;
  // The day presets normally cover starts only. An approval blocks every
  // overlap with the same civil times, including a prior night's shift.
  const coverage = useMemo(
    () =>
      recording &&
      (absence?.preset === "day" || absence?.preset === "three_days")
        ? { ...absence, preset: "custom" as const }
        : absence,
    [absence, recording],
  );
  const affected = useMemo(
    () => (coverage ? affectedShifts(coverage, roster) : []),
    [coverage, roster],
  );
  const target =
    affected.find((a) => a.id === absence?.shiftId) ??
    affected.find((a) => needsCover(a, person)) ??
    affected[0];
  const assigned = target !== undefined && !needsCover(target, person);
  const upNext = affected.find((a) => a !== target && needsCover(a, person));
  const isOver = !affected.some((a) => needsCover(a, person));
  useEffect(
    () => rememberCalls(schedule.id, isOver ? null : coverage, calls),
    [schedule.id, isOver, coverage, calls],
  );

  const day = target?.schedule_date;
  const neighbors = useMemo(
    () => neighboringSchedules(schedules, schedule),
    [schedules, schedule],
  );
  // A night of the day before still runs on this day, and it can belong to
  // the schedule before this one.
  const around = useMemo<readonly StripWeek[] | undefined>(
    () =>
      day === undefined
        ? undefined
        : [
            {
              first: windowDate(day, -1),
              last: windowDate(day, 1),
              dates: [],
              side: null,
              shown: true,
            },
          ],
    [day],
  );
  const beside = useNeighborShifts(
    around,
    neighbors,
    roster,
    candidateRefresh === null ? null : besideFailed,
  );
  const { employeeNames } = roster;
  const short = useMemo(
    () =>
      shortNames(
        Array.from(employeeNames, ([id, display_name]) => ({
          id,
          display_name,
        })),
      ),
    [employeeNames],
  );
  const nameOf = useCallback(
    (shift: Assignment) =>
      short.get(shift.assigned_employee_id ?? "") ?? employeeLabel(shift),
    [short],
  );
  const gap = useMemo(() => {
    if (!target || !around || !coverage) return null;
    const { first, last } = around[0]!;
    // An adjacent roster is read-only, but someone out on one of its
    // overlapping shifts cannot count toward the headcount here.
    const touches = duringAbsence(coverage);
    return dayGap(
      target,
      (shift) =>
        shift.assigned_employee_id === coverage.person && touches(shift),
      [
        ...assignmentsInRange(roster.rows, first, last),
        ...assignmentsInRange(beside.assignments, first, last),
      ],
      nameOf,
    );
  }, [target, around, coverage, roster.rows, beside.assignments, nameOf]);

  const canCall =
    target !== undefined &&
    !assigned &&
    !target.locked &&
    schedule.status === "draft";
  // A call round can cross several shifts and people. Keep the direct
  // list's contact read until it fails or the staff refresh changes.
  const [contactsFor, setContactsFor] = useState<number | null>(null);
  const contacts = useAsyncQuery(
    candidateRefresh !== null && (canCall || contactsFor === candidateRefresh)
      ? String(candidateRefresh)
      : null,
    loadContacts,
  );
  const contactRequest =
    contacts.loading || contacts.currentData ? candidateRefresh : null;
  if (contactsFor !== contactRequest) setContactsFor(contactRequest);
  const query = useAssignmentCandidates(
    schedule,
    canCall ? target : undefined,
    candidateRefresh,
  );
  // The list stays on screen while it is read again, but takes no Yes then.
  const read = query.data ?? query.previous;
  const ranked = useMemo(
    () =>
      read && target
        ? rankCandidates(
            read.candidates.filter((c) => c.employee_id !== person),
            target,
            roster,
            policy,
          )
        : null,
    [read, target, person, roster, policy],
  );
  const dominoMoves = useTwoPersonMoves(
    canCall && query.data ? (target ?? null) : null,
    query.data,
    ranked,
    roster,
    policy,
    person,
  );

  const headline = useRef<HTMLHeadingElement>(null);
  const headlineId = useId();
  const started = useRef(false);
  const place = absence
    ? `${target?.id} ${target?.assigned_employee_id}`
    : "start";
  useEffect(() => {
    // The pressed button is gone once the view shows something else.
    const active = document.activeElement;
    if (
      !started.current ||
      !active ||
      active === document.body ||
      active.id === "page-title" ||
      !active.checkVisibility()
    )
      headline.current?.focus();
    started.current = true;
  }, [place]);

  const noticeText =
    notice?.kind === "changed"
      ? "This shift has changed since then. Pick who is out."
      : notice
        ? `${personName(roster, notice.person)} has no shifts in this schedule.`
        : null;
  useAnnouncement(noticeText, "assertive");

  function pick(shift: Assignment) {
    setNotice(null);
    setRecordSickPto(false);
    setAbsence(absenceFrom(shift, shift.assigned_employee_id!));
  }
  function startOver() {
    setNow(localNow());
    setNotice(null);
    setRecordSickPto(false);
    setAbsence(null);
  }

  if (!absence)
    return (
      <div className="call-off">
        <WhoIsOut
          headline={headline}
          roster={roster}
          now={now}
          isFinal={schedule.status !== "draft"}
          busy={busy}
          onReopen={onReopen}
          notice={
            noticeText && (
              <p className="notice">
                {noticeText}{" "}
                {notice?.kind === "no_shifts" &&
                  roster.employeesById.has(notice.person) && (
                    <TimeOffLink
                      employeeId={notice.person}
                      name={personName(roster, notice.person)}
                    />
                  )}
              </p>
            )
          }
          onPick={pick}
          onClose={onClose}
        />
      </div>
    );

  const fullName = personName(roster, person);
  // Their name was changed since: then both are said.
  const name =
    fullName === employeeNames.get(person)
      ? (short.get(person) ?? fullName)
      : fullName;
  const controls = (
    <AbsenceControls
      absence={absence}
      affected={affected}
      target={target}
      base={
        target ??
        roster.get(absence.shiftId) ??
        nextShift(roster.byPerson.get(person), now)
      }
      label={roster.label}
      onChange={(next) => {
        // Preserve sick-time approval only when the employee and exact absence
        // interval are unchanged; require a fresh choice on any interval change.
        const prevWindow = absenceWindow(absence);
        const nextWindow = absenceWindow(next);
        const sameInterval =
          next.person === absence.person &&
          prevWindow !== null &&
          nextWindow !== null &&
          prevWindow.start === nextWindow.start &&
          prevWindow.end === nextWindow.end;
        if (!sameInterval) setRecordSickPto(false);
        setAbsence(next);
      }}
      onSelect={select}
    />
  );
  function select(shift: Assignment) {
    // Keep the same set of shifts when moving on after an approval.
    setAbsence(movedTo(coverage!, shift.id));
  }

  const window = absenceWindow(absence);
  const sickLeave =
    recording && window ? { ...window, employee_id: person } : undefined;
  const startDate = window?.start.slice(0, 10);
  const endDate =
    window &&
    (window.end.endsWith("T00:00:00")
      ? moveDate(window.end.slice(0, 10), -1)
      : window.end.slice(0, 10));
  const spanLabel =
    window && startDate && endDate
      ? window.start.endsWith("T00:00:00") && window.end.endsWith("T00:00:00")
        ? startDate === endDate
          ? dayTitle(startDate)
          : `${dayTitle(startDate)} – ${dayTitle(endDate)}`
        : `${dayTitle(startDate)} ${clockAt(window.start)} – ${dayTitle(window.end.slice(0, 10))} ${clockAt(window.end)}`
      : "";

  const timeOffLink = canRecord && (
    <TimeOffLink
      employeeId={person}
      name={name}
      startDate={startDate}
      endDate={recording ? undefined : (endDate ?? undefined)}
    />
  );

  function save(
    row: Assignment,
    action: EditorAction,
    shown?: readonly string[],
  ) {
    select(row);
    onEdit(row, action, shown, sickLeave);
  }

  if (!target)
    return (
      <div className="call-off">
        <section className="co-view is-bare" aria-labelledby={headlineId}>
          <header className="co-head">
            <div className="co-head-nav">
              <button
                type="button"
                className="btn btn-sm btn-quiet co-back-btn"
                onClick={onClose}
              >
                <BackIcon />
                Schedule
              </button>
              <h2 id={headlineId} ref={headline} tabIndex={-1}>
                {name} is out.
              </h2>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={startOver}
              >
                Change person
              </button>
            </div>
            <p className="fine-print">
              {absenceWindow(absence)
                ? "None of their shifts are in these times."
                : "Enter both times, with the end after the start."}
            </p>
            {controls}
            <div className="co-none">
              <button type="button" className="btn" onClick={onClose}>
                Done
              </button>
              {timeOffLink}
            </div>
          </header>
        </section>
      </div>
    );

  const position = positionLabel(target);
  const taker = assigned ? nameOf(target) : null;
  const overlap = gap?.overlap;
  const when = `${dayTitle(target.schedule_date)}, ${boardShiftClock(target)}.`;

  function meaning(gap: NonNullable<ReturnType<typeof dayGap>>) {
    const incomplete = beside.error
      ? "The clock may be missing people."
      : !beside.ready
        ? "Checking nearby schedules…"
        : gap.unreadable
          ? "Some shift times could not be read. Those shifts are missing from the clock."
          : "";
    if (!assigned) return incomplete || withoutCover(gap);
    const count = gap.otherOpen.length;
    if (!count) return incomplete;
    const labels = Array.from(
      groupBy(gap.otherOpen, positionWithSlot),
      ([label, shifts]) =>
        shifts.length === 1 ? label : `${shifts.length} × ${label}`,
    );
    return `${openPositions.format(labels)} ${count === 1 ? "is" : "are"} still open that day. ${incomplete}`.trimEnd();
  }

  function panel(target: Assignment) {
    if (assigned)
      return {
        title: overlap ? "Double-booked" : "Assigned",
        line: overlap
          ? `${taker} also has ${positionWithSlot(overlap)} on ${dayTitle(overlap.schedule_date)}, ${boardShiftClock(overlap)}. The clock counts ${taker} once during the overlap.`
          : upNext
            ? `${name} has another shift that needs someone.`
            : `${taker} takes ${position}.`,
        body: (
          <div className="co-tell">
            {upNext && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => select(upNext)}
              >
                Next: {positionWithSlot(upNext)},{" "}
                {dayTitle(upNext.schedule_date)} {boardShiftClock(upNext)}
              </button>
            )}
            <button
              type="button"
              className={`btn${upNext ? "" : " btn-primary"}`}
              onClick={onClose}
            >
              Done
            </button>
            {timeOffLink && <p>{timeOffLink}</p>}
          </div>
        ),
      };
    if (schedule.status !== "draft")
      return {
        title: "This schedule is final",
        line: "Reopen it as a draft to give the shift to someone.",
        body: (
          <div className="co-tell">
            <button
              type="button"
              className="btn btn-primary"
              // The dialog gives the focus back to it, so it stays enabled.
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onReopen();
              }}
            >
              Reopen as draft…
            </button>
          </div>
        ),
      };
    if (target.locked)
      return {
        title: "This shift is locked",
        line: "Unlock it here to see who can cover it.",
        body: (
          <div className="co-tell">
            <div className="cluster">
              <button
                type="button"
                className="btn btn-primary"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onEdit(target, { kind: "unlock" });
                }}
              >
                Unlock &amp; show call list
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onReview(target);
                }}
              >
                View shift
              </button>
            </div>
          </div>
        ),
      };
    return {
      title: `Call to cover ${positionWithSlot(target)}`,
      line: `${dayTitle(target.schedule_date)} · ${boardShiftClock(target)} · Fewest problems first`,
      body: query.error ? (
        <div className="co-tell">
          <LoadError message={query.error} onRetry={onReload} />
        </div>
      ) : (
        <>
          <div className="co-rescue-tabs">
            <div
              className="segmented"
              role="group"
              aria-label="Coverage rescue strategy"
            >
              <button
                type="button"
                aria-pressed={rescueTab === "direct"}
                onClick={() => setRescueTab("direct")}
              >
                Call ladder
              </button>
              <button
                type="button"
                aria-pressed={rescueTab === "domino"}
                onClick={() => setRescueTab("domino")}
              >
                2-person swap (no OT)
                {dominoMoves.list.length > 0
                  ? ` (${dominoMoves.list.length})`
                  : ""}
              </button>
            </div>
          </div>
          <div className="side-panel-body">
            {contacts.error && (
              <LoadError
                message="Could not load staff contact details."
                onRetry={contacts.reload}
              />
            )}
            {rescueTab === "direct" ? (
              ranked ? (
                <CallList
                  key={target.id}
                  ranked={ranked}
                  names={short}
                  position={position}
                  shiftWhen={`${dayTitle(target.schedule_date)}, ${boardShiftClock(target)}`}
                  contacts={contacts.currentData}
                  answers={calls.get(target.id)?.replies ?? noReplies}
                  busy={busy}
                  checking={query.data === null}
                  findStaffIds={roster.findStaffIds}
                  onReply={(id, reply) =>
                    setCalls(withReply(calls, target.id, person, id, reply))
                  }
                  onYes={({ employeeId, candidate }) =>
                    save(
                      target,
                      { kind: "assign", employee_id: employeeId },
                      shownWarningIds(candidate),
                    )
                  }
                />
              ) : (
                <div className="co-tell">
                  <LoadingLine text="Checking who can take it…" />
                </div>
              )
            ) : (
              <div className="co-tell">
                {dominoMoves.list.length > 0 && onApplyDomino ? (
                  <DominoArcCanvas
                    target={target}
                    moves={dominoMoves}
                    busy={busy}
                    recordsSickLeave={!!sickLeave}
                    sickLeaveKey={
                      sickLeave
                        ? `${sickLeave.employee_id}|${sickLeave.start}|${sickLeave.end}`
                        : ""
                    }
                    contacts={contacts.currentData}
                    names={short}
                    shiftWhen={`${dayTitle(target.schedule_date)}, ${boardShiftClock(target)}`}
                    confirmApply
                    onApplyDomino={(chain) => {
                      select(target);
                      onApplyDomino(target, chain, sickLeave);
                    }}
                  />
                ) : dominoMoves.isOld ? (
                  <LoadingLine text="Checking two-person swaps…" />
                ) : (
                  !dominoMoves.hasFailed && (
                    <p className="muted">
                      No two-person swaps found without overtime. Check the call
                      ladder or leave the shift open below.
                    </p>
                  )
                )}
                {dominoMoves.hasFailed && !dominoMoves.isOld && (
                  <LoadError
                    message="Some two-person swaps could not be checked."
                    onRetry={onReload}
                  />
                )}
              </div>
            )}
          </div>
          <footer className="co-foot">
            <div>
              {target.assigned_employee_id === person && (
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) save(target, { kind: "open" });
                  }}
                >
                  Leave shift open
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onReview(target);
                }}
              >
                View shift / swap…
              </button>
              {timeOffLink && (
                <span className="co-foot-link">{timeOffLink}</span>
              )}
            </div>
          </footer>
        </>
      ),
    };
  }
  const { title, line, body } = panel(target);

  const zeroOtBanner =
    canCall &&
    rescueTab === "direct" &&
    query.data &&
    target &&
    ranked &&
    !ranked.some(
      (c) =>
        c.tone === "ready" &&
        c.assignable &&
        !calls.get(target.id)?.replies.has(c.employeeId),
    ) &&
    !dominoMoves.isOld &&
    dominoMoves.list.length > 0 ? (
      <div
        className="co-quick-banner"
        role="region"
        aria-label="Zero-overtime option"
      >
        <span className="tag tag-warn">Zero-OT option</span>
        <span>
          No clean direct cover, but{" "}
          <strong>
            {dominoMoves.list.length} 2-person{" "}
            {dominoMoves.list.length === 1 ? "swap" : "swaps"}
          </strong>{" "}
          available.
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setRescueTab("domino")}
        >
          View 2-person swaps →
        </button>
      </div>
    ) : null;

  return (
    <div className="call-off">
      <section
        className={`co-view${showClock ? "" : " is-ladder-only"}`}
        aria-labelledby={headlineId}
      >
        <header className="co-head">
          <div className="co-head-nav">
            <button
              type="button"
              className="btn btn-sm btn-quiet co-back-btn"
              onClick={onClose}
            >
              <BackIcon />
              Schedule
            </button>
            <h2 id={headlineId} ref={headline} tabIndex={-1}>
              {assigned
                ? `${taker} is assigned to ${positionWithSlot(target)}`
                : `${name} is out · ${position}`}
            </h2>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={startOver}
            >
              Change person
            </button>
            <span className="push" />
            {gap && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-expanded={showClock}
                onClick={() => setShowClock((v) => !v)}
              >
                {showClock ? "Hide day impact" : "Show day impact"}
              </button>
            )}
          </div>
          <p className="fine-print">
            {when} {gap && meaning(gap)}
          </p>
          {controls}
          {canRecord && !assigned && schedule.status === "draft" && (
            <label className="co-sick-check">
              <input
                type="checkbox"
                checked={recording}
                disabled={busy}
                onChange={(e) => setRecordSickPto(e.target.checked)}
              />
              <span>
                Also record approved sick time off for {name} ({spanLabel})
                <small>
                  {" "}
                  Saved when you assign someone or leave the shift open.
                  {coverage !== absence
                    ? " Includes prior-night shifts running into this day."
                    : ""}
                </small>
              </span>
            </label>
          )}
        </header>
        <aside className="side-panel co-panel" aria-label="Who to call">
          <header>
            <div>
              <h3>{title}</h3>
              <p>{line}</p>
            </div>
          </header>
          {zeroOtBanner}
          {body}
        </aside>
        {showClock && (
          <div className="co-stage">
            {beside.error && !besideFailed && (
              <LoadError
                message={`Nearby shifts could not be loaded. ${beside.error}`}
                {...neighborRetry(beside, onReloadNeighbors)}
              />
            )}
            <div className="co-impact-head">
              <h3>Day impact</h3>
              {gap && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-expanded={showClock}
                  onClick={() => setShowClock(false)}
                >
                  Hide timeline
                </button>
              )}
            </div>
            {gap ? (
              <DayClock
                gap={gap}
                targetId={target.id}
                position={position}
                absentName={name}
                nameOf={nameOf}
                onSelectShift={onReview}
              />
            ) : (
              <p className="co-impact-summary muted">
                The times of this shift cannot be read, so there is no clock.
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
