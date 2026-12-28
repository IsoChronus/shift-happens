import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";
import { MenuChevron, Popover } from "./Popover";
import { LoadError, NavigationGuard, RecordFeedback } from "./RecordControls";
import { LoadingLine } from "./components/LoadingLine";
import { UnkeptDrafts } from "./draft/UnkeptDrafts";
import { keepDraftState } from "./draft/unkeptDrafts";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { pendingDrafts } from "./hooks/useWindowDraft";
import { holidayLabels } from "./holidays/labels";
import { importScheduleRoute } from "./lib/appManifest";
import { dayTitle } from "./lib/handoffWeeks";
import { listHolidays } from "./lib/holidays";
import { getSettings, readCommandResult } from "./lib/ipc";
import { PERIOD_WEEKS, type PeriodWeeks } from "./lib/periods";
import { readPreference, writePreference } from "./lib/preferences";
import { errorText, type Feedback } from "./lib/recordFeedback";
import { isActive } from "./lib/records";
import { policyFromSettings } from "./lib/schedulingPolicy";
import {
  deleteSchedule,
  getCurrentSchedule,
  listSchedules,
  planChoiceDetails,
  publicationLead,
  scheduleHref,
  type Schedule,
} from "./lib/schedules";
import {
  PlanLifecycleDialog,
  type Lifecycle,
} from "./schedule/PlanLifecycleDialog";
import { ScheduleTools, type ScheduleTool } from "./schedule/ScheduleTools";
import { useCurrentSelection } from "./schedule/useCurrentSelection";
import { useWorkspaceOperation } from "./schedule/useWorkspaceOperation";
import { ScheduleList } from "./year/ScheduleList";
import { YearAxis } from "./year/YearAxis";
import { allListFilters } from "./year/listFilters";
import type { ScheduleActions } from "./year/scheduleActions";
import { useShiftCounts } from "./year/useShiftCounts";
import {
  axisFrom,
  dayNumber,
  habitWeeks,
  adjacentWindow,
  openPeriods,
  draftGroups,
  timelineOverlaps,
  usualMonth,
  type ShiftCount,
  type Reminder,
} from "./year/yearPlan";

const CompareDrafts = lazy(() =>
  import("./schedule/CompareDrafts").then((m) => ({
    default: m.CompareDrafts,
  })),
);
const RosterChanges = lazy(() =>
  import("./schedule/RosterChanges").then((m) => ({
    default: m.RosterChanges,
  })),
);
const PublicationDialog = lazy(() =>
  import("./schedule/PublicationDialog").then((m) => ({
    default: m.PublicationDialog,
  })),
);
const FairnessHistory = lazy(() =>
  import("./schedule/FairnessHistory").then((m) => ({
    default: m.FairnessHistory,
  })),
);

const NO_SCHEDULES: readonly Schedule[] = [];
const WEEKS_KEY = "shifthappens.new-schedule-weeks";

type Tool = ScheduleTool | "history";

/** The year ahead, and every saved schedule. Opening one shows it in the
 * Schedule workspace. */
export function AllSchedules() {
  const [params] = useSearchParams();
  const legacyId = params.get("id");
  if (legacyId) return <Navigate replace to={scheduleHref(legacyId)} />;
  if (params.get("tool") === "import")
    return <Navigate replace to={importScheduleRoute.path} />;
  return <SchedulesPage />;
}

function SchedulesPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const locationState: unknown = useLocation().state;
  const confirmedExit = useRef(false);
  async function openKeptDraft(winner: Schedule, archivedOther?: Schedule) {
    const state = keepDraftState(
      archivedOther
        ? {
            archivedName: archivedOther.name,
            winnerId: winner.id,
            winnerName: winner.name,
          }
        : undefined,
    );
    if (archivedOther) {
      confirmedExit.current = true;
      try {
        await navigate(scheduleHref(winner.id), { state });
      } finally {
        confirmedExit.current = false;
      }
      return;
    }
    await navigate(scheduleHref(winner.id), { state });
  }
  function update(
    name: "show" | "from" | "publish" | "tool",
    value: string | null,
  ) {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true, state: locationState });
  }

  // An address with `show` is the list; without it, the year.
  const filter =
    allListFilters.find((item) => item.value === params.get("show"))?.value ??
    null;
  const today = useLocalToday();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();

  const settings = useCommandQuery("publication", getSettings);
  const lead = settings.data && publicationLead(settings.data);
  // No setting read yet means unknown, not off.
  const reminder: Reminder = !settings.data
    ? { kind: settings.error ? "failed" : "loading" }
    : lead === null
      ? { kind: "off" }
      : { kind: "on", lead };

  const saved = useAsyncQuery("schedules", async () => {
    const [schedules, current] = await Promise.all([
      listSchedules("all").then(readCommandResult),
      getCurrentSchedule().then(readCommandResult),
    ]);
    return {
      schedules,
      active: schedules.filter((s) => !s.archived_at),
      current,
      drafts: draftGroups(schedules),
      details: planChoiceDetails(schedules),
    };
  });
  const loaded = saved.data;
  const { reload } = saved;
  const active = loaded?.active ?? NO_SCHEDULES;
  const currentId =
    loaded?.current.kind === "current" ? loaded.current.schedule.id : null;

  const timeline = filter === null;
  const timelinePlans = timeline ? active : NO_SCHEDULES;
  const usualFrom = useMemo(
    () => usualMonth(timelinePlans, lead, today),
    [timelinePlans, lead, today],
  );
  const from = params.get("from") ?? "";
  const axis = useMemo(
    () => axisFrom(from) ?? axisFrom(usualFrom)!,
    [from, usualFrom],
  );
  const earlier = timeline ? adjacentWindow(axis.from, -1) : null;
  const later = timeline ? adjacentWindow(axis.from, 1) : null;
  const overlaps = useMemo(
    () => timelineOverlaps(timelinePlans),
    [timelinePlans],
  );
  const onScreen = useMemo(
    () =>
      timeline
        ? active.filter(
            (s) =>
              dayNumber(s.start_date) < axis.end &&
              dayNumber(s.end_date) >= axis.start,
          )
        : active,
    [timeline, active, axis.start, axis.end],
  );
  const shiftCounts = useShiftCounts(onScreen);
  const counts = shiftCounts.data ?? new Map<string, ShiftCount>();

  const firstYear = Number(axis.from.slice(0, 4));
  const lastYear = Number(axis.months.at(-1)!.key.slice(0, 4));
  const holidays = useAsyncQuery(
    filter ? null : `${firstYear}-${lastYear}`,
    async () => {
      const rows = readCommandResult(
        await listHolidays(firstYear, lastYear - firstYear),
      );
      const label = holidayLabels(rows);
      return rows
        .filter(isActive)
        .flatMap((holiday) =>
          [holiday.resolved_date, ...holiday.following_dates].flatMap((date) =>
            date
              ? [
                  {
                    day: dayNumber(date),
                    label: `${label(holiday)} ${dayTitle(date)}`,
                  },
                ]
              : [],
          ),
        )
        .sort((a, b) => a.day - b.day);
    },
  );

  // The usual length applies until the manager picks another one.
  const habit = useMemo(() => habitWeeks(timelinePlans), [timelinePlans]);
  const [chosenWeeks, setChosenWeeks] = useState<PeriodWeeks | null>(
    () =>
      PERIOD_WEEKS.find((w) => String(w) === readPreference(WEEKS_KEY)) ?? null,
  );
  const weeks = chosenWeeks ?? habit;
  function chooseWeeks(next: PeriodWeeks) {
    const choice = next === habit ? null : next;
    setChosenWeeks(choice);
    writePreference(WEEKS_KEY, choice === null ? "" : String(choice));
  }
  const weekStart = timeline
    ? policyFromSettings(settings.data ?? []).workweekStart
    : null;
  const periods = useMemo(
    () =>
      weekStart
        ? openPeriods(timelinePlans, today, weeks, weekStart, axis)
        : [],
    [timelinePlans, today, weeks, weekStart, axis],
  );

  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const toolParam = params.get("tool");
  const requestedTool: Tool | null =
    toolParam === "compare" || toolParam === "copy" || toolParam === "history"
      ? toolParam
      : null;
  const [openedToolParam, setOpenedToolParam] = useState<string | null>(null);
  if (requestedTool !== openedToolParam) {
    setOpenedToolParam(requestedTool);
    if (requestedTool) setTool(requestedTool);
  }
  const clearToolParam = useEffectEvent(() => update("tool", null));
  useEffect(() => {
    if (requestedTool) clearToolParam();
  }, [requestedTool]);
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);
  const [changes, setChanges] = useState<{
    schedule: Schedule;
    source: "published" | "final" | "record";
  } | null>(null);
  const publishId = params.get("publish");
  const fromInbox =
    publishId &&
    active.find((plan) => plan.id === publishId && plan.status === "final");
  const [stalePublishNotice, setStalePublishNotice] = useState(false);
  // Consume an Inbox link once the final is available. Clearing the address
  // on save would replace a Back request already waiting for that save.
  const [openedPublication, setOpenedPublication] = useState<string | null>(
    null,
  );
  const requested = fromInbox ? fromInbox.id : null;
  if (requested !== openedPublication) {
    setOpenedPublication(requested);
    if (fromInbox) {
      setStalePublishNotice(false);
      setChanges({ schedule: fromInbox, source: "record" });
    }
  }
  const stalePublishLink = Boolean(loaded && publishId && !fromInbox);
  if (stalePublishLink && !stalePublishNotice) {
    setStalePublishNotice(true);
  }
  const clearPublicationLink = useEffectEvent(() => update("publish", null));
  useEffect(() => {
    if (requested || stalePublishLink) clearPublicationLink();
  }, [requested, stalePublishLink]);
  const [comparing, setComparing] = useState<Schedule | null>(null);
  const comparison = useMemo(() => {
    if (!comparing) return null;
    const group = loaded?.drafts.get(comparing.id);
    // The pair can have changed since the dialog opened. Both choices can
    // still exist even if the draft that opened the dialog was finalized.
    if (!group)
      return (
        loaded?.active.filter(
          (s) =>
            s.status === "draft" &&
            s.start_date === comparing.start_date &&
            s.end_date === comparing.end_date,
        ) ?? []
      );
    return [
      ...group.filter((s) => s.id === comparing.id),
      ...group.filter((s) => s.id !== comparing.id),
    ];
  }, [comparing, loaded]);
  const { busy, run } = useWorkspaceOperation("schedules", "");
  const selection = useCurrentSelection(
    loaded?.current.setting_revision ?? null,
    (result, changed) => {
      setFeedback(result);
      if (changed) reload();
    },
  );

  useOtherScreenChanges(() => {
    reload();
    settings.reload();
    holidays.reload();
    shiftCounts.reload();
  });

  /** The row or button an action started from may be gone after a reload. */
  function reloadFromHeading() {
    reload();
    focusAfterRender(() => heading.current);
  }

  // Renaming or reopening can also take a row off the list. Its button had the
  // focus, so keyboard users then continue from the heading.
  const lastFocused = useRef<Element>(null);
  useEffect(() => {
    if (!lastFocused.current || lastFocused.current.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement === document.body) heading.current?.focus();
  }, [loaded]);

  const hasAnySchedules = (loaded?.schedules.length ?? 0) > 0;
  const canCompareDrafts = (loaded?.drafts.size ?? 0) > 0;
  const archivedCount = loaded ? loaded.schedules.length - active.length : 0;

  async function previewDelete(schedule: Schedule) {
    await run(async (isOpen) => {
      setFeedback(null);
      try {
        const result = await deleteSchedule(
          schedule.id,
          schedule.revision,
          false,
        );
        if (!isOpen()) return;
        if (result.status === "requires_confirmation")
          setLifecycle({ kind: "delete", schedule, preview: result.data });
        else
          setFeedback(
            "error" in result
              ? {
                  message: result.error.message,
                  stale: result.status === "stale_revision",
                  failed: true,
                }
              : {
                  message: "Reload the schedules before deleting this one.",
                  stale: true,
                  failed: true,
                },
          );
      } catch (error) {
        if (isOpen())
          setFeedback({
            message: errorText(error),
            stale: false,
            failed: true,
          });
      }
    });
  }

  const actions: ScheduleActions = {
    busy: busy || selection.busy,
    setCurrent: (schedule) => selection.set(schedule.id),
    clearCurrent: () => selection.clear(),
    open: (kind, schedule) => {
      setFeedback(null);
      setLifecycle({ kind, schedule });
    },
    remove: (schedule) => void previewDelete(schedule),
    changes: (schedule, source) => setChanges({ schedule, source }),
    compare: setComparing,
  };
  // Keep publication recording explicit so requesting "published" comparison
  // always opens RosterChanges even on an active final with no current date.
  const recording = changes?.source === "record";

  const partialErrors = [
    settings.error && {
      label: "publish reminders",
      retry: settings.reload,
    },
    shiftCounts.error && {
      label: "open shift counts",
      retry: shiftCounts.reload,
    },
    timeline &&
      holidays.error && {
        label: "holidays",
        retry: holidays.reload,
      },
  ].filter(Boolean) as { label: string; retry: () => void }[];

  return (
    <section
      className="page yr-page"
      aria-labelledby="page-title"
      onFocus={(event) => {
        lastFocused.current = event.target;
      }}
    >
      <NavigationGuard
        losesEdits={({ currentLocation, nextLocation }) => {
          if (confirmedExit.current || !pendingDrafts()) return false;
          if (currentLocation.pathname !== nextLocation.pathname) return true;
          if (currentLocation.search === nextLocation.search) return false;
          const next = new URLSearchParams(nextLocation.search);
          return (
            !!next.get("id") ||
            (!!next.get("publish") && next.get("publish") !== publishId)
          );
        }}
      />
      <header className="view-head">
        <div>
          <h1 id="page-title" ref={heading} tabIndex={-1}>
            All schedules
          </h1>
          <p>
            {filter
              ? "Find any schedule by its name, dates or state."
              : loaded && active.length === 0
                ? loaded.schedules.length === 0
                  ? "There are no schedules yet. Start the first one below."
                  : "No schedule is active. Start the next one below."
                : "When each schedule has to reach staff, and which one to start next."}
          </p>
        </div>
        <div className="cluster push">
          <div className="segmented" role="group" aria-label="Schedules layout">
            <button
              type="button"
              aria-pressed={timeline}
              onClick={() => update("show", null)}
            >
              Timeline
            </button>
            <button
              type="button"
              aria-pressed={!timeline}
              onClick={() => update("show", "non_archived")}
            >
              Table
            </button>
          </div>
          <Popover
            label={
              <>
                More
                <MenuChevron />
              </>
            }
            ariaLabel="More schedule tools"
            className="btn"
            panelLabel="More schedule tools"
            panelClassName="menu"
          >
            <Link
              role="menuitem"
              className="menu-item"
              to={importScheduleRoute.path}
            >
              Import schedule…
            </Link>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={!hasAnySchedules}
              title={
                hasAnySchedules
                  ? undefined
                  : "Create a schedule first to copy a week."
              }
              onClick={() => setTool("copy")}
            >
              Copy a week…
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={!canCompareDrafts}
              title={
                canCompareDrafts
                  ? undefined
                  : "Create at least two active drafts covering the same dates to compare."
              }
              onClick={() => setTool("compare")}
            >
              Compare drafts…
            </button>
            <hr className="menu-sep" />
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={!hasAnySchedules}
              title={
                hasAnySchedules
                  ? undefined
                  : "No schedules available for analytics yet."
              }
              onClick={() => setTool("history")}
            >
              History &amp; analytics…
            </button>
          </Popover>
          <Link className="btn btn-primary" to="/?open=generate">
            New schedule
          </Link>
        </div>
      </header>

      {loaded?.current.kind === "stale_setting" && (
        <p className="notice notice-warn notice-inline">
          <span>
            The saved current schedule is missing or archived.{" "}
            <Link to="/">Review it in Schedule</Link>
          </span>
        </p>
      )}
      <UnkeptDrafts schedules={active} onDiscarded={reload} />
      <RecordFeedback
        feedback={feedback}
        busy={actions.busy}
        onReload={() => {
          setFeedback(null);
          reload();
        }}
        reloadLabel="Reload schedules"
      />
      {saved.error && (
        <LoadError
          message={`The schedules couldn’t be loaded. ${saved.error}`}
          onRetry={reload}
        />
      )}
      {partialErrors.length > 0 && (
        <div className="notice notice-warn notice-inline" role="status">
          <span>
            Some extra details couldn’t load (
            {partialErrors.map((e) => e.label).join(", ")}).
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              for (const item of partialErrors) item.retry();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {!loaded && !saved.error && <LoadingLine text="Loading schedules…" />}
      {stalePublishNotice && (
        <p className="notice notice-warn notice-inline">
          <span>The selected schedule is no longer an active final.</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setStalePublishNotice(false)}
          >
            Dismiss
          </button>
        </p>
      )}

      {loaded && filter && (
        <ScheduleList
          schedules={loaded.schedules}
          filter={filter}
          onFilter={(next) => update("show", next)}
          today={today}
          reminder={reminder}
          counts={counts}
          details={loaded.details}
          drafts={loaded.drafts}
          currentId={currentId}
          actions={actions}
        />
      )}
      {loaded && !filter && (
        <>
          <div className="yr-tools">
            <div className="cluster" role="group" aria-label="Months shown">
              <button
                type="button"
                className="btn btn-sm"
                disabled={earlier === null}
                onClick={() => update("from", earlier)}
              >
                <span aria-hidden="true">‹</span> Earlier
              </button>
              <strong className="yr-range" aria-live="polite">
                {axis.label}
              </strong>
              <button
                type="button"
                className="btn btn-sm"
                disabled={later === null}
                onClick={() => update("from", later)}
              >
                Later <span aria-hidden="true">›</span>
              </button>
              {axis.from !== usualFrom && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={() => update("from", null)}
                >
                  Back to today
                </button>
              )}
            </div>
            <div className="yr-length">
              <label className="yr-length-field">
                <span>Plan length</span>
                <select
                  aria-label="Default length for unstarted periods"
                  value={weeks}
                  onChange={(e) =>
                    chooseWeeks(Number(e.target.value) as PeriodWeeks)
                  }
                >
                  {PERIOD_WEEKS.map((w) => (
                    <option key={w} value={w}>
                      {w} {w === 1 ? "week" : "weeks"}
                    </option>
                  ))}
                </select>
              </label>
              {archivedCount > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={() => update("show", "archived")}
                >
                  Archived ({archivedCount})
                </button>
              )}
            </div>
          </div>
          <YearAxis
            axis={axis}
            today={today}
            schedules={onScreen}
            overlaps={overlaps}
            periods={periods}
            holidays={holidays.currentData ?? []}
            reminder={reminder}
            counts={counts}
            details={loaded.details}
            drafts={loaded.drafts}
            currentId={currentId}
            archivedCount={archivedCount}
            actions={actions}
          />
        </>
      )}

      {lifecycle && (
        <PlanLifecycleDialog
          lifecycle={lifecycle}
          planDetail={loaded?.details.get(lifecycle.schedule.id)}
          isCurrent={lifecycle.schedule.id === currentId}
          busy={busy}
          runOperation={run}
          feedback={feedback}
          setFeedback={setFeedback}
          onClose={() => setLifecycle(null)}
          onChanged={() => {
            setLifecycle(null);
            if (lifecycle.kind === "archive") reloadFromHeading();
            else reload();
          }}
          onDeleted={(_, result) => {
            setLifecycle(null);
            setFeedback(result);
            reloadFromHeading();
          }}
        />
      )}
      {changes && recording && (
        <Suspense fallback={<LoadingLine text="Loading publication…" />}>
          <PublicationDialog
            key={changes.schedule.id}
            schedule={changes.schedule}
            detail={loaded?.details.get(changes.schedule.id)}
            onSaved={(date) => {
              const name = changes.schedule.name;
              setChanges(null);
              setFeedback({
                message: date
                  ? `Recorded publication for ${name}.`
                  : `Cleared publication date for ${name}.`,
                failed: false,
                stale: false,
              });
              reloadFromHeading();
            }}
            onReviewChanges={() =>
              setChanges({ schedule: changes.schedule, source: "published" })
            }
            onReload={() => {
              setChanges(null);
              reloadFromHeading();
            }}
            onClose={() => setChanges(null)}
          />
        </Suspense>
      )}
      {changes && !recording && (
        <Suspense fallback={<LoadingLine text="Loading changes…" />}>
          <RosterChanges
            key={changes.schedule.id}
            source={changes.source === "final" ? "final" : "published"}
            schedule={changes.schedule}
            onManagePublication={() =>
              setChanges({ schedule: changes.schedule, source: "record" })
            }
            onClose={() => setChanges(null)}
          />
        </Suspense>
      )}
      {comparison && (
        <Suspense fallback={<LoadingLine text="Loading schedule tools…" />}>
          <CompareDrafts
            currentScheduleId={currentId}
            onChanged={reload}
            onReloadPlans={reload}
            onOpenKeptDraft={openKeptDraft}
            plans={comparison}
            onClose={() => setComparing(null)}
          />
        </Suspense>
      )}
      {tool && (
        <Suspense fallback={<LoadingLine text="Loading schedule tools…" />}>
          {tool === "history" ? (
            <FairnessHistory
              mode="history"
              schedules={saved.currentData?.schedules}
              onClose={(publicationChanged) => {
                if (publicationChanged) reload();
                setTool(null);
              }}
            />
          ) : (
            <ScheduleTools
              available={
                tool === "copy"
                  ? saved.currentData?.schedules
                  : loaded?.schedules
              }
              currentScheduleId={currentId}
              onChanged={reload}
              onReloadPlans={reload}
              onOpenKeptDraft={openKeptDraft}
              key={tool}
              tool={tool}
              onClose={() => {
                setTool(null);
                // Cancel goes away with it. A dialog gives focus back itself.
                focusAfterRender(() => heading.current, true);
              }}
            />
          )}
        </Suspense>
      )}
    </section>
  );
}
