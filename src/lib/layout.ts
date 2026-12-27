import { useSyncExternalStore } from "react";
import { emitAppEvent, onAppEvent } from "./appEvents";
import { readPreference, writePreference } from "./preferences";

/**
 * Deterministic 2-state navigation rail width:
 * - "icon": compact vertical icon-and-label rail (default)
 * - "expanded": wide labeled rail with keyboard shortcuts
 */
export type RailMode = "icon" | "expanded";

const RAIL_KEY = "shifthappens.railMode";
const LAST_SETUP_KEY = "shifthappens.lastSetupPath";
const LAST_PEOPLE_KEY = "shifthappens.lastPeoplePath";
const DEFAULT_SETUP_PATH = "/shift-templates";
const DEFAULT_PEOPLE_PATH = "/employees";

const CANONICAL_SETUP_PATHS = new Set([
  "/shift-templates",
  "/positions-coverage",
  "/rules",
  "/holidays",
]);
const CANONICAL_PEOPLE_PATHS = new Set(["/employees", "/availability-pto"]);

function normalizeSetupPath(raw: string | null): string {
  if (!raw) return DEFAULT_SETUP_PATH;
  const [pathname = "", search = ""] = raw.split("?");
  if (CANONICAL_SETUP_PATHS.has(pathname)) return pathname;
  if (pathname === "/settings") {
    const tab = new URLSearchParams(search).get("tab");
    return tab === "appearance" || tab === "welcome"
      ? DEFAULT_SETUP_PATH
      : "/rules";
  }
  return DEFAULT_SETUP_PATH;
}

function normalizePeoplePath(raw: string | null): string {
  if (!raw) return DEFAULT_PEOPLE_PATH;
  const [pathname = ""] = raw.split("?");
  return CANONICAL_PEOPLE_PATHS.has(pathname) ? pathname : DEFAULT_PEOPLE_PATH;
}

export function rememberedRailMode(): RailMode {
  const saved = readPreference(RAIL_KEY);
  return saved === "expanded" ? "expanded" : "icon";
}

let currentRail: RailMode = rememberedRailMode();

export function applyRailMode(mode: RailMode) {
  currentRail = mode;
  writePreference(RAIL_KEY, mode);
  emitAppEvent("rail", mode);
}

export function toggleRailMode(): RailMode {
  const next: RailMode = currentRail === "expanded" ? "icon" : "expanded";
  applyRailMode(next);
  return next;
}

function subscribe(listener: () => void) {
  return onAppEvent("rail", listener);
}

export function useRailMode(): RailMode {
  return useSyncExternalStore(subscribe, () => currentRail);
}

let currentSetupPath: string = normalizeSetupPath(
  readPreference(LAST_SETUP_KEY),
);

export function rememberLastSetupPath(pathname: string) {
  const canonical = normalizeSetupPath(pathname);
  currentSetupPath = canonical;
  writePreference(LAST_SETUP_KEY, canonical);
}

export function lastSetupPath(): string {
  return currentSetupPath;
}

let currentPeoplePath: string = normalizePeoplePath(
  readPreference(LAST_PEOPLE_KEY),
);

export function rememberLastPeoplePath(pathname: string) {
  const canonical = normalizePeoplePath(pathname);
  currentPeoplePath = canonical;
  writePreference(LAST_PEOPLE_KEY, canonical);
}

export function lastPeoplePath(): string {
  return currentPeoplePath;
}
