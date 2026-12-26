import { onAppEvent } from "../lib/appEvents";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { announce } from "../lib/announce";
import { CommandError, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { needsScheduleReload } from "../lib/schedules";
import { normalizedNote, notesError, plural } from "../lib/text";
import {
  byFinding,
  countFindings,
  listAcceptedFindings,
  removeAcceptedFindings,
  saveAcceptedFindings,
  settledFindings,
  validateSchedule,
  warningCount,
  type AcceptedFinding,
  type AcceptedFindings,
  type ValidationResult,
} from "../lib/validation";
import {
  causeKey,
  groupCauses,
  noteKeyFor,
  reopenedNote,
  type Cause,
} from "./causes";
import { useStableHandler } from "./useStableHandler";

/** Plans larger than this are checked only on request. */
const AUTO_CHECK_LIMIT = 5000;

export type IssuesStatus = "idle" | "checking" | "done" | "failed";

const noneAccepted: AcceptedFindings = new Map();

/**
 * The plan's validation findings under current rules. Checking never changes
 * saved data. The result is checked once the plan loads and again shortly
 * after a change that can affect findings. Very large plans are checked
 * only when asked. The warnings the manager accepted are read with each check.
 */
export function useIssues(
  scheduleId: string,
  revision: number | null,
  showCauses: boolean,
  rowCount: number,
  /** The plan is read again, and its check follows by itself. */
  isReloading: boolean,
) {
  const ready = revision !== null;
  const latestRevision = useStableHandler(() => revision);
  // Issues and Review edit the same warning notes, even while either view
  // is closed or validation is refreshing.
  const [typedNotes, setTypedNotes] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    outdated: boolean;
  } | null>(null);
  const error = failure?.message ?? "";
  const request = useRef(0);
  const timer = useRef(0);
  const checkedOnce = useRef(false);
  const auto = rowCount <= AUTO_CHECK_LIMIT;
  const [accepted, setAccepted] = useState(noneAccepted);
  const [acceptError, setAcceptError] = useState("");
  const [isAccepting, setIsAccepting] = useState(false);
  /** Counts saved changes, so an older list never replaces a newer one. */
  const acceptChanges = useRef(0);
  const accepting = useRef(false);
  const outdated = useCallback(() => {
    request.current += 1;
    window.clearTimeout(timer.current);
    setResult(null);
    setRunning(false);
    setCheckedAt(null);
    setAcceptError("");
    setFailure({
      message: "The schedule changed. Reload it before reviewing the shifts.",
      outdated: true,
    });
  }, []);
  function run() {
    if (!ready || failure?.outdated) return;
    setRunning(true);
    setFailure(null);
    setAcceptError("");
    setResult(null);
    return check();
  }
  const readAccepted = () =>
    listAcceptedFindings(scheduleId)
      .then(readCommandResult)
      .catch((e: unknown) => errorText(e));
  /** Shows the list read by `readAccepted`, or why it could not be read. */
  function showAccepted(rows: readonly AcceptedFinding[] | string) {
    if (typeof rows === "string")
      setAcceptError(
        `The warnings you accepted earlier could not be read. ${rows}`,
      );
    else {
      setAccepted(byFinding(rows));
      setAcceptError("");
    }
  }
  async function check() {
    window.clearTimeout(timer.current);
    const serial = ++request.current;
    const changes = acceptChanges.current;
    try {
      // Read together, so the counts never show an accepted warning as open.
      const [value, rows] = await Promise.all([
        validateSchedule(scheduleId).then(readCommandResult),
        readAccepted(),
      ]);
      if (request.current === serial) {
        // Local notes and locks may advance the revision without changing
        // the findings. Never pair another revision's shifts with this board.
        const latest = latestRevision();
        const checked = value.schedule_revision;
        if (
          checked === null ||
          (latest !== null && checked > latest) ||
          (revision !== null && checked < revision)
        ) {
          outdated();
          return;
        }
        if (acceptChanges.current === changes) showAccepted(rows);
        setResult(value);
        setCheckedAt(new Date());
        // Prune draft notes whose underlying warnings no longer exist so fixed
        // warnings cannot trigger phantom unsaved-changes leave guards.
        setTypedNotes((current) => {
          if (!current.size) return current;
          const activeAccepted =
            typeof rows === "string" ? accepted : byFinding(rows);
          const openKeys = new Set(
            groupCauses(value, activeAccepted)
              .filter((cause) => cause.state === "open")
              .map((cause) => cause.noteKey),
          );
          let pruned = false;
          const next = new Map<string, string>();
          for (const [key, note] of current) {
            if (openKeys.has(key)) next.set(key, note);
            else pruned = true;
          }
          return pruned ? next : current;
        });
        return value;
      }
    } catch (e) {
      if (request.current !== serial) return;
      if (e instanceof CommandError && needsScheduleReload(e.code)) outdated();
      else setFailure({ message: errorText(e), outdated: false });
    } finally {
      if (request.current === serial) setRunning(false);
    }
  }
  const rerun = useEffectEvent(() => {
    // A refresh can take longer than the debounce. Until it finishes,
    // the placeholder row count cannot tell us whether to auto-check.
    if (!ready) {
      checkedOnce.current = false;
      return;
    }
    if (auto) void run();
  });
  function clear() {
    request.current += 1;
    window.clearTimeout(timer.current);
    setRunning(false);
    setResult(null);
    setCheckedAt(null);
    setFailure(null);
    setAcceptError("");
  }
  // Drop affected findings immediately and check again once edits settle.
  useEffect(() => {
    const unsubscribe = onAppEvent("data-changed", ({ keepFindings }) => {
      if (keepFindings(scheduleId)) return;
      clear();
      timer.current = window.setTimeout(rerun, 500);
    });
    return () => {
      unsubscribe();
      checkedOnce.current = false;
      window.clearTimeout(timer.current);
      request.current += 1;
    };
  }, [scheduleId]);
  // Ordinary saves are debounced above. An explicit reload after a stale
  // revision must check the newly loaded rows even without a local save.
  const firstCheck = useEffectEvent(() => {
    if (checkedOnce.current) return;
    checkedOnce.current = true;
    // Until the first result arrives, ready automatic plans already show
    // "checking". Only explicit reruns need to clear previous findings.
    if (auto) {
      void check();
      return;
    }
    // Without a check, the kept notes still show.
    const serial = request.current;
    const changes = acceptChanges.current;
    void readAccepted().then((rows) => {
      if (request.current === serial && acceptChanges.current === changes)
        showAccepted(rows);
    });
  });
  useEffect(() => {
    if (ready) firstCheck();
  }, [ready]);
  const change = useCallback(
    async (
      save: () => Promise<(current: AcceptedFindings) => AcceptedFindings>,
      done: string,
    ) => {
      // One at a time: a second press while saving does nothing.
      if (accepting.current) return false;
      accepting.current = true;
      setIsAccepting(true);
      setAcceptError("");
      try {
        const update = await save();
        acceptChanges.current += 1;
        setAccepted(update);
        announce(done);
        return true;
      } catch (e) {
        if (e instanceof CommandError && needsScheduleReload(e.code))
          outdated();
        else setAcceptError(errorText(e));
        return false;
      } finally {
        accepting.current = false;
        setIsAccepting(false);
      }
    },
    [outdated],
  );
  function keepNote(cause: Cause, note: string | null, mergeWith?: Cause) {
    const key = mergeWith
      ? noteKeyFor([...cause.findings, ...mergeWith.findings])
      : cause.noteKey;
    setTypedNotes((current) => {
      const next = new Map(current);
      if (mergeWith) next.delete(mergeWith.noteKey);
      if (note === null) next.delete(key);
      else next.set(key, note);
      return next;
    });
  }
  async function accept(groups: readonly { cause: Cause; note: string }[]) {
    // Never send a partial batch if even one note needs editing.
    if (revision === null || groups.some(({ note }) => notesError(note)))
      return false;
    const decisions = groups.map(({ cause, note }) => ({
      findings: cause.findings,
      note,
    }));
    const saved = await change(
      async () => {
        const rows = readCommandResult(
          await saveAcceptedFindings(scheduleId, revision, decisions),
        );
        return (current) => new Map([...current, ...byFinding(rows)]);
      },
      `Accepted ${plural(warningCount(decisions), "warning")}.`,
    );
    if (saved)
      setTypedNotes((current) => {
        if (!current.size) return current;
        const next = new Map(current);
        for (const { cause } of groups) next.delete(cause.noteKey);
        return next;
      });
    return saved;
  }
  async function undoAccept(cause: Cause) {
    if (revision === null) return false;
    const ids = cause.findings.map(({ id }) => id);
    const saved = await change(
      async () => {
        readCommandResult(
          await removeAcceptedFindings(scheduleId, revision, ids),
        );
        return (current) => {
          const next = new Map(current);
          for (const id of ids) next.delete(id);
          return next;
        };
      },
      `${plural(ids.length, "warning")} open again.`,
    );
    if (saved) {
      // Reopening combines the accepted findings with any still-open part
      // of the same cause. Carry both notes to that exact union.
      const open = causes.find(
        (other) =>
          other.state === "open" && causeKey(other.id) === causeKey(cause.id),
      );
      keepNote(
        cause,
        reopenedNote(cause, accepted, open && typedNotes.get(open.noteKey)) ||
          null,
        open,
      );
    }
    return saved;
  }
  const shown = result?.schedule_id === scheduleId ? result : null;
  const settled = useMemo(
    () => settledFindings(shown, accepted),
    [shown, accepted],
  );
  const counts = useMemo(
    () => (shown ? countFindings(shown, settled) : null),
    [shown, settled],
  );
  const needsCauses = showCauses || typedNotes.size > 0;
  const causes = useMemo(
    () => (shown && needsCauses ? groupCauses(shown, accepted) : []),
    [shown, accepted, needsCauses],
  );
  // A hidden note survives in case its warning comes back. Until a check
  // finishes every typed note counts toward the unsaved-change warning.
  const hasText = (note: string | undefined) =>
    !!note && !!normalizedNote(note);
  const hasNote =
    typedNotes.size > 0 &&
    (shown
      ? causes.some(
          (cause) =>
            cause.state === "open" && hasText(typedNotes.get(cause.noteKey)),
        )
      : [...typedNotes.values()].some(hasText));
  const status: IssuesStatus = running
    ? "checking"
    : error
      ? "failed"
      : shown
        ? "done"
        : auto && (ready || isReloading)
          ? "checking"
          : "idle";
  return {
    result: shown,
    /** Ids of findings that need nothing more, for `indexAssignmentIssues`. */
    settled,
    /** What is left to do. Null until a check has finished. */
    counts,
    accepts: { accepted, acceptError, isAccepting, accept, undoAccept },
    causes,
    typedNotes,
    keepNote,
    hasNote,
    checkedAt,
    status,
    error,
    outdated: failure?.outdated ?? false,
    markOutdated: outdated,
    run,
    reset() {
      checkedOnce.current = false;
      clear();
    },
    /** Shows a result that was checked elsewhere, for example by Finalize. */
    seed: (value: ValidationResult, finalized = false) => {
      if (value.schedule_id !== scheduleId) return;
      if (finalized) {
        // Finalization keeps only acknowledgements for current warnings.
        const ids = new Set(
          value.findings
            .filter((f) => f.severity === "warning")
            .map((f) => f.id),
        );
        setAccepted(
          (current) => new Map([...current].filter(([id]) => ids.has(id))),
        );
        setTypedNotes(new Map());
        setAcceptError("");
      }
      window.clearTimeout(timer.current);
      request.current += 1;
      setRunning(false);
      setFailure(null);
      setResult(value);
      setCheckedAt(new Date());
    },
  };
}

export type Issues = ReturnType<typeof useIssues>;
