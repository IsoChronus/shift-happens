import { CopyButton, CopyPath } from "./components/CopyPath";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { useAnnouncement } from "./lib/announce";
import { describeError } from "./lib/errors";
import {
  getDatabaseHealth,
  getSettings,
  type DatabaseHealth,
  type SettingView,
} from "./lib/ipc";
import { limitations } from "./lib/appManifest";
import { classificationLabels, type StartupReport } from "./lib/startup";
import { textSearchKey } from "./lib/text";
import { LoadError } from "./RecordControls";
import noticesUrl from "./generated/third-party-notices.txt?url";

const systemFacts: Partial<Record<SettingView["key"], string>> = {
  local_workplace_time_policy: "Clock times",
  local_date_format: "Date format",
  local_time_format: "Time format",
  local_datetime_format: "Date and time format",
};

function factValue({ key, value }: SettingView): string {
  if (value === null) return "Not set";
  if (key === "local_workplace_time_policy" && value.value === "wall_clock")
    return "As scheduled, with no daylight-saving shift";
  return String(value.value);
}

function HealthPanel({
  health,
  error,
  startup,
  settings,
  onOpenDiagnostics,
  onRetry,
}: {
  health: DatabaseHealth | null;
  error: string;
  startup: StartupReport;
  settings: readonly SettingView[] | null;
  onOpenDiagnostics: () => void;
  onRetry: () => void;
}) {
  const formatFacts = (settings ?? []).filter(({ key }) => key in systemFacts);
  const summary = health
    ? [
        `Shift Happens v${__APP_VERSION__}`,
        `Health: ${health.health}`,
        `Schema current: ${health.migrations.current ? "yes" : "no"}`,
        `Database path: ${health.path}`,
        `SQLite: ${health.engine.version} (${health.journal_mode}, ${health.synchronous})`,
      ].join("\n")
    : [
        `Shift Happens v${__APP_VERSION__}`,
        `Startup classification: ${startup.classification}`,
        `Database path: ${startup.database_path ?? "unavailable"}`,
        `Health check error: ${error || "not loaded"}`,
      ].join("\n");
  const diagnostics = (
    <CopyButton
      key={summary}
      text={summary}
      label="Copy support info"
      copied="Support info copied"
    />
  );
  const checking = !error && health === null;
  useAnnouncement(checking ? "Checking workspace health…" : null);
  const healthy =
    health !== null && health.health === "ok" && health.migrations.current;

  return (
    <>
      <div className="cluster">
        {health ? (
          <span className={`tag ${healthy ? "tag-ok" : "tag-warn"}`}>
            {healthy ? "Workspace healthy" : "Needs attention"}
          </span>
        ) : checking ? (
          <span className="tag">Checking workspace…</span>
        ) : null}
        <span className="muted">
          Local-only storage on this Windows computer. No accounts or cloud
          sync.
        </span>
      </div>
      {error && <LoadError message={error} onRetry={onRetry} />}
      {startup.pre_migration_backup.status === "success" &&
        startup.pre_migration_backup.path && (
          <div className="notice notice-info set-note">
            <p style={{ margin: 0 }}>
              Pre-upgrade safety copy saved to{" "}
              <span className="literal">
                {startup.pre_migration_backup.path}
              </span>
              .
            </p>
            <CopyPath path={startup.pre_migration_backup.path} />
          </div>
        )}
      <div className="cluster set-note">
        <Link className="btn btn-sm btn-primary" to="/backup">
          Open Backup →
        </Link>
        {diagnostics}
      </div>
      <details
        className="set-technical"
        onToggle={(event) => {
          if (event.currentTarget.open) onOpenDiagnostics();
        }}
      >
        <summary>Diagnostics &amp; storage</summary>
        <dl className="facts set-note">
          {startup.version !== __APP_VERSION__ && (
            <>
              <dt>Installed version</dt>
              <dd className="display">{startup.version}</dd>
            </>
          )}
          <dt>Startup status</dt>
          <dd>
            {startup.classification === "pending"
              ? "Upgraded to this version"
              : classificationLabels[startup.classification]}
          </dd>
          {health && (
            <>
              <dt>Workspace file</dt>
              <dd className="cluster">
                <span className="literal">{health.path}</span>
                <CopyPath path={health.path} label="Copy path" />
              </dd>
              <dt>Schema</dt>
              <dd>
                {health.migrations.current ? "Up to date" : "Needs attention"}
              </dd>
              <dt>SQLite engine</dt>
              <dd className="display">
                {health.engine.version} ({health.journal_mode},{" "}
                {health.synchronous}, foreign keys{" "}
                {health.foreign_keys ? "on" : "off"})
              </dd>
              <dt>Busy timeout / pool</dt>
              <dd className="display">
                {health.busy_timeout_ms} ms / {health.max_pool_connections}{" "}
                connections
              </dd>
              <dt>SQLite source ID</dt>
              <dd className="literal">{health.engine.source_id}</dd>
            </>
          )}
        </dl>
        {formatFacts.length > 0 && (
          <dl className="facts set-readonly set-note">
            {formatFacts.map((setting) => (
              <div key={setting.key}>
                <dt>{systemFacts[setting.key]}</dt>
                <dd>
                  {factValue(setting)}
                  <span className="field-help">{setting.description}</span>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </details>
    </>
  );
}

export function About({
  startup,
  showWarnings,
}: {
  startup: StartupReport;
  showWarnings: boolean;
}) {
  const health = useCommandQuery("database-health", getDatabaseHealth);
  const [diagRequested, setDiagRequested] = useState(false);
  const settings = useCommandQuery(
    diagRequested ? "about-settings" : null,
    getSettings,
  );
  // Omit the final item since the lead sentence states the hospital system-of-record boundary.
  const scopeBullets = limitations.slice(0, -1);
  return (
    <section className="page page-narrow" aria-labelledby="page-title">
      <header className="view-head">
        <div>
          <h1 id="page-title">About</h1>
          <p>
            App version, local workspace health, intended use, and open-source
            licenses.
          </p>
        </div>
      </header>
      {showWarnings &&
        startup.warnings.map((warning, index) => (
          <p className="notice notice-warn prewrap" key={index}>
            {describeError(warning)}
          </p>
        ))}
      <div className="about-cards">
        <section className="fluent-card">
          <div className="fluent-card-head">
            <h2>Shift Happens</h2>
            <span className="tag">v{__APP_VERSION__}</span>
          </div>
          <div className="fluent-card-body">
            <HealthPanel
              health={health.data}
              error={health.error}
              startup={startup}
              settings={settings.data}
              onOpenDiagnostics={() => setDiagRequested(true)}
              onRetry={health.reload}
            />
          </div>
        </section>

        <section className="fluent-card">
          <div className="fluent-card-head">
            <h2>Intended use &amp; open-source licenses</h2>
          </div>
          <div className="fluent-card-body">
            <p className="set-intended-use">
              Shift Happens is an administrative staff-scheduling tool for one
              department manager. Your hospital&rsquo;s official scheduling,
              timekeeping, and payroll systems remain the system of record.
            </p>
            <ul className="bullets set-limitations">
              {scopeBullets.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
            <ThirdPartyNotices />
          </div>
        </section>
      </div>
    </section>
  );
}

// The notices ship as a separate text file, fetched only when opened, instead
// of a script chunk the size of every license combined. The generator lists
// packages sharing a license between two 78-character rules. Keep the original
// document available even if its layout changes.
async function loadNotices() {
  const response = await fetch(noticesUrl);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  const parts = text.split(/^={78}\r?\n/m);
  const entries: { label: string; license: string }[] = [];
  if (parts.length % 2 === 1) {
    for (let i = 1; i < parts.length; i += 2) {
      const license = parts[i + 1]?.trim();
      const members = parts[i]?.trim();
      if (!license || !members) continue;
      for (const label of members.split(/\r?\n/)) {
        entries.push({ label, license });
      }
    }
  }
  return {
    text,
    entries: entries.sort((a, b) => a.label.localeCompare(b.label)),
  };
}

function ThirdPartyNotices() {
  const [requested, setRequested] = useState(false);
  const [selection, setSelection] = useState<number>(0);
  const [showFullText, setShowFullText] = useState(false);
  const [query, setQuery] = useState("");
  const { currentData, error, reload } = useAsyncQuery(
    requested ? "notices" : null,
    loadNotices,
  );
  useAnnouncement(
    requested && !error && !currentData ? "Loading notices…" : null,
  );
  const needle = textSearchKey(query);
  const matching = useMemo(() => {
    const entries = currentData?.entries ?? [];
    return entries
      .map((entry, idx) => ({ entry, idx }))
      .filter(
        ({ entry }) => !needle || textSearchKey(entry.label).includes(needle),
      );
  }, [currentData, needle]);
  const selected = !showFullText
    ? (matching.find(({ idx }) => idx === selection)?.entry ??
      matching[0]?.entry)
    : undefined;
  return (
    <details
      className="code-disclosure set-technical"
      onToggle={(event) => {
        if (event.currentTarget.open) setRequested(true);
      }}
    >
      <summary>Open-source software notices</summary>
      {error ? (
        <LoadError
          message="The notices could not be loaded."
          onRetry={reload}
        />
      ) : !currentData ? (
        <p className="status-line">Loading notices…</p>
      ) : (
        <>
          {currentData.entries.length > 0 && (
            <div className="fields code-disclosure-controls">
              <label>
                Filter packages ({matching.length} of{" "}
                {currentData.entries.length})
                <input
                  type="search"
                  placeholder="Search package name…"
                  value={query}
                  onChange={(e) => {
                    setShowFullText(false);
                    setQuery(e.target.value);
                  }}
                />
              </label>
              <label>
                Package
                <select
                  disabled={matching.length === 0}
                  value={
                    showFullText
                      ? -1
                      : (matching.find(({ idx }) => idx === selection)?.idx ??
                        matching[0]?.idx ??
                        -1)
                  }
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (next === -1) setShowFullText(true);
                    else {
                      setShowFullText(false);
                      setSelection(next);
                    }
                  }}
                >
                  {matching.length === 0 ? (
                    <option value={-1}>No matching packages</option>
                  ) : (
                    <>
                      {matching.map(({ entry, idx }) => (
                        <option key={idx} value={idx}>
                          {entry.label}
                        </option>
                      ))}
                      <option value={-1}>All packages (full text)</option>
                    </>
                  )}
                </select>
              </label>
            </div>
          )}
          {needle && matching.length === 0 ? (
            <div className="cluster set-note">
              <p className="muted" style={{ margin: 0 }}>
                No packages match &ldquo;{query.trim()}&rdquo;.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setQuery("")}
              >
                Clear search
              </button>
            </div>
          ) : (
            <pre
              key={showFullText ? "full" : (selected?.label ?? "empty")}
              className="code-block"
              tabIndex={0}
              role="region"
              aria-label={selected?.label ?? "Third-party notices"}
            >
              {selected
                ? selected.label + "\n\n" + selected.license
                : currentData.text}
            </pre>
          )}
        </>
      )}
    </details>
  );
}
