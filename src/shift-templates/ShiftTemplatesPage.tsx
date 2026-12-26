import {
  Activity,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useSearchParams } from "react-router";
import {
  DirtyPageGuard,
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
  RecordStatusConfirmation,
  SaveStatusPill,
} from "../RecordControls";
import { UnsavedIndicator } from "../components/RecordStatusTag";
import { RestrictionsPanel } from "../components/RestrictionsPanel";
import { templateRestrictions } from "../components/restrictionTargets";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useNamedRecords } from "../hooks/useNamedRecords";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import type { MutationOptions } from "../hooks/useRecordMutation";
import { useRecordSwitch } from "../hooks/useRecordSwitch";
import { announce, useAnnouncement } from "../lib/announce";
import { formatHours } from "../lib/duration";
import { clockWithDay } from "../lib/localTime";
import { isActive } from "../lib/records";
import { plural } from "../lib/text";
import { formatShiftWithClock, previewShiftTime } from "../lib/shiftTime";
import {
  archiveShiftTemplate,
  getShiftTemplate,
  listShiftTemplates,
  templateData,
  updateShiftTemplate,
  type ShiftTemplate,
  type ShiftTemplateData,
} from "../lib/shiftTemplates";
import { shiftGroup, TIMES_OF_DAY, timeOfDayTitle } from "../lib/timeOfDay";
import { useStableHandler } from "../schedule/useStableHandler";
import { AddShift } from "./AddShift";
import { ShiftEditor } from "./ShiftEditor";
import { ShiftLane } from "./ShiftLane";
import {
  axisFor,
  axisPercent,
  dayCoverage,
  renameForTimes,
  shiftNames,
  shiftSpan,
  shiftTitles,
  timesText,
  type ShiftTimes,
} from "./shiftDraft";
import { loadWeeklyUsage } from "./shiftUsage";

interface OpenShift {
  readonly row: ShiftTemplate;
  readonly data: ShiftTemplateData;
  /** The last whole times that could be used. The bar and the name follow
   * these, so neither jumps while a time is being typed. */
  readonly drawn: ShiftTimes;
}
const timesOf = ({ start_time, end_time }: ShiftTimes): ShiftTimes => ({
  start_time,
  end_time,
});
const openShift = (row: ShiftTemplate): OpenShift => ({
  row,
  data: templateData(row),
  drawn: timesOf(row),
});
/** Lets the bar and the name follow the times as they are now. */
function settled(open: OpenShift): OpenShift {
  const { data } = open;
  if (timesText(data) === timesText(open.drawn) || !shiftSpan(data))
    return open;
  const drawn = timesOf(data);
  return {
    ...open,
    data: { ...data, name: renameForTimes(data.name, open.drawn, drawn) },
    drawn,
  };
}
function withTimes(
  open: OpenShift,
  times: Partial<ShiftTimes>,
  whole = true,
): OpenShift {
  const next = { ...open, data: { ...open.data, ...times } };
  return whole ? settled(next) : next;
}

/** Marks every four hours from 0700 to 0700, matching the vertical gridlines. */
const hours = Array.from({ length: 7 }, (_, index) => (7 + index * 4) * 60);

function byClock(a: ShiftTemplate, b: ShiftTemplate) {
  const [one, two] = [shiftSpan(a), shiftSpan(b)];
  return (
    (one?.start ?? 0) - (two?.start ?? 0) ||
    (one?.end ?? 0) - (two?.end ?? 0) ||
    a.name.localeCompare(b.name)
  );
}

export function ShiftTemplates() {
  const [params, setParams] = useSearchParams();
  const employeeParam = params.get("employee");
  const [view, setView] = useState<"shifts" | "restrictions">(() =>
    employeeParam ? "restrictions" : "shifts",
  );
  const [seenEmployee, setSeenEmployee] = useState(employeeParam);
  if (employeeParam !== seenEmployee) {
    setSeenEmployee(employeeParam);
    if (employeeParam) setView("restrictions");
  }
  const restrictions = useDraftSwitch();
  const [search, setSearch] = useState("");
  const [withArchived, setWithArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<OpenShift | null>(null);
  const [frozenAxis, setFrozenAxis] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: ShiftTemplate }
    | {
        kind: "inactive";
        row: ShiftTemplate;
        data: ShiftTemplateData;
        options: MutationOptions<ShiftTemplate>;
      }
    | null
  >(null);

  const restricting = view === "restrictions";
  // Old restrictions need archived names. Keep one snapshot across views,
  // but let the ordinary list recover if reading the archive failed.
  const needArchive = withArchived || restricting;
  const [scope, setScope] = useState<"current" | "all">(
    needArchive ? "all" : "current",
  );
  const list = useCommandQuery(scope, () => listShiftTemplates(scope));
  if (needArchive && scope === "current") setScope("all");
  if (!needArchive && scope === "all" && list.error) setScope("current");
  // Setup remembers this URL. Drop the previous person's link only after
  // the restriction editor has released any discarded draft.
  useEffect(() => {
    if (restricting || !params.has("employee") || restrictions.dirty) return;
    const next = new URLSearchParams(params);
    next.delete("employee");
    setParams(next, { replace: true });
  }, [restricting, restrictions.dirty, params, setParams]);
  // Restrictions don't show weekly usage. Once opened, keep it across tab
  // changes and local shift edits, which don't change plans or positions.
  const [shiftsOpened, setShiftsOpened] = useState(!restricting);
  if (!restricting && !shiftsOpened) setShiftsOpened(true);
  const usage = useAsyncQuery(shiftsOpened ? "usage" : null, loadWeeklyUsage);
  function refreshSources() {
    // An outside change can move the selected shift into the archive.
    if (open) setScope("all");
    list.reload();
    usage.reload();
  }
  useOtherScreenChanges(refreshSources);
  const usedBy = usage.error ? null : usage.data;
  const neededBy = (row: ShiftTemplate) =>
    usedBy ? (usedBy.shifts.get(row.id) ?? null) : undefined;
  const loading = view === "shifts" && !list.data && !list.error;
  useAnnouncement(loading ? "Loading shifts…" : null);

  const dirty =
    open !== null &&
    open.row.archived_at === null &&
    JSON.stringify(open.data) !== JSON.stringify(templateData(open.row));
  // The lane and dial stay on the last complete time while the editor
  // previews exactly what Save would submit, even for shorthand like "530".
  const drawn = open?.drawn;
  const drawnSpan = useMemo(() => drawn && shiftSpan(drawn), [drawn]);
  const category = open?.data.time_of_day;
  const night = open?.data.is_night_shift;
  const shownShift = useMemo(
    () =>
      drawn && category && night !== undefined
        ? { ...drawn, time_of_day: category, is_night_shift: night }
        : undefined,
    [drawn, category, night],
  );
  const drawnMinutes = useMemo(() => {
    if (!drawn) return null;
    const time = previewShiftTime(drawn.start_time, drawn.end_time);
    return time.ok ? time.value.paid_minutes : null;
  }, [drawn]);
  const lanes = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusLane = (id: string, onlyIfLost: boolean) =>
    focusAfterRender(
      () => lanes.current?.querySelector<HTMLElement>(`[data-shift="${id}"]`),
      onlyIfLost,
    );
  const {
    busy,
    feedback,
    run,
    listHeading,
    formRef,
    switchDialog,
    requestSwitch,
    saveOptions,
    archiveOptions,
  } = useRecordSwitch<ShiftTemplate>({
    subject: "this shift",
    current: open?.row,
    dirty,
    open: (row) => {
      if (!row) return;
      if (row.id !== open?.row.id) setMore(false);
      setOpen(openShift(row));
      // Save and Put back go away with the changes.
      focusLane(row.id, true);
    },
    close: () => setOpen(null),
    refresh: list.reload,
  });
  // The options of a save, with focus back on Save when it fails.
  const saving = (message: string): MutationOptions<ShiftTemplate> => ({
    ...saveOptions(message),
    onFailure: () =>
      focusAfterRender(
        () => formRef.current?.querySelector<HTMLElement>("[type=submit]"),
        true,
      ),
  });

  // The open shift may be newer than the list that is still loading, or older
  // than one that just arrived.
  const openRow = open?.row;
  const inList = useMemo(
    () => openRow && list.data?.find((row) => row.id === openRow.id),
    [list.data, openRow],
  );
  if (open && inList && inList.revision > open.row.revision && !dirty && !busy)
    setOpen(openShift(inList));
  // Bridge a just-added row until the read finishes. A current-only result
  // can legitimately omit a shift that has since been archived.
  const newer =
    openRow && (inList ? openRow.revision > inList.revision : !list.currentData)
      ? openRow
      : null;
  const pinned = newer ?? inList;
  const shifts = useMemo(() => {
    if (!list.data) return null;
    const source = newer
      ? [...list.data.filter((row) => row.id !== newer.id), newer]
      : list.data;
    const current: ShiftTemplate[] = [];
    const archived: ShiftTemplate[] = [];
    for (const row of source)
      (row.archived_at === null ? current : archived).push(row);
    // Preserve the desktop order within each group, current choices first.
    const targets = archived.length ? [...current, ...archived] : current;
    return { current, archived, targets };
  }, [list.data, newer]);
  const rows = shifts?.current ?? null;
  const hasArchive = scope === "all" && !list.stale;
  const targets = hasArchive ? (shifts?.targets ?? null) : null;
  const oldRows =
    withArchived && hasArchive ? (shifts?.archived ?? null) : null;
  const saved = useMemo(() => {
    const names = [...(rows ?? []), ...(oldRows ?? [])].map((row) => ({
      row,
      id: row.id,
      created_at: row.created_at,
      ...shiftNames(row),
    }));
    const titles = shiftTitles(names);
    const choices = names.map(({ row }) => ({
      row,
      name: row.name,
      display_label: titles.get(row.id)!,
      active_status: row.active_status,
      archived_at: row.archived_at,
    }));
    return { names, titles, choices };
  }, [rows, oldRows]);
  // Search the saved names. A draft can change the titles on the timeline
  // without changing which shifts match or which record Archive will affect.
  const found = useNamedRecords(saved.choices, "all", search);
  const { groups, shownOld } = useMemo(() => {
    const matches = found?.map(({ row }) => row) ?? [];
    if (
      pinned &&
      (!pinned.archived_at || withArchived) &&
      !matches.some((row) => row.id === pinned.id)
    )
      matches.push(pinned);
    matches.sort(byClock);
    const shown = matches.filter((row) => !row.archived_at);
    const groups = TIMES_OF_DAY.map((time) => ({
      time,
      rows: shown.filter((row) => shiftGroup(row) === time),
    })).filter((group) => group.rows.length > 0);
    return { groups, shownOld: matches.filter((row) => row.archived_at) };
  }, [found, pinned, withArchived]);
  const draftName = open?.data.name;
  const display = open?.data.display_label;
  const draft = useMemo(
    () =>
      drawn && draftName !== undefined && display !== undefined
        ? shiftNames({ ...drawn, name: draftName, display_label: display })
        : undefined,
    [drawn, draftName, display],
  );
  const title = draft?.title;
  const full = draft?.full;
  const titles = useMemo(() => {
    if (!title || full === undefined) return saved.titles;
    const selected = saved.names.find((row) => row.id === openRow?.id);
    if (!selected || (selected.title === title && selected.full === full))
      return saved.titles;
    return shiftTitles(
      saved.names.map((row) =>
        row === selected ? { ...row, title, full } : row,
      ),
    );
  }, [saved, openRow?.id, title, full]);
  function savedTitle(row: ShiftTemplate) {
    const base = shiftNames(row).title;
    const label = saved.titles.get(row.id);
    return label && label !== base
      ? formatShiftWithClock(label, row.start_time, row.end_time)
      : base;
  }
  const showingArchived = oldRows !== null;
  // The whole day at a glance, whatever is searched for.
  const openActive = open?.data.active_status === "active";
  const day = useMemo(() => {
    if (!rows) return null;
    const active = rows.flatMap((row) =>
      row.id === openRow?.id && drawn
        ? openActive
          ? [drawn]
          : []
        : isActive(row)
          ? [row]
          : [],
    );
    return {
      total: rows.length,
      active: active.length,
      ...dayCoverage(active),
    };
  }, [rows, openRow?.id, openActive, drawn]);
  const savedAxis = useMemo(
    () => axisFor([...(rows ?? []), ...(oldRows ?? [])].map(shiftSpan)),
    [rows, oldRows],
  );
  const wanted = drawnSpan ? axisFor([savedAxis, drawnSpan]) : savedAxis;
  const computedAxis = useMemo(
    () => ({ start: wanted.start, end: wanted.end }),
    [wanted.start, wanted.end],
  );
  const axis = frozenAxis ?? computedAxis;
  const lines = {
    "--first-line": `${axisPercent(7 * 60, axis)}%`,
    "--next-line": `${axisPercent(11 * 60, axis)}%`,
  } as CSSProperties;

  // Stable handlers let memo(ShiftLane) skip the lanes that didn't change.
  const onSelect = useStableHandler((row: ShiftTemplate) => {
    if (!busy) requestSwitch({ kind: "row", row });
  });
  const adjustTimes = useCallback((times: ShiftTimes) => {
    setOpen((now) =>
      now &&
      !now.row.archived_at &&
      (now.data.start_time !== times.start_time ||
        now.data.end_time !== times.end_time)
        ? withTimes(now, times)
        : now,
    );
  }, []);
  const onTimes = busy ? undefined : adjustTimes;
  const latestAxis = useRef(computedAxis);
  useEffect(() => {
    latestAxis.current = computedAxis;
  });
  const onDragActiveChange = useCallback((active: boolean) => {
    setFrozenAxis(active ? latestAxis.current : null);
  }, []);

  function save() {
    if (!open) return;
    const { row, data } = settled(open);
    if (row.active_status === "active" && data.active_status === "inactive")
      setConfirmation({
        kind: "inactive",
        row,
        data,
        options: saving("Shift made inactive"),
      });
    else void run(() => updateShiftTemplate(row, data), saving("Shift saved"));
  }
  async function confirm() {
    if (!confirmation) return;
    const { row } = confirmation;
    if (confirmation.kind === "archive")
      await run(() => archiveShiftTemplate(row), {
        ...archiveOptions(`${savedTitle(row)} archived`),
        onFailure: () => focusLane(row.id, true),
      });
    else
      await run(
        () => updateShiftTemplate(row, confirmation.data),
        confirmation.options,
      );
    setConfirmation(null);
  }
  function reloadSelected() {
    if (!open) return;
    usage.reload();
    void run(
      () => getShiftTemplate(open.row.id),
      saving("Loaded the latest saved version"),
    );
  }

  function lane(row: ShiftTemplate) {
    const selected = open?.row.id === row.id;
    const moved = selected && timesText(open.drawn) !== timesText(row);
    return (
      <ShiftLane
        key={row.id}
        row={row}
        name={titles.get(row.id) ?? shiftNames(row).title}
        use={neededBy(row)}
        axis={axis}
        selected={selected}
        draft={selected ? shownShift : undefined}
        paidMinutes={moved ? drawnMinutes : row.paid_minutes}
        onSelect={onSelect}
        onTimes={selected ? onTimes : undefined}
        onDragActiveChange={onDragActiveChange}
      />
    );
  }

  const confirmedUse = confirmation && neededBy(confirmation.row);
  return (
    <section
      className={`page${restricting ? "" : " shift-page"}`}
      aria-labelledby="page-title"
    >
      <DirtyPageGuard
        dirty={dirty || restrictions.dirty}
        guardSearch={busy || restrictions.dirty || restrictions.saving}
        subject={
          restrictions.dirty
            ? dirty
              ? "this shift and restriction"
              : "this restriction"
            : "this shift"
        }
      />
      {restrictions.pending && (
        <DirtySwitchDialog
          subject="this restriction"
          onCancel={restrictions.cancel}
          onDiscard={restrictions.discard}
        />
      )}
      <header className="view-head">
        <div>
          <h1 id="page-title">Shifts</h1>
          {!restricting && (
            <p>Every shift on one day. Click one to change its times.</p>
          )}
        </div>
        <div className="push cluster">
          <div className="segmented" role="group" aria-label="Shifts view">
            <button
              type="button"
              disabled={busy || restrictions.saving}
              aria-pressed={!restricting}
              onClick={() => {
                if (restricting) restrictions.change(() => setView("shifts"));
              }}
            >
              Shifts
              {dirty && restricting && <UnsavedIndicator />}
            </button>
            <button
              type="button"
              disabled={busy || restrictions.saving}
              aria-pressed={restricting}
              onClick={() => {
                if (!restricting)
                  restrictions.change(() => setView("restrictions"));
              }}
            >
              Who can&rsquo;t work a shift
            </button>
          </div>
          {!restricting && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !list.data}
              onClick={() => setAdding(true)}
            >
              Add a shift
            </button>
          )}
        </div>
      </header>
      <Activity mode={restricting ? "hidden" : "visible"}>
        {day && (
          <div className="shift-summary-bar">
            <span className="shift-summary-text">
              {day.total === 0
                ? "No shift templates yet."
                : day.active === 0
                  ? "No shift is active, so no hour of the day is covered."
                  : day.gaps.length === 0
                    ? "Every hour of the day has a shift."
                    : `Coverage gap: ${day.gaps.join(", ")}.`}
            </span>
            {day.total > 0 && (
              <span className="shift-totals">
                {day.gaps.length > 0 && (
                  <span className="tag tag-warn">
                    {plural(day.gaps.length, "gap")}
                  </span>
                )}
                {day.overlap > 0 && (
                  <span
                    className="tag"
                    title="The part of each day when more than one active shift runs"
                  >
                    {formatHours(day.overlap)} handoff overlap
                  </span>
                )}
                <span className="tag">
                  {day.active}/{day.total} active
                </span>
              </span>
            )}
            {list.data && (
              <div className="shift-summary-controls">
                {(day.total > 0 || withArchived || search !== "") && (
                  <input
                    type="search"
                    className="shift-search-input"
                    aria-label="Find a shift"
                    placeholder="Find a shift…"
                    maxLength={240}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-expanded={withArchived}
                  onClick={() => setWithArchived(!withArchived)}
                >
                  {withArchived ? "Hide archived" : "Show archived"}
                </button>
              </div>
            )}
          </div>
        )}
        {day && day.total === 0 && !withArchived && !loading && !list.error ? (
          <div className="empty">
            <p>
              No shift templates yet. Add your first shift to start building the
              daily schedule clock.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => setAdding(true)}
            >
              Add a shift
            </button>
          </div>
        ) : (
          <div className="shift-workspace">
            <div className="shift-clock" style={lines} ref={lanes}>
              {(day === null || day.total > 0 || showingArchived) && (
                <div className="shift-axis" aria-hidden="true">
                  <span className="shift-axis-spacer" />
                  <div>
                    {hours.map((minute) => (
                      <span
                        key={minute}
                        style={{ left: `${axisPercent(minute, axis)}%` }}
                      >
                        {clockWithDay(minute)}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {list.error && (
                <LoadError message={list.error} onRetry={list.reload} />
              )}
              {loading && <p className="status-line">Loading shifts…</p>}
              {rows && found?.length === 0 && search.trim() !== "" && (
                <div className="empty">
                  <p>No shift matches &ldquo;{search.trim()}&rdquo;.</p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setSearch("")}
                  >
                    Clear search
                  </button>
                </div>
              )}
              {groups.map(({ time, rows: shifts }) => (
                <section key={time} aria-labelledby={`shifts-${time}`}>
                  <h2 id={`shifts-${time}`}>{timeOfDayTitle[time]}</h2>
                  <ul>{shifts.map(lane)}</ul>
                </section>
              ))}
              {usage.error && (
                <LoadError
                  message={`Couldn’t read which shifts the weekly needs use. ${usage.error}`}
                  onRetry={usage.reload}
                />
              )}
              {showingArchived && (shownOld.length > 0 || !oldRows.length) && (
                <section aria-labelledby="shifts-archived">
                  <h2 id="shifts-archived">Archived</h2>
                  {shownOld.length > 0 ? (
                    <ul>{shownOld.map(lane)}</ul>
                  ) : (
                    <p className="status-line">No archived shifts.</p>
                  )}
                </section>
              )}
            </div>
            <aside className="shift-inspector" aria-label="Shift inspector">
              {open ? (
                <ShiftEditor
                  key={open.row.id}
                  row={open.row}
                  title={
                    saved.titles.get(open.row.id) ?? shiftNames(open.row).title
                  }
                  data={open.data}
                  preview={settled(open).data}
                  dirty={dirty}
                  use={neededBy(open.row)}
                  busy={busy}
                  feedback={feedback}
                  formRef={formRef}
                  more={more}
                  onMore={setMore}
                  onTimes={(times, whole) =>
                    setOpen(withTimes(open, times, whole))
                  }
                  onSettle={() => setOpen((now) => now && settled(now))}
                  onChange={(patch) =>
                    setOpen({ ...open, data: { ...open.data, ...patch } })
                  }
                  onPutBack={() => {
                    setOpen(openShift(open.row));
                    focusLane(open.row.id, true);
                  }}
                  onSave={save}
                  onArchive={() =>
                    setConfirmation({ kind: "archive", row: open.row })
                  }
                  onReload={reloadSelected}
                  onClose={() => requestSwitch({ kind: "close" })}
                />
              ) : (
                <div className="shift-inspector-empty">
                  {feedback && (
                    <RecordFeedback
                      feedback={feedback}
                      busy={busy}
                      errorsOnly
                      onReload={reloadSelected}
                    />
                  )}
                  <div className="shift-dock-line">
                    <p ref={listHeading} tabIndex={-1} className="shift-says">
                      {day?.total === 0
                        ? "Add a shift to inspect and adjust its hours here."
                        : "Select any shift on the timeline to adjust its hours, drag its bar or handles, or edit rules."}
                    </p>
                    {feedback && (
                      <SaveStatusPill dirty={false} feedback={feedback} />
                    )}
                  </div>
                  {day?.total === 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ marginTop: 10 }}
                      disabled={busy}
                      onClick={() => setAdding(true)}
                    >
                      Add a shift
                    </button>
                  )}
                </div>
              )}
            </aside>
          </div>
        )}
      </Activity>
      {restricting && (
        <RestrictionsPanel
          edits={restrictions}
          target={templateRestrictions}
          targets={{
            data: targets,
            currentData: list.currentData ? targets : null,
            error: list.error,
            reload: refreshSources,
          }}
        />
      )}
      {adding && (
        <AddShift
          onClose={() => setAdding(false)}
          onAdded={(row) => {
            setAdding(false);
            list.reload();
            announce("Shift added.");
            requestSwitch({ kind: "row", row });
            focusLane(row.id, false);
          }}
        />
      )}
      {confirmation && (
        <RecordStatusConfirmation
          kind={confirmation.kind}
          subject="shift"
          dirty={dirty}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            {savedTitle(confirmation.row)} won&rsquo;t be offered for new
            schedules or restrictions.
            {confirmedUse &&
              (confirmedUse.outsideWeek
                ? ` Remove it from ${confirmedUse.outsideWeek} in Weekly needs first.`
                : " Weekly needs still use it, so take it out there first.")}
          </p>
          <p>
            {confirmation.kind === "archive"
              ? "Archiving can’t be undone. Past schedules keep their copy."
              : "You can make it active again later."}
          </p>
        </RecordStatusConfirmation>
      )}
      {switchDialog && (
        <DirtySwitchDialog
          subject={open ? savedTitle(open.row) : "this shift"}
          busy={busy}
          {...switchDialog}
        />
      )}
    </section>
  );
}
