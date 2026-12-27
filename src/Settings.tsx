import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ThemeCard } from "./components/ThemeCard";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { hasPendingWrite } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import { getSettings, type SettingView, type ThemePreference } from "./lib/ipc";
import { applyRailMode, useRailMode, type RailMode } from "./lib/layout";
import { setKeepUndoBarsOpen, useKeepUndoBarsOpen } from "./lib/theme";
import { themeGroups } from "./lib/themes";
import { DirtyPageGuard, LoadError } from "./RecordControls";
import {
  openRules,
  ruleRows,
  type RuleDrafts,
  type RuleRows,
} from "./rules/ruleDrafts";
import { useCurrentRoster } from "./rules/useCurrentRoster";
import { usePeriodCheck } from "./rules/usePeriodCheck";
import { RulesPage } from "./RulesPage";

const RAIL_CHOICES: readonly {
  value: RailMode;
  label: string;
}[] = [
  { value: "icon", label: "Compact" },
  { value: "expanded", label: "Expanded" },
];

function WorkspacePreferences({
  welcomeHeadingRef,
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  welcomeHeadingRef?: React.Ref<HTMLHeadingElement> | undefined;
  welcomeCompleted: boolean | null;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  const railMode = useRailMode();
  const keepUndoOpen = useKeepUndoBarsOpen();
  return (
    <section
      className="fluent-card set-prefs-card"
      aria-labelledby="workspace-prefs-title"
    >
      <div className="fluent-card-head">
        <h2 id="workspace-prefs-title">Workspace preferences</h2>
      </div>
      <div className="fluent-card-body">
        <div className="fluent-row">
          <div>
            <h3 id="rail-title" className="set-pref-heading">
              Navigation sidebar
            </h3>
            <p className="field-help">
              Toggle anytime with <kbd>Ctrl+B</kbd> or the top-left sidebar
              button.
            </p>
          </div>
          <div className="segmented" role="group" aria-labelledby="rail-title">
            {RAIL_CHOICES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={railMode === value}
                onClick={() => applyRailMode(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="fluent-row">
          <div>
            <h3 id="undo-timing-title" className="set-pref-heading">
              Keep undo bars open until dismissed
            </h3>
            <p className="field-help">
              Pin schedule and time-off undo bars instead of auto-hiding after a
              few seconds.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="fluent-switch"
            aria-checked={keepUndoOpen}
            aria-labelledby="undo-timing-title"
            onClick={() => setKeepUndoBarsOpen(!keepUndoOpen)}
          />
        </div>

        <div className="fluent-row">
          <div>
            <h3
              id="welcome-settings-title"
              ref={welcomeHeadingRef}
              tabIndex={-1}
              className="set-pref-heading"
            >
              Welcome guide
            </h3>
            <p className="field-help">
              Show the welcome guide the next time Shift Happens opens.
            </p>
          </div>
          <div className="cluster">
            <button
              type="button"
              role="switch"
              className="fluent-switch"
              disabled={welcomeCompleted === null}
              aria-checked={welcomeCompleted === false}
              aria-labelledby="welcome-settings-title"
              onClick={() =>
                onToggleWelcomeOnStartup(!(welcomeCompleted === false))
              }
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={onOpenWelcome}
            >
              Open guide
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function ThemeChoice({
  theme,
  onSelectTheme,
}: {
  theme: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
}) {
  return (
    <section className="fluent-card" aria-labelledby="themes-title">
      <div className="fluent-card-head">
        <h2 id="themes-title">Color theme</h2>
      </div>
      <div className="fluent-card-body set-theme-body">
        <p className="field-help">
          Pick Follow Windows to switch automatically with your Windows light or
          dark schedule, or choose a fixed clinical or high-contrast theme.
        </p>
        {themeGroups().map(({ category, group }) => (
          <section key={category} className="set-theme-group">
            <h3>{category}</h3>
            <div className="theme-grid">
              {group.map((item) => (
                <ThemeCard
                  key={item.id}
                  theme={item}
                  selected={theme === item.id}
                  onSelect={onSelectTheme}
                  showActive
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </section>
  );
}

export function RulesScreen() {
  const [drafts, setDrafts] = useState<RuleDrafts>(new Map());
  const [savedRows, setSavedRows] = useState<RuleRows>(new Map());

  const settings = useCommandQuery("settings", getSettings);
  useOtherScreenChanges(settings.reload);

  const data = settings.data;
  const rows = ruleRows(data ?? [], savedRows);
  const open = openRules(rows, drafts);
  const current = useCurrentRoster(data !== null);
  const hours = usePeriodCheck(
    settings.loading ? null : (current.currentData?.roster?.schedule ?? null),
    rows,
    drafts,
    open,
  );
  useAnnouncement(
    data === null && !settings.error ? "Loading the rules…" : null,
  );

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard
        dirty={open.length > 0}
        subject="scheduling rules"
        guardSearch={hasPendingWrite}
      />
      {settings.error && (
        <LoadError message={settings.error} onRetry={settings.reload} />
      )}
      {data ? (
        <RulesPage
          loaded={data}
          rows={rows}
          drafts={drafts}
          open={open}
          current={current}
          hours={hours}
          onDrafts={setDrafts}
          onSaved={(changes) =>
            setSavedRows((previous) => new Map([...previous, ...changes]))
          }
          onReload={settings.reload}
          heading="h1"
          headingId="page-title"
        />
      ) : (
        <>
          <header className="view-head">
            <h1 id="page-title">Rules</h1>
          </header>
          {!settings.error && <p className="status-line">Loading the rules…</p>}
        </>
      )}
    </section>
  );
}

export function PreferencesScreen({
  theme,
  recoverPreferences,
  onSelectTheme,
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  theme: ThemePreference;
  recoverPreferences: ((settings: readonly SettingView[]) => void) | null;
  onSelectTheme: (theme: ThemePreference) => void;
  welcomeCompleted: boolean | null;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  const [searchParams] = useSearchParams();
  const welcomeHeading = useRef<HTMLHeadingElement>(null);
  const welcomeSection = searchParams.get("section") === "welcome";

  // Only fetch settings here when startup failed to load preferences.
  const recovery = useCommandQuery(
    recoverPreferences ? "settings-recovery" : null,
    getSettings,
  );
  useEffect(() => {
    if (recoverPreferences && recovery.currentData) {
      recoverPreferences(recovery.currentData);
    }
  }, [recoverPreferences, recovery.currentData]);

  useEffect(() => {
    if (!welcomeSection) return;
    const target = welcomeHeading.current;
    if (!target) return;
    target.scrollIntoView({ block: "nearest" });
    target.focus({ preventScroll: true });
  }, [welcomeSection]);

  return (
    <section className="page page-narrow" aria-labelledby="page-title">
      <div className="set-page">
        <header className="view-head">
          <div>
            <h1 id="page-title">Preferences</h1>
            <p>Each choice applies and saves automatically.</p>
          </div>
        </header>

        {recoverPreferences && recovery.error && (
          <LoadError message={recovery.error} onRetry={recovery.reload} />
        )}
        <ThemeChoice theme={theme} onSelectTheme={onSelectTheme} />
        <WorkspacePreferences
          welcomeHeadingRef={welcomeHeading}
          welcomeCompleted={welcomeCompleted}
          onToggleWelcomeOnStartup={onToggleWelcomeOnStartup}
          onOpenWelcome={onOpenWelcome}
        />
      </div>
    </section>
  );
}
