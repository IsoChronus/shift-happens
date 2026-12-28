import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createSubscribers } from "../lib/appEvents";
import type { CommandResult } from "../lib/ipc";

// The window waits for every write. Pages ignore background work, such as a
// backup started on a previous screen.
type Scope = "page" | "window";
type DraftState = "editing" | "saving" | "hidden";
const drafts = new Map<
  symbol,
  { subject: string; owner: Scope | "dialog"; state: DraftState }
>();
const savers = new Map<symbol, (() => void) | null>();
let confirmations = 0;
let pendingLeaves = 0;
let blockedPageFailedWrites: number | null = null;
const failedWrites = { page: 0, window: 0 };
// Prompts read the subject. Setup only needs to know if any draft exists.
const { subscribe, notify } = createSubscribers();

// A WebView reload bypasses both in-app navigation and native window close.
function guardReload(event: BeforeUnloadEvent) {
  event.preventDefault();
}

function registerDraft(
  subject: string,
  state: DraftState,
  owner: Scope | "dialog",
) {
  const key = Symbol();
  if (!drafts.size) window.addEventListener("beforeunload", guardReload);
  drafts.set(key, { subject, owner, state });
  notify();
  return () => {
    drafts.delete(key);
    if (!drafts.size) window.removeEventListener("beforeunload", guardReload);
    notify();
  };
}

/** "saving" holds navigation and window close while a write is in flight,
 * including work that has no editable form, such as a batch of shift edits.
 * A hidden form still guards navigation, but another form cannot save it. */
export function useWindowDraft(
  dirty: boolean | "saving" | "hidden",
  subject: string,
  owner: Scope | "dialog" = "page",
) {
  useLayoutEffect(() => {
    if (!dirty) return;
    return registerDraft(subject, dirty === true ? "editing" : dirty, owner);
  }, [dirty, subject, owner]);
}

function stopPendingLeave(scope: Scope) {
  failedWrites.window++;
  if (scope === "page") failedWrites.page++;
}

export function beginWrite(subject: string, scope: Scope) {
  const release = registerDraft(subject, "saving", scope);
  return (completed: boolean) => {
    if (!completed) stopPendingLeave(scope);
    release();
  };
}

/** A backup can outlive its page and a publication form can be hidden.
 * Keep the window open for the command itself and any warnings or prompts. */
export async function guardWrite<T>(
  subject: string,
  write: () => Promise<CommandResult<T>>,
  scope: Scope = "page",
  noChange: "saved" | "unexpected" = "unexpected",
) {
  const finish = beginWrite(subject, scope);
  let completed = false;
  try {
    const result = await write();
    // A normalized edit can already be saved. Exports still require a file.
    completed =
      (result.status === "success" && !result.warnings?.length) ||
      (result.status === "no_change" && noChange === "saved");
    return result;
  } finally {
    finish(completed);
  }
}

/** Some writes have no form left to keep the page open on failure. A pending
 * leave must stop there so the manager can see which changes were saved. */
export function useWriteGuard(
  saving: boolean,
  subject: string,
  failed: boolean | undefined,
  scope: Scope = "page",
) {
  useWindowDraft(saving && "saving", subject, scope);
  const writing = useRef(false);
  useLayoutEffect(() => {
    if (writing.current && !saving && failed) {
      stopPendingLeave(scope);
      // The saving entry already unregistered in layout cleanup. Its dirty
      // form can still have the same subject, so report the failure too.
      notify();
    }
    writing.current = saving;
  }, [saving, failed, scope]);
}

/** Registers a save trigger while a form has unsaved edits so WindowCloseGuard
 * can offer "Save and close". */
export function usePendingSaveAction(
  active: boolean,
  busy: boolean,
  save: () => void,
) {
  const stableSave = useEffectEvent(save);
  useLayoutEffect(() => {
    if (!active && !busy) return;
    const key = Symbol();
    savers.set(key, busy ? null : () => stableSave());
    notify();
    return () => {
      savers.delete(key);
      notify();
    };
  }, [active, busy]);
}

export function pendingDrafts(scope: Scope | "edits" = "page") {
  const subjects = new Set<string>();
  for (const draft of drafts.values()) {
    if (scope !== "window" && draft.owner === "window") continue;
    if (scope !== "edits" || draft.state !== "saving")
      subjects.add(draft.subject);
  }
  return [...subjects].join(", ");
}

export function hasDialogDraft() {
  return [...drafts.values()].some((draft) => draft.owner === "dialog");
}

export function hasPageDraft() {
  return [...drafts.values()].some((draft) => draft.owner === "page");
}

export function useHasPageDraft() {
  return useSyncExternalStore(subscribe, hasPageDraft);
}

function saveStatus(scope: Scope) {
  let canSaveAll = true;
  for (const { owner, state } of drafts.values()) {
    if (scope !== "window" && owner === "window") continue;
    if (state === "saving") return "saving";
    if (owner === "dialog" || state === "hidden") canSaveAll = false;
  }
  if (!savers.size) return "none";
  for (const save of savers.values()) if (!save) return "saving";
  if (confirmations) return "confirming";
  return canSaveAll ? "ready" : "none";
}

export function hasPendingWrite() {
  return saveStatus("page") === "saving";
}

/** An automatic navigation after saving must respect Back and window close. */
export function hasPendingLeave() {
  return pendingLeaves > 0;
}

export function useHasPendingLeave() {
  return useSyncExternalStore(subscribe, hasPendingLeave);
}

/**
 * Holds a pending-leave lease across the full lifecycle of a router blocker
 * (from synchronous acceptance through proceeding/POP completion) or native
 * window destruction, returning an idempotent release function.
 */
export function beginPendingLeave(scope?: Scope) {
  let active = true;
  pendingLeaves++;
  if (scope === "page" && blockedPageFailedWrites === null) {
    blockedPageFailedWrites = failedWrites.page;
  }
  notify();
  return () => {
    if (!active) return;
    active = false;
    pendingLeaves--;
    if (scope === "page") blockedPageFailedWrites = null;
    notify();
  };
}

export function useDraftSubject() {
  // A write in progress is not an edit the user could discard.
  return useSyncExternalStore(subscribe, () => pendingDrafts("edits"));
}

/** A save can ask for confirmation before starting the write. The leave
 * prompt must wait for that answer before reporting any unsaved edits. */
export function usePendingConfirmation() {
  useLayoutEffect(() => {
    confirmations++;
    notify();
    return () => {
      confirmations--;
      notify();
    };
  }, []);
}

/** The form owns validation and completion. A slow write can keep running
 * until its dirty flag clears or the form becomes editable again. */
export function useDraftSave(scope: Scope = "page") {
  const status = useSyncExternalStore(subscribe, () => saveStatus(scope));
  const [attempted, setAttempted] = useState(false);
  const saving = status === "saving";
  function save() {
    if (saveStatus(scope) !== "ready") return;
    setAttempted(true);
    for (const run of [...savers.values()]) run?.();
  }
  return {
    saving,
    save: status === "ready" || saving ? save : undefined,
    error:
      attempted && !saving && status !== "confirming"
        ? "Some edits remain unsaved. Choose Keep editing to review them."
        : "",
  };
}

/**
 * The same list for a prompt that is open. Opening it takes focus out of a
 * shift note, which saves the note, so the edits can be gone a moment later.
 * `onSaved` then does what the prompt was holding back.
 */
export function usePendingDrafts(
  onSaved: () => void,
  onFailed: () => void,
  scope: Scope = "page",
) {
  const [before] = useState(() =>
    scope === "page" && blockedPageFailedWrites !== null
      ? blockedPageFailedWrites
      : failedWrites[scope],
  );
  useLayoutEffect(() => beginPendingLeave(), []);
  // A failed save ends this leave request even if the form stays dirty.
  // Wait for overlapping writes, then reveal the error on the form. A
  // later retry opens a fresh prompt with its own failure count.
  const subject = useSyncExternalStore(subscribe, () =>
    before !== failedWrites[scope] && saveStatus(scope) !== "saving"
      ? ""
      : pendingDrafts(scope),
  );
  const settled = useEffectEvent(() => {
    if (before !== failedWrites[scope]) onFailed();
    else if (!pendingDrafts(scope)) onSaved();
  });
  // Wait for the render. A draft whose subject changes leaves the list and
  // comes back within one commit.
  useEffect(() => {
    if (!subject) settled();
  }, [subject]);
  return subject;
}

/** Guard the dialog's own dismissal as well as closing the desktop window. */
export function useDialogDraft(
  dirty: boolean,
  subject: string,
  onClose: () => void,
) {
  useWindowDraft(dirty, subject, "dialog");
  const [confirming, setConfirming] = useState(false);
  return {
    requestClose: () => (dirty ? setConfirming(true) : onClose()),
    confirmation: confirming
      ? {
          subject,
          onCancel: () => setConfirming(false),
          onDiscard: () => {
            setConfirming(false);
            onClose();
          },
        }
      : null,
  };
}
