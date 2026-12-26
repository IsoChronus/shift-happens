import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { Popover } from "./Popover";
import {
  HelpIcon,
  InboxIcon,
  KeyboardIcon,
  NavIcon,
  PaletteIcon,
  RailToggleIcon,
  SearchIcon,
  SetupIcon,
  WelcomeIcon,
} from "./components/icons";
import { useDraftSubject } from "./hooks/useWindowDraft";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { routeByKey } from "./lib/appManifest";
import {
  lastSetupPath,
  rememberLastSetupPath,
  type RailMode,
} from "./lib/layout";
import { useShellSetupAlert } from "./lib/shellStatus";
import { getThemeDefinition, type ThemePreference } from "./lib/themes";

const SETUP_PATHS: readonly string[] = [
  routeByKey.shift_templates.path,
  routeByKey.positions_coverage.path,
  routeByKey.settings.path,
  "/settings",
  routeByKey.holidays.path,
];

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
 * The collapse/expand toggle stays anchored in the rail header in both states.
 */
export function AppRail({
  railMode,
  onToggleRail,
  openQuickJump,
  attention,
  openHelp,
  openShortcuts,
  openWelcome,
  openTheme,
  theme,
}: {
  railMode: RailMode;
  onToggleRail: () => void;
  openQuickJump: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
  openTheme: () => void;
  theme: ThemePreference;
}) {
  const { pathname, search } = useLocation();
  const setupAlert = useShellSetupAlert();
  const draft = useDraftSubject();

  const onAppearanceLegacy =
    pathname === "/settings" &&
    new URLSearchParams(search).get("tab") === "appearance";
  const inSetup = SETUP_PATHS.includes(pathname) && !onAppearanceLegacy;

  useEffect(() => {
    if (inSetup) {
      rememberLastSetupPath(pathname);
    }
  }, [inSetup, pathname]);

  const activeTheme = getThemeDefinition(theme);
  const waiting = attention.totalCount;
  const expanded = railMode === "expanded";
  const onSchedule = pathname === routeByKey.schedule.path;
  const hasSetupWarning =
    setupAlert ||
    (inSetup && Boolean(draft)) ||
    (attention.setup !== null &&
      attention.setup.some((item) => item.state !== "ok"));
  const backupActive = pathname === routeByKey.backup.path;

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
      paths: [routeByKey.schedule.path, routeByKey.schedules.path],
    },
    {
      key: "people",
      to: routeByKey.employees.path,
      label: "People",
      icon: <NavIcon routeKey="employees" />,
      paths: [routeByKey.employees.path, routeByKey.availability_pto.path],
    },
    {
      key: "setup",
      to: inSetup ? pathname : lastSetupPath(),
      label: "Setup",
      icon: <SetupIcon />,
      paths: SETUP_PATHS,
    },
  ];

  const toggleTitle = expanded
    ? "Collapse sidebar (Ctrl+B)"
    : "Expand sidebar (Ctrl+B)";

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
        title={
          onSchedule
            ? "Command bar: type a shift change or jump anywhere (Ctrl+K)"
            : "Command palette: jump to a person, schedule, screen, or help (Ctrl+K)"
        }
      >
        <SearchIcon />
        <span className="rail-label">Command</span>
        {expanded && <kbd>Ctrl+K</kbd>}
      </button>

      <nav aria-label="Main navigation">
        <ul className="rail-list">
          {places.map((place) => {
            const inbox = place.key === "inbox";
            const setup = place.key === "setup";
            const active = setup ? inSetup : place.paths.includes(pathname);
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
                        ? "Setup — items need attention"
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
              ? "Backup — needs attention"
              : "Backup and restore"
          }
        >
          <NavIcon routeKey="backup" />
          <span className="rail-label">Backup</span>
          {attention.backupStale && (
            <span className="rail-alert-dot" aria-hidden="true" />
          )}
        </Link>

        <button
          type="button"
          className="rail-item rail-small"
          onClick={openTheme}
          aria-haspopup="dialog"
          aria-label={`Theme, currently ${activeTheme.name}`}
          title={`Theme: ${activeTheme.name}`}
        >
          <PaletteIcon />
          <span className="rail-label">Theme</span>
          {expanded && (
            <span className="rail-sub" aria-hidden="true">
              {activeTheme.name}
            </span>
          )}
        </button>

        <Popover
          label={
            <>
              <HelpIcon />
              <span className="rail-label">Help</span>
            </>
          }
          className="rail-item rail-small"
          side="right"
          title="Help, shortcuts, appearance, and app info (F1)"
          panelLabel="Help and app info"
          panelClassName="menu rail-help"
        >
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
            <span className="menu-item-label">Welcome guide</span>
          </button>
          <hr className="menu-sep" />
          <NavLink
            to={routeByKey.appearance.path}
            role="menuitem"
            className="menu-item"
          >
            <PaletteIcon />
            <span className="menu-item-label">Appearance</span>
          </NavLink>
          <NavLink
            to={routeByKey.about.path}
            role="menuitem"
            className="menu-item"
          >
            <NavIcon routeKey="about" />
            <span className="menu-item-label">About · v{__APP_VERSION__}</span>
          </NavLink>
        </Popover>
      </div>
    </aside>
  );
}
