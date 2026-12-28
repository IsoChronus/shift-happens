import { Activity, useEffect, useMemo, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { DirtyPageGuard, DirtySwitchDialog, LoadError } from "./RecordControls";
import { UnsavedIndicator } from "./components/RecordStatusTag";
import { useDraftSwitch } from "./hooks/useDraftSwitch";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { hasDialogDraft } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import { getSettings } from "./lib/ipc";
import { policyFromSettings } from "./lib/schedulingPolicy";
import { DateCoverage } from "./coverage/DateCoverage";
import { PositionsSection } from "./coverage/PositionsSection";
import { WeeklyNeeds, type NeedsScope } from "./coverage/WeeklyNeeds";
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

/** Flattened 4-tab Coverage & positions setup:
 * Normal week, Holiday & alt plans, Single-date overrides, and Positions. */
type View = "week" | "date" | "positions";
type TopTab = "normal" | "plans" | "date" | "positions";

/** What the open view's unsaved changes are to, for the question before leaving. */
const subjects: Record<View, string> = {
  week: "coverage plan numbers",
  date: "the numbers for one date",
  positions: "",
};

function scopeForParam(plansParam: string | null): NeedsScope {
  if (plansParam === "holiday") return "holiday";
  if (plansParam) return "alternatives";
  return "normal";
}

function cleanedFromKey(state: unknown): string | null {
  if (
    typeof state === "object" &&
    state !== null &&
    "coverageCleanedFromKey" in state &&
    typeof (state as { coverageCleanedFromKey?: unknown })
      .coverageCleanedFromKey === "string"
  ) {
    return (state as { coverageCleanedFromKey: string }).coverageCleanedFromKey;
  }
  return null;
}

export function PositionsCoverage() {
  const [params, setParams] = useSearchParams();
  const employeeParam = params.get("employee");
  // Legacy position-restriction links go straight to People, where RoleMatrix
  // and PersonSheet share StaffTargetMatrix (A-173 / A-197).
  if (employeeParam) {
    return (
      <Navigate
        replace
        to={`/employees?employee=${encodeURIComponent(employeeParam)}`}
      />
    );
  }
  return <PositionsCoverageScreen params={params} setParams={setParams} />;
}

function PositionsCoverageScreen({
  params,
  setParams,
}: {
  params: URLSearchParams;
  setParams: ReturnType<typeof useSearchParams>[1];
}) {
  const location = useLocation();
  const edits = useDraftSwitch();
  const [positionDirty, setPositionDirty] = useState(false);
  const [savingCoverage, setSavingCoverage] = useState(false);
  const dateParam = params.get("date");
  /** "holiday" opens holiday plans directly inside Weekly & holiday needs. */
  const plansParam = params.get("plans");
  const linked: View = dateParam ? "date" : "week";
  const [view, setView] = useState<View>(linked);
  const [needsScope, setNeedsScope] = useState<NeedsScope>(() =>
    scopeForParam(plansParam),
  );
  const [weekOpened, setWeekOpened] = useState(view === "week");
  if (view === "week" && !weekOpened) setWeekOpened(true);
  const [seen, setSeen] = useState({
    key: location.key,
    dateParam,
    plansParam,
  });
  // Distinguish our own one-time query-param cleanup from incoming deep links
  // or browser Back/Forward so clearing ?date= or ?plans= never overrides the
  // tab the user just selected.
  if (
    location.key !== seen.key ||
    dateParam !== seen.dateParam ||
    plansParam !== seen.plansParam
  ) {
    const isOwnCleanup = cleanedFromKey(location.state) === seen.key;
    const prevPlansParam = seen.plansParam;
    const paramsChanged =
      dateParam !== seen.dateParam || plansParam !== seen.plansParam;
    setSeen({ key: location.key, dateParam, plansParam });
    if (paramsChanged && !isOwnCleanup) {
      setView(linked);
      if (plansParam !== prevPlansParam) {
        setNeedsScope(scopeForParam(plansParam));
      }
    }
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
  const error =
    positions.error ||
    templates.error ||
    shifts.error ||
    (view === "week" && settings.error);
  const refreshSources = () => setVersion((v) => v + 1);
  useOtherScreenChanges(refreshSources);
  const needs = useWeeklyNeeds({
    templates: weekOpened && !templates.stale ? templates.data : null,
    planLabels,
    version,
  });
  const weekDirty = needs.changed.size > 0 || needs.orphaned.length > 0;
  const loading =
    !error &&
    (view === "week"
      ? !positions.data ||
        !shifts.data ||
        !templates.data ||
        (needsScope === "normal" && !needs.week && !needs.error)
      : view === "positions" && !positions.data);
  const loadingText =
    view === "week" ? "Reading coverage needs…" : `Reading ${view}…`;
  useAnnouncement(loading ? loadingText : null);

  const focusAfterRender = useFocusAfterRender();
  const activeTab: TopTab =
    view === "week" ? (needsScope === "normal" ? "normal" : "plans") : view;
  function openTab(next: TopTab, focusHeading = false) {
    if (next === activeTab || savingCoverage || needs.saving) return;
    edits.change(() => {
      if (next === "normal") {
        setView("week");
        setNeedsScope("normal");
      } else if (next === "plans") {
        setView("week");
        setNeedsScope((cur) => (cur === "normal" ? "holiday" : cur));
      } else {
        setView(next);
      }
      focusAfterRender(() =>
        focusHeading
          ? document.getElementById("page-title")
          : document.getElementById(`coverage-tab-${next}`),
      );
    });
  }
  function changeScope(next: NeedsScope) {
    if (next === needsScope || savingCoverage || needs.saving) return;
    edits.change(() => {
      setNeedsScope(next);
    });
  }

  // Clear one-shot query params once consumed on another tab.
  useEffect(() => {
    if (!params.size || edits.dirty) return;
    const next = new URLSearchParams(params);
    let changed = false;
    if (view !== "date" && next.has("date")) {
      next.delete("date");
      changed = true;
    }
    if ((view !== "week" || needsScope === "normal") && next.has("plans")) {
      next.delete("plans");
      changed = true;
    }
    if (changed) {
      setParams(next, {
        replace: true,
        state: { coverageCleanedFromKey: location.key },
      });
    }
  }, [view, needsScope, params, edits.dirty, setParams, location.key]);

  const unsaved = [
    weekDirty && "the week's numbers",
    positionDirty && "this position",
    edits.dirty && subjects[view],
  ].filter((subject): subject is string => Boolean(subject));
  const hiddenEdits =
    (weekDirty && (view !== "week" || needsScope !== "normal")) ||
    (positionDirty && view !== "positions");
  const loadError = error && (
    <LoadError message={error} onRetry={refreshSources} />
  );
  const navTabs: readonly {
    id: TopTab;
    label: string;
    count?: number | null;
    dirty?: boolean;
  }[] = [
    {
      id: "normal",
      label: "Normal week",
      dirty: weekDirty && activeTab !== "normal",
    },
    {
      id: "plans",
      label: "Holiday & alt plans",
      dirty:
        edits.dirty &&
        view === "week" &&
        needsScope !== "normal" &&
        activeTab !== "plans",
    },
    { id: "date", label: "Single-date overrides" },
    {
      id: "positions",
      label: "Positions",
      count: activePositionsCount,
      dirty: positionDirty && activeTab !== "positions",
    },
  ];
  const onTabsKeyDown = useTablistKeys(
    navTabs.map((t) => t.id),
    activeTab,
    openTab,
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
            {...tabProps(activeTab === tab.id, `coverage-tab-${tab.id}`)}
            aria-disabled={savingCoverage || needs.saving || edits.saving}
            onClick={() => openTab(tab.id)}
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
      <header className="view-head wn-head">
        <div>
          <h1 id="page-title" tabIndex={-1}>
            Coverage &amp; positions
          </h1>
          <p>
            Weekly staffing targets, holiday plans, date overrides, and
            positions.
          </p>
        </div>
      </header>
      {subNav}
      {view === "week" ? (
        <WeeklyNeeds
          needs={needs}
          scope={needsScope}
          onScopeChange={changeScope}
          edits={edits}
          templates={templates.data}
          planLabels={planLabels}
          positions={positions.data}
          shifts={shifts.data}
          workweekStart={policy.workweekStart}
          overtimeThreshold={
            settings.currentData ? policy.weeklyOvertimeThresholdMinutes : null
          }
          version={version}
          refreshSources={refreshSources}
          onSavingChange={setSavingCoverage}
          onOpenPositions={() => openTab("positions", true)}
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
    </section>
  );
}
