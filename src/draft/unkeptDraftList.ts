import { useMemo, useSyncExternalStore } from "react";
import { createSubscribers } from "../lib/appEvents";
import {
  onWorkspacePreferencesCleared,
  readPreference,
  writePreference,
} from "../lib/preferences";
import { canDeleteSchedule, type Schedule } from "../lib/schedules";

// A built draft is saved at once, so nothing is lost when the window closes.
// This list only remembers which of those drafts nobody has decided on, so
// they can be pointed out until they are kept or discarded.
const KEY = "shifthappens.unkeptDrafts";
// A board link may be blocked while the draft name is being edited. Only
// mark the draft as kept when the board receives this navigation state.
export const KEEP_DRAFT = "keep-draft";

/** Outcome carried across navigation when Compare archives the replaced draft
 * before the destination asynchronously reads the winning draft. */
export interface ArchivedDraftOutcome {
  readonly archivedName: string;
  readonly winnerId: string;
  readonly winnerName: string;
}

export interface KeepDraftState {
  readonly keepDraft: typeof KEEP_DRAFT;
  readonly archived?: ArchivedDraftOutcome | undefined;
}

export function keepDraftState(
  archived?: ArchivedDraftOutcome,
): typeof KEEP_DRAFT | KeepDraftState {
  return archived ? { keepDraft: KEEP_DRAFT, archived } : KEEP_DRAFT;
}

export function readKeepDraftState(state: unknown): {
  readonly keep: boolean;
  readonly archived: ArchivedDraftOutcome | null;
} {
  if (state === KEEP_DRAFT) return { keep: true, archived: null };
  if (
    typeof state === "object" &&
    state !== null &&
    (state as { keepDraft?: unknown }).keepDraft === KEEP_DRAFT
  ) {
    const raw = (state as { archived?: unknown }).archived;
    if (
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as { archivedName?: unknown }).archivedName === "string" &&
      typeof (raw as { winnerId?: unknown }).winnerId === "string" &&
      typeof (raw as { winnerName?: unknown }).winnerName === "string"
    ) {
      return {
        keep: true,
        archived: {
          archivedName: (raw as { archivedName: string }).archivedName,
          winnerId: (raw as { winnerId: string }).winnerId,
          winnerName: (raw as { winnerName: string }).winnerName,
        },
      };
    }
    return { keep: true, archived: null };
  }
  return { keep: false, archived: null };
}
let saved = readPreference(KEY) ?? "";
const { subscribe, notify } = createSubscribers();

onWorkspacePreferencesCleared(() => {
  if (!saved) return;
  saved = "";
  notify();
});

function write(ids: readonly string[]) {
  const next = ids.join(" ");
  if (next === saved) return;
  saved = next;
  writePreference(KEY, next);
  notify();
}

const without = (id: string) =>
  saved.split(" ").filter((other) => other && other !== id);

export const rememberUnkept = (id: string) => write([id, ...without(id)]);
export const forgetUnkept = (id: string) => write(without(id));

/** Whether this draft still waits for "Keep this draft" or "Discard". */
export const useIsUnkept = (id: string | null) =>
  useSyncExternalStore(
    subscribe,
    () => id !== null && saved.split(" ").includes(id),
  );

/** The drafts still waiting for a decision, newest first. A schedule that was
 * deleted, archived or ever made final meanwhile needs none. */
export function useUnkeptDrafts(
  schedules: readonly Schedule[],
): readonly Schedule[] {
  const ids = useSyncExternalStore(subscribe, () => saved);
  return useMemo(() => {
    if (!ids) return [];
    const byId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
    return ids.split(" ").flatMap((id) => {
      const schedule = byId.get(id);
      return schedule && canDeleteSchedule(schedule) && !schedule.archived_at
        ? [schedule]
        : [];
    });
  }, [ids, schedules]);
}
