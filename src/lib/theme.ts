import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSyncExternalStore } from "react";
import { emitAppEvent, onAppEvent } from "./appEvents";
import { readPreference, writePreference } from "./preferences";
import {
  getThemeDefinition,
  normalizeThemePreference,
  type ThemePreference,
} from "./themes";

// The saved theme lives in the database, which loads after the first paint.
// Remembering the last one locally lets that first paint use it too.
const KEY = "shifthappens.theme";
const DOCK_WIDTH_KEY = "shifthappens.inspectorWidth";
const DENSITY_KEY = "shifthappens.boardDensity";
const KEEP_UNDO_OPEN_KEY = "shifthappens.keepUndoOpen";

/** `fallback` applies until a database has supplied the saved theme. */
export function rememberedTheme(
  fallback: ThemePreference = "dark",
): ThemePreference {
  return normalizeThemePreference(readPreference(KEY)) ?? fallback;
}

export function rememberTheme(theme: ThemePreference) {
  writePreference(KEY, theme);
}

/** The theme to open with before the database finishes loading. */
export function startingTheme(
  fallback: ThemePreference = "dark",
): ThemePreference {
  return rememberedTheme(fallback);
}

export function rememberedInspectorWidth(): number | null {
  const raw = readPreference(DOCK_WIDTH_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 280 && parsed <= 560
    ? Math.round(parsed)
    : null;
}

export function rememberInspectorWidth(width: number) {
  writePreference(DOCK_WIDTH_KEY, String(Math.round(width)));
}

let keepUndoOpen = readPreference(KEEP_UNDO_OPEN_KEY) === "true";

export function setKeepUndoBarsOpen(next: boolean) {
  keepUndoOpen = next;
  writePreference(KEEP_UNDO_OPEN_KEY, String(next));
  emitAppEvent("keep-undo-open", next);
}

export function useKeepUndoBarsOpen(): boolean {
  return useSyncExternalStore(
    (listener) => onAppEvent("keep-undo-open", listener),
    () => keepUndoOpen,
  );
}

/** Sets the page theme, native titlebar scheme, and WebView backdrop; "system"
 * follows Windows' current light or dark mode. */
export function applyTheme(theme: ThemePreference) {
  const resolved =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
  const def = getThemeDefinition(resolved);
  const scheme = def.colorScheme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.colorScheme = scheme;

  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  );
  if (meta) meta.content = scheme;

  if (isTauri()) {
    const win = getCurrentWindow();
    void win.setTheme(theme === "system" ? null : scheme).catch(() => {});
    void win.setBackgroundColor(def.swatches[0]).catch(() => {});
  }
}

/** Applies a theme and keeps "system" in step with Windows until stopped. */
export function followTheme(theme: ThemePreference): (() => void) | undefined {
  applyTheme(theme);
  if (theme !== "system") return;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => applyTheme("system");
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
}

export type BoardDensity = "comfortable" | "compact";
export function rememberedBoardDensity(): BoardDensity {
  return readPreference(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
}
export function rememberBoardDensity(density: BoardDensity) {
  writePreference(DENSITY_KEY, density);
}
