import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation } from "react-router";
import {
  CloseIcon,
  PrintIcon,
  SearchIcon,
  WelcomeIcon,
} from "./components/icons";
import {
  howTo,
  limitations,
  monthlySteps,
  privacy,
  scheduleLabels,
  setupSteps,
  shortcutCategories,
  shortcuts,
} from "./lib/appManifest";
import { plural } from "./lib/text";
import { SetupChecklist, type GuideSetup } from "./schedule/SetupChecklist";
import { displayedDraftId } from "./typeIt/opener";

function highlightText(text: string, query: string): ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchAt = lower.indexOf(query, cursor);
  while (matchAt >= 0) {
    if (matchAt > cursor) parts.push(text.slice(cursor, matchAt));
    parts.push(
      <mark className="help-hl" key={matchAt}>
        {text.slice(matchAt, matchAt + query.length)}
      </mark>,
    );
    cursor = matchAt + query.length;
    matchAt = lower.indexOf(query, cursor);
  }
  if (parts.length === 0) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

const sections = [
  { key: "start", label: "Getting started" },
  { key: "how", label: "How-to guides" },
  { key: "labels", label: "Schedule labels" },
  { key: "keys", label: "Keyboard shortcuts" },
  { key: "privacy", label: "Data & privacy" },
] as const;
type Section = (typeof sections)[number]["key"];

function Steps({
  steps,
  query = "",
  onNavigate,
}: {
  steps: readonly { path: string; title: string; detail: string }[];
  query?: string;
  onNavigate?: () => void;
}) {
  const { pathname, search } = useLocation();
  const scheduleId =
    pathname === "/"
      ? (new URLSearchParams(search).get("id") ?? displayedDraftId())
      : null;
  // Keep the open schedule for board steps. On the draft page an ID
  // requests a rebuild of that schedule.
  function keepSchedule(path: string) {
    const [route, query] = path.split("?");
    if (route !== "/" || !scheduleId) return path;
    const params = new URLSearchParams(query);
    if (params.get("open") === "generate") return path;
    params.set("id", scheduleId);
    return `/?${params.toString()}`;
  }
  return (
    <ol className="help-workflow">
      {steps.map((step) => {
        const destination = keepSchedule(step.path);
        const sameRoute = (destination.split("?")[0] || "/") === pathname;
        return (
          <li key={step.title}>
            {onNavigate ? (
              <Link to={destination} replace={sameRoute} onClick={onNavigate}>
                {highlightText(step.title, query)}
              </Link>
            ) : (
              <strong>{highlightText(step.title, query)}</strong>
            )}
            <p>{highlightText(step.detail, query)}</p>
          </li>
        );
      })}
    </ol>
  );
}

function ShortcutTable({
  items = shortcuts,
  query = "",
  grouped = false,
}: {
  items?: readonly (typeof shortcuts)[number][];
  query?: string;
  grouped?: boolean;
}) {
  if (grouped) {
    return (
      <div className="help-keys-groups">
        {shortcutCategories.map((cat) => {
          const group = items.filter((s) => s.category === cat);
          if (!group.length) return null;
          return (
            <section key={cat} className="help-keys-group">
              <h4>{cat}</h4>
              <ShortcutTable items={group} query={query} />
            </section>
          );
        })}
      </div>
    );
  }
  return (
    <table className="help-keys">
      <tbody>
        {items.map((shortcut) => (
          <tr key={`${shortcut.category}:${shortcut.keys}`}>
            <th scope="row">
              <kbd>{highlightText(shortcut.keys, query)}</kbd>
            </th>
            <td>{highlightText(shortcut.action, query)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The tag each label wears on the schedule screens (PlanTags, BoardTopBar). */
const labelTagClass: Record<(typeof scheduleLabels)[number]["term"], string> = {
  Draft: "tag tag-draft",
  Final: "tag tag-final",
  Archived: "tag tag-archived",
  Current: "tag tag-current",
};

function ScheduleLabels({
  items,
  query = "",
}: {
  items: readonly (typeof scheduleLabels)[number][];
  query?: string;
}) {
  return (
    <dl className="help-legend-list">
      {items.map((item) => (
        <div key={item.term} className="help-legend-row">
          <dt>
            <span className={labelTagClass[item.term]}>
              {highlightText(item.term, query)}
            </span>
          </dt>
          <dd>{highlightText(item.meaning, query)}</dd>
        </div>
      ))}
    </dl>
  );
}

function CollapsibleTopics({
  items,
  query = "",
  initialTopic = null,
}: {
  items: readonly { title: string; text: string | readonly string[] }[];
  query?: string;
  initialTopic?: string | null | undefined;
}) {
  const [openTitles, setOpenTitles] = useState<ReadonlySet<string>>(() => {
    const target = initialTopic ?? items[0]?.title;
    return target ? new Set([target]) : new Set();
  });
  const allOpen =
    items.length > 0 && items.every((item) => openTitles.has(item.title));

  function toggleAll() {
    setOpenTitles(
      allOpen ? new Set() : new Set(items.map((item) => item.title)),
    );
  }

  return (
    <div className="help-accordions">
      <div className="cluster cluster-end">
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          onClick={toggleAll}
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>
      {items.map(({ title, text }) => {
        const isTarget = initialTopic !== null && title === initialTopic;
        return (
          <details
            key={title}
            className={`help-accordion${isTarget ? " is-target" : ""}`}
            open={openTitles.has(title)}
            onToggle={(event) => {
              const isOpen = event.currentTarget.open;
              setOpenTitles((prev) => {
                if (prev.has(title) === isOpen) return prev;
                const next = new Set(prev);
                if (isOpen) next.add(title);
                else next.delete(title);
                return next;
              });
            }}
          >
            <summary>{highlightText(title, query)}</summary>
            <div className="help-accordion-body">
              {(typeof text === "string" ? [text] : text).map((paragraph) => (
                <p key={paragraph}>{highlightText(paragraph, query)}</p>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function Topics({
  items,
  nested = false,
  collapsible = false,
  query = "",
  initialTopic = null,
}: {
  items: readonly { title: string; text: string | readonly string[] }[];
  nested?: boolean;
  collapsible?: boolean;
  query?: string;
  initialTopic?: string | null | undefined;
}) {
  if (collapsible)
    return (
      <CollapsibleTopics
        items={items}
        query={query}
        initialTopic={initialTopic}
      />
    );
  return items.map(({ title, text }) => (
    <section key={title} className="help-topic">
      {nested ? (
        <h5>{highlightText(title, query)}</h5>
      ) : (
        <h4>{highlightText(title, query)}</h4>
      )}
      {(typeof text === "string" ? [text] : text).map((paragraph) => (
        <p key={paragraph}>{highlightText(paragraph, query)}</p>
      ))}
    </section>
  ));
}

/** Searchable Help modal content synced via appManifest.ts. */
export function HelpContent({
  initialTopic,
  initialSection: requestedSection,
  request,
  setup,
  onNavigate,
  onOpenWelcome,
  onPrint,
}: {
  initialTopic: string | null;
  initialSection?: Section | undefined;
  request: number;
  setup: GuideSetup;
  onNavigate: () => void;
  onOpenWelcome: () => void;
  onPrint: () => void;
}) {
  const initialSection: Section =
    requestedSection ?? (initialTopic ? "how" : "start");
  const [section, setSection] = useState<Section>(initialSection);
  const [search, setSearch] = useState("");
  // Find can choose a guide over an existing search, even the same guide
  // the reader just collapsed. Keep the checklist for this whole visit.
  const [seen, setSeen] = useState(request);
  if (seen !== request) {
    setSeen(request);
    setSection(initialSection);
    setSearch("");
  }
  const sectionRef = useRef<HTMLElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  const gettingStarted = !query && section === "start";

  useEffect(() => {
    // The dialog opens after its children mount.
    const frame = requestAnimationFrame(() => {
      if (initialTopic) {
        const target = sectionRef.current?.querySelector<HTMLElement>(
          ".help-accordion.is-target > summary",
        );
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "start" });
        return;
      }
      if (requestedSection === "keys") {
        sectionRef.current?.focus({ preventScroll: true });
        return;
      }
      searchBox.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [initialTopic, requestedSection, request]);

  // Results replace the section in the same pane, which keeps its scroll.
  useLayoutEffect(() => {
    if (sectionRef.current) sectionRef.current.scrollTop = 0;
  }, [query, request]);

  const matching = <T,>(items: readonly T[], text: (item: T) => string) =>
    query
      ? items.filter((item) => text(item).toLowerCase().includes(query))
      : items;
  const matchingSetup = matching(setupSteps, (s) => `${s.title} ${s.detail}`);
  const matchingMonthly = matching(
    monthlySteps,
    (s) => `${s.title} ${s.detail}`,
  );
  const matchingHowTo = matching(
    howTo,
    (t) => `${t.title} ${t.text.join(" ")}`,
  );
  const matchingLabels = matching(
    scheduleLabels,
    (l) => `${l.term} ${l.meaning}`,
  );
  const matchingShortcuts = matching(shortcuts, (s) => `${s.keys} ${s.action}`);
  const matchingPrivacy = matching(privacy, (p) => `${p.title} ${p.text}`);
  const matchingLimitations = matching(limitations, (item) => item);

  const label = sections.find((s) => s.key === section)?.label;

  return (
    <div className="help-body">
      <nav className="help-nav" aria-label="Help sections">
        <div className="help-search-wrap">
          <span className="help-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={searchBox}
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label="Search help"
            placeholder="Search help…"
            value={search}
            onKeyDown={(event) => {
              if (event.key === "Escape" && search.trim() !== "") {
                event.preventDefault();
                event.stopPropagation();
                setSearch("");
              }
            }}
            onChange={(e) => setSearch(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="help-search-clear"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setSearch("");
                // This button goes away with the text.
                searchBox.current?.focus();
              }}
            >
              <CloseIcon />
            </button>
          )}
        </div>
        <ul>
          {sections.map((s) => (
            <li key={s.key}>
              <button
                type="button"
                className="help-nav-item"
                aria-current={!query && section === s.key ? "true" : undefined}
                onClick={() => {
                  setSearch("");
                  setSection(s.key);
                  if (sectionRef.current) sectionRef.current.scrollTop = 0;
                }}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
        <div className="help-nav-foot">
          <button
            type="button"
            className="help-nav-action"
            onClick={onOpenWelcome}
          >
            <WelcomeIcon />
            <span>Welcome guide</span>
          </button>
          <button type="button" className="help-nav-action" onClick={onPrint}>
            <PrintIcon />
            <span>Print quick reference</span>
          </button>
        </div>
      </nav>

      <section
        ref={sectionRef}
        tabIndex={-1}
        className="help-section"
        aria-labelledby="help-section-title"
      >
        {query ? (
          <>
            <div className="help-search-head">
              <h3 id="help-section-title">
                Search results for &ldquo;{search}&rdquo;
              </h3>
              <span className="tag">
                {plural(
                  matchingSetup.length +
                    matchingMonthly.length +
                    matchingHowTo.length +
                    matchingLabels.length +
                    matchingShortcuts.length +
                    matchingPrivacy.length +
                    matchingLimitations.length,
                  "match",
                  "matches",
                )}
              </span>
            </div>
            {[
              matchingSetup,
              matchingMonthly,
              matchingHowTo,
              matchingLabels,
              matchingShortcuts,
              matchingPrivacy,
              matchingLimitations,
            ].every((list) => list.length === 0) && (
              <div className="empty">
                <p>No help topics matched &ldquo;{search.trim()}&rdquo;.</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setSearch("");
                    searchBox.current?.focus();
                  }}
                >
                  Clear search
                </button>
              </div>
            )}
            {matchingSetup.length > 0 && (
              <section className="help-topic">
                <h4>Initial setup steps</h4>
                <Steps
                  steps={matchingSetup}
                  query={query}
                  onNavigate={onNavigate}
                />
              </section>
            )}
            {matchingMonthly.length > 0 && (
              <section className="help-topic">
                <h4>Each schedule period</h4>
                <Steps
                  steps={matchingMonthly}
                  query={query}
                  onNavigate={onNavigate}
                />
              </section>
            )}
            {matchingHowTo.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>How-to guides</h4>
                <Topics items={matchingHowTo} nested query={query} />
              </section>
            )}
            {matchingLabels.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Schedule labels</h4>
                <ScheduleLabels items={matchingLabels} query={query} />
              </section>
            )}
            {matchingShortcuts.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Keyboard shortcuts</h4>
                <ShortcutTable items={matchingShortcuts} query={query} />
              </section>
            )}
            {matchingPrivacy.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Data &amp; privacy</h4>
                <Topics items={matchingPrivacy} nested query={query} />
              </section>
            )}
            {matchingLimitations.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Scope &amp; limitations</h4>
                <ul className="bullets">
                  {matchingLimitations.map((item) => (
                    <li key={item}>{highlightText(item, query)}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <>
            <h3 id="help-section-title">{label}</h3>
            {section === "start" && (
              <p>
                Configure your department once, then build, review, and finalize
                each schedule period. Select any step below to jump directly to
                its screen.
              </p>
            )}
            {section === "how" && (
              <Topics
                key={request}
                items={howTo}
                collapsible
                initialTopic={initialTopic}
              />
            )}
            {section === "labels" && (
              <>
                <ScheduleLabels items={scheduleLabels} />
                <p className="fine-print help-footnote">
                  Hours shown on the board and in exports reflect planned
                  scheduled hours, not payroll clock-ins.
                </p>
              </>
            )}
            {section === "keys" && <ShortcutTable grouped />}
            {section === "privacy" && (
              <>
                <Topics items={privacy} />
                <section className="help-topic">
                  <h4>Scope &amp; limitations</h4>
                  <ul className="bullets">
                    {limitations.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </section>
              </>
            )}
          </>
        )}
        <SetupChecklist
          visible={gettingStarted}
          setup={setup}
          refresh={0}
          heading="Live setup status"
          level={4}
          onNavigate={onNavigate}
        />
        {gettingStarted && (
          <>
            <h4>Initial setup steps</h4>
            <Steps steps={setupSteps} onNavigate={onNavigate} />
            <h4>Each schedule period</h4>
            <Steps steps={monthlySteps} onNavigate={onNavigate} />
          </>
        )}
      </section>
    </div>
  );
}

/** The one-page printed summary; shown only when printing from Help. */
export function HelpQuickReference() {
  const coreShortcuts = shortcuts.filter(
    (s) =>
      s.category === "Navigation" ||
      s.category === "Board editing" ||
      s.category === "Forms & setup",
  );
  return (
    <div className="help-quick-reference">
      <h2>Shift Happens quick reference</h2>
      <div className="help-qr-cols">
        <div>
          <h3>Set up once</h3>
          <Steps steps={setupSteps} />
          <h3>Each schedule period</h3>
          <Steps steps={monthlySteps} />
        </div>
        <div>
          <h3>Core keyboard shortcuts</h3>
          <ShortcutTable items={coreShortcuts} />
          <h3>Schedule labels</h3>
          {scheduleLabels.map((item) => (
            <p key={item.term}>
              <strong>{item.term}:</strong> {item.meaning}
            </p>
          ))}
          <h3>Data and privacy</h3>
          <p>
            Data stays on this computer with no cloud sync. Store backups and
            printouts in hospital-approved locations.
          </p>
        </div>
      </div>
    </div>
  );
}
