import { useEffect, useMemo, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { PrintIcon } from "../components/icons";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useScheduleChanged } from "../hooks/useScheduleChanged";
import { useCalendarSave, useShiftQr } from "./useCalendarSave";
import { useReviewPages } from "../hooks/useReviewPages";
import { announce } from "../lib/announce";
import {
  boardShiftClock,
  isOpen,
  positionDescriptionWithSlot,
  positionLabel,
  positionTitle,
  printedEmployee,
  type AssignmentIndex,
} from "../lib/board";
import {
  buildScheduleIcs,
  calendarShift,
  suggestedIcsFileName,
} from "../lib/calendarExport";
import { dayTitle } from "../lib/handoffWeeks";
import { displayShiftInterval } from "../lib/localDateTime";
import { staffNameKey } from "../lib/staffLabels";
import type { QrMatrix } from "../lib/qrSvg";
import { getSchedule, type Assignment, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { LoadError } from "../RecordControls";
import { ScheduleChanged } from "./OutputNotices";
import { useStableHandler } from "./useStableHandler";

const calendarName = (row: Assignment) => printedEmployee(row) ?? "Employee";

/** The same choice applies to every calendar file and QR code in the dialog. */
export function CalendarTargets({
  target,
  selectTarget,
  saving,
}: Pick<
  ReturnType<typeof useCalendarSave>,
  "target" | "selectTarget" | "saving"
>) {
  return (
    <div
      className="phone-cal-targets"
      role="group"
      aria-label="Choose calendar app"
    >
      <button
        type="button"
        className="phone-cal-target"
        aria-pressed={target === "apple"}
        disabled={saving}
        onClick={() => selectTarget("apple")}
      >
        <strong>Apple Calendar</strong>
        <small>iPhone, iPad, Mac</small>
      </button>
      <button
        type="button"
        className="phone-cal-target"
        aria-pressed={target === "standard"}
        disabled={saving}
        onClick={() => selectTarget("standard")}
      >
        <strong>Google &amp; Outlook</strong>
        <small>Android, web, Windows</small>
      </button>
    </div>
  );
}

/** Crisp high-contrast SVG QR block sized to an exact integer multiple of
 * module count so crispEdges renders zero subpixel jitter. */
export function QrCodeGraphic({
  qr,
  label,
  size = 168,
}: {
  qr: QrMatrix;
  label: string;
  size?: number;
}) {
  const modulePx = Math.max(2, Math.floor(size / qr.size));
  const pixelSize = qr.size * modulePx;
  return (
    <svg
      className="phone-cal-qr-svg"
      width={pixelSize}
      height={pixelSize}
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={qr.path} fill="#0f172a" />
    </svg>
  );
}

/**
 * Send shifts to a staff member's phone calendar using a 272px left staff
 * master-detail desk: defaults to the first person so personal .ics and QR
 * slips are ready immediately, with All staff available for a master file.
 */
export function PhoneCalendarPanel({
  schedule,
  roster,
  barActionsSlot,
  printRef,
  onReload,
  onBusyChange,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  barActionsSlot: HTMLElement | null;
  printRef?: RefObject<(() => void) | null> | undefined;
  onBusyChange: (busy: boolean) => void;
  onReload: () => void;
}) {
  const [chosenPersonId, setChosenPersonId] = useState<string | null>(null);
  const [staffSearch, setStaffSearch] = useState("");
  const [includeReminder, setIncludeReminder] = useState(true);
  const [qrOpen, setQrOpen] = useState(false);
  const [shiftId, setShiftId] = useState<string>("");
  const [page, setPage] = useState(0);
  const [printHint, setPrintHint] = useState<string | null>(null);
  // The board already holds every shift at this revision, in print order.
  const query = useCommandQuery(
    `phone-cal:${schedule.id}:${schedule.revision}`,
    () => getSchedule(schedule.id),
  );
  const changed = useScheduleChanged(schedule, query.currentData);
  const current = query.currentData && !changed ? roster : null;
  const {
    target,
    selectTarget,
    saveCalendar,
    saving,
    hasConfirmation,
    feedback,
    confirmation,
    clearResult,
  } = useCalendarSave({ stale: changed || !current, source: current });

  const locked = saving || hasConfirmation;
  useEffect(() => {
    onBusyChange(locked);
    return () => onBusyChange(false);
  }, [locked, onBusyChange]);

  const assigned = useMemo(
    () =>
      current?.openRows.length
        ? current.rows.filter((row) => !isOpen(row))
        : (current?.rows ?? []),
    [current],
  );

  const staff = useMemo(() => {
    if (!current) return [];
    return Array.from(current.byPerson, ([id, rows]) => {
      const names = current.copyNames.get(id);
      const name = names ? [...names].join(" / ") : calendarName(rows[0]!);
      return { id, name, count: rows.length, key: staffNameKey(name) };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }, [current]);

  const filteredStaff = useMemo(() => {
    const needle = staffNameKey(staffSearch);
    if (!needle) return staff;
    return staff.filter((s) => s.key.includes(needle));
  }, [staff, staffSearch]);

  // Default to the first person on the schedule so personal .ics and QR slips match.
  const personId = chosenPersonId ?? staff[0]?.id ?? "all";
  const selectedPerson =
    personId === "all" ? null : (staff.find((s) => s.id === personId) ?? null);

  const filteredShifts =
    personId === "all" ? assigned : (current?.byPerson.get(personId) ?? []);

  // Page only the QR picker. The file always uses the full selection.
  function showPage(next: number) {
    setPage(next);
    setShiftId("");
  }
  const pages = useReviewPages(filteredShifts, page, showPage, "shifts");
  const shiftsByDate: { date: string; rows: Assignment[] }[] = [];
  for (const row of pages.visible) {
    const last = shiftsByDate.at(-1);
    if (last && last.date === row.schedule_date) last.rows.push(row);
    else shiftsByDate.push({ date: row.schedule_date, rows: [row] });
  }
  const activeShift = selectedPerson
    ? (pages.visible.find((s) => s.id === shiftId) ?? pages.visible[0])
    : undefined;

  // A slip travels on its own. Use the calendar event's actual dates.
  const interval = activeShift ? displayShiftInterval(activeShift, true) : "";
  const {
    qr,
    loading: qrLoading,
    error: qrError,
    reload: reloadQr,
    message: qrMessage,
    timeHint,
  } = useShiftQr(
    qrOpen && activeShift ? calendarShift(activeShift) : null,
    target,
  );

  function selectPerson(id: string) {
    setChosenPersonId(id);
    setPrintHint(null);
    showPage(0);
    clearResult();
  }

  const saveCalendarFile = useStableHandler(() => {
    if (locked || !filteredShifts.length) return;
    const personName = selectedPerson?.name ?? null;
    void saveCalendar(
      suggestedIcsFileName(schedule.name, personName),
      () =>
        buildScheduleIcs({
          schedule,
          assignments: filteredShifts,
          personName,
          target,
          includeReminder,
        }),
      personName,
    );
  });
  const canSave = Boolean(current && filteredShifts.length > 0 && !locked);
  const canPrint = Boolean(
    current && selectedPerson && qrOpen && qr && !locked,
  );
  const printQr = useStableHandler(() => {
    if (canPrint) {
      setPrintHint(null);
      window.print();
    }
  });
  useEffect(() => {
    if (!printRef) return;
    printRef.current = () => {
      if (canPrint) {
        setPrintHint(null);
        window.print();
        return;
      }
      const message = locked
        ? "Wait for the current action to finish before printing."
        : changed
          ? "Reload the schedule before printing a QR slip."
          : !current
            ? "Wait for scheduled shifts to finish loading before printing."
            : !selectedPerson
              ? "Select one staff member to print a QR slip. All staff has no QR slip."
              : filteredShifts.length === 0
                ? "No assigned shifts are available to print."
                : !qrOpen
                  ? "Open Camera QR slip below to print a single-shift QR slip."
                  : qrLoading
                    ? "Wait for the QR code to finish preparing before printing."
                    : "The QR slip is not ready to print.";
      setPrintHint(message);
      announce(message);
    };
    return () => {
      printRef.current = null;
    };
  }, [
    printRef,
    canPrint,
    locked,
    changed,
    current,
    selectedPerson,
    filteredShifts.length,
    qrOpen,
    qrLoading,
  ]);

  const bar = barActionsSlot
    ? createPortal(
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!canSave}
          onClick={saveCalendarFile}
        >
          {saving
            ? "Saving…"
            : target === "apple"
              ? "Save Apple (.ics)…"
              : "Save calendar (.ics)…"}
        </button>,
        barActionsSlot,
      )
    : null;

  if (query.error) {
    return (
      <>
        {bar}
        <div className="phone-cal-panel phone-cal-empty">
          <LoadError message={query.error} onRetry={query.reload} />
          {feedback}
        </div>
        {confirmation}
      </>
    );
  }
  if (changed) {
    return (
      <>
        {bar}
        <div className="phone-cal-panel phone-cal-empty">
          <ScheduleChanged onReload={onReload} busy={locked} />
          {feedback}
        </div>
        {confirmation}
      </>
    );
  }
  if (!current) {
    return (
      <>
        {bar}
        <div className="phone-cal-panel phone-cal-empty">
          <p className="status-line">Loading scheduled shifts…</p>
          {feedback}
        </div>
        {confirmation}
      </>
    );
  }

  return (
    <>
      {bar}
      <div className="print-studio-grid phone-cal-panel">
        <aside
          className="print-studio-rail phone-cal-rail export-controls"
          aria-label="Choose calendar app and staff member"
        >
          <div className="print-studio-rail-body phone-cal-rail-body">
            <div className="print-studio-group">
              <span className="out-config-label">Calendar app</span>
              <div
                className="segmented print-studio-seg"
                role="group"
                aria-label="Choose calendar app"
              >
                <button
                  type="button"
                  aria-pressed={target === "apple"}
                  disabled={locked}
                  onClick={() => selectTarget("apple")}
                >
                  Apple
                </button>
                <button
                  type="button"
                  aria-pressed={target === "standard"}
                  disabled={locked}
                  onClick={() => selectTarget("standard")}
                >
                  Google &amp; Outlook
                </button>
              </div>
            </div>
            <div className="print-studio-group">
              <span className="out-config-label">Whose shifts</span>
              {staff.length >= 6 && (
                <input
                  type="search"
                  className="wp-people-search"
                  aria-label="Filter staff"
                  placeholder="Filter staff…"
                  value={staffSearch}
                  onChange={(e) => setStaffSearch(e.target.value)}
                />
              )}
            </div>
            <div
              className="phone-cal-staff-list"
              role="group"
              aria-label="Staff"
            >
              {!staffSearch.trim() && (
                <button
                  type="button"
                  className="phone-cal-staff-btn is-master"
                  aria-pressed={personId === "all"}
                  disabled={locked}
                  onClick={() => selectPerson("all")}
                >
                  <span className="phone-cal-staff-name">
                    All staff (master file)
                  </span>
                  <span className="phone-cal-staff-count display">
                    {assigned.length}
                  </span>
                </button>
              )}
              {filteredStaff.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="phone-cal-staff-btn"
                  aria-pressed={personId === s.id}
                  disabled={locked}
                  onClick={() => selectPerson(s.id)}
                >
                  <span className="phone-cal-staff-name" title={s.name}>
                    {s.name}
                  </span>
                  <span className="phone-cal-staff-count display">
                    {s.count}
                  </span>
                </button>
              ))}
              {staffSearch.trim() && filteredStaff.length === 0 && (
                <p className="fine-print">
                  No matching staff on this schedule.
                </p>
              )}
            </div>
          </div>
        </aside>

        <div className="print-studio-canvas phone-cal-canvas">
          <div className="phone-cal-detail">
            {printHint && (
              <p className="notice notice-info export-controls" role="status">
                {printHint}
              </p>
            )}

            {assigned.length === 0 ? (
              <p className="notice notice-info export-controls">
                No assigned shifts in this schedule yet. Assign shifts first to
                share them to a phone calendar.
              </p>
            ) : (
              <>
                <section
                  className="phone-cal-card phone-cal-ics-card export-controls"
                  aria-label="Save calendar file"
                >
                  <div className="phone-cal-card-head">
                    <div>
                      <h2>
                        {selectedPerson
                          ? selectedPerson.name
                          : "All staff (master file)"}
                      </h2>
                      <p className="fine-print">
                        {selectedPerson
                          ? "Personal .ics calendar file with schedule name, positions, and shift times. Manager notes are omitted."
                          : "Master .ics file with every staff member’s shifts. Select one person on the left for a personal file or QR slip."}
                      </p>
                    </div>
                    <span className="tag display">
                      {plural(filteredShifts.length, "shift")}
                    </span>
                  </div>
                  <p className="fine-print">{timeHint}</p>
                  <div className="phone-cal-ics-actions">
                    <label className="choice-line">
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={includeReminder}
                        onChange={(e) => {
                          setIncludeReminder(e.target.checked);
                          clearResult();
                        }}
                      />
                      <span>1-hour reminder before each shift</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={!canSave}
                      onClick={saveCalendarFile}
                    >
                      {saving
                        ? "Saving…"
                        : target === "apple"
                          ? "Save for Apple Calendar (.ics)…"
                          : "Save calendar file (.ics)…"}
                    </button>
                  </div>
                  {feedback}
                </section>

                {selectedPerson && (
                  <details
                    className="phone-cal-card phone-cal-qr-card"
                    open={qrOpen}
                    onToggle={(e) => {
                      const next = e.currentTarget.open;
                      setQrOpen(next);
                      if (next) setPrintHint(null);
                    }}
                  >
                    <summary className="phone-cal-qr-summary export-controls">
                      <span>Camera QR slip (single shift)</span>
                      <span className="fine-print">
                        Scan one shift with a phone camera or print a portrait
                        slip
                      </span>
                    </summary>

                    <div className="phone-cal-qr-body">
                      <div className="phone-cal-card-head export-controls">
                        <label className="phone-cal-shift-select">
                          <span>Choose shift</span>
                          <select
                            className="input"
                            value={activeShift?.id ?? ""}
                            onChange={(e) => setShiftId(e.target.value)}
                          >
                            {shiftsByDate.map((group) => (
                              <optgroup
                                key={group.date}
                                label={dayTitle(group.date)}
                              >
                                {group.rows.map((row) => (
                                  <option key={row.id} value={row.id}>
                                    {positionLabel(row)} ·{" "}
                                    {boardShiftClock(row)}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!canPrint}
                          onClick={printQr}
                        >
                          <PrintIcon />
                          Print QR slip
                        </button>
                      </div>

                      {activeShift && qrOpen && (
                        <div className="phone-cal-slip">
                          {qrError ? (
                            <div className="export-controls">
                              <LoadError
                                message={qrMessage}
                                onRetry={reloadQr}
                              />
                            </div>
                          ) : (
                            <>
                              <div className="phone-cal-qr-box">
                                {qr ? (
                                  <QrCodeGraphic
                                    qr={qr}
                                    size={168}
                                    label={`Calendar QR code for ${calendarName(activeShift)}, ${positionDescriptionWithSlot(activeShift)}, ${interval}`}
                                  />
                                ) : (
                                  <div
                                    className="phone-cal-qr-placeholder export-controls"
                                    role="status"
                                  >
                                    {qrLoading ? "Preparing QR…" : qrMessage}
                                  </div>
                                )}
                              </div>
                              <div className="phone-cal-slip-meta">
                                <span className="phone-cal-slip-schedule">
                                  {schedule.name}
                                </span>
                                <strong>{calendarName(activeShift)}</strong>
                                <span title={positionTitle(activeShift)}>
                                  {positionLabel(activeShift)}
                                </span>
                                <span className="display phone-cal-slip-clock">
                                  {interval}
                                </span>
                                <span className="phone-cal-slip-tip">
                                  {target === "apple"
                                    ? "Scan with iPhone or iPad Camera, then tap Add to Calendar."
                                    : "Scan with your phone camera or calendar scanner to add this shift."}
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                      {pages.bottom && (
                        <div className="export-controls">{pages.bottom}</div>
                      )}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        </div>

        {confirmation}
      </div>
    </>
  );
}
