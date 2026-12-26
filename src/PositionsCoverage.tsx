import { positionRestrictions } from "./components/restrictionTargets";
import { Activity, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { DirtyPageGuard, DirtySwitchDialog, LoadError } from "./RecordControls";
import { UnsavedIndicator } from "./components/RecordStatusTag";
import { RestrictionsPanel } from "./components/RestrictionsPanel";
import { useDraftSwitch } from "./hooks/useDraftSwitch";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { hasDialogDraft } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import { getSettings } from "./lib/ipc";
import { policyFromSettings } from "./lib/schedulingPolicy";
import { CoverageTemplates } from "./coverage/CoverageTemplates";
import { DateCoverage } from "./coverage/DateCoverage";
import { PositionsSection } from "./coverage/PositionsSection";
import { WeeklyNeeds } from "./coverage/WeeklyNeeds";
import { useWeeklyNeeds } from "./coverage/useWeeklyNeeds";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { isActive } from "./lib/records";
import { listShiftTemplates } from "./lib/shiftTemplates";
import {
  coveragePlanLabels,
  listCoverageTemplates,
  listPositions,
} from "./lib/positionsCoverage";

/** The week, and the rarer things reached from it. */
type View = "week" | "date" | "plans" | "positions" | "restrictions";

const titles: Record<Exclude<View, "week">, string> = {
  date: "Change one date",
  plans: "Coverage plans and holidays",
  positions: "Positions",
  restrictions: "Who can't work a position",
};
const intros: Record<Exclude<View, "week">, string> = {
  date: "Ask for more or fewer people on a single date.",
  plans: "Other plans for a weekday, and the ones holidays use.",
  positions: "Names, codes and the order on the board.",
  restrictions: "Keep someone off a position.",
};
/** What the open view's unsaved changes are to, for the question before leaving. */
const subjects: Record<View, string> = {
  week: "",
  date: "the numbers for one date",
  plans: "this coverage plan",
  positions: "",
  restrictions: "this restriction",
};

export function PositionsCoverage() {
  const edits = useDraftSwitch();
  const [positionDirty, setPositionDirty] = useState(false);
  // Switching views can hide the position editor or replace a plan or date.
  // Keep the active view in place until its write has settled.
  const [savingCoverage, setSavingCoverage] = useState(false);
  const [params, setParams] = useSearchParams();
  const employeeParam = params.get("employee");
  const dateParam = params.get("date");
  /** "holiday" opens the plans that holidays use. */
  const plansParam = params.get("plans");
  const linked: View = employeeParam
    ? "restrictions"
    : dateParam
      ? "date"
      : plansParam
        ? "plans"
        : "week";
  const [view, setView] = useState<View>(linked);
  // A link to one date or plan doesn't need every weekday. Once opened,
  // keep the week and any staged counts alive across tab changes.
  const [weekOpened, setWeekOpened] = useState(view === "week");
  if (view === "week" && !weekOpened) setWeekOpened(true);
  const [seen, setSeen] = useState({ employeeParam, dateParam, plansParam });
  const otherView =
    dateParam !== seen.dateParam || plansParam !== seen.plansParam;
  if (employeeParam !== seen.employeeParam || otherView) {
    setSeen({ employeeParam, dateParam, plansParam });
    // Clearing the employee picker leaves the restrictions open.
    if (employeeParam || otherView) setView(linked);
  }
  // Changes to linked records invalidate the coverage views together.
  const [version, setVersion] = useState(0);
  const key = String(version);
  const positions = useCommandQuery(key, () => listPositions());
  const templates = useCommandQuery(key, () => listCoverageTemplates());
  const planLabels = useMemo(
    () => coveragePlanLabels(templates.data ?? []),
    [templates.data],
  );
  const shifts = useCommandQuery(key, () => listShiftTemplates("all"));
  const settings = useCommandQuery(weekOpened ? key : null, getSettings);
  const policy = useMemo(
    () => policyFromSettings(settings.data ?? []),
    [settings.data],
  );
  const activePositionsCount = useMemo(
    () => (positions.data ? positions.data.filter(isActive).length : null),
    [positions.data],
  );
  const plansCount = templates.data?.length ?? null;
  const error =
    (view !== "restrictions" && positions.error) ||
    templates.error ||
    shifts.error ||
    (view === "week" && settings.error);
  const refreshSources = () => setVersion((v) => v + 1);
  useOtherScreenChanges(refreshSources);
  // Held here, so numbers changed in the week outlast a look at another view.
  const needs = useWeeklyNeeds({
    // A plan-only refresh can keep the week until its default IDs change.
    // A new source version must wait for its own plan list.
    templates: weekOpened && !templates.stale ? templates.data : null,
    planLabels,
    version,
  });
  const weekDirty = needs.changed.size > 0;
  const loading =
    !error &&
    (view === "week"
      ? !positions.data || !shifts.data || (!needs.week && !needs.error)
      : view === "plans"
        ? !positions.data || !shifts.data || !templates.data
        : view === "positions" && !positions.data);
  const loadingText =
    view === "week" ? "Reading the week…" : `Reading ${view}…`;
  useAnnouncement(loading ? loadingText : null);

  const focusAfterRender = useFocusAfterRender();
  function open(next: View) {
    if (next === view || savingCoverage || needs.saving) return;
    edits.change(() => {
      setView(next);
      focusAfterRender(() => document.getElementById("page-title"));
    });
  }
  // Leaves the date, person or plans of a link behind, so stale query params
  // never linger across tabs.
  useEffect(() => {
    if (!params.size || edits.dirty) return;
    const next = new URLSearchParams(params);
    let changed = false;
    if (view !== "restrictions" && next.has("employee")) {
      next.delete("employee");
      changed = true;
    }
    if (view !== "date" && next.has("date")) {
      next.delete("date");
      changed = true;
    }
    if (view !== "plans" && next.has("plans")) {
      next.delete("plans");
      changed = true;
    }
    if (changed) setParams(next, { replace: true });
  }, [view, params, edits.dirty, setParams]);
  const unsaved = [
    weekDirty && "the week's numbers",
    positionDirty && "this position",
    edits.dirty && subjects[view],
  ].filter((subject) => !!subject);
  const hiddenEdits =
    (weekDirty && view !== "week") || (positionDirty && view !== "positions");
  const loadError = error && (
    <LoadError message={error} onRetry={refreshSources} />
  );
  const navTabs: readonly {
    id: View;
    label: string;
    count?: number | null;
    dirty?: boolean;
  }[] = [
    { id: "week", label: "Normal week", dirty: weekDirty && view !== "week" },
    { id: "date", label: "Single date" },
    { id: "plans", label: "Coverage plans", count: plansCount },
    {
      id: "positions",
      label: "Positions",
      count: activePositionsCount,
      dirty: positionDirty && view !== "positions",
    },
    { id: "restrictions", label: "Restrictions" },
  ];
  const onTabsKeyDown = useTablistKeys(
    navTabs.map((t) => t.id),
    view,
    open,
  );
  const subNav = (
    <nav className="wn-subtabs" aria-label="Coverage sections">
      <div
        className="segmented"
        role="tablist"
        aria-label="Coverage view"
        onKeyDown={onTabsKeyDown}
      >
        {navTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            {...tabProps(view === tab.id)}
            aria-disabled={savingCoverage || needs.saving || edits.saving}
            onClick={() => open(tab.id)}
          >
            {tab.label}
            {tab.count !== undefined && tab.count !== null
              ? ` (${tab.count})`
              : ""}
            {tab.dirty && <UnsavedIndicator />}
          </button>
        ))}
      </div>
    </nav>
  );

  return (
    <section
      className={`page wn-page${view === "week" ? "" : " is-form"}`}
      aria-labelledby="page-title"
    >
      <DirtyPageGuard
        dirty={hiddenEdits ? "hidden" : unsaved.length > 0}
        guardSearch={
          edits.dirty ||
          edits.saving ||
          savingCoverage ||
          needs.saving ||
          ((next) =>
            view === "week" &&
            hasDialogDraft() &&
            Boolean(
              next.get("date") || next.get("plans") || next.get("employee"),
            ))
        }
        subject={unsaved.join(" and ")}
      />
      {edits.pending && (
        <DirtySwitchDialog
          subject={subjects[view]}
          onCancel={edits.cancel}
          onDiscard={edits.discard}
        />
      )}
      {subNav}
      {view === "week" ? (
        <WeeklyNeeds
          needs={needs}
          positions={positions.data}
          shifts={shifts.data}
          workweekStart={policy.workweekStart}
          overtimeThreshold={
            settings.currentData ? policy.weeklyOvertimeThresholdMinutes : null
          }
          version={version}
          refreshSources={refreshSources}
          onOpenPositions={() => open("positions")}
          sourcesCurrent={
            !!positions.currentData &&
            !!shifts.currentData &&
            !!templates.currentData
          }
        >
          {loadError}
          {loading && <p className="status-line">{loadingText}</p>}
        </WeeklyNeeds>
      ) : (
        <>
          <header className="view-head wn-head">
            <div>
              <h1 id="page-title" tabIndex={-1}>
                {titles[view]}
              </h1>
              <p>{intros[view]}</p>
            </div>
          </header>
          {loadError}
          {loading && <p className="status-line">{loadingText}</p>}
        </>
      )}
      {positions.data && (
        <Activity mode={view === "positions" ? "visible" : "hidden"}>
          <PositionsSection
            formDirty={positionDirty}
            setFormDirty={setPositionDirty}
            onSavingChange={setSavingCoverage}
            positions={positions.data}
            reloadPositions={positions.reload}
            positionsPending={positions.loading || !!positions.error}
          />
        </Activity>
      )}
      {view === "restrictions" && (
        <RestrictionsPanel
          edits={edits}
          target={positionRestrictions}
          targets={positions}
        />
      )}
      {view === "date" && (
        <DateCoverage
          key={dateParam}
          initialDate={dateParam}
          positions={positions.data}
          shifts={shifts.data}
          planLabels={planLabels}
          edits={edits}
          onSavingChange={setSavingCoverage}
        />
      )}
      {view === "plans" && positions.data && templates.data && shifts.data && (
        <CoverageTemplates
          key={plansParam}
          initialDay={plansParam === "holiday" ? "holiday_custom" : "monday"}
          edits={edits}
          positions={positions.data}
          saving={savingCoverage}
          onSavingChange={setSavingCoverage}
          onItemsSaved={needs.reload}
          onPlanSaved={templates.reload}
          templates={templates.data}
          planLabels={planLabels}
          shifts={shifts.data}
          sourceRefresh={version}
          refreshSources={refreshSources}
        />
      )}
    </section>
  );
}
