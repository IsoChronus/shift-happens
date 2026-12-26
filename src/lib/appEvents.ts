import type { RailMode } from "./layout";
import type { CommandResult } from "./ipc";

/** A stable subscription for one in-memory store. Subscribers read their own snapshot. */
export function createSubscribers() {
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function notify() {
    for (const listener of listeners) listener();
  }
  return { subscribe, notify };
}

interface AppEvents {
  /** The rejected shift may have new eligibility rules at the same revision. */
  "assignment-rejected": string;
  rail: RailMode;
  "keep-undo-open": boolean;
  "window-close-error": string;
  "dock-state": boolean;
  "data-changed": {
    command: string;
    keepFindings: (scheduleId: string) => boolean;
  };
  operation: {
    command: string;
    changesRecords: boolean;
    /** The operation can change availability or PTO, including a sick call. */
    changesAvailability: boolean;
    /** This edit kept the same names and staff membership. */
    keepStaffNames: boolean;
    /** Setup's active shift count, usage and normal week total are unchanged. */
    keepWeeklyLines: boolean;
    /** A completed manual backup attempt can change history even on failure. */
    changesBackupHistory: boolean;
    origin: string;
    /** performance.now() when the change was sent. */
    started: number;
    status: CommandResult<unknown>["status"];
    id: string | null;
    message: string | null;
  };
}

export function emitAppEvent<K extends keyof AppEvents>(
  name: K,
  detail: AppEvents[K],
) {
  window.dispatchEvent(new CustomEvent("shifthappens:" + name, { detail }));
}

export function onAppEvent<K extends keyof AppEvents>(
  name: K,
  receive: (detail: AppEvents[K]) => void,
) {
  const eventName = "shifthappens:" + name;
  const listener = (event: Event) =>
    receive((event as CustomEvent<AppEvents[K]>).detail);
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}
