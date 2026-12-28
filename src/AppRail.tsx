import { type ReactNode } from "react";
import { Link, matchPath, NavLink, useLocation } from "react-router";
import { Popover } from "./Popover";
import {
  ChevronRightIcon,
  HelpIcon,
  InboxIcon,
  KeyboardIcon,
  MoreHorizontalIcon,
  NavIcon,
  RailToggleIcon,
  SearchIcon,
  SetupIcon,
  SlidersIcon,
  WelcomeIcon,
} from "./components/icons";
import { useDraftSubject } from "./hooks/useWindowDraft";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { importScheduleRoute, routeByKey } from "./lib/appManifest";
import type { RailMode } from "./lib/layout";
import { useShellSetupAlert } from "./lib/shellStatus";

const SETUP_PATHS: readonly string[] = [
  routeByKey.shift_templates.path,
  routeByKey.positions_coverage.path,
  routeByKey.settings.path,
  "/settings",
  routeByKey.holidays.path,
];
const PEOPLE_PATHS: readonly string[] = [
  routeByKey.employees.path,
  routeByKey.availability_pto.path,
];

function matchesPath(pattern: string, pathname: string): boolean {
  return Boolean(matchPath({ path: pattern, end: true }, pathname));
}

interface RailPlace {
  readonly key: string;
  readonly to: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly paths: readonly string[];
  readonly shortcut?: string;
}

/**
 * Unified 2-state navigation rail: Compact (icon + label) or Expanded (wide).
 * Keeps a dedicated collapse/expand toggle in the rail header in both states.
 */
export function AppRail({
  railMode,
  onToggleRail,
  openQuickJump,
  attention,
  openHelp,
  openShortcuts,
  openWelcome,
}: {
  railMode: RailMode;
  onToggleRail: () => void;
  openQuickJump: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
}) {
  const { pathname, search } = useLocation();
  const setupAlert = useShellSetupAlert();
  const draft = useDraftSubject();

  const legacyTab = matchesPath("/settings", pathname)
    ? new URLSearchParams(search).get("tab")
    : null;
  const onAppearanceLegacy =
    legacyTab === "appearance" || legacyTab === "welcome";
  const inSetup =
    SETUP_PATHS.some((path) => matchesPath(path, pathname)) &&
    !onAppearanceLegacy;
  const inPeople = PEOPLE_PATHS.some((path) => matchesPath(path, pathname));

  const waiting = attention.totalCount;
  const expanded = railMode === "expanded";
  const hasSetupWarning =
    setupAlert ||
    (inSetup && Boolean(draft)) ||
    (attention.setup !== null &&
      attention.setup.some((item) => item.state === "blocking"));
  const backupActive = matchesPath(routeByKey.backup.path, pathname);
  const prefsActive =
    matchesPath(routeByKey.appearance.path, pathname) || onAppearanceLegacy;
  const helpActive = matchesPath(routeByKey.about.path, pathname);

  const inboxState =
    waiting > 0
      ? `${waiting} waiting`
      : attention === EMPTY_ATTENTION
        ? null
        : attention.incomplete
          ? "some items couldn't load"
          : "all caught up";

  const places: readonly RailPlace[] = [
    {
      key: "inbox",
      to: routeByKey.inbox.path,
      label: "Inbox",
      icon: <InboxIcon />,
      paths: [routeByKey.inbox.path],
      shortcut: "Ctrl+I",
    },
    {
      key: "schedule",
      to: routeByKey.schedule.path,
      label: "Schedule",
      icon: <NavIcon routeKey="schedule" />,
      paths: [routeByKey.schedule.path],
    },
    {
      key: "schedules",
      to: routeByKey.schedules.path,
      label: "All schedules",
      icon: <NavIcon routeKey="schedules" />,
      paths: [routeByKey.schedules.path, importScheduleRoute.path],
    },
    {
      key: "people",
      to: inPeople ? pathname : routeByKey.employees.path,
      label: "People",
      icon: <NavIcon routeKey="employees" />,
      paths: PEOPLE_PATHS,
    },
    {
      key: "setup",
      to: inSetup ? pathname : routeByKey.shift_templates.path,
      label: "Setup",
      icon: <SetupIcon />,
      paths: SETUP_PATHS,
    },
  ];

  const toggleTitle = expanded
    ? "Collapse sidebar (Ctrl+B)"
    : "Expand sidebar (Ctrl+B)";

  const utilityOverflowActive = backupActive || prefsActive || helpActive;

  const helpMenuItems = (
    <>
      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={openHelp}
      >
        <HelpIcon />
        <span className="menu-item-label">Help &amp; quick reference</span>
        <kbd>F1</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={openShortcuts}
      >
        <KeyboardIcon />
        <span className="menu-item-label">Keyboard shortcuts</span>
        <kbd>?</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={openWelcome}
      >
        <WelcomeIcon />
        <span className="menu-item-label">Getting started</span>
      </button>
      <hr className="menu-sep" />
      <NavLink to={routeByKey.about.path} role="menuitem" className="menu-item">
        <NavIcon routeKey="about" />
        <span className="menu-item-label">About · v{__APP_VERSION__}</span>
      </NavLink>
    </>
  );

  return (
    <aside
      className={`app-rail is-${railMode}`}
      aria-label="Workspace navigation"
    >
      <div className="app-rail-head">
        <div className="app-rail-brand">
          <img
            className="app-rail-logo"
            src="./icon.svg"
            alt=""
            width="28"
            height="28"
          />
          {expanded && (
            <span className="app-rail-brand-name">Shift Happens</span>
          )}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-quiet app-rail-toggle"
          onClick={onToggleRail}
          title={toggleTitle}
          aria-label={toggleTitle}
          aria-expanded={expanded}
        >
          <RailToggleIcon collapsed={!expanded} />
        </button>
      </div>

      <button
        type="button"
        className="rail-item rail-find"
        onClick={openQuickJump}
        title="Search: jump to a person, schedule, screen, action, or help (Ctrl+K)"
      >
        <SearchIcon />
        <span className="rail-label">Search</span>
        {expanded && <kbd>Ctrl+K</kbd>}
      </button>

      <nav aria-label="Main navigation">
        <ul className="rail-list">
          {places.map((place) => {
            const inbox = place.key === "inbox";
            const setup = place.key === "setup";
            const active = setup
              ? inSetup
              : place.paths.some((path) => matchesPath(path, pathname));
            return (
              <li key={place.key}>
                <Link
                  to={place.to}
                  className={`rail-item${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  aria-label={
                    inbox && inboxState
                      ? `Inbox, ${inboxState}`
                      : setup && hasSetupWarning
                        ? "Setup, items need attention"
                        : undefined
                  }
                  title={
                    inbox
                      ? `Inbox${inboxState ? `: ${inboxState}` : ""} (Ctrl+I)`
                      : setup && hasSetupWarning
                        ? "Setup: items need attention"
                        : place.label
                  }
                >
                  {place.icon}
                  <span className="rail-label">{place.label}</span>
                  {inbox && waiting > 0 && (
                    <span className="rail-count" aria-hidden="true">
                      {waiting > 99 ? "99+" : waiting}
                    </span>
                  )}
                  {inbox && waiting === 0 && expanded && place.shortcut && (
                    <kbd>{place.shortcut}</kbd>
                  )}
                  {setup && hasSetupWarning && (
                    <span
                      className="rail-alert-dot"
                      aria-hidden="true"
                      title="Setup needs attention"
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="rail-foot">
        <Link
          to={routeByKey.backup.path}
          className={`rail-item rail-small${backupActive ? " is-active" : ""}`}
          aria-current={backupActive ? "page" : undefined}
          aria-label={
            attention.backupStale ? "Backup, needs attention" : "Backup"
          }
          title={
            attention.backupStale
              ? "Backup: needs attention"
              : "Backup and restore"
          }
        >
          <NavIcon routeKey="backup" />
          <span className="rail-label">Backup</span>
          {attention.backupStale && (
            <span className="rail-alert-dot" aria-hidden="true" />
          )}
        </Link>

        <Link
          to={routeByKey.appearance.path}
          className={`rail-item rail-small${prefsActive ? " is-active" : ""}`}
          aria-current={prefsActive ? "page" : undefined}
          title="Preferences"
        >
          <SlidersIcon />
          <span className="rail-label">Preferences</span>
        </Link>

        <Popover
          label={
            <>
              <HelpIcon />
              <span className="rail-label">Help</span>
              {expanded && (
                <ChevronRightIcon className="icon rail-menu-chevron" />
              )}
            </>
          }
          className={`rail-item rail-small${helpActive ? " is-active" : ""}`}
          side="right"
          title="Help, shortcuts, and app info"
          panelLabel="Help and app info"
          panelClassName="menu rail-help"
        >
          {helpMenuItems}
        </Popover>
      </div>

      <div className="rail-narrow-more">
        <Popover
          label={
            <>
              <MoreHorizontalIcon />
              <span className="rail-label">More</span>
              {attention.backupStale && (
                <span className="rail-alert-dot" aria-hidden="true" />
              )}
            </>
          }
          className={`rail-item rail-small${utilityOverflowActive ? " is-active" : ""}`}
          align="right"
          title="Backup, Preferences, and Help"
          panelLabel="Backup, Preferences, and Help"
          panelClassName="menu rail-help"
        >
          <NavLink
            to={routeByKey.backup.path}
            role="menuitem"
            className="menu-item"
          >
            <NavIcon routeKey="backup" />
            <span className="menu-item-label">
              {attention.backupStale ? "Backup (needs attention)" : "Backup"}
            </span>
          </NavLink>
          <NavLink
            to={routeByKey.appearance.path}
            role="menuitem"
            className="menu-item"
          >
            <SlidersIcon />
            <span className="menu-item-label">Preferences</span>
          </NavLink>
          <hr className="menu-sep" />
          {helpMenuItems}
        </Popover>
      </div>
    </aside>
  );
}
