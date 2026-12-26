import { useEffect, useState } from "react";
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
  name: string;
  detail: string;
}[] = [
  {
    value: "icon",
    name: "Compact sidebar",
    detail:
      "Icon-and-label sidebar on the left for maximum schedule board width.",
  },
  {
    value: "expanded",
    name: "Expanded sidebar",
    detail:
      "Wider navigation sidebar with full labels, active theme name, and keyboard hints.",
  },
];

function RailAndTimingChoice() {
  const railMode = useRailMode();
  const keepUndoOpen = useKeepUndoBarsOpen();
  return (
    <>
      <section className="set-section" aria-labelledby="rail-title">
        <div>
          <h2 id="rail-title">Navigation sidebar</h2>
          <p className="field-help">
            Press <kbd>Ctrl+B</kbd> or use the collapse button in the top-left
            sidebar header anytime.
          </p>
        </div>
        <div className="set-layouts" role="group" aria-labelledby="rail-title">
          {RAIL_CHOICES.map(({ value, name, detail }) => (
            <button
              key={value}
              type="button"
              className="set-layout"
              aria-pressed={railMode === value}
              onClick={() => applyRailMode(value)}
            >
              <strong>{name}</strong>
              <span>{detail}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="set-section" aria-labelledby="undo-timing-title">
        <div>
          <h2 id="undo-timing-title">Undo notifications</h2>
          <p className="field-help">
            Keep schedule and time-off undo bars pinned until you dismiss them
            instead of auto-hiding after a few seconds.
          </p>
        </div>
        <div className="set-choice">
          <label className="set-check">
            <input
              type="checkbox"
              checked={keepUndoOpen}
              onChange={(event) => setKeepUndoBarsOpen(event.target.checked)}
            />
            Keep undo bars open until dismissed
          </label>
        </div>
      </section>
    </>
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
    <section className="set-section" aria-labelledby="themes-title">
      <div>
        <h2 id="themes-title">Color theme</h2>
        <p className="field-help">
          Pick Follow Windows to switch automatically with your Windows light or
          dark schedule, or choose a fixed clinical or high-contrast theme.
        </p>
      </div>
      {themeGroups().map(({ category, group }) => (
        <section key={category} className="set-theme-group">
          <h3>{category}</h3>
          <div className="theme-gallery">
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
    </section>
  );
}

function WelcomeChoice({
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  welcomeCompleted: boolean | null;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  return (
    <section className="set-section" aria-labelledby="welcome-settings-title">
      <h2 id="welcome-settings-title">Welcome guide</h2>
      <div className="set-choice">
        <label className="set-check">
          <input
            type="checkbox"
            disabled={welcomeCompleted === null}
            checked={welcomeCompleted === false}
            onChange={(event) => onToggleWelcomeOnStartup(event.target.checked)}
          />
          Show it the next time Shift Happens opens
        </label>
        <button type="button" className="btn" onClick={onOpenWelcome}>
          Open welcome guide
        </button>
      </div>
    </section>
  );
}

export function Settings({
  mode,
  theme,
  recoverPreferences,
  onSelectTheme,
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  mode: "rules" | "appearance";
  theme: ThemePreference;
  recoverPreferences: ((settings: readonly SettingView[]) => void) | null;
  onSelectTheme: (theme: ThemePreference) => void;
  welcomeCompleted: boolean | null;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  const [drafts, setDrafts] = useState<RuleDrafts>(new Map());
  const [savedRows, setSavedRows] = useState<RuleRows>(new Map());

  const settings = useCommandQuery("settings", getSettings);
  useOtherScreenChanges(settings.reload);
  useEffect(() => {
    if (mode === "appearance" && settings.currentData)
      recoverPreferences?.(settings.currentData);
  }, [mode, recoverPreferences, settings.currentData]);

  const data = settings.data;
  const rows = ruleRows(data ?? [], savedRows);
  const open = openRules(rows, drafts);
  const current = useCurrentRoster(mode === "rules" && data !== null);
  const hours = usePeriodCheck(
    settings.loading ? null : (current.currentData?.roster?.schedule ?? null),
    rows,
    drafts,
    open,
  );
  useAnnouncement(
    data === null && !settings.error && mode === "rules"
      ? "Loading the rules…"
      : null,
  );

  if (mode === "rules") {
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
            {!settings.error && (
              <p className="status-line">Loading the rules…</p>
            )}
          </>
        )}
      </section>
    );
  }

  return (
    <section className="page page-narrow" aria-labelledby="page-title">
      <div className="set-page">
        <header className="view-head">
          <div>
            <h1 id="page-title">Appearance</h1>
            <p>Each choice applies and saves automatically.</p>
          </div>
        </header>

        {recoverPreferences && settings.error && (
          <LoadError message={settings.error} onRetry={settings.reload} />
        )}
        <ThemeChoice theme={theme} onSelectTheme={onSelectTheme} />
        <RailAndTimingChoice />
        <WelcomeChoice
          welcomeCompleted={welcomeCompleted}
          onToggleWelcomeOnStartup={onToggleWelcomeOnStartup}
          onOpenWelcome={onOpenWelcome}
        />
      </div>
    </section>
  );
}
