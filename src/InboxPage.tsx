import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router";
import { usePtoApprovalGuard } from "./availability/usePtoApprovalGuard";
import { LoadingLine } from "./components/LoadingLine";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { BackupCard } from "./inbox/BackupCard";
import { RequestCard } from "./inbox/RequestCard";
import { usePublications } from "./inbox/usePublications";
import { AwaitingPublication, DueSchedules } from "./inbox/ScheduleCards";
import { SetupCard } from "./inbox/SetupCard";
import { StoppedPanel } from "./inbox/StoppedPanel";
import { useRequestChecks } from "./inbox/useRequestChecks";
import {
  useRequestDecisions,
  type RequestRow,
} from "./inbox/useRequestDecisions";
import { longDay } from "./inbox/words";
import { announce } from "./lib/announce";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { calendarHref } from "./lib/availabilityPto";
import { isTypingTarget } from "./lib/dialogFocus";
import { LoadError } from "./RecordControls";

const REQUEST_ROW = "request:";

/** Single-column urgency-sorted Inbox queue with inline expandable details
 * and a compact Resume card at the bottom. */
export function InboxPage({
  summary,
  loading,
  onRefresh,
}: {
  summary: AttentionSummary;
  loading: boolean;
  onRefresh: () => void;
}) {
  const navigate = useNavigate();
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
  const [refreshVersion, setRefreshVersion] = useState(0);
  const publications = usePublications(summary.awaitingPublication, today);

  useEffect(() => onRefresh(), [onRefresh]);

  const rowElements = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []),
  ];
  const rowElement = (id: string) =>
    rowElements().find((row) => row.dataset.inboxRow === REQUEST_ROW + id);

  function arrowsMove() {
    const active = document.activeElement;
    return (
      !active ||
      active.contains(list.current) ||
      active === title.current ||
      list.current?.contains(active)
    );
  }

  function commitDecision(row: RequestRow, status: "approved" | "denied") {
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
  const approvalGuard = usePtoApprovalGuard<RequestRow>({
    canApprove: !loading && !opening,
    busy: decisions.busy,
    deps: [summary.pendingPto, decisions.rows],
    isCurrentEntry: (entry) =>
      decisions.rows.some(
        (row) =>
          row.entry.id === entry.id &&
          row.entry.revision === entry.revision &&
          row.status === "requested",
      ),
    onApproved: (row) => commitDecision(row, "approved"),
    onLookupFailed: (row) => {
      announce(
        "Could not check shift or leave conflicts. Opening Time off to review.",
      );
      void navigate(calendarHref(row.entry));
    },
  });
  function decide(row: RequestRow, status: "approved" | "denied") {
    if (status === "approved") {
      approvalGuard.approve(row);
      return;
    }
    commitDecision(row, status);
  }
  function undo(row: RequestRow) {
    decisions.change(row, "requested", () => {
      focusAfter(() => rowElement(row.entry.id) ?? title.current, true);
    });
  }
  function refresh() {
    approvalGuard.invalidate();
    decisions.forget();
    publications.forget();
    setRefreshVersion((version) => version + 1);
    recheck();
    onRefresh();
  }
  function reload() {
    approvalGuard.invalidate();
    decisions.forget();
    refresh();
    title.current?.focus();
  }

  const lastFocused = useRef<Element>(null);
  const activeRowId = useRef<string | null>(null);
  const rovingRow = useRef<HTMLElement | null>(null);

  function markRovingRow(row: HTMLElement | null) {
    if (rovingRow.current && rovingRow.current !== row) {
      rovingRow.current.tabIndex = -1;
    }
    if (row) {
      row.tabIndex = 0;
      activeRowId.current = row.dataset.inboxRow ?? null;
    }
    rovingRow.current = row;
  }

  useLayoutEffect(() => {
    const rows = rowElements();
    if (!rows.length) {
      rovingRow.current = null;
      return;
    }
    const active = document.activeElement;
    const focused = rows.find((row) => row.contains(active));
    const remembered = activeRowId.current
      ? rows.find((row) => row.dataset.inboxRow === activeRowId.current)
      : undefined;
    const next = focused ?? remembered ?? rows[0] ?? null;
    for (const row of rows) row.tabIndex = row === next ? 0 : -1;
    rovingRow.current = next;
    if (next) activeRowId.current = next.dataset.inboxRow ?? null;
  }, [summary, decisions.rows, publications.schedules]);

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
      return;
    }
    if (event.repeat) return;
    if (key === "enter") {
      if (rows[at] === document.activeElement)
        rows[at]?.querySelector<HTMLElement>("[data-inbox-open]")?.click();
      return;
    }
    if (decisions.busy || approvalGuard.checking || approvalGuard.hasWarning)
      return;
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
  const waiting =
    summary.dueDrafts.length > 0 ||
    publications.remaining > 0 ||
    summary.backupStale ||
    summary.setup !== null ||
    decisions.rows.some((row) => row.status === "requested");
  const failed = summary.incomplete && !loading;
  const overdueCount = summary.dueDrafts.filter((item) => item.overdue).length;

  const waitingCount =
    summary.dueDrafts.length +
    publications.remaining +
    decisions.rows.filter((row) => row.status === "requested").length +
    (summary.backupStale ? 1 : 0);

  return (
    <section className="page inbox-page" aria-labelledby="page-title">
      <div className="inbox-container">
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
              {waitingCount > 0 && (
                <span className="tag tag-muted">{waitingCount} waiting</span>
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

        <section
          ref={list}
          className="inbox-queue"
          aria-label="Items waiting for your decision"
          onFocusCapture={(event) => {
            lastFocused.current = event.target;
            const row =
              event.target instanceof HTMLElement
                ? event.target.closest<HTMLElement>("[data-inbox-row]")
                : null;
            if (row) markRovingRow(row);
          }}
        >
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
          <SetupCard items={summary.setup} />
          <DueSchedules
            items={summary.dueDrafts}
            planLabels={summary.planLabels}
            today={today}
            refreshVersion={refreshVersion}
          />
          <AwaitingPublication
            publications={publications}
            planLabels={summary.planLabels}
            today={today}
          />
          <RequestCard
            decisions={decisions}
            planLabels={summary.planLabels}
            checkFor={checkFor}
            checkingId={approvalGuard.checkingId}
            onCheckNow={(entry) => {
              checkNow(entry);
              focusAfter(() => rowElement(entry.id) ?? title.current, true);
            }}
            onDecide={decide}
            onUndo={undo}
            onReload={reload}
          />
          <BackupCard summary={summary} today={today} />
          {waiting && (
            <p className="fine-print inbox-keys-hint">
              <kbd>J</kbd>/<kbd>K</kbd> move · <kbd>Enter</kbd> open ·{" "}
              <kbd>A</kbd> approve · <kbd>D</kbd> deny · <kbd>Z</kbd> undo
            </p>
          )}
        </section>

        <StoppedPanel
          today={today}
          planLabels={summary.planLabels}
          visible
          refreshVersion={refreshVersion}
        />
      </div>
      {approvalGuard.warningDialog}
    </section>
  );
}
