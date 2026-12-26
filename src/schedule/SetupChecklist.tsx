import { useId } from "react";
import { Link } from "react-router";
import { useLocalToday } from "../hooks/useLocalToday";
import { LoadError } from "../RecordControls";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { loadSetupStatus, nextSetupItem, type SetupItem } from "../lib/setup";
import { useAnnouncement } from "../lib/announce";

export interface GuideSetup {
  active: boolean;
  key: string;
  items: readonly SetupItem[] | null;
  load: () => Promise<readonly SetupItem[]>;
}

const tagClass: Readonly<Record<SetupItem["state"], string>> = {
  ok: "tag tag-ok",
  warn: "tag tag-warn",
  blocking: "tag tag-danger",
};

function Items({
  items,
  onNavigate,
  highlightNext = false,
}: {
  items: readonly SetupItem[];
  onNavigate?: (() => void) | undefined;
  highlightNext?: boolean;
}) {
  const nextKey = highlightNext ? nextSetupItem(items)?.key : undefined;
  return (
    <ul className="setup-list">
      {items.map((item) => {
        const isNext = item.key === nextKey;
        const done = item.state === "ok";
        return (
          <li
            key={item.key}
            className={`setup-row${done ? " is-done" : ""}${isNext ? " is-next" : ""}${item.state === "blocking" ? " is-blocking" : ""}`}
          >
            <div className="setup-row-main">
              <div className="setup-item-head">
                <span className="setup-step-mark" aria-hidden="true">
                  {done ? "✓" : item.state === "blocking" ? "!" : "•"}
                </span>
                <Link to={item.path} onClick={onNavigate}>
                  {item.title}
                </Link>
                <span className={tagClass[item.state]}>{item.tag}</span>
              </div>
              <p className="setup-detail">{item.detail}</p>
            </div>
            {isNext && (
              <Link
                to={item.path}
                className="btn btn-sm btn-primary setup-next-cta"
                onClick={onNavigate}
              >
                Next step →
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Setup status checklist shown when no schedules exist yet and inside Help.
 */
export function SetupChecklist({
  visible = true,
  setup,
  refresh,
  heading = "Get set up",
  level = 2,
  onNavigate,
}: {
  variant?: "full";
  /** Help keeps this mounted across searches and section changes. */
  visible?: boolean;
  /** Help and Welcome share the shell's setup status for this visit. */
  setup?: GuideSetup;
  refresh: number;
  /** The full checklist's title; Help shows it under its own heading. */
  heading?: string;
  /** Heading level for the title, so it nests under the page or Help. */
  level?: 2 | 4;
  /** Called when an item's link is followed, e.g. to close Help. */
  onNavigate?: (() => void) | undefined;
}) {
  const titleId = useId();
  const today = useLocalToday();
  const active = visible && setup?.active !== false;
  const { data, stale, error, reload } = useAsyncQuery(
    active && !setup?.items ? (setup?.key ?? today + ":" + refresh) : null,
    setup?.load ?? (() => loadSetupStatus(today)),
  );
  const items = setup?.items ?? (setup?.active && stale ? null : data);
  useAnnouncement(active && !items && !error ? "Checking setup…" : null);
  if (!visible) return null;
  const unfinished = items?.filter((item) => item.state !== "ok") ?? [];
  const blockingCount = unfinished.filter(
    (item) => item.state === "blocking",
  ).length;
  const doneCount = items ? items.length - unfinished.length : 0;
  const pct =
    items && items.length > 0
      ? Math.round((doneCount / items.length) * 100)
      : 0;
  return (
    <section className="setup-checklist fluent-card" aria-labelledby={titleId}>
      <div className="fluent-card-head">
        <div>
          {level === 2 ? (
            <h2 id={titleId}>{heading}</h2>
          ) : (
            <h4 id={titleId}>{heading}</h4>
          )}
          {items && (
            <p className="fine-print">
              {doneCount} of {items.length} complete
              {blockingCount > 0
                ? ` · ${blockingCount} required before building`
                : unfinished.length === 0
                  ? " · Ready to build a schedule"
                  : ""}
            </p>
          )}
        </div>
        {items && (
          <span
            className={
              blockingCount > 0
                ? "tag tag-danger"
                : unfinished.length === 0
                  ? "tag tag-ok"
                  : "tag tag-warn"
            }
          >
            {pct}%
          </span>
        )}
      </div>
      <div className="fluent-card-body">
        {items && (
          <div className="setup-progress-track" aria-hidden="true">
            <span
              className={`setup-progress-fill${unfinished.length === 0 ? " is-done" : ""}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        )}
        {error && <LoadError message={error} onRetry={reload} />}
        {!items && !error && <p className="status-line">Checking setup…</p>}
        {items && <Items items={items} onNavigate={onNavigate} highlightNext />}
      </div>
    </section>
  );
}
