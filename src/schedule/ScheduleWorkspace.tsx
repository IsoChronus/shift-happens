import { useAsyncQuery } from "../hooks/useCommandQuery";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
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
  type Location,
} from "react-router";
import { LoadError, NavigationGuard, RecordFeedback } from "../RecordControls";
import { LoadingLine } from "../components/LoadingLine";
import { UnkeptDrafts } from "../draft/UnkeptDrafts";
import {
  forgetUnkept,
  keepDraftState,
  readKeepDraftState,
  type ArchivedDraftOutcome,
} from "../draft/unkeptDrafts";
import { useRecordChanges } from "../hooks/useOtherScreenChanges";
import {
  hasDialogDraft,
  hasPendingLeave,
  hasPendingWrite,
  pendingDrafts,
} from "../hooks/useWindowDraft";
import type { GenerationResult, RebuildResult } from "../lib/generation";
import { readCommandResult } from "../lib/ipc";
import { announce, useAnnouncement } from "../lib/announce";
import type { Feedback } from "../lib/recordFeedback";
import {
  getScheduleDashboard,
  scheduleHref,
  wasScheduleDeleted,
  type Schedule,
} from "../lib/schedules";
import { dropCarried } from "../typeIt/opener";
import { PlanWorkspace } from "./PlanWorkspace";
import { SetupChecklist } from "./SetupChecklist";
import { StaleCurrentNotice } from "./StaleCurrentNotice";
import { useCurrentSelection } from "./useCurrentSelection";
import { focusWorkspaceHeader } from "./useTitleFocus";

const DraftPage = lazy(() =>
  import("../draft/DraftPage").then((module) => ({
    default: module.DraftPage,
  })),
);

/**
 * The Schedule screen. It opens the plan named by `?id`, or else the current
 * plan, or else the most recent one; that fallback never changes the saved
 * current selection. `?open=issues` opens that panel once. `?open=generate`
 * shows the page that builds a new schedule instead, for as long as the
 * address says so. With no plans it shows what to set up first.
 */
export function ScheduleWorkspace() {
  const location = useLocation();
  // Check when entering an address. During a deletion the screen that
  // started it still owns its confirmation, pending navigation and feedback.
  const deleted = useMemo(() => {
    const id = new URLSearchParams(location.search).get("id");
    return id && wasScheduleDeleted(id);
  }, [location]);
  return deleted ? <Navigate replace to="/" /> : <ScheduleScreen />;
}

function ScheduleScreen() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { keep: keepDraft, archived: routeArchived } = readKeepDraftState(
    location.state,
  );
  const drafting = params.get("open") === "generate";
  const [setupRefresh, setSetupRefresh] = useState(0);
  const [setupBlocked, setSetupBlocked] = useState(false);
  // After deletion even a temporary fallback to the last result could
  // reopen the removed plan. Ordinary refreshes keep the current editor.
  const [lastDeleted, setLastDeleted] = useState("");
  const requestedId =
    params.get("id") === lastDeleted ? null : params.get("id");
  const { data, stale, loading, error, reload } = useAsyncQuery(
    lastDeleted,
    async () => {
      const dashboard = readCommandResult(
        await getScheduleDashboard("workspace"),
      );
      const schedules = [
        ...dashboard.recent.map((item) => item.schedule),
        ...dashboard.older,
      ];
      return {
        dashboard,
        schedules,
        archivedCount: dashboard.archived_count ?? 0,
      };
    },
  );
  const loaded = stale ? null : data;
  const [notice, setNotice] = useState<Feedback | null>(null);
  const [generated, setGenerated] = useState<Schedule | null>(null);
  const [lastGenerationResult, setLastGenerationResult] =
    useState<GenerationResult | null>(null);
  const [lastRebuild, setLastRebuild] = useState<RebuildResult | null>(null);
  // A message from before the draft page would come back after it, even one
  // that was dismissed.
  if (drafting && notice) setNotice(null);
  // Where focus goes once the next plan (or the empty state) is on screen.
  const pendingFocus = useRef<"switch" | "removed" | "lost" | null>(null);
  // Imports can add employees here. Other local plan edits don't affect setup.
  useRecordChanges((command, fromElsewhere) => {
    if (fromElsewhere) reload();
    if (fromElsewhere || command === "create_schedule_import")
      setSetupRefresh((value) => value + 1);
  });
  const dashboard = loaded?.dashboard;
  const current = dashboard?.current ?? null;
  // On plain `/`, hold the active implicit schedule across background dashboard
  // refreshes (such as Copy Week creating a later-end-date draft during a held
  // leave) so the keyed workspace never swaps out from under the user.
  const [implicitId, setImplicitId] = useState<string | null>(null);
  const shownId = dashboard?.shown?.schedule.id ?? null;
  const implicitAlive =
    requestedId === null &&
    !drafting &&
    implicitId !== null &&
    implicitId !== lastDeleted &&
    (loaded
      ? loaded.schedules.some((s) => s.id === implicitId && !s.archived_at)
      : true);
  if (requestedId !== null || drafting) {
    if (implicitId !== null) setImplicitId(null);
  } else if (!implicitAlive && shownId !== implicitId) {
    setImplicitId(shownId);
  }
  const resolvedId = requestedId ?? (implicitAlive ? implicitId : shownId);
  const [openedScheduleId, setOpenedScheduleId] = useState<string | null>(null);
  const [loadedScheduleId, setLoadedScheduleId] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  if (openedScheduleId && openedScheduleId !== resolvedId)
    setOpenedScheduleId(null);
  if (loadedScheduleId && loadedScheduleId !== resolvedId)
    setLoadedScheduleId(null);
  const [pendingArchiveOutcome, setPendingArchiveOutcome] =
    useState<ArchivedDraftOutcome | null>(routeArchived);
  if (
    routeArchived &&
    !drafting &&
    routeArchived.winnerId === resolvedId &&
    loadedScheduleId !== routeArchived.winnerId &&
    (pendingArchiveOutcome?.winnerId !== routeArchived.winnerId ||
      pendingArchiveOutcome.archivedName !== routeArchived.archivedName)
  ) {
    setPendingArchiveOutcome(routeArchived);
  } else if (
    pendingArchiveOutcome &&
    (drafting ||
      resolvedId !== pendingArchiveOutcome.winnerId ||
      loadedScheduleId === pendingArchiveOutcome.winnerId)
  ) {
    setPendingArchiveOutcome(null);
  }
  const handlePlanOpened = useCallback((schedule: Schedule) => {
    setOpenedScheduleId(schedule.id);
  }, []);
  const handlePlanLoaded = useCallback((schedule: Schedule) => {
    setLoadedScheduleId(schedule.id);
  }, []);
  // Deletion and the draft page ask by themselves before they leave.
  const confirmedExit = useRef(false);
  const leavingDraft = useRef(false);
  const [deferred, setDeferred] = useState<{
    key: string;
    path: string;
    params: URLSearchParams;
  } | null>(null);
  if (deferred && deferred.key !== location.key) setDeferred(null);
  function losesEdits(next: Location) {
    if (confirmedExit.current) return false;
    if (!pendingDrafts()) return false;
    const to = new URLSearchParams(next.search);
    if (next.pathname !== "/" || drafting || to.get("open") === "generate")
      return true;
    // A shortcut within this plan replaces any open dialog. Still allow
    // removing one-time parameters and pinning the current plan.
    if (
      (hasPendingWrite() || hasDialogDraft()) &&
      (to.has("open") || to.has("assignment"))
    )
      return true;
    const nextId =
      to.get("id") ??
      (requestedId === null ? resolvedId : dashboard?.shown?.schedule.id);
    return nextId !== resolvedId;
  }
  async function leaveAfterConfirmation(path: string, replace = false) {
    confirmedExit.current = true;
    try {
      await navigate(path, { replace });
    } finally {
      confirmedExit.current = false;
    }
  }
  async function openKeptDraft(winner: Schedule, archivedOther?: Schedule) {
    const outcome = archivedOther
      ? {
          archivedName: archivedOther.name,
          winnerId: winner.id,
          winnerName: winner.name,
        }
      : undefined;
    const state = keepDraftState(outcome);
    if (archivedOther) {
      confirmedExit.current = true;
      try {
        await navigate(scheduleHref(winner.id), {
          state,
          replace: winner.id === resolvedId,
        });
      } finally {
        confirmedExit.current = false;
      }
      if (winner.id === resolvedId) setReloadToken((token) => token + 1);
      return;
    }
    await navigate(scheduleHref(winner.id), { state });
  }
  async function showDraftResult(path: string, replace = false) {
    // Carry the unsaved name and any removal error in the same render that
    // releases the write guard. A native close can precede the route change.
    if (replace && (leavingDraft.current || hasPendingLeave()))
      setDeferred({
        key: location.key,
        path,
        params: new URL(path, window.location.href).searchParams,
      });
    // Keep the link the manager chose during the write.
    if (!leavingDraft.current) return leaveAfterConfirmation(path, replace);
  }
  // One-time address requests clear once settled. Keep-draft handoffs wait
  // until the target schedule actually loads without error and unarchived.
  const settled = requestedId !== null || loaded !== null || error !== "";
  useEffect(() => {
    if (drafting || !settled) return;
    const hasOneTimeParams = params.has("open") || params.has("assignment");
    const targetId = requestedId ?? resolvedId;
    const keepConfirmed = Boolean(
      keepDraft && targetId && openedScheduleId === targetId,
    );
    const loadedOtherStatus = Boolean(
      keepDraft && targetId && loadedScheduleId === targetId && !keepConfirmed,
    );
    const keepWithoutPlan = Boolean(
      keepDraft && !targetId && loaded !== null && !error,
    );
    if (
      !hasOneTimeParams &&
      !keepConfirmed &&
      !loadedOtherStatus &&
      !keepWithoutPlan
    )
      return;
    if (keepConfirmed && targetId) forgetUnkept(targetId);
    const next = new URLSearchParams(params);
    if (hasOneTimeParams) {
      next.delete("open");
      next.delete("assignment");
      next.delete("employee");
      next.delete("absent");
      next.delete("start");
      next.delete("end");
    }
    const preserveKeep =
      keepDraft && !keepConfirmed && !loadedOtherStatus && !keepWithoutPlan;
    setParams(next, {
      replace: true,
      state: preserveKeep ? keepDraftState(routeArchived ?? undefined) : null,
    });
  }, [
    drafting,
    settled,
    params,
    setParams,
    keepDraft,
    routeArchived,
    requestedId,
    resolvedId,
    openedScheduleId,
    loadedScheduleId,
    loaded,
    error,
  ]);
  // Drafts are built, rebuilt and discarded on their own page.
  useEffect(() => {
    if (!drafting) return;
    return () => {
      pendingFocus.current = "switch";
      reload();
    };
  }, [drafting, reload]);
  // After switching plans, focus moves to the new plan's name. After a plan
  // is deleted, it moves to the heading of whatever replaces it.
  const opensPanel = params.has("open") || params.has("assignment");
  const openedId = useRef<string | null>(null);
  useEffect(() => {
    if (drafting) return;
    const before = openedId.current;
    openedId.current = resolvedId;
    // A link to another plan went away with the old one, and focus with it.
    // A panel that the address opens takes focus itself.
    if (
      pendingFocus.current === null &&
      before &&
      resolvedId &&
      before !== resolvedId &&
      !opensPanel &&
      document.activeElement === document.body
    )
      pendingFocus.current = "lost";
    const pending = pendingFocus.current;
    if (pending === null) return;
    if (!loaded && (pending === "removed" || !resolvedId)) return;
    const heading = document.getElementById("page-title");
    // A draft that was just added has no title until the list is read again.
    if (!heading && loading) return;
    pendingFocus.current = null;
    // The user may have moved on while the list was read.
    if (pending === "lost" && document.activeElement !== document.body) return;
    if (heading instanceof HTMLHeadingElement) focusWorkspaceHeader(heading);
    else heading?.focus({ preventScroll: true });
    if (pending !== "removed")
      announce(`Opened ${heading?.textContent ?? "schedule"}`);
  }, [drafting, resolvedId, loaded, loading, opensPanel]);
  const selection = useCurrentSelection(
    current?.setting_revision ?? null,
    (result, changed) => {
      setNotice(result);
      if (changed) reload();
    },
  );
  function created(result: GenerationResult) {
    setGenerated(result.schedule);
    setLastGenerationResult(result);
    reload();
  }
  function deleted(schedule: Schedule, feedback: Feedback) {
    setNotice(feedback);
    // The list still names the deleted plan, so the workspace waits for a
    // fresh one before choosing what to show.
    pendingFocus.current = "removed";
    setLastDeleted(schedule.id);
    if (!hasPendingLeave()) void leaveAfterConfirmation("/", true);
  }
  // Assignment edits return a new revision without reloading the dashboard.
  // Keep duplicate plan labels current even after switching to another plan.
  const [editedRevisions, setEditedRevisions] = useState(
    () => new Map<string, number>(),
  );
  const schedules = useMemo(
    () =>
      loaded?.schedules.map((plan) => {
        const revision = editedRevisions.get(plan.id);
        return revision && revision > plan.revision
          ? { ...plan, revision }
          : plan;
      }) ?? [],
    [loaded, editedRevisions],
  );
  const summary =
    dashboard?.shown?.schedule.id === resolvedId
      ? dashboard.shown
      : dashboard?.recent.find((r) => r.schedule.id === resolvedId);
  const initial =
    schedules.find((s) => s.id === resolvedId) ??
    summary?.schedule ??
    (generated?.id === resolvedId ? generated : null);
  // The first one about a shift is shown. Those of the build count again for a
  // shift that the rebuild filled, once that is undone.
  const generationWarnings = useMemo(
    () =>
      [lastRebuild, lastGenerationResult].flatMap((run) =>
        run?.schedule.id === resolvedId ? run.warnings : [],
      ),
    [lastRebuild, lastGenerationResult, resolvedId],
  );
  const isCurrent =
    current?.kind === "current" && current.schedule.id === resolvedId;
  useAnnouncement(
    !drafting && !resolvedId && loading && !loaded && !error
      ? "Loading schedules…"
      : null,
  );
  const guard = (
    <NavigationGuard
      losesEdits={({ nextLocation }) => {
        const blocked = losesEdits(nextLocation);
        leavingDraft.current = drafting && blocked;
        return blocked;
      }}
      onLeave={() => {
        leavingDraft.current = false;
        // Back should return to the replacement draft, not its deleted
        // predecessor. A router navigation here would drop the held link.
        // A browser Back may already have moved to a different entry.
        if (deferred) {
          const { history } = window;
          const state = history.state as { key?: string } | null;
          if ((state?.key ?? "default") === deferred.key)
            history.replaceState(state, "", `#${deferred.path}`);
        }
      }}
      onStay={() => {
        leavingDraft.current = false;
        // Reset the blocked navigation before replacing the old draft URL.
        if (deferred)
          queueMicrotask(
            () => void leaveAfterConfirmation(deferred.path, true),
          );
        dropCarried();
        pendingFocus.current = null;
      }}
    />
  );
  if (drafting)
    return (
      <>
        <Suspense fallback={<LoadingLine text="Opening the draft page…" />}>
          <DraftPage
            params={deferred?.params ?? params}
            schedules={loaded ? schedules : null}
            schedulesLoading={loading}
            error={error}
            onReload={reload}
            onGenerated={created}
            onRebuilt={setLastRebuild}
            go={showDraftResult}
          />
        </Suspense>
        {guard}
      </>
    );
  return (
    <section
      className="page page-workspace"
      aria-labelledby="page-title"
      aria-busy={loading && !loaded}
    >
      {current?.kind === "stale_setting" && (
        <StaleCurrentNotice
          busy={selection.busy}
          onSetCurrent={
            resolvedId && initial && !initial.archived_at
              ? () => selection.set(resolvedId)
              : undefined
          }
          onClear={selection.clear}
        />
      )}
      <RecordFeedback
        feedback={notice}
        busy={selection.busy}
        onReload={() => {
          setNotice(null);
          reload();
        }}
        reloadLabel="Reload"
      />
      {error && <LoadError message={error} onRetry={reload} />}
      <UnkeptDrafts schedules={schedules} onDiscarded={reload} />
      {resolvedId ? (
        <PlanWorkspace
          key={resolvedId}
          scheduleId={resolvedId}
          initial={initial}
          initialOpenShifts={
            summary && summary.schedule.revision === initial?.revision
              ? summary.open_shift_count
              : null
          }
          kind={
            isCurrent
              ? "current"
              : requestedId === null &&
                  current?.kind !== "current" &&
                  shownId === resolvedId
                ? "most_recent"
                : null
          }
          current={current}
          schedules={schedules}
          scheduleList={
            !loaded || error ? "unavailable" : loading ? "refreshing" : "ready"
          }
          generationWarnings={generationWarnings}
          archivedOutcome={pendingArchiveOutcome}
          reloadToken={reloadToken}
          onOpened={handlePlanOpened}
          onLoaded={handlePlanLoaded}
          onOpenKeptDraft={openKeptDraft}
          onEdited={({ id, revision }) =>
            setEditedRevisions((prior) => new Map(prior).set(id, revision))
          }
          onPlansChanged={reload}
          onDeleted={deleted}
          onGenerate={() => void navigate("/?open=generate")}
          onSwitch={() => {
            pendingFocus.current = "switch";
          }}
        />
      ) : (
        <>
          <header className="view-head is-bordered">
            <div>
              <h1 id="page-title" tabIndex={-1} className="ws-title">
                Schedule
              </h1>
              {loaded && (
                <p>
                  {loaded.archivedCount > 0
                    ? "No schedule is active. Go through the setup list below, then build the next one."
                    : "No schedules yet. Go through the setup list below, then build your first one."}
                </p>
              )}
            </div>
            {loaded && (
              <div className="cluster push">
                <Link className="btn" to="/schedules">
                  All schedules
                </Link>
                <Link
                  className={setupBlocked ? "btn" : "btn btn-primary"}
                  to="/?open=generate"
                >
                  New schedule
                </Link>
              </div>
            )}
          </header>
          {loading && !loaded && !error && (
            <p className="status-line">Loading schedules…</p>
          )}
          {loaded && (
            <>
              <SetupChecklist
                refresh={setupRefresh}
                onBlockedChange={setSetupBlocked}
              />
              {loaded.archivedCount > 0 && (
                <p className="ws-archived-note">
                  <Link to="/schedules?show=archived">
                    {loaded.archivedCount}{" "}
                    {loaded.archivedCount === 1
                      ? "archived schedule"
                      : "archived schedules"}{" "}
                    in All schedules
                  </Link>
                </p>
              )}
            </>
          )}
        </>
      )}
      {guard}
    </section>
  );
}
