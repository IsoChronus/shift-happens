import { CopyButton, CopyPath } from "./components/CopyPath";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { useAnnouncement } from "./lib/announce";
import { describeError } from "./lib/errors";
import { getDatabaseHealth, type DatabaseHealth } from "./lib/ipc";
import { classificationLabels, type StartupReport } from "./lib/startup";
import { textSearchKey } from "./lib/text";
import { LoadError } from "./RecordControls";
import noticesUrl from "./generated/third-party-notices.txt?url";

function HealthPanel({
  health,
  error,
  startup,
  onRetry,
}: {
  health: DatabaseHealth | null;
  error: string;
  startup: StartupReport;
  onRetry: () => void;
}) {
  const summary = health
    ? [
        `Shift Happens v${__APP_VERSION__}`,
        `Health: ${health.health}`,
        `Schema current: ${health.migrations.current ? "yes" : "no"}`,
        `Database path: ${health.path}`,
        `SQLite: ${health.engine.version} (${health.journal_mode}, ${health.synchronous}, foreign keys ${health.foreign_keys ? "on" : "off"}, timeout ${health.busy_timeout_ms}ms, pool ${health.max_pool_connections})`,
        `SQLite source ID: ${health.engine.source_id}`,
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
      className="btn btn-sm btn-primary"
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
        {diagnostics}
        <Link className="btn btn-sm btn-quiet" to="/backup">
          Open Backup →
        </Link>
      </div>
      <details className="set-technical">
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
              <dd className="display">{health.engine.version}</dd>
            </>
          )}
        </dl>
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
              Shift Happens is a local administrative staff-scheduling tool for
              one department manager. Your hospital&rsquo;s official scheduling,
              timekeeping, and payroll systems remain the system of record, and
              no patient information should be stored here.
            </p>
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
            <div className="cluster code-disclosure-controls">
              <input
                type="search"
                aria-label="Filter open-source packages"
                placeholder={`Filter ${currentData.entries.length} packages…`}
                value={query}
                onChange={(e) => {
                  setShowFullText(false);
                  setQuery(e.target.value);
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-pressed={showFullText}
                onClick={() => setShowFullText((v) => !v)}
              >
                {showFullText ? "Show by package" : "Full text"}
              </button>
            </div>
          )}
          {!showFullText && matching.length > 0 && (
            <div
              className="pill-row set-note"
              style={{ maxHeight: 120, overflow: "auto", marginBottom: 8 }}
              role="group"
              aria-label="Matching packages"
            >
              {matching.slice(0, 80).map(({ entry, idx }) => (
                <button
                  key={idx}
                  type="button"
                  className="pill"
                  aria-pressed={selected?.label === entry.label}
                  onClick={() => {
                    setShowFullText(false);
                    setSelection(idx);
                  }}
                >
                  {entry.label}
                </button>
              ))}
              {matching.length > 80 && (
                <span className="fine-print">
                  +{matching.length - 80} more — filter to narrow
                </span>
              )}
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
