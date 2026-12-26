import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { NavIcon } from "../components/icons";
import { useDraftSubject } from "../hooks/useWindowDraft";
import { routeByKey, type ManagerRouteKey } from "../lib/appManifest";
import { useSetupLines, type SetupKey } from "./setupStates";

interface SetupEntry {
  readonly to: string;
  readonly label: string;
  readonly icon: Extract<
    ManagerRouteKey,
    "shift_templates" | "positions_coverage" | "settings" | "holidays"
  >;
  readonly line: SetupKey;
}

const SETUP_ENTRIES: readonly SetupEntry[] = [
  {
    to: routeByKey.shift_templates.path,
    label: "Shifts",
    icon: "shift_templates",
    line: "shifts",
  },
  {
    to: routeByKey.positions_coverage.path,
    label: "Weekly needs",
    icon: "positions_coverage",
    line: "needs",
  },
  {
    to: routeByKey.settings.path,
    label: "Rules",
    icon: "settings",
    line: "rules",
  },
  {
    to: routeByKey.holidays.path,
    label: "Holidays",
    icon: "holidays",
    line: "holidays",
  },
];

/** Horizontal Setup sub-navigation strip across the top of the workspace,
 * replacing the legacy second vertical sidebar so content always gets full width. */
export function SetupLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const lines = useSetupLines();
  const dirty = Boolean(useDraftSubject());
  const pane = useRef<HTMLDivElement>(null);

  const here = pathname === "/settings" ? routeByKey.settings.path : pathname;

  useLayoutEffect(() => {
    pane.current?.scrollTo(0, 0);
  }, [here]);

  return (
    <div className="setup-shell">
      <nav className="setup-subnav" aria-label="Setup sections">
        <ul className="setup-subnav-list">
          {SETUP_ENTRIES.map((entry) => {
            const active = entry.to === here;
            const line = lines[entry.line];
            const isDirty = dirty && active;
            const summary = [line?.text, line?.alert]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={entry.to}>
                <Link
                  to={entry.to}
                  className={`setup-subnav-item${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  title={summary || entry.label}
                >
                  <NavIcon routeKey={entry.icon} />
                  <span className="setup-subnav-label">{entry.label}</span>
                  {line?.text && (
                    <span className="setup-subnav-meta">{line.text}</span>
                  )}
                  {(isDirty || line?.alert) && (
                    <span
                      className={`setup-subnav-dot${isDirty ? "" : " is-alert"}`}
                      role="img"
                      aria-label={
                        isDirty ? "Unsaved changes" : (line?.alert ?? "")
                      }
                      title={isDirty ? "Unsaved changes" : (line?.alert ?? "")}
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div ref={pane} className="setup-pane">
        {children}
      </div>
    </div>
  );
}
