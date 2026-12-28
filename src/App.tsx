import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  Link,
  matchPath,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import { AppRail } from "./AppRail";
import { onAppEvent } from "./lib/appEvents";
import { isShortcutsKey, isTypingTarget } from "./lib/dialogFocus";
import { errorText } from "./lib/recordFeedback";
import { announce, useAnnouncement } from "./lib/announce";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { HelpContent, HelpQuickReference } from "./HelpContent";
import {
  applyTheme,
  followTheme,
  rememberTheme,
  rememberedTheme,
} from "./lib/theme";
import {
  getThemeDefinition,
  normalizeThemePreference,
  type ThemePreference,
} from "./lib/themes";
import { Backup } from "./Backup";
import { CommandPalette } from "./CommandPalette";
import {
  CommandActionsContext,
  type CommandActions,
} from "./typeIt/commandActions";
import { openTypeIt } from "./typeIt/opener";
import { InboxPage } from "./InboxPage";
import { CloseIcon } from "./components/icons";
import { LoadingLine } from "./components/LoadingLine";
import { ModalDialog } from "./components/ModalDialog";
import type { ThemeSaveStatus } from "./PreferencesScreen";
import { toggleRailMode, useRailMode } from "./lib/layout";
import {
  EMPTY_ATTENTION,
  loadAttentionSummary,
  refreshBackupStatus,
  refreshDraftDeadlines,
  refreshPublications,
  refreshRequests,
  type AttentionSummary,
} from "./lib/attentionSignals";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { beginWrite, useWriteGuard } from "./hooks/useWindowDraft";
import { useShellContext } from "./lib/shellStatus";
import {
  getSettings,
  readCommandResult,
  updateManagerSetting,
  type SettingValue,
  type SettingView,
} from "./lib/ipc";
import {
  importScheduleRoute,
  legacyRoutes,
  managerRoutes,
  routeByKey,
  type ManagerRoute,
} from "./lib/appManifest";
import { SetupLayout } from "./setup/SetupLayout";
import {
  startupWarnings,
  type RestoreOutcome,
  type StartupReport,
} from "./lib/startup";

function restoreNotice(outcome: RestoreOutcome | null) {
  if (!outcome) return "";
  const file = outcome.source_name ?? "a backup";
  return outcome.status === "abandoned"
    ? `The restore from ${file} could not be applied. Your data was not changed.`
    : `Restored from ${file}. See the Backup page for details.`;
}

// These edits can change shift details in the Inbox, but leave the count,
// setup checklist and backup status shown on other pages unchanged.
const scheduleOnlyEdits = new Set([
  "update_schedule",
  "edit_schedule_assignment",
  "edit_schedule_assignment_pair",
  "swap_schedule_assignments",
  "replay_schedule_assignment",
  "restore_draft_snapshot",
  "rebuild_schedule",
  "add_schedule_shift",
  "remove_schedule_shift",
  "save_accepted_findings",
  "remove_accepted_findings",
  "set_current_schedule",
  "clear_current_schedule",
  "remove_import_name",
]);

// After the first schedule, the shell no longer displays setup readiness.
// These edits don't change requests, publication reminders or backup status.
function changesSetupOnly(command: string) {
  return (
    command.endsWith("_restriction") ||
    command.endsWith("_availability_entry") ||
    command.endsWith("_shift_template") ||
    command.endsWith("_shift_position") ||
    command.endsWith("_coverage_item") ||
    command.endsWith("_coverage_template") ||
    command.endsWith("_holiday") ||
    command === "create_availability_series" ||
    command === "reset_employment_defaults" ||
    command === "update_date_coverage" ||
    command === "swap_position_order" ||
    command === "update_set_schedule"
  );
}

// Launch opens the Inbox. Load the editor when its route is requested.
const ScheduleWorkspace = lazy(() =>
  import("./schedule/ScheduleWorkspace").then((module) => ({
    default: module.ScheduleWorkspace,
  })),
);
const AllSchedules = lazy(() =>
  import("./AllSchedules").then((module) => ({ default: module.AllSchedules })),
);
const ImportSchedulePage = lazy(() =>
  import("./schedule/ImportSchedule").then((module) => ({
    default: module.ImportSchedulePage,
  })),
);
const Holidays = lazy(() =>
  import("./holidays/HolidaysPage").then((module) => ({
    default: module.Holidays,
  })),
);
const RulesScreen = lazy(() =>
  import("./RulesScreen").then((module) => ({ default: module.RulesScreen })),
);
const PreferencesScreen = lazy(() =>
  import("./PreferencesScreen").then((module) => ({
    default: module.PreferencesScreen,
  })),
);
const About = lazy(() =>
  import("./About").then((module) => ({ default: module.About })),
);
const AvailabilityPto = lazy(() =>
  import("./availability/AvailabilityPtoPage").then((module) => ({
    default: module.AvailabilityPto,
  })),
);
const Employees = lazy(() =>
  import("./employees/EmployeesPage").then((module) => ({
    default: module.Employees,
  })),
);
const PositionsCoverage = lazy(() =>
  import("./PositionsCoverage").then((module) => ({
    default: module.PositionsCoverage,
  })),
);
const ShiftTemplates = lazy(() =>
  import("./shift-templates/ShiftTemplatesPage").then((module) => ({
    default: module.ShiftTemplates,
  })),
);

function NotFoundPage() {
  return (
    <section className="page page-narrow" aria-labelledby="page-title">
      <header className="view-head">
        <div>
          <h1 id="page-title">This screen does not exist</h1>
          <p>
            Choose a screen from the navigation or return to Schedule or Inbox.
          </p>
        </div>
      </header>
      <div className="cluster">
        <Link className="btn btn-primary" to="/">
          Go to Schedule
        </Link>
        <Link className="btn" to={routeByKey.inbox.path}>
          Open Inbox
        </Link>
      </div>
    </section>
  );
}

/** Old screen addresses, merged into Schedule, open the matching plan or dialog there. */
function LegacyRedirect({ path }: { path: (typeof legacyRoutes)[number] }) {
  const { search } = useLocation();
  const old = new URLSearchParams(search);
  const next = new URLSearchParams();
  const id = old.get("id");
  if (id) next.set("id", id);
  const assignment = old.get("assignment");
  if (path === "/schedule-editor" && assignment)
    next.set("assignment", assignment);
  if (path === "/validation") next.set("open", "issues");
  if (path === "/generate-schedule") next.set("open", "generate");
  const query = next.toString();
  return <Navigate replace to={query ? `/?${query}` : "/"} />;
}

function routeTitleLabel(pathname: string, search: string): string {
  const matched = managerRoutes.find((item) =>
    matchPath({ path: item.path, end: true }, pathname),
  );
  if (matched) return matched.label;
  if (matchPath({ path: importScheduleRoute.path, end: true }, pathname)) {
    return importScheduleRoute.label;
  }
  if (matchPath({ path: "/settings", end: true }, pathname)) {
    const tab = new URLSearchParams(search).get("tab");
    return tab === "appearance" || tab === "welcome"
      ? routeByKey.appearance.label
      : routeByKey.settings.label;
  }
  if (legacyRoutes.some((path) => matchPath({ path, end: true }, pathname))) {
    return routeByKey.schedule.label;
  }
  return "Page not found";
}

/** Redirects legacy `/settings` URLs to `/rules` or `/appearance`. */
function LegacySettingsRedirect() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const tab = params.get("tab");
  if (tab === "appearance" || tab === "welcome") {
    const section = tab === "welcome" ? "welcome" : params.get("section");
    const target = section
      ? `/appearance?section=${encodeURIComponent(section)}`
      : "/appearance";
    return <Navigate replace to={target} />;
  }
  return <Navigate replace to="/rules" />;
}

function preferenceWriter(key: "theme_preference" | "welcome_completed") {
  let confirmed: SettingView | undefined;
  let uncertain = false;
  let sequence = 0;
  let pending = Promise.resolve();
  async function refresh() {
    const settings = readCommandResult(await getSettings());
    const current = settings.find((setting) => setting.key === key);
    if (!current) throw new Error("This preference could not be loaded.");
    return current;
  }
  return {
    initialize(initial: SettingView) {
      if (confirmed) return false;
      confirmed = initial;
      // Keep a fallback for a pending write without replacing the user's choice.
      return sequence === 0;
    },
    save(
      value: SettingValue,
      saved: () => void,
      failed: (error: unknown, previous: SettingView | undefined) => void,
    ) {
      const ticket = ++sequence;
      const finish = beginWrite(
        key === "theme_preference" ? "the theme" : "the welcome preference",
        "window",
      );
      pending = pending.then(async () => {
        let completed = false;
        try {
          let retried = false;
          while (ticket === sequence) {
            if (!confirmed || uncertain) {
              confirmed = await refresh();
              uncertain = false;
              if (ticket !== sequence) return;
            }
            if (
              confirmed.value?.kind === value.kind &&
              confirmed.value.value === value.value
            )
              break;
            // A lost reply could hide a commit, even for a superseded choice.
            uncertain = true;
            const result = await updateManagerSetting(
              key,
              value,
              confirmed.revision,
            );
            if (result.status === "stale_revision" && !retried) {
              retried = true;
              continue;
            }
            confirmed = readCommandResult(result);
            uncertain = false;
            break;
          }
          if (ticket === sequence) saved();
          completed = true;
        } catch (error) {
          if (ticket === sequence) failed(error, confirmed);
        } finally {
          // A newer selection owns both the guard and any failure notice.
          finish(completed || ticket !== sequence);
        }
      });
    },
  };
}

function welcomeDone(setting: SettingView | undefined) {
  return setting?.value?.kind === "boolean" ? setting.value.value : null;
}

function shellNotice(content: ReactNode, dismiss: () => void, error = false) {
  if (!content) return null;
  return (
    <div
      className={`notice ${error ? "notice-error" : "notice-info"} is-dismissible`}
    >
      <p className="prewrap">{content}</p>
      <button
        className="btn btn-sm btn-quiet modal-close-btn"
        type="button"
        aria-label="Dismiss notice"
        title="Dismiss"
        onClick={(event) => {
          focusNearestHeading(event);
          dismiss();
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

export function App({
  startup,
  firstTheme,
}: {
  startup: StartupReport;
  firstTheme: ThemePreference | null;
}) {
  const main = useRef<HTMLElement>(null);
  const screenOpened = useRef(0);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const railMode = useRailMode();
  const shellContext = useShellContext();

  // Dismissing the read error still lets Appearance recover the preferences.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [themeError, setThemeError] = useState("");
  const [themeSaveStatus, setThemeSaveStatus] =
    useState<ThemeSaveStatus>("idle");
  const [windowCloseError, setWindowCloseError] = useState("");
  // Carry the creation guard through the settings read until the theme
  // writer takes over. Ordinary launches have no pending choice.
  const [readingFirstTheme, setReadingFirstTheme] = useState(!!firstTheme);
  useWriteGuard(
    readingFirstTheme,
    "the new workspace",
    loadError !== null || !!themeError,
    "window",
  );
  const [theme, setTheme] = useState<ThemePreference>(
    () => firstTheme ?? rememberedTheme(),
  );
  const [themeWriter] = useState(() => preferenceWriter("theme_preference"));
  const [welcomeError, setWelcomeError] = useState("");
  const [welcomeWriter] = useState(() => preferenceWriter("welcome_completed"));
  const [showAllNotices, setShowAllNotices] = useState(false);
  const [help, setHelp] = useState<{
    topic: string | null;
    section?: "start" | "how" | "labels" | "keys" | "privacy" | undefined;
    request: number;
  } | null>(null);

  const [startupDismissed, setStartupDismissed] = useState(false);
  const backupPage = pathname === routeByKey.backup.path;
  const startupNotice = useMemo(() => {
    if (startupDismissed) return "";
    // Backup always shows the detailed outcome, even after dismissal.
    return [
      backupPage ? "" : restoreNotice(startup.restore),
      ...startupWarnings(startup.warnings, startup.restore),
    ]
      .filter(Boolean)
      .join("\n");
  }, [startup, startupDismissed, backupPage]);
  const [operationNotice, setOperationNotice] = useState<{
    message: string;
    /** Present for stopped backups, even if there was no recorded attempt. */
    backupFailureId?: string | null;
    backupWarnings?: string | null;
  } | null>(null);
  const backupProblem = operationNotice?.backupFailureId !== undefined;
  const [toast, setToast] = useState("");
  const [toastHeld, setToastHeld] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [attention, setAttention] = useState<AttentionSummary>(EMPTY_ATTENTION);
  const [attentionLoading, setAttentionLoading] = useState(false);
  const today = useLocalToday();
  const attentionRequest = useRef<Promise<AttentionSummary> | null>(null);
  const latestAttention = useRef(EMPTY_ATTENTION);
  const attentionTimer = useRef<{ id: number; requestsOnly: boolean } | null>(
    null,
  );

  useEffect(() => onAppEvent("window-close-error", setWindowCloseError), []);

  const loadAttention = useCallback(
    (refresh?: (current: AttentionSummary) => Promise<AttentionSummary>) => {
      const previous = latestAttention.current;
      // A partial refresh must not drop a pending refresh for other records.
      const request =
        refresh &&
        !attentionRequest.current &&
        !attentionTimer.current &&
        previous !== EMPTY_ATTENTION &&
        !previous.incomplete
          ? refresh(previous)
          : loadAttentionSummary(today, previous);
      window.clearTimeout(attentionTimer.current?.id);
      attentionTimer.current = null;
      attentionRequest.current = request;
      void request
        .then((next) => {
          if (request !== attentionRequest.current) return;
          latestAttention.current = next;
          setAttention(next);
        })
        .catch(() => {})
        .finally(() => {
          if (request === attentionRequest.current) {
            attentionRequest.current = null;
            setAttentionLoading(false);
          }
        });
    },
    [today],
  );

  const refreshAttention = useCallback(() => {
    setAttentionLoading(true);
    loadAttention();
  }, [loadAttention]);

  const beforeInbox = useRef<string>(routeByKey.schedule.path);
  useEffect(() => {
    if (pathname !== routeByKey.inbox.path)
      beforeInbox.current = pathname + search;
  }, [pathname, search]);

  const inInbox = useEffectEvent(() => pathname === routeByKey.inbox.path);
  const [printingHelp, setPrintingHelp] = useState(false);

  useEffect(() => {
    if (!help) return;
    const onBeforePrint = () => flushSync(() => setPrintingHelp(true));
    const onAfterPrint = () => setPrintingHelp(false);
    window.addEventListener("beforeprint", onBeforePrint);
    window.addEventListener("afterprint", onAfterPrint);
    return () => {
      window.removeEventListener("beforeprint", onBeforePrint);
      window.removeEventListener("afterprint", onAfterPrint);
    };
  }, [help]);

  useEffect(() => {
    // InboxPage already refreshes on entry and whenever the day changes.
    if (!inInbox()) loadAttention();
    const unsubscribe = onAppEvent(
      "operation",
      ({
        command,
        id,
        keepStaffNames,
        changesRecords,
        changesBackupHistory,
        status,
      }) => {
        if (changesBackupHistory) {
          loadAttention(refreshBackupStatus);
          return;
        }
        if (!changesRecords || status !== "success") return;
        if (command === "update_roster_publication") {
          loadAttention((previous) => refreshPublications(previous, today));
          return;
        }
        const current = latestAttention.current;
        if (!inInbox() && !current.incomplete && current !== EMPTY_ATTENTION) {
          if (scheduleOnlyEdits.has(command)) return;
          if (!current.setup && !attentionRequest.current) {
            if (changesSetupOnly(command)) return;
            if (keepStaffNames) return;
          }
          if (command === "update_manager_setting" && !current.setup) {
            if (id === "publication_lead_days")
              loadAttention((previous) =>
                refreshDraftDeadlines(previous, today),
              );
            return;
          }
        }
        const pending = attentionTimer.current;
        window.clearTimeout(pending?.id);
        const requestsOnly =
          command.endsWith("_pto_entry") &&
          !current.setup &&
          (!pending || pending.requestsOnly);
        const timerId = window.setTimeout(() => {
          attentionTimer.current = null;
          loadAttention(requestsOnly ? refreshRequests : undefined);
        }, 220);
        attentionTimer.current = { id: timerId, requestsOnly };
      },
    );
    return () => {
      window.clearTimeout(attentionTimer.current?.id);
      attentionTimer.current = null;
      unsubscribe();
    };
  }, [loadAttention, today]);

  const focusAfterRender = useFocusAfterRender();
  const handleToggleRail = useCallback(() => {
    const next = toggleRailMode();
    announce(next === "expanded" ? "Sidebar expanded" : "Sidebar collapsed");
  }, []);

  const loadPreferences = useCallback(
    (settings: readonly SettingView[], opening = false) => {
      const themeSetting = settings.find((s) => s.key === "theme_preference");
      const welcomeSetting = settings.find(
        (s) => s.key === "welcome_completed",
      );
      if (!themeSetting || !welcomeSetting) {
        setLoadError("Could not load workspace preferences.");
        return;
      }
      setLoadError(null);
      if (themeWriter.initialize(themeSetting)) {
        if (firstTheme) {
          themeWriter.save(
            { kind: "string", value: firstTheme },
            () => rememberTheme(firstTheme),
            (error) =>
              setThemeError(`Could not save this theme. ${errorText(error)}`),
          );
        } else if (themeSetting.value?.kind === "string") {
          const normalized = normalizeThemePreference(themeSetting.value.value);
          if (normalized) {
            setTheme(normalized);
            rememberTheme(normalized);
          }
        }
      }
      const done = welcomeDone(welcomeSetting);
      // WelcomeModal is retired in favor of Help -> Getting started; quietly
      // mark legacy uncompleted workspaces so no startup modal interrupts launch.
      if (
        welcomeWriter.initialize(welcomeSetting) &&
        opening &&
        done === false
      ) {
        welcomeWriter.save(
          { kind: "boolean", value: true },
          () => {},
          () => {},
        );
      }
    },
    [firstTheme, themeWriter, welcomeWriter],
  );

  useEffect(() => {
    let canceled = false;
    void getSettings()
      .then(readCommandResult)
      .then((settings) => {
        if (canceled) return;
        loadPreferences(settings, true);
        setReadingFirstTheme(false);
      })
      .catch((error: unknown) => {
        if (canceled) return;
        setLoadError(`Could not load preferences. ${errorText(error)}`);
        setReadingFirstTheme(false);
      });
    return () => {
      canceled = true;
    };
  }, [firstTheme, loadPreferences]);

  useEffect(() => followTheme(theme), [theme]);

  const selectTheme = useCallback(
    (next: ThemePreference) => {
      setTheme(next);
      applyTheme(next);
      setToast("");
      setThemeError("");
      setThemeSaveStatus("saving");
      themeWriter.save(
        { kind: "string", value: next },
        () => {
          rememberTheme(next);
          setThemeError("");
          setThemeSaveStatus("saved");
          const label = `${getThemeDefinition(next).name} theme saved`;
          setToast(label);
        },
        (error) => {
          setThemeSaveStatus("error");
          setThemeError(`Could not save this theme. ${errorText(error)}`);
        },
      );
    },
    [themeWriter],
  );

  useEffect(() => {
    if (!toast || toastHeld) return;
    const timer = window.setTimeout(() => setToast(""), 4200);
    return () => window.clearTimeout(timer);
  }, [toast, toastHeld]);

  useAnnouncement(toast);
  useAnnouncement(loadError, "assertive");
  useAnnouncement(themeError, "assertive");
  useAnnouncement(welcomeError, "assertive");
  useAnnouncement(windowCloseError, "assertive");
  useAnnouncement(startupNotice);
  useAnnouncement(
    operationNotice?.message,
    backupProblem ? "assertive" : "polite",
    operationNotice,
  );

  const committedScreen = useEffectEvent(() => pathname);
  useLayoutEffect(() => {
    return onAppEvent(
      "operation",
      ({ command, id, origin, started, status, message }) => {
        if (
          command === "update_manager_setting" &&
          (id === "theme_preference" || id === "welcome_completed")
        )
          return;
        const screen = (hash: string) => hash.slice(1).split("?")[0] || "/";
        const current = committedScreen();
        const settled = current === screen(window.location.hash);
        const backup = command === "create_manual_backup";
        const local =
          settled &&
          screen(origin) === current &&
          started >= screenOpened.current;
        const inHistory =
          backup &&
          settled &&
          current === routeByKey.backup.path &&
          status === "success" &&
          !message;
        if (local || inHistory) {
          if (backup)
            setOperationNotice((previous) =>
              previous?.backupFailureId !== undefined ||
              previous?.backupWarnings === null
                ? null
                : previous,
            );
          return;
        }
        function report(text: string) {
          if (!backup) setOperationNotice({ message: text });
          else if (status === "success")
            setOperationNotice({ message: text, backupWarnings: message });
          else setOperationNotice({ message: text, backupFailureId: id });
        }
        if (command === "stage_database_restore") {
          if (status === "requires_confirmation")
            report(
              "The backup you were checking can be restored. Choose it again on the Backup page.",
            );
          else if (status !== "canceled")
            report(
              `The backup check you started earlier failed.${message ? ` ${message}` : ""}`,
            );
          return;
        }
        const exporting = command.startsWith("export_");
        const subject = exporting
          ? "An export"
          : backup
            ? "A backup"
            : "A change";
        if (status === "success") {
          const text = `${subject} you started earlier was saved.${message ? ` ${message}` : ""}`;
          if (!backup && !message) setToast(text);
          else report(text);
        } else if (status === "requires_overwrite")
          report(
            `${subject} you started earlier stopped because the file you chose already exists. No file was written. ${exporting ? "Export the schedule" : "Start the backup"} again to replace the file or choose another name.`,
          );
        else if (
          status === "failure" ||
          status === "blocked" ||
          status === "validation_error" ||
          status === "stale_revision"
        )
          report(
            `${subject} you started earlier wasn't saved.${message ? ` ${message}` : ""}`,
          );
      },
    );
  }, []);

  // Track when the active screen changed (ignoring in-page query filters).
  useLayoutEffect(() => {
    screenOpened.current = performance.now();
  }, [pathname]);

  // Keep native window title in sync with route + open schedule/mode context.
  useLayoutEffect(() => {
    const routeLabel = routeTitleLabel(pathname, search);
    const onSchedule = Boolean(
      matchPath({ path: routeByKey.schedule.path, end: true }, pathname),
    );
    const prefix =
      onSchedule && shellContext?.label
        ? shellContext.detail
          ? `${shellContext.label} (${shellContext.detail})`
          : shellContext.label
        : routeLabel;
    document.title = `${prefix} · Shift Happens`;
  }, [pathname, search, shellContext]);

  // Reset main scroll and focus only when switching top-level screens, not on
  // in-page filter or deep-link query adjustments.
  useLayoutEffect(() => {
    main.current?.focus({ preventScroll: true });
    if (main.current) main.current.scrollTop = 0;
  }, [pathname]);

  const openHelp = useCallback(
    (
      topic?: string,
      section?: "start" | "how" | "labels" | "keys" | "privacy",
    ) => {
      setCmdkOpen(false);
      const guide = typeof topic === "string" ? topic : null;
      setHelp((previous) =>
        previous && !guide && !section
          ? previous
          : {
              topic: guide,
              section,
              request: (previous?.request ?? 0) + 1,
            },
      );
    },
    [],
  );
  const openShortcuts = useCallback(
    () => openHelp(undefined, "keys"),
    [openHelp],
  );
  const closeCommandPalette = useCallback(() => setCmdkOpen(false), []);
  const openWelcome = useCallback(
    () => openHelp(undefined, "start"),
    [openHelp],
  );
  const openTheme = useCallback(() => {
    setCmdkOpen(false);
    setHelp(null);
    void navigate(routeByKey.appearance.path);
  }, [navigate]);

  const closeHelp = useCallback(() => {
    setPrintingHelp(false);
    setHelp(null);
  }, []);
  const closeShellDialogs = useCallback(() => {
    setCmdkOpen(false);
    setPrintingHelp(false);
    setHelp(null);
    focusAfterRender(() => main.current, true);
  }, [focusAfterRender]);

  const commandActions = useMemo<CommandActions>(
    () => ({
      onNavigate: closeShellDialogs,
      onOpenWelcome: openWelcome,
      onOpenHelp: openHelp,
      onOpenTheme: openTheme,
      onOpenShortcuts: openShortcuts,
      onToggleRail: handleToggleRail,
      onSelectTheme: selectTheme,
      currentTheme: theme,
    }),
    [
      closeShellDialogs,
      openWelcome,
      openHelp,
      openTheme,
      openShortcuts,
      handleToggleRail,
      selectTheme,
      theme,
    ],
  );

  const openInbox = useCallback(
    () => void navigate(routeByKey.inbox.path),
    [navigate],
  );

  const openQuickJump = useCallback(() => {
    if (document.querySelector("dialog:modal")) return;
    setCmdkOpen(true);
  }, []);

  const onGlobalKeydown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    // Focus often moves to a new action after Enter, e.g. Deny → Undo.
    // Native button activation and form submission both need a fresh press.
    if (
      event.key === "Enter" &&
      event.repeat &&
      (event.target instanceof HTMLButtonElement ||
        (event.target instanceof HTMLInputElement && event.target.form))
    ) {
      event.preventDefault();
      return;
    }

    const modalOpen = Boolean(document.querySelector("dialog:modal"));

    // Explicit Alt+ArrowLeft / Alt+ArrowRight history navigation.
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      if (modalOpen || isTypingTarget(event.target)) return;
      event.preventDefault();
      if (!event.repeat) {
        void navigate(event.key === "ArrowLeft" ? -1 : 1);
      }
      return;
    }

    if (event.key === "F1") {
      event.preventDefault();
      if (modalOpen) return;
      if (!event.repeat) openHelp();
      return;
    }
    if (isShortcutsKey(event)) {
      if (!modalOpen && !isTypingTarget(event.target)) {
        event.preventDefault();
        if (!event.repeat) openShortcuts();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey) {
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (event.repeat || modalOpen) return;
        openTypeIt();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        if (event.repeat) return;
        if (cmdkOpen) {
          setCmdkOpen(false);
          return;
        }
        if (modalOpen) return;
        setCmdkOpen(true);
      } else if (key === "i") {
        if (modalOpen || isTypingTarget(event.target)) return;
        event.preventDefault();
        if (event.repeat) return;
        if (pathname === routeByKey.inbox.path)
          void navigate(beforeInbox.current);
        else openInbox();
      } else if (key === "b") {
        if (modalOpen || isTypingTarget(event.target)) return;
        event.preventDefault();
        if (!event.repeat) handleToggleRail();
      }
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onGlobalKeydown);
    return () => window.removeEventListener("keydown", onGlobalKeydown);
  }, []);

  const setupScreen = (page: ReactNode) => <SetupLayout>{page}</SetupLayout>;

  const screens: Record<ManagerRoute["key"], ReactNode> = {
    schedule: (
      <CommandActionsContext value={commandActions}>
        <ScheduleWorkspace />
      </CommandActionsContext>
    ),
    inbox: (
      <InboxPage
        summary={attention}
        loading={attentionLoading}
        onRefresh={refreshAttention}
      />
    ),
    schedules: <AllSchedules />,
    employees: <Employees />,
    availability_pto: <AvailabilityPto />,
    shift_templates: setupScreen(<ShiftTemplates />),
    positions_coverage: setupScreen(<PositionsCoverage />),
    holidays: setupScreen(<Holidays />),
    backup: (
      <Backup
        startup={startup}
        reportedFailureId={operationNotice?.backupFailureId ?? null}
        reportedWarnings={operationNotice?.backupWarnings ?? null}
      />
    ),
    settings: setupScreen(<RulesScreen />),
    appearance: (
      <PreferencesScreen
        theme={theme}
        themeSaveStatus={themeSaveStatus}
        recoverPreferences={loadError === null ? null : loadPreferences}
        onSelectTheme={selectTheme}
        onOpenWelcome={openWelcome}
      />
    ),
    about: <About startup={startup} showWarnings={!startupNotice} />,
  };

  const preferenceErrors = [loadError, themeError, welcomeError].filter(
    (item): item is string => Boolean(item),
  );
  const preferenceDestination =
    welcomeError && !loadError && !themeError
      ? "/appearance?section=welcome"
      : "/appearance";

  const shellNoticeList: readonly {
    readonly key: string;
    readonly node: ReactNode;
  }[] = [
    ...(preferenceErrors.length > 0
      ? [
          {
            key: "prefs",
            node: shellNotice(
              <>
                {preferenceErrors.join("\n")}{" "}
                <Link to={preferenceDestination}>Review preferences</Link>
              </>,
              () => {
                setLoadError(null);
                setThemeError("");
                setWelcomeError("");
              },
              true,
            ),
          },
        ]
      : []),
    ...(windowCloseError
      ? [
          {
            key: "close",
            node: shellNotice(
              windowCloseError,
              () => setWindowCloseError(""),
              true,
            ),
          },
        ]
      : []),
    ...(operationNotice
      ? [
          {
            key: "op",
            node: shellNotice(
              operationNotice.message,
              () => setOperationNotice(null),
              backupProblem,
            ),
          },
        ]
      : []),
    ...(startupNotice
      ? [
          {
            key: "startup",
            node: shellNotice(startupNotice, () => setStartupDismissed(true)),
          },
        ]
      : []),
  ];
  const hiddenNoticeCount = Math.max(0, shellNoticeList.length - 1);
  const visibleShellNotices = showAllNotices
    ? shellNoticeList
    : shellNoticeList.slice(0, 1);

  return (
    <>
      <div className={`app-shell is-rail-${railMode}`}>
        <a
          href="#main-content"
          className="skip-link"
          onClick={(event) => {
            event.preventDefault();
            main.current?.focus();
          }}
        >
          Skip to main content
        </a>

        {shellNoticeList.length > 0 && (
          <div className="shell-notices" aria-label="Notifications">
            {visibleShellNotices.map((item) => (
              <div key={item.key}>{item.node}</div>
            ))}
            {hiddenNoticeCount > 0 && (
              <div className="cluster" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-expanded={showAllNotices}
                  onClick={() => setShowAllNotices((v) => !v)}
                >
                  {showAllNotices
                    ? "Show fewer notifications"
                    : `+${hiddenNoticeCount} more ${hiddenNoticeCount === 1 ? "notification" : "notifications"}`}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="app-shell-body">
          <AppRail
            railMode={railMode}
            onToggleRail={handleToggleRail}
            openQuickJump={openQuickJump}
            attention={attention}
            openHelp={() => openHelp()}
            openShortcuts={openShortcuts}
            openWelcome={openWelcome}
            theme={theme}
          />

          <main
            id="main-content"
            ref={main}
            tabIndex={-1}
            className="main-content"
          >
            <Routes>
              {managerRoutes.map((route) => (
                <Route
                  key={route.key}
                  path={route.path}
                  element={
                    <Suspense
                      key={route.key}
                      fallback={
                        <div className="page">
                          <LoadingLine text={`Loading ${route.label}…`} />
                        </div>
                      }
                    >
                      {screens[route.key]}
                    </Suspense>
                  }
                />
              ))}
              <Route
                path={importScheduleRoute.path}
                element={
                  <Suspense
                    fallback={
                      <div className="page">
                        <LoadingLine
                          text={`Loading ${importScheduleRoute.label}…`}
                        />
                      </div>
                    }
                  >
                    <ImportSchedulePage />
                  </Suspense>
                }
              />
              <Route path="/settings" element={<LegacySettingsRedirect />} />
              {legacyRoutes.map((path) => (
                <Route
                  key={path}
                  path={path}
                  element={<LegacyRedirect path={path} />}
                />
              ))}
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </main>
        </div>

        {toast && (
          <div
            className="shell-toast"
            onMouseEnter={() => setToastHeld(true)}
            onMouseLeave={() => setToastHeld(false)}
            onFocus={() => setToastHeld(true)}
            onBlur={() => setToastHeld(false)}
          >
            <span>{toast}</span>
            <button
              type="button"
              className="btn btn-sm btn-quiet shell-toast-close"
              aria-label="Dismiss notification"
              onClick={() => {
                setToastHeld(false);
                setToast("");
              }}
            >
              <CloseIcon />
            </button>
          </div>
        )}
      </div>

      {cmdkOpen && (
        <CommandPalette
          onClose={closeCommandPalette}
          actions={commandActions}
        />
      )}

      {help && (
        <ModalDialog
          busy={false}
          onClose={closeHelp}
          className="help-dialog"
          aria-labelledby="help-title"
        >
          <header className="help-header">
            <h2 id="help-title">Help</h2>
            <button
              type="button"
              className="btn btn-sm btn-quiet modal-close-btn"
              aria-label="Close help (Esc)"
              title="Close (Esc)"
              onClick={closeHelp}
            >
              <CloseIcon />
            </button>
          </header>
          <HelpContent
            initialTopic={help.topic}
            initialSection={help.section}
            request={help.request}
            onNavigate={closeShellDialogs}
            onPrint={() => {
              flushSync(() => setPrintingHelp(true));
              window.print();
            }}
          />
          {printingHelp && <HelpQuickReference />}
        </ModalDialog>
      )}
    </>
  );
}
