import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { CopyPath } from "../components/CopyPath";
import { PeriodSwitch } from "../components/PeriodSwitch";
import { PrintIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { useFileSave } from "../hooks/useFileSave";
import { useLocalToday } from "../hooks/useLocalToday";
import { useScheduleChanged } from "../hooks/useScheduleChanged";
import { useAnnouncement } from "../lib/announce";
import { describeWarnings } from "../lib/errors";
import {
  buildPrintPages,
  chooseExportDestination,
  exportPages,
  type ExportFile,
  type PagesChoice,
  type PagesRange,
  type PrintPages as Pages,
} from "../lib/exports";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { displayLocalDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import type { Schedule } from "../lib/schedules";
import { staffNameKey } from "../lib/staffLabels";
import { shortNames } from "../lib/shortNames";
import { plural } from "../lib/text";
import { Diagnostics, Failure, ScheduleChanged } from "./OutputNotices";
import { PrintBar } from "./PrintBar";
import { PrintSheet } from "./PrintSheet";
import { useStableHandler } from "./useStableHandler";

/** More ranges than this become a list, so the pages stay in reach. */
const MAX_RANGE_BUTTONS = 8;

const spans = ["", "week", "two weeks", "three weeks", "four weeks"];

function span(days: number) {
  if (days === 1) return "day";
  return (days % 7 === 0 && spans[days / 7]) || `${days} days`;
}

/** Says which other days a page reaches into, if any. */
function reach({ days_before: before, days_after: after }: PagesRange) {
  const parts = [
    before > 0 && `the ${span(before)} before it`,
    after > 0 && `the ${span(after)} after it`,
  ].filter(Boolean);
  return parts.length ? `This schedule and ${parts.join(" and ")}.` : null;
}

function pageCount({ pages }: Pages, { kind, people, paper }: PagesChoice) {
  if (kind === "people" && people && pages.length < people.length)
    return `${plural(pages.length, "page")} for ${pages.length} of ${people.length} selected people on these dates`;
  const size = `landscape ${paper === "a4" ? "A4" : "Letter"}`;
  if (kind === "wall" || pages.length < 2)
    return `${plural(pages.length, "page")}, ${size}`;
  return `${pages.length} pages, one for each person`;
}

/** What the saved file holds, for the end of its name. */
function contents(
  pages: Pages,
  kind: PagesChoice["kind"],
  selected: ReadonlySet<string> | null,
) {
  const person =
    kind === "people" &&
    pages.pages.length === 1 &&
    pages.people.find((p) => selected?.has(p.id) ?? p.shifts > 0);
  const what =
    kind === "wall" ? "Wall page" : person ? person.name : "Calendars";
  const range = pages.ranges[pages.range];
  return range &&
    (pages.ranges.length > 1 || range.days_before || range.days_after)
    ? `${what} ${range.label}`
    : what;
}

/** The wall schedule, or a calendar for each
 * person. The desktop lays the pages out once; this preview, the printer and
 * the PDF all draw that same layout. */
export function PrintPages({
  schedule,
  choice,
  onChoose,
  save,
  studioTabs,
  modeSwitcher,
  printRef,
  onReload,
  onClose,
}: {
  schedule: Schedule;
  choice: PagesChoice;
  onChoose: (choice: PagesChoice) => void;
  save: ReturnType<typeof useFileSave<ExportFile>>;
  studioTabs?: ReactNode;
  modeSwitcher?: ReactNode;
  printRef?: RefObject<(() => void) | null>;
  onReload: () => void;
  onClose: () => void;
}) {
  const [previewScale, setPreviewScale] = useState<
    "fit" | "actual" | "distance"
  >("fit");
  const effectiveScale =
    choice.kind === "people" && previewScale === "distance"
      ? "fit"
      : previewScale;
  // Once used, keep the field mounted across ranges, including when the
  // last character is cleared while a shorter list has focus.
  const [peopleSearch, setPeopleSearch] = useState<string | null>(null);
  const { busy, confirmation, failure, file, notice, warnings } = save;
  // The printed date and default range depend on the local day. Don't show
  // a different preview behind an overwrite prompt for yesterday's pages.
  const today = useLocalToday();
  const [saveDay, setSaveDay] = useState(today);
  const savingPreviousDay = (busy || !!confirmation) && saveDay !== today;
  const earlierReceipt =
    file && saveDay !== today
      ? `PDF saved from the preview shown on ${displayLocalDate(saveDay)}.`
      : null;
  const stale = failure?.code === "stale_revision";
  const query = useAsyncQuery(
    stale || savingPreviousDay
      ? null
      : JSON.stringify([schedule.id, schedule.revision, choice, today]),
    async () => {
      const result = await buildPrintPages(schedule.id, choice);
      if ("error" in result)
        return { choice, failure: result.error, pages: null };
      if (result.status !== "success")
        throw new Error("The pages could not be laid out.");
      return { choice, failure: null, pages: result.data };
    },
  );
  const current = query.currentData?.pages ?? null;
  const changed = useScheduleChanged(schedule, current);
  // Keep the controls in place while a new layout loads. Only mount sheets
  // for the current choice, since the system print shortcut prints the DOM.
  const shown =
    changed || query.error || query.currentData?.failure ? null : query.data;
  const options = shown?.pages ?? null;
  const pages = changed ? null : current;
  const locked = busy || !!confirmation || changed;
  // Ranges belong to the number of weeks they were made for.
  const ranges = shown?.choice.weeks === choice.weeks ? options : null;
  const range = ranges?.ranges[ranges.range];
  const ready = !!pages?.pages.length && !!range;
  const people = choice.kind === "people" ? options?.people : undefined;
  const selected = useMemo(
    () => (choice.people ? new Set(choice.people) : null),
    [choice.people],
  );
  const names = useMemo(
    () =>
      shortNames(
        (people ?? []).map((p) => ({ id: p.id, display_name: p.name })),
      ),
    [people],
  );
  const search = staffNameKey(peopleSearch ?? "");
  const matches = useMemo(
    () =>
      search
        ? people?.filter(({ name }) => staffNameKey(name).includes(search))
        : people,
    [people, search],
  );
  const without = people?.filter((p) => p.shifts === 0).length ?? 0;
  const info = ready ? pageCount(pages, choice) : "";
  const emptyMessage =
    pages && !pages.pages.length
      ? choice.people
        ? "The people you chose are not on these days. Choose others, or Everyone."
        : "Nobody has a shift on these days, so there are no pages."
      : null;
  const stage = useRef<HTMLDivElement>(null);
  const printCurrent = useStableHandler((requested: Pages) => {
    if (stage.current && !locked && pages === requested) window.print();
  });

  function choose(next: Partial<PagesChoice>) {
    if (locked) return;
    save.clearResult();
    onChoose({ ...choice, ...next });
  }
  function chooseWeeks(weeks: PeriodWeeks) {
    choose({ weeks, range: null });
  }
  function togglePerson(id: string) {
    // Keep choices from other dates until the user clears them.
    const chosen = choice.people ?? [];
    const next = selected?.has(id)
      ? chosen.filter((other) => other !== id)
      : [...chosen, id];
    choose({ people: next.length ? next : null });
  }
  function savePdf() {
    if (locked || !ready) return;
    setSaveDay(today);
    // Pin the range the desktop resolved, including on overwrite retries.
    const reviewed = { ...choice, range: range.id };
    void save.start(
      () =>
        chooseExportDestination(
          "pdf",
          pages.schedule_name,
          contents(pages, choice.kind, selected),
        ),
      (path, token) => exportPages(pages, reviewed, path, token),
    );
  }
  const print = useStableHandler(() => {
    if (locked || !ready || !pages) return;
    // Text drawn before the page font arrives would print in another one.
    void document.fonts.ready.then(() => printCurrent(pages));
  });
  useEffect(() => {
    if (!printRef) return;
    printRef.current = print;
    return () => {
      printRef.current = null;
    };
  }, [printRef, print]);

  useAnnouncement(query.loading ? "Laying out the pages…" : null);
  useAnnouncement(info ? `${info}.` : emptyMessage);
  useAnnouncement(query.error, "assertive");
  useAnnouncement(
    busy ? "Creating and checking the file… Keep this window open." : null,
  );
  useAnnouncement(
    [earlierReceipt ?? notice, describeWarnings(warnings)]
      .filter(Boolean)
      .join(" "),
    "polite",
    file ?? notice,
  );

  return (
    <>
      <PrintBar
        back="Schedule"
        onBack={onClose}
        busy={locked}
        title={choice.kind === "wall" ? "Wall page" : "Each person"}
        schedule={schedule}
        info={info}
        tabs={studioTabs}
      >
        {/* Both stay focusable while pages load or a file is written. */}
        <button
          type="button"
          className="btn"
          aria-disabled={locked || !ready}
          onClick={savePdf}
        >
          {busy ? "Saving…" : "Save PDF…"}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          aria-disabled={locked || !ready}
          onClick={print}
        >
          <PrintIcon />
          Print
        </button>
      </PrintBar>
      <div className="wp-body">
        <aside
          className="wp-options export-controls"
          aria-label="What to print"
        >
          <fieldset disabled={locked}>
            {modeSwitcher}
            <section>
              <h2>How many weeks per page?</h2>
              <PeriodSwitch
                value={choice.weeks}
                onChange={chooseWeeks}
                label="Weeks on a page"
              />
              {ranges && ranges.ranges.length > MAX_RANGE_BUTTONS ? (
                <select
                  className="input"
                  aria-label="Days"
                  value={range?.id ?? ""}
                  onChange={(event) => choose({ range: event.target.value })}
                >
                  {ranges.ranges.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : ranges && ranges.ranges.length > 1 ? (
                <div className="wp-picks" role="group" aria-label="Days">
                  {ranges.ranges.map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={id === range?.id}
                      onClick={() => {
                        if (id !== range?.id) choose({ range: id });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
              {range && reach(range) && <p>{reach(range)}</p>}
            </section>
            {choice.kind === "people" && people && (
              <section>
                <div className="wp-people-head">
                  <h2>Page for</h2>
                  {choice.people && choice.people.length > 0 && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => {
                        setPeopleSearch("");
                        choose({ people: null });
                      }}
                    >
                      Clear ({choice.people.length})
                    </button>
                  )}
                </div>
                {(people.length >= 6 || peopleSearch !== null) && (
                  <input
                    type="search"
                    className="wp-people-search"
                    aria-label="Filter people"
                    placeholder="Filter people…"
                    value={peopleSearch ?? ""}
                    onChange={(e) => setPeopleSearch(e.target.value)}
                  />
                )}
                <div className="wp-picks" role="group" aria-label="Page for">
                  {!search && (
                    <button
                      type="button"
                      className="is-wide"
                      aria-pressed={choice.people === null}
                      onClick={() => {
                        if (choice.people) choose({ people: null });
                      }}
                    >
                      Everyone
                    </button>
                  )}
                  {matches?.map(({ id, name }) => (
                    <button
                      key={id}
                      type="button"
                      title={name}
                      aria-pressed={selected?.has(id) ?? false}
                      onClick={() => togglePerson(id)}
                    >
                      {names.get(id)}
                    </button>
                  ))}
                </div>
                {search && !matches?.length && (
                  <p>No names match this search.</p>
                )}
                {choice.people === null && without > 0 && (
                  <p>
                    {without === 1
                      ? "1 person has no shifts on these days and gets no page."
                      : `${without} people have no shifts on these days and get no page.`}
                  </p>
                )}
              </section>
            )}
            {choice.kind === "wall" && (
              <div className="wp-key-legend" aria-label="Print shading key">
                <span>
                  <i className="wp-key-swatch is-night" aria-hidden="true" />
                  Night
                </span>
                <span>
                  <i className="wp-key-swatch is-evening" aria-hidden="true" />
                  Evening
                </span>
                <span>
                  <i className="wp-key-swatch is-day" aria-hidden="true" />
                  Day
                </span>
                <span>
                  <i className="wp-key-swatch is-open" aria-hidden="true" />
                  Open
                </span>
              </div>
            )}
            <section className="wp-paper">
              <h2>Paper</h2>
              <div className="segmented" role="group" aria-label="Paper">
                {(["letter", "a4"] as const).map((paper) => (
                  <button
                    key={paper}
                    type="button"
                    aria-pressed={choice.paper === paper}
                    onClick={() => {
                      if (choice.paper !== paper) choose({ paper });
                    }}
                  >
                    {paper === "a4" ? "A4" : "Letter"}
                  </button>
                ))}
              </div>
            </section>
          </fieldset>
        </aside>
        <div className="wp-canvas">
          {(changed || failure || file || notice || warnings.length > 0) && (
            <div className="wp-notices export-controls">
              {changed && !busy && <ScheduleChanged onReload={onReload} />}
              {failure && !changed && (
                <Failure
                  error={failure}
                  retryLabel={stale ? "Refresh preview" : "Try again"}
                  onRetry={stale ? save.clearResult : savePdf}
                />
              )}
              {failure?.code === "pdf_text_not_renderable" && !changed && (
                <p>Choose Print and check the names in the print preview.</p>
              )}
              {file ? (
                <div className="notice notice-success wp-saved">
                  <p>
                    <strong>{earlierReceipt ?? "PDF saved."}</strong>{" "}
                    <span className="literal">{file.destination_path}</span>
                  </p>
                  <CopyPath path={file.destination_path} />
                </div>
              ) : (
                notice && <p className="notice notice-info">{notice}</p>
              )}
              {file && (
                <Diagnostics
                  values={file.diagnostics}
                  omitted={file.omitted_diagnostic_count}
                />
              )}
              {warnings.map((w, i) => (
                <p key={i} className="notice notice-warn">
                  {w.message}{" "}
                  <span className="literal">{w.context.destination_path}</span>
                </p>
              ))}
            </div>
          )}
          <div
            ref={stage}
            className={`wp-stage is-${choice.paper}${effectiveScale === "actual" ? " is-actual" : effectiveScale === "distance" ? " is-distance" : ""}`}
            aria-busy={query.loading}
          >
            {query.loading && (
              <p className="status-line export-controls">
                Laying out the pages…
              </p>
            )}
            {query.currentData?.failure && !changed && (
              <Failure
                error={query.currentData.failure}
                onRetry={query.reload}
              />
            )}
            {query.error && !changed && (
              <div className="notice notice-error export-controls">
                <p>{query.error}</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={(event) => {
                    focusNearestHeading(event);
                    query.reload();
                  }}
                >
                  Try again
                </button>
              </div>
            )}
            {emptyMessage && (
              <p className="notice notice-info export-controls">
                {emptyMessage}
              </p>
            )}
            {pages?.pages.map((page, i) => (
              <PrintSheet
                key={i}
                page={page}
                width={pages.width}
                height={pages.height}
              />
            ))}
          </div>
          {pages && pages.pages.length > 0 && (
            <div
              className="print-studio-dock export-controls"
              role="toolbar"
              aria-label="Preview scale"
            >
              <div className="segmented" role="group" aria-label="Preview size">
                {(
                  (choice.kind === "wall"
                    ? [
                        ["fit", "Fit"],
                        ["actual", "100%"],
                        ["distance", "3-ft wall"],
                      ]
                    : [
                        ["fit", "Fit"],
                        ["actual", "100%"],
                      ]) as readonly (readonly [
                    "fit" | "actual" | "distance",
                    string,
                  ])[]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={effectiveScale === mode}
                    title={
                      mode === "distance"
                        ? "Simulate viewing the breakroom printout from 3 feet away"
                        : undefined
                    }
                    onClick={() => setPreviewScale(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {effectiveScale === "distance" && choice.kind === "wall" && (
                <span className="wp-dock-tip">
                  {choice.weeks > 2
                    ? "Breakroom 3-ft check: if names look tight, try 2 weeks per page."
                    : "Breakroom 3-ft check: simulated viewing distance for posting."}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
