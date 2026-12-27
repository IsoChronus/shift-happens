/**
 * Ctrl+K and "Find" belong to the app's shell, and the field they open belongs
 * to the schedule on screen. The schedule leaves its opener here while it is
 * there. Without one, the shell opens the quick jump.
 */
let opener: (() => void) | null = null;

export function registerTypeIt(open: () => void) {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

/** True when the active schedule board has registered its quick-edit bar. */
export const hasTypeIt = () => opener !== null;

/** False when no schedule can take it, or a dialog is in front of it. */
export function openTypeIt() {
  if (!opener || document.querySelector("dialog:modal")) return false;
  opener();
  return true;
}

/** New schedule can resume a draft without an id in its address. The
 * command palette needs the same draft the manager is looking at. */
let draftId: string | null = null;
export function registerDraft(id: string | null) {
  draftId = id;
  return () => {
    if (draftId === id) draftId = null;
  };
}
export const displayedDraftId = () => draftId;

/** What was typed, on its way to another schedule that has the day in it. */
let carried: { readonly scheduleId: string; readonly text: string } | null =
  null;

export function carryText(scheduleId: string, text: string) {
  carried = { scheduleId, text };
}
export const carriedText = (scheduleId: string) =>
  carried?.scheduleId === scheduleId ? carried.text : null;
export function dropCarried() {
  carried = null;
}
