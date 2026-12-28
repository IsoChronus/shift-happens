import {
  type RecordFilter,
  isActive,
  matchesFilter,
  submitBeforeSwitch,
} from "../lib/records";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useRecordSwitch } from "../hooks/useRecordSwitch";
import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { listEmployees } from "../lib/employees";
import { textSearchKey } from "../lib/text";
import {
  Confirmation,
  DirtySwitchDialog,
  DirtyPageGuard,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  archiveHoliday,
  createHoliday,
  getHoliday,
  holidayData,
  listHolidayCoverageTemplates,
  followingHolidayYears,
  listHolidays,
  previewHolidayRotation,
  readHolidayCollisions,
  updateHoliday,
  type CollisionPreview,
  type CoverageBehavior,
  type Holiday,
  type HolidayData,
  type HolidayListEntry,
  type HolidaySet,
  type RotationPreview as Rotation,
} from "../lib/holidays";
import { readCommandResult } from "../lib/ipc";
import { shortMonths, shortWeekdays } from "../lib/calendar";
import {
  displayLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { CollisionList } from "./CollisionList";
import { HolidayForm } from "./HolidayForm";
import { HolidayList } from "./HolidayList";
import {
  groupLabel,
  holidayLabels,
  holidaySets,
  requiredGroup,
  type HolidayLabel,
} from "./labels";
import { RotationPreview } from "./RotationPreview";
import { useAnnouncement } from "../lib/announce";

const YEAR_RANGE = "Use a whole year from 1 through 9999.";

const newHoliday: HolidayData = {
  name: "",
  holiday_set: "none",
  date_kind: "fixed",
  month: 1,
  day_of_month: 1,
  weekday: null,
  nth: null,
  exact_date: null,
  coverage_behavior: "normal",
  custom_coverage_template_id: null,
  active_status: "active",
  notes: null,
};
const coverageChoices: readonly { value: CoverageBehavior; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "custom", label: "Custom" },
];

async function readHolidayYear(year: number, following: number) {
  const holidays = readCommandResult(await listHolidays(year, following));
  // The full list is sorted by resolved date. Ignore inactive records and
  // one-time holidays from other years before comparing adjacent dates.
  const dated = holidays.filter((h) => isActive(h) && h.resolved_date !== null);
  const tied = dated.some(
    (h, i) => h.resolved_date === dated[i - 1]?.resolved_date,
  );
  // Keep the scheduler's ordering, counts and omission limits for ties.
  const yyyy = String(year).padStart(4, "0");
  const collisions: CollisionPreview = tied
    ? readCommandResult(await readHolidayCollisions({ kind: "year", year }))
    : {
        start_date: `${yyyy}-01-01`,
        end_date: `${yyyy}-12-31`,
        collision_count: 0,
        collisions: [],
        omitted_diagnostic_count: 0,
      };
  const collisionDates = new Set(collisions.collisions.map((c) => c.date));
  return { holidays, dated, collisions, collisionDates };
}

export function Holidays() {
  const today = useLocalToday();
  const currentYear = Number(today.slice(0, 4));
  const [params] = useSearchParams();
  const linkedDate = params.get("date");
  function initialYear() {
    const parsed = linkedDate && parseLocalDate(linkedDate);
    return String(parsed && parsed.ok ? parsed.value.year : currentYear);
  }
  const [yearText, setYearText] = useState(initialYear);
  // Follow Back and Forward without replacing an open holiday draft.
  const [seenDate, setSeenDate] = useState(linkedDate);
  if (seenDate !== linkedDate) {
    setSeenDate(linkedDate);
    setYearText(initialYear());
  }
  const year = Number(yearText);
  const validYear = Number.isInteger(year) && year >= 1 && year <= 9999;
  useAnnouncement(validYear ? "" : YEAR_RANGE);
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [setChoice, setSetChoice] = useState<HolidaySet | "all">("all");
  const [coverageChoice, setCoverageChoice] = useState<
    CoverageBehavior | "all"
  >("all");
  const [viewMode, setViewMode] = useState<"year" | "matrix">("year");
  const [pendingMatrix, setPendingMatrix] = useState(false);
  const [returnToMatrix, setReturnToMatrix] = useState(false);
  const [search, setSearch] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const staffGroups = useCommandQuery("holiday-staff-groups", () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const groupCounts = useMemo(() => {
    const active = staffGroups.data ?? [];
    return {
      a: active.filter((e) => e.holiday_group === "a").length,
      b: active.filter((e) => e.holiday_group === "b").length,
      none: active.filter((e) => e.holiday_group === "none").length,
    };
  }, [staffGroups.data]);
  // Reads cover the whole year and reload only when the year changes or a
  // holiday is saved; the filters and search above apply on screen.
  // Typing a four-digit year shouldn't load three intermediate calendars.
  const yearInfo = useAsyncQuery(
    validYear ? String(year) : null,
    async () => {
      const following = followingHolidayYears(year);
      const [calendar, rotation] = await Promise.all([
        readHolidayYear(year, following),
        previewHolidayRotation(year),
      ]);
      const first = readCommandResult(rotation);
      const rotations = Array.from({ length: following + 1 }, (_, offset) => ({
        ...first,
        year: year + offset,
        set_a_group: offset % 2 ? first.set_b_group : first.set_a_group,
        set_b_group: offset % 2 ? first.set_a_group : first.set_b_group,
      }));
      return { ...calendar, rotations };
    },
    yearText.length < 4 ? 200 : 0,
  );
  // Keep a same-year reload in place, but never label last year's results
  // with the newly selected year while any of its reads are pending.
  const current = yearInfo.stale ? null : yearInfo.data;
  // The custom coverage a holiday can choose; it doesn't depend on the year.
  const coverage = useCommandQuery("coverage", listHolidayCoverageTemplates);
  useOtherScreenChanges(() => {
    yearInfo.reload();
    coverage.reload();
    staffGroups.reload();
  });
  const [draft, setDraft] = useState<{
    row: Holiday | null;
    data: HolidayData;
  } | null>(null);
  const [autoPicked, setAutoPicked] = useState(false);
  // A fresh form for every opened record.
  const [epoch, setEpoch] = useState(0);
  const [archive, setArchive] = useState<Holiday | null>(null);
  const initial = draft?.row ? holidayData(draft.row) : newHoliday;
  const isDirty =
    draft !== null &&
    draft.row?.archived_at == null &&
    JSON.stringify(draft.data) !== JSON.stringify(initial);
  // Inactive holidays can keep a retired plan. Activation requires a
  // populated plan from the latest successful read.
  const planId = draft?.data.custom_coverage_template_id;
  const selectedPlan = planId
    ? coverage.currentData?.find((plan) => plan.id === planId)
    : undefined;
  const needsPlan =
    draft?.data.coverage_behavior === "custom" &&
    (!planId || (draft.data.active_status === "active" && !selectedPlan));
  const planProblem = !needsPlan
    ? ""
    : coverage.loading
      ? "Checking holiday plans…"
      : coverage.error
        ? "Retry loading the plans or choose Normal weekday coverage."
        : "Choose an active plan with shifts or use Normal weekday coverage.";
  const {
    busy,
    feedback,
    run,
    listHeading,
    detailHeading,
    formRef,
    switchDialog,
    requestSwitch,
    saveOptions,
    archiveOptions,
  } = useRecordSwitch<Holiday, { readonly returnToMatrix: boolean }>({
    subject: "this holiday",
    current: viewMode === "year" ? draft?.row : null,
    dirty: isDirty,
    open: (row, meta) => {
      // A successful submit resumes the view requested by that submit.
      setViewMode(pendingMatrix ? "matrix" : "year");
      if (pendingMatrix) setReturnToMatrix(false);
      else if (meta !== undefined) setReturnToMatrix(meta.returnToMatrix);
      setDraft({ row, data: row ? holidayData(row) : newHoliday });
      setEpoch((v) => v + 1);
    },
    close: () => {
      setDraft(null);
      if (returnToMatrix) {
        setReturnToMatrix(false);
        setViewMode("matrix");
      }
    },
    refresh: yearInfo.reload,
    added: (row) => {
      setFilter((f) => (matchesFilter(row, f) ? f : "current"));
      setSetChoice((s) => (s === row.holiday_set ? s : "all"));
      setCoverageChoice((c) => (c === row.coverage_behavior ? c : "all"));
      setSearch("");
    },
  });

  function save(data: HolidayData) {
    const row = draft?.row ?? null;
    void run(
      () => (row ? updateHoliday(row, data) : createHoliday(data)),
      saveOptions("Holiday saved."),
    );
  }
  async function confirmArchive() {
    if (!archive) return;
    await run(
      () => archiveHoliday(archive),
      archiveOptions("Holiday archived."),
    );
    setArchive(null);
  }
  function reload() {
    const row = draft?.row;
    if (row)
      void run(
        () => getHoliday(row.id),
        saveOptions("Loaded the latest saved version."),
      );
  }

  const { error: loadError, loading: refreshing } = yearInfo;
  // A newly saved name is already in the editor while the list refreshes.
  const saved = refreshing ? draft?.row : null;
  const labelHoliday = useMemo(() => {
    const rows = current?.holidays ?? [];
    return holidayLabels(
      saved ? [...rows.filter((row) => row.id !== saved.id), saved] : rows,
    );
  }, [current, saved]);
  useAnnouncement(
    validYear && !loadError && !current ? "Loading holidays…" : null,
  );
  const term = textSearchKey(search.trim());
  const visible = useMemo(
    () =>
      (current?.holidays ?? []).filter(
        (row) =>
          matchesFilter(row, filter) &&
          (setChoice === "all" || row.holiday_set === setChoice) &&
          (coverageChoice === "all" ||
            row.coverage_behavior === coverageChoice) &&
          (!term || textSearchKey(labelHoliday(row)).includes(term)),
      ),
    [current, filter, setChoice, coverageChoice, term, labelHoliday],
  );
  const yearCollisionDates = useMemo(() => {
    const all = current?.holidays ?? [];
    const rotations = current?.rotations ?? [];
    return rotations.map((_, offset) => {
      if (offset === 0) return current?.collisionDates ?? new Set<string>();
      const seen = new Set<string>();
      const dupes = new Set<string>();
      for (const h of all) {
        if (!isActive(h)) continue;
        const iso = h.following_dates[offset - 1] ?? null;
        if (!iso) continue;
        if (seen.has(iso)) dupes.add(iso);
        else seen.add(iso);
      }
      return dupes;
    });
  }, [current]);
  const totalHolidays = current?.holidays.length ?? 0;
  function resetFilters() {
    setFilter("current");
    setSetChoice("all");
    setCoverageChoice("all");
    setSearch("");
    searchField.current?.focus();
  }
  function switchView(next: "year" | "matrix") {
    if (next === viewMode) return;
    if (next === "matrix" && isDirty) {
      setPendingMatrix(true);
      return;
    }
    setReturnToMatrix(false);
    setViewMode(next);
  }
  const yearSummary = useMemo(() => {
    const dated = current?.dated ?? [];
    const setA = dated.filter((h) => h.holiday_set === "a").length;
    const setB = dated.filter((h) => h.holiday_set === "b").length;
    const noSet = dated.filter((h) => h.holiday_set === "none").length;
    const customCoverage = dated.filter(
      (h) => h.coverage_behavior === "custom",
    ).length;
    // Past years, and the current year after its last holiday, have none left.
    const nextUpcoming =
      dated.find((h) => (h.resolved_date ?? "") >= today) ?? null;
    return {
      dated,
      total: dated.length,
      setA,
      setB,
      noSet,
      customCoverage,
      nextUpcoming,
    };
  }, [current, today]);
  // Open a holiday on the linked date, otherwise the next upcoming one.
  if (!autoPicked && current && !draft) {
    setAutoPicked(true);
    const first =
      (linkedDate
        ? current.dated.find((h) => h.resolved_date === linkedDate)
        : null) ??
      yearSummary.nextUpcoming ??
      current.holidays.find((h) => isActive(h)) ??
      current.holidays[0];
    if (first) setDraft({ row: first, data: holidayData(first) });
  }
  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard dirty={isDirty} subject="this holiday" />
      <header className="view-head">
        <div>
          <h1 id="page-title">Holidays</h1>
          <p>
            Holiday dates, which employee group works them each year, and their
            coverage.
          </p>
        </div>
        <div className="push cluster">
          <div className="segmented" role="group" aria-label="Holiday view">
            <button
              type="button"
              aria-pressed={viewMode === "year"}
              onClick={() => switchView("year")}
            >
              List
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "matrix"}
              onClick={() => switchView("matrix")}
            >
              3-year matrix
            </button>
          </div>
          <div className="hol-header-year">
            <div className="hol-year-stepper" role="group" aria-label="Year">
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || !validYear || year <= 1}
                aria-label="Previous year"
                onClick={() => setYearText(String(year - 1))}
              >
                ‹
              </button>
              <input
                type="number"
                aria-label="Year"
                min="1"
                max="9999"
                step="1"
                value={yearText}
                disabled={busy}
                onChange={(e) => setYearText(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || !validYear || year >= 9999}
                aria-label="Next year"
                onClick={() => setYearText(String(year + 1))}
              >
                ›
              </button>
              {year !== currentYear && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={busy}
                  onClick={() => setYearText(String(currentYear))}
                >
                  Back to {currentYear}
                </button>
              )}
            </div>
          </div>
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || !validYear || !current || !!loadError}
            onClick={() =>
              requestSwitch({ kind: "new", meta: { returnToMatrix: false } })
            }
          >
            Add holiday
          </button>
        </div>
      </header>
      <div className="toolbar">
        <RecordFilterSelect
          label="Status"
          value={filter}
          onChange={setFilter}
        />
        <label>
          Set
          <select
            value={setChoice}
            onChange={(e) =>
              setSetChoice(
                holidaySets.find((s) => s.value === e.target.value)?.value ??
                  "all",
              )
            }
          >
            <option value="all">All sets</option>
            {holidaySets.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Coverage
          <select
            value={coverageChoice}
            onChange={(e) =>
              setCoverageChoice(
                coverageChoices.find((c) => c.value === e.target.value)
                  ?.value ?? "all",
              )
            }
          >
            <option value="all">All coverage</option>
            {coverageChoices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="toolbar-grow">
          Search
          <input
            ref={searchField}
            type="search"
            placeholder="Search holidays…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {(filter !== "current" ||
          setChoice !== "all" ||
          coverageChoice !== "all" ||
          search.trim() !== "") && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={resetFilters}
          >
            Reset filters
          </button>
        )}
      </div>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly={draft !== null}
        onReload={reload}
      />
      {!validYear ? (
        <div className="notice notice-error">
          <p>{YEAR_RANGE}</p>
        </div>
      ) : loadError ? (
        <LoadError message={loadError} onRetry={yearInfo.reload} />
      ) : !current ? (
        <p className="status-line">Loading holidays…</p>
      ) : (
        <div
          className={refreshing ? "is-refreshing" : undefined}
          aria-busy={refreshing}
        >
          {totalHolidays > 0 && (
            <div className="hol-overview">
              <div className="hol-status-bar">
                <RotationPreview
                  rotation={current.rotations[0]!}
                  setACount={yearSummary.setA}
                  setBCount={yearSummary.setB}
                  noneCount={yearSummary.noSet}
                  groupCounts={staffGroups.data ? groupCounts : undefined}
                />
              </div>
              <CollisionList
                year={year}
                collisions={current.collisions}
                labelHoliday={labelHoliday}
                disabled={busy || refreshing}
                onSelectHoliday={(id) => {
                  const match = current.holidays.find((r) => r.id === id);
                  if (match)
                    requestSwitch({
                      kind: "row",
                      row: match,
                      meta: { returnToMatrix: false },
                    });
                }}
              />
            </div>
          )}
          {totalHolidays === 0 && !draft ? (
            <div className="empty">
              <p>
                No holidays added yet. Add your department&rsquo;s observed
                holidays to configure group rotation and holiday coverage.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() =>
                  requestSwitch({
                    kind: "new",
                    meta: { returnToMatrix: false },
                  })
                }
              >
                Add holiday
              </button>
            </div>
          ) : viewMode === "matrix" ? (
            <HolidayEquityMatrix
              holidays={visible}
              totalCount={totalHolidays}
              yearCollisionDates={yearCollisionDates}
              labelHoliday={labelHoliday}
              rotations={current.rotations}
              disabled={busy || refreshing}
              groupCounts={staffGroups.data ? groupCounts : undefined}
              onEdit={(row) => {
                requestSwitch({
                  kind: "row",
                  row,
                  meta: { returnToMatrix: true },
                });
              }}
              onResetFilters={resetFilters}
              onAdd={() => {
                requestSwitch({
                  kind: "new",
                  meta: { returnToMatrix: false },
                });
              }}
            />
          ) : (
            <div className="split">
              <HolidayList
                year={year}
                rows={visible}
                totalCount={totalHolidays}
                collisionDates={current.collisionDates}
                labelHoliday={labelHoliday}
                selectedId={draft?.row?.id ?? null}
                dirty={isDirty}
                busy={busy || refreshing}
                headingRef={listHeading}
                onChoose={(row) => {
                  requestSwitch({
                    kind: "row",
                    row,
                    meta: { returnToMatrix: false },
                  });
                }}
                onResetFilters={resetFilters}
                onAdd={() => {
                  requestSwitch({
                    kind: "new",
                    meta: { returnToMatrix: false },
                  });
                }}
              />
              <div className="split-detail">
                {returnToMatrix && draft && (
                  <div style={{ marginBottom: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      disabled={busy}
                      onClick={() => switchView("matrix")}
                    >
                      ← Back to 3-year matrix
                    </button>
                  </div>
                )}
                {draft ? (
                  <HolidayForm
                    formRef={formRef}
                    key={epoch}
                    headingRef={detailHeading}
                    row={draft.row}
                    labelHoliday={labelHoliday}
                    data={draft.data}
                    initial={initial}
                    dirty={isDirty}
                    year={year}
                    rotation={current.rotations[0]}
                    templates={coverage.currentData}
                    selectedPlanLabel={selectedPlan?.label}
                    planProblem={planProblem}
                    templatesError={coverage.error}
                    busy={busy}
                    feedback={feedback}
                    onChange={(data) =>
                      setDraft((d) => (d ? { ...d, data } : d))
                    }
                    onRetryTemplates={coverage.reload}
                    onSave={save}
                    onCancel={() => requestSwitch({ kind: "close" })}
                    onArchive={() => {
                      if (draft.row) setArchive(draft.row);
                    }}
                  />
                ) : (
                  <div className="split-empty">
                    <h2>{year} holiday summary</h2>
                    <p>
                      Choose a holiday from the list to edit its date rule,
                      rotation set, and staffing coverage.
                    </p>
                    {yearSummary.total > 0 && (
                      <dl className="facts hol-empty-summary">
                        <dt>Active in {year}</dt>
                        <dd className="display">
                          {yearSummary.total} total (Set A: {yearSummary.setA} ·
                          Set B: {yearSummary.setB}
                          {yearSummary.noSet > 0
                            ? ` · No set: ${yearSummary.noSet}`
                            : ""}
                          )
                        </dd>
                        <dt>Custom coverage</dt>
                        <dd className="display">
                          {yearSummary.customCoverage}{" "}
                          {yearSummary.customCoverage === 1
                            ? "holiday"
                            : "holidays"}
                        </dd>
                        {yearSummary.nextUpcoming && (
                          <>
                            <dt>Next in {year}</dt>
                            <dd>
                              <button
                                type="button"
                                className="btn-link"
                                disabled={busy || refreshing}
                                onClick={() =>
                                  requestSwitch({
                                    kind: "row",
                                    row: yearSummary.nextUpcoming!,
                                    meta: { returnToMatrix: false },
                                  })
                                }
                              >
                                {labelHoliday(yearSummary.nextUpcoming)}
                              </button>
                              {yearSummary.nextUpcoming.resolved_date && (
                                <span className="muted">
                                  {" "}
                                  ·{" "}
                                  {displayLocalDate(
                                    yearSummary.nextUpcoming.resolved_date,
                                  )}
                                </span>
                              )}
                            </dd>
                          </>
                        )}
                      </dl>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        requestSwitch({
                          kind: "new",
                          meta: { returnToMatrix: false },
                        })
                      }
                    >
                      Add holiday
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {archive && (
        <Confirmation
          title={`Archive ${labelHoliday(archive)}?`}
          confirmLabel="Archive holiday"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => {
            void confirmArchive();
          }}
          onCancel={() => setArchive(null)}
        >
          {isDirty && (
            <p>Archiving will discard unsaved changes to this holiday.</p>
          )}
          <p>
            Archiving can&rsquo;t be undone. Past schedules keep their copy.
          </p>
        </Confirmation>
      )}
      {pendingMatrix && (
        <DirtySwitchDialog
          subject={draft?.row ? labelHoliday(draft.row) : "this new holiday"}
          busy={busy}
          error={planProblem}
          onCancel={() => setPendingMatrix(false)}
          onDiscard={() => {
            setPendingMatrix(false);
            setReturnToMatrix(false);
            setDraft((prev) =>
              prev?.row ? { row: prev.row, data: holidayData(prev.row) } : null,
            );
            setViewMode("matrix");
          }}
          onSaveAndContinue={
            needsPlan
              ? undefined
              : () => {
                  submitBeforeSwitch(formRef.current);
                  setPendingMatrix(false);
                }
          }
        />
      )}
      {switchDialog && (
        <DirtySwitchDialog
          subject={draft?.row ? labelHoliday(draft.row) : "this new holiday"}
          busy={busy}
          {...switchDialog}
          error={planProblem}
          onSaveAndContinue={
            needsPlan ? undefined : switchDialog.onSaveAndContinue
          }
        />
      )}
    </section>
  );
}

function HolidayEquityMatrix({
  holidays,
  totalCount,
  yearCollisionDates,
  labelHoliday,
  rotations,
  disabled,
  groupCounts,
  onEdit,
  onResetFilters,
  onAdd,
}: {
  holidays: readonly HolidayListEntry[];
  totalCount: number;
  yearCollisionDates: readonly ReadonlySet<string>[];
  labelHoliday: HolidayLabel;
  rotations: readonly Rotation[];
  disabled: boolean;
  groupCounts?: { a: number; b: number; none: number } | undefined;
  onEdit: (row: HolidayListEntry) => void;
  onResetFilters: () => void;
  onAdd: () => void;
}) {
  return (
    <section className="hol-equity-wrap" aria-label="Holiday equity matrix">
      <div className="table-wrap">
        <table className="data-table hol-equity-table">
          <thead>
            <tr>
              <th scope="col">Holiday</th>
              <th scope="col">Set</th>
              <th scope="col">Coverage</th>
              {rotations.map(({ year }) => (
                <th key={year} scope="col" className="display">
                  {year}
                </th>
              ))}
              <th scope="col" className="actions">
                <span className="visually-hidden">Edit</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {holidays.length === 0 ? (
              <tr>
                <td colSpan={4 + rotations.length} className="muted">
                  <div className="cluster">
                    <span>
                      {totalCount === 0
                        ? "No holidays added yet."
                        : "No holidays match the current filters."}
                    </span>
                    {totalCount === 0 ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={disabled}
                        onClick={onAdd}
                      >
                        Add holiday
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={onResetFilters}
                      >
                        Reset filters
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              holidays.map((h) => {
                const active = isActive(h);
                const hasAnyCollision =
                  active &&
                  rotations.some((_, offset) => {
                    const iso =
                      offset === 0
                        ? h.resolved_date
                        : (h.following_dates[offset - 1] ?? null);
                    return (
                      iso !== null &&
                      Boolean(yearCollisionDates[offset]?.has(iso))
                    );
                  });
                return (
                  <tr key={h.id}>
                    <th scope="row">
                      <span className="hol-equity-name">
                        <strong>{labelHoliday(h)}</strong>
                        <RecordStatusTag record={h} />
                        {hasAnyCollision && (
                          <span className="tag tag-danger">Collision</span>
                        )}
                      </span>
                    </th>
                    <td>
                      <span
                        className={`tag ${
                          h.holiday_set === "a"
                            ? "tag-set-a"
                            : h.holiday_set === "b"
                              ? "tag-set-b"
                              : "tag-muted"
                        }`}
                      >
                        {h.holiday_set === "none"
                          ? "No set"
                          : `Set ${h.holiday_set.toUpperCase()}`}
                      </span>
                    </td>
                    <td>
                      {h.coverage_behavior === "custom" ? (
                        <span className="tag tag-info">Custom</span>
                      ) : (
                        <span className="muted">Normal</span>
                      )}
                    </td>
                    {rotations.map((rotation, offset) => {
                      const { year } = rotation;
                      const iso =
                        offset === 0
                          ? h.resolved_date
                          : (h.following_dates[offset - 1] ?? null);
                      const parsed = iso ? parseLocalDate(iso) : null;
                      if (!parsed?.ok)
                        return (
                          <td key={year} className="muted">
                            No date
                          </td>
                        );
                      const cellCollides =
                        active &&
                        iso !== null &&
                        Boolean(yearCollisionDates[offset]?.has(iso));
                      const g = requiredGroup(h, rotation);
                      const bench =
                        g && g !== "none" ? groupCounts?.[g] : undefined;
                      const dow = localWeekday(parsed.value);
                      const isWeekend = dow === 0 || dow === 6;
                      const dateLabel = `${shortMonths[parsed.value.month - 1]} ${parsed.value.day} (${shortWeekdays[dow]})`;
                      return (
                        <td key={year}>
                          <div className="hol-equity-cell">
                            <span
                              className={`hol-equity-date display${isWeekend ? " is-weekend" : ""}`}
                            >
                              {dateLabel}
                            </span>
                            {cellCollides && (
                              <span className="tag tag-danger">Collision</span>
                            )}
                            {g === null ? null : g === "none" ? (
                              <span className="muted">No group required</span>
                            ) : (
                              <span
                                className={`tag ${g === "a" ? "tag-set-a" : "tag-set-b"}`}
                              >
                                Group {groupLabel(g)}
                                {bench !== undefined ? ` (${bench})` : ""}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        aria-label={`Edit ${labelHoliday(h)}`}
                        disabled={disabled}
                        onClick={() => onEdit(h)}
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
