import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Link } from "react-router";
import { entryPeriod } from "./availability/intervalPreview";
import { LoadingLine } from "./components/LoadingLine";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { BackupCard } from "./inbox/BackupCard";
import { RequestCard } from "./inbox/RequestCard";
import { usePublications } from "./inbox/usePublications";
import { AwaitingPublication, DueSchedules } from "./inbox/ScheduleCards";
import { SetupCard } from "./inbox/SetupCard";
import { StoppedPanel } from "./inbox/StoppedPanel";
import { firstShiftHref, shiftsSentence } from "./inbox/requestText";
import { calendarHref } from "./lib/availabilityPto";
import { needsInboxCheck, useRequestChecks } from "./inbox/useRequestChecks";
import {
  useRequestDecisions,
  type RequestRow,
} from "./inbox/useRequestDecisions";
import { daysBetween, longDay, monthDay } from "./inbox/words";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { BACKUP_FAILED, BACKUP_TOO_LARGE, NO_BACKUP } from "./lib/backup";
import { positionTitleWithSlot, positionWithSlot } from "./lib/board";
import { rangeWithYear } from "./lib/calendar";
import { displayLocalDate } from "./lib/localDate";
import { displayShiftInterval } from "./lib/localDateTime";
import { isTypingTarget } from "./lib/dialogFocus";
import { nextSetupItem } from "./lib/setup";
import { scheduleHref } from "./lib/schedules";
import { plural } from "./lib/text";
import { LoadError } from "./RecordControls";

const REQUEST_ROW = "request:";

/** Inbox with Contextual Live Decision Desk (Surface 3 Bold): triage items on
 * the left update the right-hand contextual inspection pane while keeping
 * "Where you stopped" one click away. */
export function InboxPage({
  summary,
  loading,
  onRefresh,
}: {
  summary: AttentionSummary;
  loading: boolean;
  onRefresh: () => void;
}) {
  const today = useLocalToday();
  const list = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const focusAfter = useFocusAfterRender();
  const decisions = useRequestDecisions(summary.pendingPto, "window");
  // The shell can show cached requests before our entry refresh starts.
  // Only check their dates once the refresh has settled.
  const [opening, setOpening] = useState<AttentionSummary | null>(summary);
  if (opening && (loading || summary !== opening)) setOpening(null);
  const { checkFor, checkNow, recheck } = useRequestChecks(
    decisions.rows,
    summary,
    loading || Boolean(opening),
  );
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [deskTab, setDeskTab] = useState<"context" | "stopped">("stopped");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const publications = usePublications(summary.awaitingPublication, today);

  useEffect(() => onRefresh(), [onRefresh]);

  const rowElements = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []),
  ];
  const rowElement = (id: string) =>
    rowElements().find((row) => row.dataset.inboxRow === REQUEST_ROW + id);

  function selectRow(key: string) {
    setSelectedRowKey(key);
    setDeskTab("context");
  }

  function arrowsMove() {
    const active = document.activeElement;
    return (
      !active ||
      active.contains(list.current) ||
      active === title.current ||
      list.current?.contains(active)
    );
  }

  function decide(row: RequestRow, status: "approved" | "denied") {
    decisions.change(row, status, () => {
      focusAfter(
        () =>
          rowElement(row.entry.id)?.querySelector<HTMLElement>(
            "[data-inbox-undo]",
          ) ?? title.current,
        true,
      );
    });
  }
  function undo(row: RequestRow) {
    decisions.change(row, "requested", () => {
      focusAfter(() => rowElement(row.entry.id) ?? title.current, true);
    });
  }
  function refresh() {
    decisions.forget();
    publications.forget();
    setRefreshVersion((version) => version + 1);
    recheck();
    onRefresh();
  }
  function reload() {
    decisions.forget();
    refresh();
    title.current?.focus();
  }

  const lastFocused = useRef<Element>(null);
  useEffect(() => {
    if (!lastFocused.current || lastFocused.current.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement === document.body) title.current?.focus();
  }, [summary]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      isTypingTarget(event.target)
    )
      return;
    const rows = rowElements();
    const at = rows.findIndex((row) => row.contains(document.activeElement));
    const key = event.key.toLowerCase();
    const down = key === "arrowdown";
    if (down || key === "arrowup" || key === "j" || key === "k") {
      if (key.startsWith("arrow") && (event.shiftKey || !arrowsMove())) return;
      const next = rows[at < 0 ? 0 : at + (down || key === "j" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      if (next.dataset.inboxRow) selectRow(next.dataset.inboxRow);
      return;
    }
    if (event.repeat) return;
    if (key === "enter") {
      if (rows[at] === document.activeElement)
        rows[at]?.querySelector<HTMLElement>("[data-inbox-open]")?.click();
      return;
    }
    if (decisions.busy) return;
    if (key === "z") {
      if (decisions.lastDecided) undo(decisions.lastDecided);
      return;
    }
    if (key !== "a" && key !== "d") return;
    const id = rows[at]?.dataset.inboxRow;
    const row = decisions.rows.find(
      ({ entry }) => REQUEST_ROW + entry.id === id,
    );
    if (row?.status === "requested")
      decide(row, key === "a" ? "approved" : "denied");
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const loaded = summary !== EMPTY_ATTENTION;
  const hasRequests = decisions.rows.length > 0;
  const waiting =
    summary.dueDrafts.length > 0 ||
    publications.remaining > 0 ||
    summary.backupStale ||
    summary.setup !== null ||
    decisions.rows.some((row) => row.status === "requested");
  const failed = summary.incomplete && !loading;
  const overdueCount = summary.dueDrafts.filter((item) => item.overdue).length;

  // Resolve the currently focused item for the Contextual Live Decision Desk.
  const focusedRequest = selectedRowKey?.startsWith(REQUEST_ROW)
    ? decisions.rows.find((r) => REQUEST_ROW + r.entry.id === selectedRowKey)
    : undefined;
  const focusedDraft = selectedRowKey?.startsWith("draft:")
    ? summary.dueDrafts.find((d) => `draft:${d.schedule.id}` === selectedRowKey)
    : undefined;
  const focusedPublish = selectedRowKey?.startsWith("publish:")
    ? publications.schedules.find((s) => `publish:${s.id}` === selectedRowKey)
    : undefined;
  const draftDetail =
    focusedDraft && summary.planLabels.get(focusedDraft.schedule.id)?.detail;
  const publishPlan =
    focusedPublish && summary.planLabels.get(focusedPublish.id);
  const focusedSetup = selectedRowKey === "setup" && summary.setup !== null;
  const focusedBackup = selectedRowKey === "backup";
  const hasContext = Boolean(
    focusedRequest ||
    focusedDraft ||
    focusedPublish ||
    focusedBackup ||
    focusedSetup,
  );
  const showingContext = deskTab === "context" && hasContext;

  return (
    <section className="page inbox-page" aria-labelledby="page-title">
      <header className="view-head inbox-head">
        <div>
          <div className="inbox-head-title">
            <h1 id="page-title" ref={title} tabIndex={-1}>
              Inbox
            </h1>
            <span className="inbox-head-date">{longDay(today)}</span>
            {overdueCount > 0 && (
              <span className="tag tag-danger">{overdueCount} overdue</span>
            )}
          </div>
        </div>
        <div className="inbox-head-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={refresh}
          >
            {loading ? "Checking…" : "Refresh"}
          </button>
        </div>
      </header>
      <div className="inbox-columns">
        <section
          ref={list}
          aria-labelledby="inbox-waiting"
          onFocusCapture={(event) => {
            lastFocused.current = event.target;
            if (
              event.target instanceof Element &&
              event.target.closest(".inbox-row-actions")
            )
              return;
            const rowEl =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[data-inbox-row]")
                : null;
            if (rowEl?.dataset.inboxRow) selectRow(rowEl.dataset.inboxRow);
          }}
          onClickCapture={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest(".inbox-row-actions")
            )
              return;
            const rowEl =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[data-inbox-row]")
                : null;
            if (rowEl?.dataset.inboxRow) selectRow(rowEl.dataset.inboxRow);
          }}
        >
          <h2 id="inbox-waiting" tabIndex={-1}>
            Waiting for you
          </h2>
          {failed && (
            <LoadError
              message="Some checks couldn't load. This list may be incomplete or out of date."
              onRetry={refresh}
            />
          )}
          {!waiting &&
            !failed &&
            (loaded && !loading ? (
              <p className="inbox-line">
                {decisions.rows.length > 0
                  ? "Nothing else is waiting."
                  : "All caught up. Nothing is waiting for you."}
              </p>
            ) : (
              <LoadingLine text="Checking what is waiting…" />
            ))}
          <SetupCard items={summary.setup} selectedKey={selectedRowKey} />
          <DueSchedules
            items={summary.dueDrafts}
            planLabels={summary.planLabels}
            today={today}
            refreshVersion={refreshVersion}
            selectedKey={selectedRowKey}
          />
          <AwaitingPublication
            publications={publications}
            planLabels={summary.planLabels}
            today={today}
            selectedKey={selectedRowKey}
          />
          <RequestCard
            decisions={decisions}
            checkFor={checkFor}
            onCheckNow={(entry) => {
              checkNow(entry);
              focusAfter(() => rowElement(entry.id) ?? title.current, true);
            }}
            selectedKey={selectedRowKey}
            onDecide={decide}
            onUndo={undo}
            onReload={reload}
          />
          <BackupCard
            summary={summary}
            today={today}
            selectedKey={selectedRowKey}
          />
          {(waiting || Boolean(decisions.lastDecided)) && (
            <p className="inbox-keys-bar" aria-label="Keyboard triage keys">
              <span>
                <kbd>J</kbd> / <kbd>K</kbd> move &amp; inspect
              </span>
              <span>
                <kbd>Enter</kbd> open
              </span>
              {hasRequests && (
                <>
                  <span>
                    <kbd>A</kbd> approve
                  </span>
                  <span>
                    <kbd>D</kbd> deny
                  </span>
                  <span>
                    <kbd>Z</kbd> undo
                  </span>
                </>
              )}
            </p>
          )}
        </section>

        {/* Contextual Live Decision Desk + Where you stopped (stable header) */}
        <div className="inbox-desk-col">
          <div className="inbox-desk-header">
            <div
              className="segmented inbox-desk-switch"
              role="group"
              aria-label="Right pane view"
            >
              <button
                type="button"
                aria-pressed={!showingContext}
                onClick={() => setDeskTab("stopped")}
              >
                Where you stopped
              </button>
              <button
                type="button"
                aria-pressed={showingContext}
                disabled={!hasContext}
                title={
                  hasContext
                    ? "Inspect details for the selected Inbox item"
                    : "Select an item on the left to inspect its details"
                }
                onClick={() => setDeskTab("context")}
              >
                Details
              </button>
            </div>
          </div>

          {showingContext && focusedRequest ? (
            <RequestDecisionDesk
              key={focusedRequest.entry.id}
              row={focusedRequest}
              planLabels={summary.planLabels}
              check={checkFor(focusedRequest.entry)}
              onCheckNow={() => checkNow(focusedRequest.entry)}
            />
          ) : showingContext && focusedSetup && summary.setup ? (
            <section
              className="inbox-desk-card"
              aria-label="Getting started progress"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Department setup</span>
                  <h2>Getting started checklist</h2>
                </div>
                <span
                  className={`tag ${
                    summary.setup.every((item) => item.state === "ok")
                      ? "tag-ok"
                      : summary.setup.some((item) => item.state === "blocking")
                        ? "tag-danger"
                        : "tag-warn"
                  }`}
                >
                  {summary.setup.filter((item) => item.state === "ok").length}/
                  {summary.setup.length} ready
                </span>
              </div>
              <ul className="inbox-desk-shifts">
                {summary.setup.map((item) => (
                  <li key={item.key}>
                    <Link to={item.path}>
                      <strong>{item.title}</strong>
                      <span>{item.detail}</span>
                      <em>{item.state === "ok" ? "Review →" : "Set up →"}</em>
                    </Link>
                  </li>
                ))}
              </ul>
              {(() => {
                const next = nextSetupItem(summary.setup);
                return (
                  <div className="inbox-desk-actions">
                    <Link
                      className="btn"
                      to={next ? next.path : "/?open=generate"}
                    >
                      {next ? `Open ${next.title} →` : "Build first draft →"}
                    </Link>
                  </div>
                );
              })()}
            </section>
          ) : showingContext && focusedDraft ? (
            (() => {
              const review =
                focusedDraft.overdue ||
                focusedDraft.schedule.start_date > today;
              const canonicalHref =
                scheduleHref(focusedDraft.schedule.id) +
                (review ? "&open=review" : "");
              return (
                <section
                  className="inbox-desk-card"
                  aria-label="Selected draft preview"
                >
                  <div className="inbox-desk-head">
                    <div>
                      <span className="fine-print">Draft schedule</span>
                      <h2>{focusedDraft.schedule.name}</h2>
                      {draftDetail && (
                        <p className="inbox-desk-sub">{draftDetail}</p>
                      )}
                    </div>
                    <span
                      className={`tag ${focusedDraft.overdue ? "tag-danger" : "tag-warn"}`}
                    >
                      {focusedDraft.overdue
                        ? `Overdue ${Math.max(1, -daysBetween(today, focusedDraft.deadline))}d`
                        : `Target ${monthDay(focusedDraft.deadline)}`}
                    </span>
                  </div>
                  <p className="inbox-desk-copy">
                    Period:{" "}
                    <strong>
                      {rangeWithYear(
                        focusedDraft.schedule.start_date,
                        focusedDraft.schedule.end_date,
                      )}
                    </strong>
                    . Publish target is{" "}
                    {displayLocalDate(focusedDraft.deadline)}.
                  </p>
                  <div className="inbox-desk-actions">
                    <Link className="btn" to={canonicalHref}>
                      {review
                        ? "Open pre-finalization review →"
                        : "Open schedule board →"}
                    </Link>
                  </div>
                </section>
              );
            })()
          ) : showingContext && focusedPublish ? (
            <section
              className="inbox-desk-card"
              aria-label="Selected final schedule"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Final schedule</span>
                  <h2>{focusedPublish.name}</h2>
                  {publishPlan?.detail && (
                    <p className="inbox-desk-sub">{publishPlan.detail}</p>
                  )}
                </div>
                <span
                  className={`tag ${focusedPublish.published_on ? "tag-ok" : "tag-warn"}`}
                >
                  {focusedPublish.published_on
                    ? focusedPublish.published_on === today
                      ? "Published today"
                      : "Published"
                    : "Not yet published"}
                </span>
              </div>
              <p className="inbox-desk-copy">
                Covers{" "}
                <strong>
                  {rangeWithYear(
                    focusedPublish.start_date,
                    focusedPublish.end_date,
                  )}
                </strong>
                . Use the inline controls on the left to record today&rsquo;s
                publish date or choose another date; open the schedule below to
                print wall sheets or calendars.
              </p>
              <div className="inbox-desk-actions">
                <Link className="btn" to={scheduleHref(focusedPublish.id)}>
                  Open &amp; print →
                </Link>
              </div>
            </section>
          ) : showingContext && focusedBackup ? (
            <section
              className="inbox-desk-card"
              aria-label="Backup status preview"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Local safety copy</span>
                  <h2>Workspace backup</h2>
                </div>
                <span
                  className={`tag ${
                    !summary.backupStale
                      ? "tag-ok"
                      : summary.backupLastFailed || summary.backupNeverSaved
                        ? "tag-danger"
                        : "tag-warn"
                  }`}
                >
                  {!summary.backupStale
                    ? "Up to date"
                    : summary.backupLastFailed
                      ? BACKUP_FAILED
                      : summary.backupRestoreWarning
                        ? BACKUP_TOO_LARGE
                        : summary.backupNeverSaved
                          ? NO_BACKUP
                          : `${plural(summary.backupAgeDays ?? 0, "day")} old`}
                </span>
              </div>
              <p className="inbox-desk-copy">
                {!summary.backupStale
                  ? "Your latest workspace backup is recorded and current. Open Backup & restore anytime to view backup history or verify another copy."
                  : summary.backupRestoreWarning
                    ? "Open Backup to see where the last copy was saved and check the restore limit."
                    : "Shift Happens stores schedules offline on this computer only. Saving a verified copy to a shared hospital drive or USB protects against hardware loss."}
              </p>
              <div className="inbox-desk-actions">
                <Link className="btn" to="/backup">
                  Open Backup &amp; restore →
                </Link>
              </div>
            </section>
          ) : null}
          <StoppedPanel
            today={today}
            planLabels={summary.planLabels}
            visible={!showingContext}
            refreshVersion={refreshVersion}
            showHeading={false}
          />
        </div>
      </div>
    </section>
  );
}

const INITIAL_SHIFT_COUNT = 5;

function RequestDecisionDesk({
  row,
  planLabels,
  check,
  onCheckNow,
}: {
  row: RequestRow;
  planLabels: AttentionSummary["planLabels"];
  check: ReturnType<ReturnType<typeof useRequestChecks>["checkFor"]>;
  onCheckNow: () => void;
}) {
  const { entry, employeeName, status } = row;
  const dates = entryPeriod(entry);
  const impact =
    status !== "denied" && check && check !== "skipped" ? check.shifts : null;
  const shifts = impact ?? [];
  const unchecked = !check
    ? "Checking shifts…"
    : check === "skipped"
      ? "Not checked"
      : "Check failed";
  const [showAllShifts, setShowAllShifts] = useState(false);
  const focusAfter = useFocusAfterRender();
  const impactHeading = useRef<HTMLHeadingElement>(null);
  const firstExtraShift = useRef<HTMLAnchorElement>(null);
  const visibleShifts = showAllShifts
    ? shifts
    : shifts.slice(0, INITIAL_SHIFT_COUNT);
  const hiddenShifts = shifts.length - visibleShifts.length;
  const coworkers =
    status !== "denied" && check && check !== "skipped"
      ? (check.coworkers ?? "Couldn't check who else is off.")
      : "";
  const firstHref = firstShiftHref(shifts);

  return (
    <section
      className="inbox-desk-card"
      aria-label={`Time off preview for ${employeeName}`}
    >
      <div className="inbox-desk-head">
        <div>
          <span className="fine-print">Time off request</span>
          <h2>{employeeName}</h2>
          <p className="inbox-desk-sub">{dates}</p>
        </div>
        <span
          className={`tag ${
            status === "approved"
              ? "tag-ok"
              : status === "denied"
                ? "tag-archived"
                : !check || check === "skipped"
                  ? "tag-muted"
                  : !impact
                    ? "tag-danger"
                    : shifts.length > 0
                      ? "tag-warn"
                      : "tag-ok"
          }`}
        >
          {status === "approved"
            ? "Approved"
            : status === "denied"
              ? "Denied"
              : !impact
                ? unchecked
                : shifts.length > 0
                  ? `${plural(shifts.length, "shift")} affected`
                  : "No shift conflicts"}
        </span>
      </div>

      {entry.notes?.trim() && (
        <p className="inbox-note">Staff note: {entry.notes.trim()}</p>
      )}

      <div className="inbox-desk-block">
        <h3 ref={impactHeading} tabIndex={-1}>
          Coverage impact
        </h3>
        <p className="inbox-desk-copy">
          {status === "denied"
            ? "Denied requests do not affect scheduled shifts."
            : !check
              ? "Checking scheduled shifts and coworkers off…"
              : check === "skipped"
                ? "Schedule impact was not checked yet (over 12 requests waiting)."
                : shiftsSentence(entry, check.shifts, status === "approved")}
        </p>
        {status !== "denied" && needsInboxCheck(check) && (
          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onCheckNow();
                focusAfter(() => impactHeading.current, true);
              }}
            >
              Check schedule impact now
            </button>
          </div>
        )}
        {coworkers && <p className="inbox-desk-copy">{coworkers}</p>}
      </div>

      {shifts.length > 0 && (
        <div className="inbox-desk-block">
          <h3>Affected shifts ({shifts.length})</h3>
          <ul
            className="inbox-desk-shifts"
            onKeyDown={(event) => {
              // Holding Enter on Show more must not open the newly focused link.
              if (
                event.key === "Enter" &&
                event.repeat &&
                !event.nativeEvent.isComposing
              )
                event.preventDefault();
            }}
          >
            {visibleShifts.map((hit, index) => {
              const plan = planLabels.get(hit.schedule_id);
              return (
                <li key={hit.id}>
                  <Link
                    ref={index === INITIAL_SHIFT_COUNT ? firstExtraShift : null}
                    to={`${scheduleHref(hit.schedule_id)}&assignment=${encodeURIComponent(hit.id)}`}
                  >
                    <span>
                      <strong>{displayShiftInterval(hit)}</strong> ·{" "}
                      <span title={positionTitleWithSlot(hit)}>
                        {positionWithSlot(hit)}
                      </span>
                      {plan && (
                        <small className="inbox-shift-plan">{plan.label}</small>
                      )}
                    </span>
                    <em>Cover on board →</em>
                  </Link>
                </li>
              );
            })}
          </ul>
          {hiddenShifts > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => {
                setShowAllShifts(true);
                focusAfter(() => firstExtraShift.current, true);
              }}
            >
              Show {plural(hiddenShifts, "more affected shift")}
            </button>
          )}
        </div>
      )}

      <div className="inbox-desk-actions">
        {firstHref && (
          <Link className="btn btn-sm" to={firstHref}>
            Inspect shift →
          </Link>
        )}
        <Link className="btn btn-sm btn-quiet" to={calendarHref(entry)}>
          Time off calendar →
        </Link>
      </div>
    </section>
  );
}
