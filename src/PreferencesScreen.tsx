import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import { ThemeCard } from "./components/ThemeCard";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { getSettings, type SettingView, type ThemePreference } from "./lib/ipc";
import { applyRailMode, useRailMode, type RailMode } from "./lib/layout";
import { setKeepUndoBarsOpen, useKeepUndoBarsOpen } from "./lib/theme";
import { themeGroups } from "./lib/themes";
import { LoadError } from "./RecordControls";

export type ThemeSaveStatus = "idle" | "saving" | "saved" | "error";

const RAIL_CHOICES: readonly {
  value: RailMode;
  label: string;
}[] = [
  { value: "icon", label: "Compact" },
  { value: "expanded", label: "Expanded" },
];

const FORMAT_LABELS: Partial<Record<SettingView["key"], string>> = {
  local_workplace_time_policy: "Clock times",
  local_date_format: "Date format",
  local_time_format: "Time format",
  local_datetime_format: "Date and time format",
};

function formatSettingValue({ key, value }: SettingView): string {
  if (value === null) return "Not set";
  if (key === "local_workplace_time_policy" && value.value === "wall_clock")
    return "As scheduled, with no daylight-saving shift";
  return String(value.value);
}

function WorkspacePreferences({
  welcomeHeadingRef,
  onOpenWelcome,
}: {
  welcomeHeadingRef?: React.Ref<HTMLHeadingElement> | undefined;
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
              Getting started guide
            </h3>
            <p className="field-help">
              Review setup steps, workflow tips, and keyboard shortcuts in Help.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onOpenWelcome}>
            Open guide
          </button>
        </div>
      </div>
    </section>
  );
}

function WorkplaceFormatCard({
  settings,
  error,
  onRetry,
}: {
  settings: readonly SettingView[] | null;
  error: string;
  onRetry: () => void;
}) {
  const formatFacts = (settings ?? []).filter(
    ({ key }) => key in FORMAT_LABELS,
  );
  if (!error && formatFacts.length === 0) return null;
  return (
    <section className="fluent-card" aria-labelledby="workplace-formats-title">
      <div className="fluent-card-head">
        <h2 id="workplace-formats-title">Clock &amp; date formats</h2>
        <span className="tag tag-muted">Read-only</span>
      </div>
      <div className="fluent-card-body">
        {error ? (
          <LoadError message={error} onRetry={onRetry} />
        ) : (
          <dl className="facts set-readonly">
            {formatFacts.map((setting) => (
              <div key={setting.key}>
                <dt>{FORMAT_LABELS[setting.key]}</dt>
                <dd>
                  {formatSettingValue(setting)}
                  <span className="field-help">{setting.description}</span>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}

function ThemeChoice({
  theme,
  saveStatus = "idle",
  onSelectTheme,
}: {
  theme: ThemePreference;
  saveStatus?: ThemeSaveStatus | undefined;
  onSelectTheme: (theme: ThemePreference) => void;
}) {
  return (
    <section className="fluent-card" aria-labelledby="themes-title">
      <div className="fluent-card-head">
        <h2 id="themes-title">Color theme</h2>
        {saveStatus === "saving" && (
          <span className="tag tag-muted" role="status">
            Saving…
          </span>
        )}
        {saveStatus === "saved" && (
          <span className="tag tag-ok" role="status">
            Saved
          </span>
        )}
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

export function PreferencesScreen({
  theme,
  themeSaveStatus = "idle",
  recoverPreferences,
  onSelectTheme,
  onOpenWelcome,
}: {
  theme: ThemePreference;
  themeSaveStatus?: ThemeSaveStatus | undefined;
  recoverPreferences: ((settings: readonly SettingView[]) => void) | null;
  onSelectTheme: (theme: ThemePreference) => void;
  onOpenWelcome: () => void;
}) {
  const [searchParams] = useSearchParams();
  const welcomeHeading = useRef<HTMLHeadingElement>(null);
  const welcomeSection = searchParams.get("section") === "welcome";

  const settings = useCommandQuery("preferences-settings", getSettings);
  useEffect(() => {
    if (recoverPreferences && settings.currentData) {
      recoverPreferences(settings.currentData);
    }
  }, [recoverPreferences, settings.currentData]);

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

        {recoverPreferences && settings.error && (
          <LoadError message={settings.error} onRetry={settings.reload} />
        )}
        <WorkspacePreferences
          welcomeHeadingRef={welcomeHeading}
          onOpenWelcome={onOpenWelcome}
        />
        <ThemeChoice
          theme={theme}
          saveStatus={themeSaveStatus}
          onSelectTheme={onSelectTheme}
        />
        <WorkplaceFormatCard
          settings={settings.data}
          error={recoverPreferences ? "" : settings.error}
          onRetry={settings.reload}
        />
      </div>
    </section>
  );
}
