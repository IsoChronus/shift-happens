import { useSyncExternalStore } from "react";
import { createSubscribers } from "./appEvents";
import { readPreference, writePreference } from "./preferences";

const LIGHTER_LOAD_KEY = "shifthappens.lighterLoadIds";

const { subscribe, notify } = createSubscribers();

function parseStored(): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(
      readPreference(LIGHTER_LOAD_KEY) || "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

let cachedSet: ReadonlySet<string> = new Set(parseStored());

export function toggleLighterLoad(employeeId: string): boolean {
  const next = new Set(cachedSet);
  const added = !next.has(employeeId);
  if (added) next.add(employeeId);
  else next.delete(employeeId);
  cachedSet = next;
  writePreference(LIGHTER_LOAD_KEY, JSON.stringify([...next]));
  notify();
  return added;
}

export function useLighterLoadIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => cachedSet);
}
