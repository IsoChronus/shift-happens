// Optional WebView storage. The in-memory choice still applies when the
// workstation blocks storage or a write exceeds its quota.
export function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The default or saved database setting applies on the next launch.
  }
}

export function removePreference(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore when local storage is unavailable.
  }
}

const WORKSPACE_KEYS = [
  "shifthappens.recentChanges",
  "shifthappens.setupHidden",
  "shifthappens.cmdk.recents",
  "shifthappens.lighterLoadIds",
  "shifthappens.unkeptDrafts",
  "shifthappens.lastSetupPath",
  "shifthappens.circadianAuto",
  "shifthappens.circadianSchedule",
  "shifthappens.setupNavSlim",
  "shifthappens.notifiedMap",
] as const;

const workspaceResetListeners = new Set<() => void>();

export function onWorkspacePreferencesCleared(listener: () => void) {
  workspaceResetListeners.add(listener);
  return () => {
    workspaceResetListeners.delete(listener);
  };
}

/** Clears database-bound local state on new workspace creation or restore,
 * while preserving machine-level UI choices (theme, rail density, board view). */
export function clearWorkspacePreferences() {
  for (const key of WORKSPACE_KEYS) removePreference(key);
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith("shifthappens.notified.")) toRemove.push(key);
    }
    for (const key of toRemove) window.localStorage.removeItem(key);
  } catch {
    // Ignore when local storage is unavailable.
  }
  for (const listener of workspaceResetListeners) listener();
}
