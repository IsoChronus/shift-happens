import { formatLocalTimestamp } from "../lib/fileDetails";
import { Activity, Fragment, useMemo, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useRecordChanges } from "../hooks/useOtherScreenChanges";
import { useReviewPages } from "../hooks/useReviewPages";
import { useAnnouncement } from "../lib/announce";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { DirtySwitchDialog, HowItWorks } from "../RecordControls";
import { desktopInvoke } from "../lib/ipc";
import { listEmployees, employmentLabels } from "../lib/employees";
import { durationClock, formatHours } from "../lib/duration";
import { staffLabels, type NameSnapshot } from "../lib/staffLabels";
import {
  listSchedules,
  planChoiceDetails,
  type Schedule,
} from "../lib/schedules";
import { isWeekendOperationalDate, shiftShare } from "../lib/schedulingPolicy";
import {
  displayLocalDate,
  localDateOrdinal,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { CoverageHistory, type CoverageReport } from "./CoverageHistory";
import { Publication } from "./Publication";
import { ReviewDialog } from "./ReviewDialog";
import { buildSafeCsv } from "../lib/calendarExport";
import { useHistoryCsv } from "./useHistoryCsv";
import { toggleLighterLoad, useLighterLoadIds } from "../lib/lighterLoad";
import { planLabel } from "../year/yearPlan";

interface DailyWork {
  employee_id: string;
  name: string | null;
  date: string;
  minutes: number;
  shifts: number;
  nights: number;
  holidays: number;
}
type Sort =
  | "name"
  | "minutes"
  | "shifts"
  | "nights"
  | "weekends"
  | "holidays"
  | "nightShare"
  | "weekendShare";

type WindowPreset = "4w" | "8w" | "12w" | "custom";
type AnalyticsTab = "fairness" | "coverage" | "publications";

const WINDOW_PRESETS: readonly {
  id: WindowPreset;
  label: string;
  days: number | null;
}[] = [
  { id: "4w", label: "4w", days: 28 },
  { id: "8w", label: "8w", days: 56 },
  { id: "12w", label: "12w", days: 84 },
  { id: "custom", label: "Custom", days: null },
];

/** Matches HISTORY_DAY_LIMIT in roster_review.rs. */
const MAX_HISTORY_DAYS = 366;
/** The 8-week preset's start, used when switching to a custom range. */
const DEFAULT_START_OFFSET = -55;

interface DateCount {
  date: string;
  count: number;
}

/** Earliest first. Sorted before formatting: as text, Apr is before Jan. */
function dateLabels(dates: readonly DateCount[]) {
  return [...dates]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ date, count }) => {
      const formatted = displayLocalDate(date);
      return count > 1 ? `${formatted} × ${count}` : formatted;
    });
}

function ShareMetric({
  count,
  total,
  barTone,
}: {
  count: number;
  total: number;
  barTone: "night" | "weekend";
}) {
  if (!total) return <span className="muted">—</span>;
  const pct = (count * 100) / total;
  return (
    <span className="hist-share-cell">
      <span className="hist-share-track" aria-hidden="true">
        <span
          className={`hist-share-bar is-${barTone}${pct >= 50 ? " is-high" : ""}`}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="display">
        {count}/{total} <strong>{shiftShare(count, total)}</strong>
      </span>
    </span>
  );
}

function MissingDates({ gaps }: { gaps: readonly string[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Missing dates ({gaps.length})</summary>
      {expanded && (
        <p className="muted">{gaps.map(displayLocalDate).join(", ")}</p>
      )}
    </details>
  );
}

export function FairnessHistory({
  onClose,
  initialEnd,
  schedules,
  mode,
}: {
  mode: "history" | "coverage";
  onClose: (publicationChanged: boolean) => void;
  initialEnd?: string | undefined;
  schedules?: readonly Schedule[] | undefined;
}) {
  const [listedFinals] = useState(() =>
    schedules?.filter((plan) => plan.status === "final"),
  );
  const plans = useCommandQuery(listedFinals ? null : "finals", () =>
    listSchedules("all_finals"),
  );
  const dates = useDraftSwitch();
  useWindowDraft(dates.dirty, "publication dates", "dialog");
  const [saving, setSaving] = useState(0);
  const [activeTab, setActiveTab] = useState<AnalyticsTab>(
    mode === "coverage" ? "coverage" : "fairness",
  );
  const finals = listedFinals ?? plans.data ?? [];
  const latest = finals.find((plan) => !plan.archived_at) ?? finals[0];
  const [publicationChanged, setPublicationChanged] = useState(false);
  const dirtyPlans = useRef(new Set<string>());
  function markDate(id: string, dirty: boolean) {
    if (dirty) dirtyPlans.current.add(id);
    else dirtyPlans.current.delete(id);
    dates.setDirty(dirtyPlans.current.size > 0);
  }
  function changeReport(action: () => void) {
    dates.change(() => {
      dirtyPlans.current.clear();
      dates.setDirty(false);
      action();
    });
  }
  const handleClose = () => dates.change(() => onClose(publicationChanged));
  useAnnouncement(plans.loading ? "Finding final schedules…" : null);
  useAnnouncement(plans.loading ? null : plans.error, "assertive");
  return (
    <ReviewDialog
      title="History & analytics"
      subtitle="Review finalized schedules across any window up to 1 year"
      busy={saving > 0}
      onClose={handleClose}
      footer={
        <div className="review-footer-bar">
          <span className="fine-print">
            Totals use finalized schedules. Publication dates and reminders save
            immediately.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={saving > 0}
            onClick={handleClose}
          >
            Close
          </button>
        </div>
      }
    >
      <div className="segmented" role="tablist" aria-label="Analytics sections">
        {(
          [
            ["fairness", "Fairness"],
            ["coverage", "Coverage"],
            ["publications", "Publications"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            disabled={saving > 0}
            onClick={() => setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {dates.pending && (
        <DirtySwitchDialog
          subject="publication dates"
          onCancel={dates.cancel}
          onDiscard={dates.discard}
        />
      )}
      {plans.loading ? (
        <p>Finding final schedules…</p>
      ) : plans.error ? (
        <p className="notice notice-error">{plans.error}</p>
      ) : !latest ? (
        <p>Finalize a schedule to review staffing across rosters.</p>
      ) : (
        <History
          activeTab={activeTab}
          changeReport={changeReport}
          markDate={markDate}
          onPublicationSaved={() => setPublicationChanged(true)}
          saving={saving > 0}
          onBusy={(busy) => setSaving((n) => n + (busy ? 1 : -1))}
          plans={finals}
          initialEnd={initialEnd || latest.end_date}
        />
      )}
    </ReviewDialog>
  );
}

function History({
  plans,
  initialEnd,
  activeTab,
  changeReport,
  markDate,
  onPublicationSaved,
  saving,
  onBusy,
}: {
  activeTab: AnalyticsTab;
  plans: readonly Schedule[];
  initialEnd: string;
  changeReport: (action: () => void) => void;
  markDate: (id: string, dirty: boolean) => void;
  onPublicationSaved: () => void;
  saving: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const today = useLocalToday();
  const [preset, setPreset] = useState<WindowPreset>("8w");
  const [end, setEnd] = useState(initialEnd);
  const [customStart, setCustomStart] = useState(
    () => moveDate(initialEnd, DEFAULT_START_OFFSET) || initialEnd,
  );
  const [sort, setSort] = useState<Sort>("minutes");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [peer, setPeer] = useState("all");
  const [page, setPage] = useState(0);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);
  const table = useRef<HTMLDivElement>(null);
  // Track explicit user overrides per roster ID so minor window nudges preserve fixes.
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>(
    {},
  );
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [datesTouched, setDatesTouched] = useState(false);
  const lighterIds = useLighterLoadIds();

  function changeWindow(change: () => void) {
    changeReport(() => {
      setPage(0);
      change();
    });
  }

  function buildCsv() {
    return buildSafeCsv(
      [
        "Employee",
        "Group",
        "Paid Hours",
        "Shifts",
        "Nights",
        "Night Share",
        "Weekends",
        "Weekend Share",
        "Holidays",
        "Fewer Next Time",
        "Paid Minutes",
        "Paid (H:MM)",
      ],
      rows.map((r) => [
        r.name,
        r.employee ? employmentLabels[r.employee.employment_type] : "Inactive",
        Number((r.minutes / 60).toFixed(2)),
        r.shifts,
        r.nights,
        shiftShare(r.nights, r.shifts),
        r.weekends,
        shiftShare(r.weekends, r.shifts),
        r.holidays,
        lighterIds.has(r.id) ? "Yes" : "No",
        r.minutes,
        durationClock(r.minutes),
      ]),
    );
  }
  const details = useMemo(() => planChoiceDetails(plans), [plans]);
  const presetDays = WINDOW_PRESETS.find((w) => w.id === preset)?.days ?? null;

  const { start, available, dates, dayIndex, rangeError } = useMemo(() => {
    const startDate =
      preset === "custom"
        ? customStart
        : presetDays
          ? moveDate(end, -(presetDays - 1))
          : "";
    const invalid = (rangeError: string, start = startDate) => ({
      start,
      available: [] as Schedule[],
      dates: [] as string[],
      dayIndex: new Map<string, number>(),
      rangeError,
    });
    const parsedStart = parseLocalDate(startDate);
    const parsedEnd = parseLocalDate(end);
    if (!parsedStart.ok || !parsedEnd.ok)
      return invalid("Choose valid start and end dates.", "");
    const span =
      localDateOrdinal(parsedEnd.value) -
      localDateOrdinal(parsedStart.value) +
      1;
    if (span <= 0)
      return invalid("End date must be on or after the start date.");
    if (span > MAX_HISTORY_DAYS)
      return invalid(
        `Choose a range of at most ${MAX_HISTORY_DAYS} days (1 year).`,
      );
    const dates = Array.from({ length: span }, (_, i) =>
      moveDate(startDate, i),
    );
    return {
      start: startDate,
      available: plans.filter(
        (p) => p.start_date <= end && p.end_date >= startDate,
      ),
      dates,
      dayIndex: new Map(dates.map((date, i) => [date, i])),
      rangeError: "",
    };
  }, [plans, end, preset, presetDays, customStart]);

  const { selected, conflictingIds, duplicate, gaps, request } = useMemo(() => {
    const selected = available.filter((p) => {
      const explicit = overrides[p.id];
      return explicit !== undefined ? explicit : !p.archived_at;
    });
    const changes = new Int32Array(dates.length + 1);
    const schedules = selected.map((p) => {
      const first = dayIndex.get(p.start_date) ?? 0;
      const after = (dayIndex.get(p.end_date) ?? dates.length - 1) + 1;
      changes[first]!++;
      changes[after]!--;
      return { id: p.id, expected_revision: p.revision };
    });
    let count = 0;
    let duplicate: string | undefined;
    const gaps: string[] = [];
    for (const [i, day] of dates.entries()) {
      count += changes[i]!;
      if (!count) gaps.push(day);
      if (count > 1) duplicate ??= day;
    }
    const conflictingIds = new Set<string>();
    if (duplicate) {
      for (let i = 0; i < selected.length; i++) {
        const a = selected[i]!;
        for (let j = i + 1; j < selected.length; j++) {
          const b = selected[j]!;
          const overlapStart =
            a.start_date > b.start_date ? a.start_date : b.start_date;
          const overlapEnd = a.end_date < b.end_date ? a.end_date : b.end_date;
          if (
            overlapStart <= overlapEnd &&
            overlapStart <= end &&
            overlapEnd >= start
          ) {
            conflictingIds.add(a.id);
            conflictingIds.add(b.id);
          }
        }
      }
    }
    return {
      selected,
      conflictingIds,
      duplicate,
      gaps,
      request: { schedules, start, end },
    };
  }, [available, overrides, dates, dayIndex, start, end]);

  function keepNewestNonOverlapping() {
    // Only resolve overlaps among currently selected schedules; preserve
    // unselected schedules and manually selected schedules on unrelated dates.
    const conflictingSelected = selected
      .filter((plan) => conflictingIds.has(plan.id))
      .sort((a, b) => {
        const archDiff =
          Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at));
        if (archDiff !== 0) return archDiff;
        return (
          b.updated_at.localeCompare(a.updated_at) ||
          b.created_at.localeCompare(a.created_at) ||
          b.id.localeCompare(a.id)
        );
      });
    const kept: Schedule[] = [];
    const nextOverrides: Record<string, boolean> = { ...overrides };
    for (const plan of conflictingSelected) {
      const clippedStart = plan.start_date < start ? start : plan.start_date;
      const clippedEnd = plan.end_date > end ? end : plan.end_date;
      const overlaps = kept.some((existing) => {
        const es = existing.start_date < start ? start : existing.start_date;
        const ee = existing.end_date > end ? end : existing.end_date;
        return clippedStart <= ee && clippedEnd >= es;
      });
      if (!overlaps) {
        kept.push(plan);
        nextOverrides[plan.id] = true;
      } else {
        nextOverrides[plan.id] = false;
      }
    }
    changeWindow(() => setOverrides(nextOverrides));
  }

  const ready = !rangeError && selected.length > 0 && !duplicate;
  const reportKey = useMemo(
    () => (ready ? JSON.stringify(request) : null),
    [ready, request],
  );
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const needFairness = activeTab === "fairness";
  const needCoverage = activeTab === "coverage" || activeTab === "publications";
  const keepFairness =
    needFairness || (reportKey !== null && loadedKey === reportKey);
  const work = useCommandQuery(
    keepFairness ? reportKey : null,
    () => desktopInvoke<DailyWork[]>("get_fairness_history", { request }),
    250,
  );
  const staff = useCommandQuery(keepFairness ? "staff" : null, () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const completed = work.currentData && staff.currentData ? reportKey : null;
  if (loadedKey !== completed) setLoadedKey(completed);
  const [coverageKey, setCoverageKey] = useState<string | null>(null);
  const report = useCommandQuery(
    needCoverage || coverageKey === reportKey ? reportKey : null,
    () => desktopInvoke<CoverageReport>("get_coverage_history", { request }),
    250,
  );
  const [seenReport, setSeenReport] = useState(report.currentData);
  if (seenReport !== report.currentData) {
    setSeenReport(report.currentData);
    setCoverageKey(report.currentData ? reportKey : null);
  }
  useRecordChanges((command, fromElsewhere) => {
    const publication = command === "update_roster_publication";
    if (!fromElsewhere && !publication) return;
    setCoverageKey(null);
    if (needCoverage) report.reload();
    if (publication) return;
    if (!needFairness) setLoadedKey(null);
    else {
      work.reload();
      staff.reload();
    }
  });
  const staffTotals = useMemo(() => {
    if (!work.currentData || !staff.currentData) return [];
    const employees = new Map(staff.currentData.map((e) => [e.id, e]));
    const former = "Former employee";
    const historyNames: NameSnapshot[] = [];
    const aliases = new Map<string, Set<string>>();
    for (const { employee_id: id, name } of work.currentData) {
      const display = name ?? former;
      if (employees.get(id)?.display_name === display) continue;
      const seen = aliases.get(id) ?? new Set<string>();
      if (seen.has(display)) continue;
      seen.add(display);
      aliases.set(id, seen);
      historyNames.push({
        assigned_employee_id: id,
        employee_display_name_snapshot: display,
      });
    }
    const names = staffLabels(staff.currentData, historyNames);
    const totals = new Map<
      string,
      {
        id: string;
        name: string;
        minutes: number;
        weekends: number;
        nights: number;
        shifts: number;
        holidays: number;
        nightDates: DateCount[];
        weekendDates: DateCount[];
      }
    >();
    function ensure(id: string, display: string | null) {
      let row = totals.get(id);
      if (row) return row;
      row = {
        id,
        name: names.label(id, display ?? former),
        minutes: 0,
        weekends: 0,
        nights: 0,
        shifts: 0,
        holidays: 0,
        nightDates: [],
        weekendDates: [],
      };
      totals.set(id, row);
      return row;
    }
    for (const e of employees.values()) ensure(e.id, e.display_name);
    const weekends = new Map<string, boolean>();
    for (const d of work.currentData) {
      if (!weekends.has(d.date))
        weekends.set(d.date, isWeekendOperationalDate(d.date));
      const row = ensure(d.employee_id, d.name);
      row.minutes += d.minutes;
      row.shifts += d.shifts;
      row.nights += d.nights;
      row.holidays += d.holidays;
      if (d.nights) row.nightDates.push({ date: d.date, count: d.nights });
      if (weekends.get(d.date)) {
        row.weekends += d.shifts;
        row.weekendDates.push({ date: d.date, count: d.shifts });
      }
    }
    return [...totals.values()].map((r) => ({
      ...r,
      employee: employees.get(r.id),
      nightShare: r.shifts ? r.nights / r.shifts : -1,
      weekendShare: r.shifts ? r.weekends / r.shifts : -1,
    }));
  }, [staff.currentData, work.currentData]);

  const peers = useMemo(
    () =>
      peer === "all"
        ? staffTotals
        : staffTotals.filter(({ employee }) =>
            peer === "night"
              ? employee?.can_work_night_shift
              : peer === "weekend"
                ? employee?.can_work_weekends
                : employee?.employment_type === peer,
          ),
    [staffTotals, peer],
  );
  const rows = useMemo(
    () =>
      [...peers].sort((a, b) => {
        const dir = sortDir === "asc" ? 1 : -1;
        if (sort === "name") return dir * a.name.localeCompare(b.name);
        if (sort === "nightShare" || sort === "weekendShare") {
          const aEmpty = a.shifts === 0;
          const bEmpty = b.shifts === 0;
          if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
        }
        const diff = a[sort] - b[sort];
        return diff !== 0 ? dir * diff : a.name.localeCompare(b.name);
      }),
    [peers, sort, sortDir],
  );
  const csvSource = useMemo(() => ({ rows, lighterIds }), [rows, lighterIds]);
  const csv = useHistoryCsv("Fairness", csvSource, onBusy);
  function showPage(next: number) {
    setPage(next);
    if (table.current) table.current.scrollTop = 0;
  }
  const pages = useReviewPages(rows, page, showPage, "staff", csv.busy);

  const fairnessKpis = useMemo(() => {
    if (!peers.length) return null;
    const totalMins = peers.reduce((n, r) => n + r.minutes, 0);
    const sortedMins = peers.map((r) => r.minutes).sort((a, b) => a - b);
    const mid = Math.floor(sortedMins.length / 2);
    const medianMins =
      sortedMins.length % 2 === 1
        ? sortedMins[mid]!
        : Math.round((sortedMins[mid - 1]! + sortedMins[mid]!) / 2);
    function shareRange(key: "nightShare" | "weekendShare") {
      let low = Infinity;
      let high = -Infinity;
      for (const row of peers) {
        if (!row.shifts) continue;
        low = Math.min(low, row[key]);
        high = Math.max(high, row[key]);
      }
      if (low > high) return "—";
      return `${shiftShare(low, 1)} – ${shiftShare(high, 1)}`;
    }
    return {
      totalMins,
      medianMins,
      nightRange: shareRange("nightShare"),
      wkndRange: shareRange("weekendShare"),
    };
  }, [peers]);

  const error = needFairness ? staff.error || work.error : "";
  const duplicateText = duplicate
    ? `Overlapping final schedules cover ${displayLocalDate(duplicate)}. Deselect one of the conflicting rosters to avoid counting work twice.`
    : null;
  useAnnouncement(datesTouched ? rangeError : null);
  useAnnouncement(duplicateText);
  useAnnouncement(error, "assertive");
  useAnnouncement(
    ready && needFairness && !error && (staff.loading || work.loading)
      ? "Loading daily totals…"
      : null,
  );
  const showSources =
    sourcesOpen ||
    Boolean(duplicate) ||
    available.length === 0 ||
    selected.length === 0;
  const coveredDays = dates.length - gaps.length;

  function selectPreset(next: WindowPreset, days: number | null) {
    const nextStart = days
      ? moveDate(end, 1 - days)
      : start || moveDate(end, DEFAULT_START_OFFSET) || end;
    const apply = () => {
      if (next === "custom") setCustomStart(nextStart);
      setPreset(next);
    };
    if (nextStart === start) apply();
    else changeWindow(apply);
  }

  function adjacentWindow(direction: -1 | 1) {
    if (!dates.length) return null;
    const offset = direction * dates.length;
    const first = moveDate(start, offset);
    const last = moveDate(end, offset);
    return first && last ? { first, last } : null;
  }
  const previous = adjacentWindow(-1);
  const next = adjacentWindow(1);
  function shiftWindow(window: ReturnType<typeof adjacentWindow>) {
    if (!window) return;
    changeWindow(() => {
      if (preset === "custom") setCustomStart(window.first);
      setEnd(window.last);
    });
  }

  function sortHeader(col: Sort, label: string, numeric = false) {
    const active = sort === col;
    const ascending = active ? sortDir === "asc" : col === "name";
    return (
      <th
        scope="col"
        className={numeric ? "num" : undefined}
        aria-sort={active ? (ascending ? "ascending" : "descending") : "none"}
      >
        <button
          type="button"
          className={`table-sort-btn${active ? " is-active" : ""}`}
          disabled={csv.busy}
          onClick={() => {
            showPage(0);
            if (active) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
            else {
              setSort(col);
              setSortDir(col === "name" ? "asc" : "desc");
            }
          }}
        >
          {label}
          {active ? (
            <span aria-hidden="true"> {ascending ? "↑" : "↓"}</span>
          ) : (
            <span className="sort-idle" aria-hidden="true">
              {" "}
              ↕
            </span>
          )}
        </button>
      </th>
    );
  }

  return (
    <>
      <div className="hist-toolbar">
        <div className="hist-toolbar-row">
          <div className="cluster">
            <div className="segmented" role="group" aria-label="History window">
              {WINDOW_PRESETS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  disabled={saving}
                  aria-pressed={preset === w.id}
                  onClick={() => selectPreset(w.id, w.days)}
                >
                  {w.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={saving || !previous}
              aria-label="Previous window"
              onClick={() => shiftWindow(previous)}
            >
              ‹
            </button>
            {preset === "custom" && (
              <label className="hist-inline-date">
                <span>Start</span>
                <input
                  type="date"
                  value={customStart}
                  disabled={saving}
                  onChange={(e) => {
                    const val = e.target.value;
                    changeWindow(() => setCustomStart(val));
                  }}
                  onBlur={() => setDatesTouched(true)}
                />
              </label>
            )}
            <label className="hist-inline-date">
              <span>{preset === "custom" ? "End" : "Ending"}</span>
              <input
                type="date"
                value={end}
                disabled={saving}
                onChange={(e) => {
                  const value = e.target.value;
                  changeWindow(() => setEnd(value));
                }}
                onBlur={() => setDatesTouched(true)}
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={saving || !next}
              aria-label="Next window"
              onClick={() => shiftWindow(next)}
            >
              ›
            </button>
          </div>
          <div className="cluster">
            {!rangeError && (
              <button
                type="button"
                className="btn btn-sm"
                aria-expanded={showSources}
                onClick={() => setSourcesOpen((v) => !v)}
              >
                {selected.length} {selected.length === 1 ? "roster" : "rosters"}{" "}
                ({coveredDays}/{dates.length}d)
                {duplicate ? " · Overlap" : ""} {showSources ? "▴" : "▾"}
              </button>
            )}
            {needFairness && (
              <>
                <select
                  aria-label="Filter staff cohort"
                  className="hist-cohort-select"
                  disabled={csv.busy}
                  value={peer}
                  onChange={(e) => {
                    setPeer(e.target.value);
                    showPage(0);
                  }}
                >
                  <option value="all">All staff</option>
                  <option value="night">Can work nights</option>
                  <option value="weekend">Can work weekends</option>
                  {Object.entries(employmentLabels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!rows.length || csv.busy}
                  onClick={() => void csv.save(start, end, buildCsv)}
                >
                  Export CSV
                </button>
              </>
            )}
          </div>
        </div>
        {needFairness && csv.feedback}
      </div>
      {rangeError && <p className="notice notice-error">{rangeError}</p>}

      {!rangeError && showSources && (
        <fieldset className="review-sources" disabled={saving}>
          <div className="review-sources-head">
            <legend>
              Final rosters in window ({displayLocalDate(start)} –{" "}
              {displayLocalDate(end)}) · {selected.length} selected
            </legend>
            {duplicate && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={keepNewestNonOverlapping}
              >
                Keep newest finals
              </button>
            )}
          </div>
          {available.map((p) => {
            const isChecked =
              overrides[p.id] !== undefined ? overrides[p.id] : !p.archived_at;
            const isConflicting = isChecked && conflictingIds.has(p.id);
            return (
              <label
                key={p.id}
                className={isConflicting ? "is-conflicting" : undefined}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    changeWindow(() => {
                      setOverrides((cur) => ({ ...cur, [p.id]: checked }));
                      setSourcesOpen(true);
                    });
                  }}
                />
                <span>
                  {planLabel(p)}
                  {details.has(p.id) ? ` · ${details.get(p.id)}` : ""} · Updated{" "}
                  {formatLocalTimestamp(p.updated_at)}
                </span>
                {isConflicting && (
                  <span className="tag tag-danger">Overlaps</span>
                )}
              </label>
            );
          })}
          {!available.length && (
            <p>
              No final schedule covers these dates. Choose another date window.
            </p>
          )}
        </fieldset>
      )}

      {!rangeError && available.length > 0 && !selected.length && (
        <p className="summary-line">Select a final roster to view history.</p>
      )}
      {duplicateText && (
        <div className="notice notice-warn cluster">
          <span>{duplicateText}</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={saving}
            onClick={keepNewestNonOverlapping}
          >
            Keep newest finals
          </button>
        </div>
      )}
      {ready && gaps.length > 0 && activeTab !== "publications" && (
        <div className="notice notice-warn">
          <p>
            <strong>Partial history:</strong> {gaps.length} of {dates.length}{" "}
            days are not covered by a selected final roster.
          </p>
          <MissingDates gaps={gaps} />
        </div>
      )}

      {ready && activeTab === "coverage" && (
        <CoverageHistory
          report={report}
          start={start}
          end={end}
          onBusy={onBusy}
        />
      )}

      <Activity mode={activeTab === "publications" ? "visible" : "hidden"}>
        {ready && (
          <section className="publication-history">
            <p className="fine-print">
              Record when staff received each final roster. Lead time uses the
              roster&rsquo;s start date. Archived records are read-only.
            </p>
            {report.error ? (
              <p className="notice notice-error">{report.error}</p>
            ) : !report.data ? (
              <p className="status-line">Loading publication dates…</p>
            ) : (
              selected.map((plan) => (
                <Publication
                  key={plan.id + ":" + plan.revision}
                  plan={plan}
                  detail={details.get(plan.id)}
                  initial={report.data?.publications[plan.id] ?? null}
                  today={today}
                  onSaved={onPublicationSaved}
                  onDirty={(dirty) => markDate(plan.id, dirty)}
                  onBusy={onBusy}
                />
              ))
            )}
          </section>
        )}
      </Activity>

      {error && <p className="notice notice-error">{error}</p>}
      {ready &&
        activeTab === "fairness" &&
        !error &&
        (staff.loading || work.loading ? (
          <p className="status-line">Loading daily totals…</p>
        ) : (
          work.currentData &&
          staff.currentData && (
            <>
              {fairnessKpis && (
                <div className="kpi-strip">
                  <div className="kpi-tile">
                    <span className="kpi-label">Staff shown</span>
                    <span className="kpi-value">{rows.length}</span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Total scheduled</span>
                    <span className="kpi-value">
                      {formatHours(fairnessKpis.totalMins)}
                    </span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Median hours</span>
                    <span className="kpi-value">
                      {formatHours(fairnessKpis.medianMins)}
                    </span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Night share</span>
                    <span className="kpi-value">{fairnessKpis.nightRange}</span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Weekend share</span>
                    <span className="kpi-value">{fairnessKpis.wkndRange}</span>
                  </div>
                </div>
              )}

              <div className="review-results">
                {pages.top}
                <div className="table-wrap" ref={table}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        {sortHeader("name", "Employee")}
                        {sortHeader("minutes", "Hours", true)}
                        {sortHeader("shifts", "Shifts", true)}
                        {sortHeader("nightShare", "Night share", true)}
                        {sortHeader("weekendShare", "Weekend share", true)}
                        {sortHeader("holidays", "Holidays & reminder", true)}
                      </tr>
                    </thead>
                    <tbody>
                      {pages.visible.map((r) => {
                        const protectedNext = lighterIds.has(r.id);
                        const hasDates =
                          r.nightDates.length > 0 || r.weekendDates.length > 0;
                        const isExpanded = expandedRowId === r.id;
                        return (
                          <Fragment key={r.id}>
                            <tr>
                              <td>
                                <div className="hist-person-cell">
                                  {hasDates ? (
                                    <button
                                      type="button"
                                      className="btn-link hist-expand-btn"
                                      aria-expanded={isExpanded}
                                      onClick={() =>
                                        setExpandedRowId((cur) =>
                                          cur === r.id ? null : r.id,
                                        )
                                      }
                                    >
                                      <span aria-hidden="true">
                                        {isExpanded ? "▾" : "▸"}
                                      </span>{" "}
                                      <strong>{r.name}</strong>
                                    </button>
                                  ) : (
                                    <strong>{r.name}</strong>
                                  )}
                                  <small className="hist-group-sub">
                                    {r.employee
                                      ? employmentLabels[
                                          r.employee.employment_type
                                        ]
                                      : "Inactive"}
                                  </small>
                                </div>
                              </td>
                              <td className="num display">
                                {formatHours(r.minutes)}
                              </td>
                              <td className="num display">{r.shifts}</td>
                              <td className="num">
                                <ShareMetric
                                  count={r.nights}
                                  total={r.shifts}
                                  barTone="night"
                                />
                              </td>
                              <td className="num">
                                <ShareMetric
                                  count={r.weekends}
                                  total={r.shifts}
                                  barTone="weekend"
                                />
                              </td>
                              <td className="num">
                                <div className="hist-hard">
                                  <span className="display">
                                    {r.holidays > 0
                                      ? `${r.holidays} hol`
                                      : "0 hol"}
                                  </span>
                                  <button
                                    type="button"
                                    className={`btn btn-sm${protectedNext ? " btn-primary" : " btn-quiet"}`}
                                    aria-pressed={protectedNext}
                                    aria-label={`Fewer nights and weekends next time for ${r.name}`}
                                    disabled={csv.busy}
                                    title="Save a local reminder on this PC for the next schedule"
                                    onClick={() => toggleLighterLoad(r.id)}
                                  >
                                    {protectedNext
                                      ? "Lighter next"
                                      : "Lighter next?"}
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {isExpanded && hasDates && (
                              <tr className="hist-detail-row">
                                <td colSpan={6}>
                                  <div className="hist-detail-box">
                                    {r.nightDates.length > 0 && (
                                      <p>
                                        <strong>Nights ({r.nights}):</strong>{" "}
                                        {dateLabels(r.nightDates).join(", ")}
                                      </p>
                                    )}
                                    {r.weekendDates.length > 0 && (
                                      <p>
                                        <strong>
                                          Weekends ({r.weekends}):
                                        </strong>{" "}
                                        {dateLabels(r.weekendDates).join(", ")}
                                      </p>
                                    )}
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
                {pages.bottom}
              </div>

              <HowItWorks label="How history totals are calculated">
                <p>
                  Scheduled paid hours only. Each assigned shift counts once on
                  its operational date. Weekend means Saturday or Sunday.
                  Percentages use each person&rsquo;s scheduled shifts as the
                  denominator; a weekend night counts in both columns. Click a
                  person&rsquo;s name to inspect exact dates. Marking
                  &ldquo;Lighter next&rdquo; saves a local reminder on this
                  computer without changing automated scheduling rules.
                </p>
              </HowItWorks>
            </>
          )
        ))}
    </>
  );
}
