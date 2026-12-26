import { useCallback, useMemo, useRef, useState } from "react";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { guardWrite } from "../hooks/useWindowDraft";
import { updateRosterPublication, type Schedule } from "../lib/schedules";

/** Keep Undo in both Inbox panes after the published roster leaves the summary.
 * The saved date, even after midnight, is the one Undo must match. */
export function usePublications(awaiting: readonly Schedule[], today: string) {
  const [saved, setSaved] = useState<ReadonlyMap<string, Schedule>>(new Map());
  const [target, setTarget] = useState<string | null>(null);
  const inFlight = useRef(false);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const schedules = useMemo(() => {
    const rows = new Map(awaiting.map((plan) => [plan.id, plan]));
    for (const [id, plan] of saved) {
      const listed = rows.get(id);
      if (!listed || listed.revision === plan.revision) rows.set(id, plan);
    }
    return [...rows.values()];
  }, [awaiting, saved]);

  function toggle(plan: Schedule) {
    if (inFlight.current || busy) return;
    inFlight.current = true;
    setTarget(plan.id);
    const previous = plan.published_on;
    void run(
      () =>
        guardWrite(
          "publication date",
          () =>
            updateRosterPublication(plan, previous, previous ? null : today),
          "window",
          "saved",
        ),
      {
        success: null,
        onSuccess: (published_on) => {
          // Keep the focused row mounted while the summary catches up with Undo.
          setSaved((current) =>
            new Map(current).set(plan.id, {
              ...plan,
              published_on,
              has_published_roster: published_on !== null,
            }),
          );
        },
      },
    ).finally(() => {
      inFlight.current = false;
    });
  }

  const forget = useCallback(() => {
    setSaved(new Map());
    setTarget(null);
    setFeedback(null);
  }, [setFeedback]);

  const dismissError = useCallback(() => {
    setFeedback(null);
  }, [setFeedback]);

  return {
    schedules,
    remaining: schedules.filter((s) => !s.published_on).length,
    busy,
    savingId: busy ? target : null,
    error: feedback?.message,
    toggle,
    forget,
    dismissError,
  };
}
