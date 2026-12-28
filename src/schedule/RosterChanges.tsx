import { appendToGroup } from "../lib/grouping";
import { rangeWithYear } from "../lib/calendar";
import { displayLocalDate } from "../lib/localDate";
import { displayShiftInterval } from "../lib/localDateTime";
import { Fragment, useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { staffNameKey } from "../lib/staffLabels";
import { desktopInvoke } from "../lib/ipc";
import type { Schedule } from "../lib/schedules";
import { LoadError } from "../RecordControls";
import { ModalDialog } from "../components/ModalDialog";
import { CloseIcon } from "../components/icons";
import { useAnnouncement } from "../lib/announce";
import { Popover } from "../Popover";
import { CopyButton } from "../components/CopyPath";
import {
  readPreference,
  removePreference,
  writePreference,
} from "../lib/preferences";
import {
  buildRawScheduleIcs,
  suggestedIcsFileName,
} from "../lib/calendarExport";
import { useCalendarSave, useShiftQr } from "./useCalendarSave";
import { QrCodeGraphic } from "./PhoneCalendarPanel";

const NOTIFIED_STORE_KEY = "shifthappens.notifiedMap";
const MAX_NOTIFIED_ENTRIES = 25;

interface NotifiedRecord {
  readonly key: string;
  readonly entries: [string, string][];
}

function readNotifiedStore(): NotifiedRecord[] {
  try {
    const parsed: unknown = JSON.parse(
      readPreference(NOTIFIED_STORE_KEY) ?? "[]",
    );
    return Array.isArray(parsed) ? (parsed as NotifiedRecord[]) : [];
  } catch {
    return [];
  }
}

/** Reads notified state from bounded LRU storage (migrating any legacy key). */
function readNotified(key: string): Map<string, string> {
  const store = readNotifiedStore();
  const found = store.find((item) => item.key === key);
  if (found) return new Map(found.entries);
  const legacyKey = `shifthappens.notified.${key}`;
  const legacy = readPreference(legacyKey);
  if (legacy) {
    removePreference(legacyKey);
    try {
      const entries = JSON.parse(legacy) as [string, string][];
      writeNotified(key, new Map(entries));
      return new Map(entries);
    } catch {
      return new Map();
    }
  }
  return new Map();
}

function writeNotified(key: string, map: Map<string, string>) {
  const rest = readNotifiedStore().filter((item) => item.key !== key);
  if (map.size > 0) rest.unshift({ key, entries: [...map] });
  writePreference(
    NOTIFIED_STORE_KEY,
    JSON.stringify(rest.slice(0, MAX_NOTIFIED_ENTRIES)),
  );
}

interface ShiftChange {
  assignment_id: string;
  shift_position_id: string | null;
  slot_group?: [string, string];
  employee_id: string | null;
  employee_name: string | null;
  current_name: string | null;
  current_id: string | null;
  actual_start_datetime: string;
  actual_end_datetime: string;
  position: string;
  position_title?: string;
  position_before?: string;
  position_after?: string;
  /** A shift added to, or removed from, the schedule since the baseline. */
  change?: "added" | "removed";
}

interface DisplayShift extends ShiftChange {
  interval: string;
}

function calendarChange(shift: ShiftChange) {
  return {
    assignmentId: shift.assignment_id,
    summary: shift.position,
    start: shift.actual_start_datetime,
    end: shift.actual_end_datetime,
  };
}

interface RosterReport {
  current_date: string | null;
  published_on: string | null;
  final_revision: number | null;
  changes: ShiftChange[];
  label_changes: { before: string; after: string; employee_id: string }[];
  position_changes: [string, string][] | null;
}

/** What a group's message lists, without ids that change when a shift moves
    between numbered slots or is removed and added back. */
function shiftList(rows: ShiftChange[]) {
  return rows
    .map((row) =>
      JSON.stringify([
        row.actual_start_datetime,
        row.actual_end_datetime,
        row.position,
        ...(row.change ? [row.shift_position_id] : []),
      ]),
    )
    .sort();
}

function summarize(
  changes: ShiftChange[],
  label_changes: RosterReport["label_changes"],
  position_changes: RosterReport["position_changes"],
  final_revision: number,
  scheduleName: string,
) {
  // A person (or an opening) can move between numbered slots without
  // changing the staff roster, and an extra shift that is removed and added
  // back gets a new id. Match each previous slot at most once.
  const retainedBefore = new Set<ShiftChange>();
  const retainedAfter = new Set<ShiftChange>();
  const positionChanges = new Map<string, [string, string]>();
  function recordPosition(before: string, after: string) {
    if (before !== after)
      positionChanges.set(JSON.stringify([before, after]), [before, after]);
  }
  for (const [before, after] of position_changes ?? [])
    recordPosition(before, after);
  function labelKey({
    employee_id,
    before,
    after,
  }: RosterReport["label_changes"][number]) {
    return JSON.stringify([employee_id, before, after]);
  }
  const labels = new Map(
    label_changes.map((change) => [labelKey(change), change]),
  );
  let readded = 0;
  function matchSlots(matchPositionLabel: boolean) {
    const previousSlots = new Map<string, ShiftChange[]>();
    function slotKey(row: ShiftChange, id: string | null, printed?: string) {
      return JSON.stringify([
        row.slot_group,
        row.actual_start_datetime,
        row.actual_end_datetime,
        row.shift_position_id,
        id,
        // Numbered slots on a coverage line are interchangeable even if
        // their printed label changed when an extra was added or removed.
        matchPositionLabel && !row.slot_group
          ? (printed ?? row.position)
          : null,
      ]);
    }
    let removed = 0;
    for (const row of changes) {
      if (!row.slot_group && row.change !== "removed") continue;
      // Earlier removals retained just the label, which may be shared.
      if (row.shift_position_id === null || retainedBefore.has(row)) continue;
      if (row.change === "removed") removed++;
      appendToGroup(
        previousSlots,
        slotKey(row, row.employee_id, row.position_before),
        row,
      );
    }
    for (const row of changes) {
      if (!row.slot_group && row.change !== "added") continue;
      if (retainedAfter.has(row)) continue;
      const previous = previousSlots
        .get(slotKey(row, row.current_id, row.position_after))
        ?.pop();
      if (!previous) continue;
      retainedBefore.add(previous);
      retainedAfter.add(row);
      // The removed and the added shift are two rows for one unchanged shift.
      if (row.change === "added") readded++;
      if (position_changes)
        recordPosition(
          previous.position_before ?? previous.position,
          row.position_after ?? row.position,
        );
      const before = previous.employee_name;
      const after = row.current_name;
      if (row.current_id && before && after && before !== after) {
        const change = { before, after, employee_id: row.current_id };
        labels.set(labelKey(change), change);
      }
    }
    return removed;
  }
  // Match identical labels first. Two otherwise identical openings can have
  // different saved labels for the same position.
  if (matchSlots(true) > readded) matchSlots(false);
  // Assignments retain their display names when a profile is renamed.
  // Keep every printed name on each side, grouped by the same identity.
  interface Changes {
    previous: Set<string>;
    current: Set<string>;
    removed: DisplayShift[];
    added: DisplayShift[];
  }
  const groups = new Map<string | null, Changes>();
  function person(id: string | null): Changes {
    let group = groups.get(id);
    if (!group) {
      group = {
        previous: new Set(),
        current: new Set(),
        removed: [],
        added: [],
      };
      groups.set(id, group);
    }
    return group;
  }
  let newlyOpen = 0,
    filled = 0;
  for (const change of changes) {
    // An added shift had no one before, a removed one has no one now.
    const lost = change.change !== "added" && !retainedBefore.has(change);
    const gained = change.change !== "removed" && !retainedAfter.has(change);
    if (!lost && !gained) continue;
    // Use the same interval in the table, messages and phone preview.
    const row = { ...change, interval: displayShiftInterval(change) };
    if (lost) {
      if (row.employee_id) {
        const group = person(row.employee_id);
        if (row.employee_name) group.previous.add(row.employee_name);
        group.removed.push(row);
      } else if (row.change === "removed") person(null).removed.push(row);
      else filled++;
    }
    if (!gained) continue;
    if (row.current_id) {
      const name = row.current_name;
      const group = person(row.current_id);
      if (name) group.current.add(name);
      group.added.push(row);
    } else {
      newlyOpen++;
      person(null).added.push(row);
    }
  }
  // The same printed name can move between people across two rosters, even
  // when it only occurs once in each. Never merge those rows by name.
  const owners = new Map<string, string>();
  let reusedName = false;
  function recordOwner(name: string, id: string) {
    const key = staffNameKey(name);
    if (owners.has(key) && owners.get(key) !== id) reusedName = true;
    owners.set(key, id);
  }
  // A retained employee can inherit another person's printed number even
  // if none of their shifts changed hands.
  for (const { before, after, employee_id } of labels.values()) {
    recordOwner(before, employee_id);
    recordOwner(after, employee_id);
  }
  const report = Array.from(groups, ([id, group]) => {
    const { previous, current, removed, added } = group;
    if (id)
      for (const name of new Set([...previous, ...current]))
        recordOwner(name, id);
    const previousLabel = [...previous].sort().join(" / ");
    const label = id
      ? [...current].sort().join(" / ") || previousLabel || "Employee"
      : removed.length
        ? "Open shifts"
        : "Newly open shifts";
    const told = JSON.stringify([
      final_revision,
      shiftList(removed),
      shiftList(added),
    ]);

    const message = id
      ? [
          `Hi ${label}, schedule update for ${scheduleName}:`,
          ...removed.map((r) => `  Removed: ${r.interval} (${r.position})`),
          ...added.map((a) => `  Added: ${a.interval} (${a.position})`),
          "Please reply to confirm you received this update.",
        ].join("\n")
      : "";
    return { id, label, previousLabel, removed, added, told, message };
  });
  return {
    changed: changes.length - retainedBefore.size - readded,
    labelChanges: [...labels.values()],
    positionChanges: position_changes ? [...positionChanges.values()] : null,
    reusedName,
    newlyOpen,
    filled,
    groups: report.sort((x, y) =>
      x.id === null ? -1 : y.id === null ? 1 : x.label.localeCompare(y.label),
    ),
  };
}
function shifts(rows: DisplayShift[], kind: "removed" | "added") {
  return rows.length
    ? rows.map((row) => (
        <div key={row.assignment_id} className={`change-pill is-${kind}`}>
          <span className="change-pill-sign" aria-hidden="true">
            {kind === "removed" ? "−" : "+"}
          </span>
          <span>
            {row.interval} ·{" "}
            <strong title={row.position_title}>{row.position}</strong>
            {row.change === "added"
              ? " · added shift"
              : row.change === "removed"
                ? " · shift removed"
                : ""}
          </span>
        </div>
      ))
    : "—";
}

export function RosterChanges({
  source,
  schedule,
  onManagePublication,
  onClose,
}: {
  source: "published" | "final";
  schedule: Schedule;
  onManagePublication?: (() => void) | undefined;
  onClose: () => void;
}) {
  const [activeSource, setActiveSource] = useState<"published" | "final">(
    source,
  );
  const [viewMode, setViewMode] = useState<"notify" | "print">("notify");
  const [qrOpenId, setQrOpenId] = useState<string | null>(null);
  const [qrShiftIndex, setQrShiftIndex] = useState(0);
  const notifiedKey = `${activeSource}.${schedule.id}`;
  const [notified, setNotified] = useState(() => readNotified(notifiedKey));
  const [loadedNotifiedKey, setLoadedNotifiedKey] = useState(notifiedKey);
  if (loadedNotifiedKey !== notifiedKey) {
    setLoadedNotifiedKey(notifiedKey);
    setNotified(readNotified(notifiedKey));
  }
  const published = activeSource === "published";
  const result = useCommandQuery(
    JSON.stringify([activeSource, schedule.id, schedule.revision]),
    () =>
      desktopInvoke<RosterReport>(
        published ? "get_published_changes" : "get_reopened_roster",
        { request: { id: schedule.id, expected_revision: schedule.revision } },
      ),
  );
  const data = result.currentData;
  const revision = data?.final_revision;
  const changes = data?.changes;
  const labels = data?.label_changes;
  const positions = data?.position_changes ?? null;
  const report = useMemo(
    () =>
      revision && changes && labels
        ? summarize(changes, labels, positions, revision, schedule.name)
        : null,
    [changes, labels, positions, revision, schedule.name],
  );
  const ready = !!report;
  const comparisonStale = result.stale || result.loading || !ready;
  const {
    saveCalendar,
    saving,
    hasConfirmation,
    feedback,
    confirmation,
    target,
    selectTarget,
  } = useCalendarSave({
    stale: comparisonStale,
    source: report,
    busy: false,
  });
  const busy = saving || hasConfirmation;
  const staffGroups = useMemo(
    () => report?.groups.filter((g) => g.id !== null) ?? [],
    [report],
  );
  const added = qrOpenId
    ? staffGroups.find((group) => group.id === qrOpenId)?.added
    : undefined;
  const shift = added?.[qrShiftIndex] ?? added?.at(-1);
  const {
    qr,
    message: qrMessage,
    timeHint,
  } = useShiftQr(shift ? calendarChange(shift) : null, target);
  const notifiedCount = staffGroups.filter(
    (g) => g.id !== null && notified.get(g.id) === g.told,
  ).length;

  // A mark holds only while the person's changes are the ones they were told
  // about. Keep the preference write out of the state updater, which must
  // stay pure.
  function toggleNotified(id: string, told: string) {
    const next = new Map(notified);
    if (next.get(id) === told) next.delete(id);
    else next.set(id, told);
    writeNotified(notifiedKey, next);
    setNotified(next);
  }

  function markAllNotified(done: boolean) {
    const next = new Map(notified);
    for (const g of staffGroups) {
      if (!g.id) continue;
      if (done) next.set(g.id, g.told);
      else next.delete(g.id);
    }
    writeNotified(notifiedKey, next);
    setNotified(next);
  }

  function exportStaffAddedIcs(
    label: string,
    added: ShiftChange[],
    removed: ShiftChange[],
  ) {
    if (comparisonStale) return;
    const suffix = " (Updated shifts)";
    const filename = suggestedIcsFileName(schedule.name, label, suffix);
    return saveCalendar(
      filename,
      () =>
        buildRawScheduleIcs({
          scheduleName: schedule.name,
          calendarName: schedule.name,
          personName: label,
          target,
          sequence: Math.max(1, schedule.revision),
          events: added,
          removedEvents: removed,
          toShift: calendarChange,
        }),
      label,
    );
  }

  const allMessagesText = useMemo(
    () => staffGroups.map((g) => g.message).join("\n\n---\n\n"),
    [staffGroups],
  );

  const baseline = published ? "publication" : "last final";
  const canRecord =
    published && schedule.status === "final" && !schedule.archived_at;
  useAnnouncement(result.loading ? "Comparing assignments…" : null);
  return (
    <ModalDialog
      portal
      className="print-dialog"
      aria-labelledby="change-title"
      busy={busy}
      onClose={onClose}
    >
      {confirmation}
      <div className="print-dialog-bar">
        <div className="cluster">
          <h2 id="change-title">Roster changes</h2>
          <div
            className="segmented"
            role="group"
            aria-label="Compare changes against"
          >
            <button
              type="button"
              disabled={busy}
              aria-pressed={activeSource === "published"}
              onClick={() => {
                setQrOpenId(null);
                setActiveSource("published");
              }}
            >
              Since publication
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={activeSource === "final"}
              onClick={() => {
                setQrOpenId(null);
                setActiveSource("final");
              }}
            >
              Since last final
            </button>
          </div>
          {report && report.changed > 0 && (
            <div className="segmented" role="group" aria-label="Changes view">
              <button
                type="button"
                aria-pressed={viewMode === "notify"}
                onClick={() => setViewMode("notify")}
              >
                Notify staff
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "print"}
                onClick={() => {
                  setQrOpenId(null);
                  setViewMode("print");
                }}
              >
                Print sheet
              </button>
            </div>
          )}
        </div>
        <div className="cluster">
          {canRecord && onManagePublication && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={busy}
              onClick={onManagePublication}
            >
              {schedule.published_on
                ? "Edit publication date…"
                : "Record publication…"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!ready || busy}
            onClick={() => window.print()}
          >
            Print changes…
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet modal-close-btn"
            aria-label="Close (Esc)"
            title="Close (Esc)"
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>
      {feedback && (
        <div className="change-feedback export-controls">{feedback}</div>
      )}
      <div className="print-dialog-body">
        {result.loading ? (
          <p className="status-line">Comparing assignments…</p>
        ) : result.error ? (
          <LoadError message={result.error} onRetry={result.reload} />
        ) : !report ? (
          <div className="notice notice-info cluster">
            <p>
              {published
                ? "No staff publication was recorded for this schedule. Record a publication date on an active final to track changes."
                : "No earlier final roster was captured. Reopening a final schedule saves its assignments for comparison."}
            </p>
            {canRecord && onManagePublication && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onManagePublication}
              >
                Record publication…
              </button>
            )}
          </div>
        ) : (
          <>
            {report.changed > 0 && viewMode === "notify" && (
              <div className="change-summary-line export-controls">
                <span>
                  <strong>{staffGroups.length}</strong> staff affected ·{" "}
                  <strong>{report.changed}</strong> changed slots
                  {report.newlyOpen > 0 && (
                    <>
                      {" · "}
                      <span className="is-warn-text">
                        {report.newlyOpen} newly open
                      </span>
                    </>
                  )}
                  {report.filled > 0 && <> · {report.filled} filled</>}
                  {staffGroups.length > 0 && (
                    <>
                      {" · "}
                      <strong>
                        {notifiedCount}/{staffGroups.length}
                      </strong>{" "}
                      notified
                    </>
                  )}
                </span>
                {staffGroups.length > 0 && (
                  <div className="cluster">
                    <CopyButton
                      text={allMessagesText}
                      label={`Copy all (${staffGroups.length})`}
                      copied="All messages copied"
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        markAllNotified(notifiedCount < staffGroups.length)
                      }
                    >
                      {notifiedCount < staffGroups.length
                        ? "Mark all notified"
                        : "Clear notified"}
                    </button>
                  </div>
                )}
              </div>
            )}
            <article className="roster-change-sheet">
              <header className="schedule-print-header">
                <h2>
                  {schedule.name} · Changes since {baseline}
                </h2>
                <p>
                  {rangeWithYear(schedule.start_date, schedule.end_date)}
                  {published && data?.published_on && (
                    <> · Published {displayLocalDate(data.published_on)}</>
                  )}
                </p>
                {report.reusedName && (
                  <p>
                    Different people share a name across these rosters. Confirm
                    each change with the staff involved before sharing.
                  </p>
                )}
              </header>
              {!!report.labelChanges.length && (
                <section>
                  <h3>Printed names on shifts kept by the same person</h3>
                  {report.labelChanges.map(({ before, after, employee_id }) => (
                    <p key={JSON.stringify([employee_id, before, after])}>
                      {before} → {after}
                    </p>
                  ))}
                </section>
              )}
              {report.positionChanges === null ? (
                <p>
                  An earlier version saved only the label of a removed extra
                  shift. This report keeps that removal separate and can’t
                  verify the original position labels.
                </p>
              ) : (
                !!report.positionChanges.length && (
                  <section>
                    <h3>Position labels on unchanged shifts</h3>
                    {report.positionChanges.map(([before, after]) => (
                      <p key={JSON.stringify([before, after])}>
                        {before} → {after}
                      </p>
                    ))}
                  </section>
                )
              )}
              {report.changed === 0 ? (
                <p>
                  Assignments match the{" "}
                  {published ? "published roster" : "earlier final roster"}.
                </p>
              ) : (
                <div
                  className="print-table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label="Changes by staff member"
                >
                  <table className="schedule-print-table change-sheet">
                    <thead>
                      <tr>
                        <th scope="col">Staff</th>
                        <th scope="col">Removed since {baseline}</th>
                        <th scope="col">Added to current roster</th>
                        {viewMode === "notify" && (
                          <th scope="col" className="export-controls">
                            Dispatch
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {report.groups.map((g) => {
                        const key = g.id ?? "open";
                        const isNotified =
                          g.id !== null && notified.get(g.id) === g.told;
                        const qrOpen =
                          viewMode === "notify" &&
                          g.id !== null &&
                          qrOpenId === g.id &&
                          g.added.length > 0;
                        const idx = qrOpen
                          ? Math.min(qrShiftIndex, g.added.length - 1)
                          : 0;
                        const currentShift = qrOpen ? g.added[idx]! : null;
                        return (
                          <Fragment key={key}>
                            <tr
                              className={
                                viewMode === "notify" && isNotified
                                  ? "is-notified"
                                  : undefined
                              }
                            >
                              <th scope="row">
                                {g.previousLabel &&
                                  g.previousLabel !== g.label && (
                                    <>{g.previousLabel} → </>
                                  )}
                                {g.label}
                              </th>
                              <td>{shifts(g.removed, "removed")}</td>
                              <td>{shifts(g.added, "added")}</td>
                              {viewMode === "notify" && (
                                <td className="export-controls">
                                  {/* Messages and notices go to staff, not to the open shifts row. */}
                                  {g.id !== null && (
                                    <div className="change-dispatch-cell">
                                      <CopyButton
                                        text={g.message}
                                        label="Copy message"
                                        copied="Copied"
                                      />
                                      <label className="change-notified-check">
                                        <input
                                          type="checkbox"
                                          checked={isNotified}
                                          onChange={() =>
                                            toggleNotified(g.id!, g.told)
                                          }
                                        />
                                        Notified
                                      </label>
                                      {(g.added.length > 0 ||
                                        g.removed.length > 0) && (
                                        <Popover
                                          className="btn btn-sm btn-quiet"
                                          align="right"
                                          label="Calendar…"
                                          panelLabel={`Calendar options for ${g.label}`}
                                          panelClassName="menu"
                                          disabled={busy}
                                        >
                                          {g.added.length > 0 && (
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="menu-item"
                                              onClick={() => {
                                                setQrShiftIndex(0);
                                                setQrOpenId((cur) =>
                                                  cur === g.id ? null : g.id!,
                                                );
                                              }}
                                            >
                                              {qrOpen
                                                ? "Hide phone QR"
                                                : `Show phone QR${g.added.length > 1 ? ` (${g.added.length})` : ""}`}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            role="menuitem"
                                            className="menu-item"
                                            onClick={() =>
                                              void exportStaffAddedIcs(
                                                g.label,
                                                g.added,
                                                g.removed,
                                              )
                                            }
                                          >
                                            Save .ics (
                                            {target === "apple"
                                              ? "Apple"
                                              : "Google / Outlook"}
                                            )
                                          </button>
                                          <hr className="menu-sep" />
                                          <button
                                            type="button"
                                            role="menuitem"
                                            className="menu-item"
                                            title={timeHint}
                                            onClick={() =>
                                              selectTarget(
                                                target === "apple"
                                                  ? "standard"
                                                  : "apple",
                                              )
                                            }
                                          >
                                            Switch format to{" "}
                                            {target === "apple"
                                              ? "Google & Outlook"
                                              : "Apple Calendar"}
                                          </button>
                                        </Popover>
                                      )}
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                            {qrOpen && currentShift && (
                              <tr className="change-qr-row export-controls">
                                <td colSpan={4}>
                                  <div className="change-qr-slip">
                                    <div className="cluster">
                                      <strong className="change-qr-head">
                                        Phone calendar QR for {g.label}
                                        {g.added.length > 1
                                          ? ` (${idx + 1} of ${g.added.length})`
                                          : ""}
                                      </strong>
                                      {g.added.length > 1 && (
                                        <div
                                          className="cluster"
                                          style={{ gap: 6 }}
                                        >
                                          <button
                                            type="button"
                                            className="btn btn-sm"
                                            disabled={idx === 0}
                                            onClick={() =>
                                              setQrShiftIndex((i) =>
                                                Math.max(0, i - 1),
                                              )
                                            }
                                          >
                                            ‹ Prev shift
                                          </button>
                                          <button
                                            type="button"
                                            className="btn btn-sm"
                                            disabled={idx >= g.added.length - 1}
                                            onClick={() =>
                                              setQrShiftIndex((i) =>
                                                Math.min(
                                                  g.added.length - 1,
                                                  i + 1,
                                                ),
                                              )
                                            }
                                          >
                                            Next shift ›
                                          </button>
                                        </div>
                                      )}
                                      <button
                                        type="button"
                                        className="btn btn-sm push"
                                        onClick={() => setQrOpenId(null)}
                                      >
                                        Close QR
                                      </button>
                                    </div>
                                    <div className="change-qr-body">
                                      {qr && (
                                        <div className="phone-cal-qr-box">
                                          <QrCodeGraphic
                                            size={168}
                                            qr={qr}
                                            label={`Calendar QR for ${g.label} ${currentShift.position_title ?? currentShift.position}`}
                                          />
                                        </div>
                                      )}
                                      <div className="change-qr-meta">
                                        <strong
                                          title={currentShift.position_title}
                                        >
                                          {currentShift.position}
                                        </strong>
                                        <span>{currentShift.interval}</span>
                                        <small>
                                          {!qr
                                            ? qrMessage
                                            : target === "apple"
                                              ? "Scan with iPhone Camera to add to Apple Calendar."
                                              : "Scan with phone camera to add to Google or Outlook Calendar."}
                                        </small>
                                      </div>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          </>
        )}
      </div>
    </ModalDialog>
  );
}
