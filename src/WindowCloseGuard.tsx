import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { CloseIcon } from "./components/icons";
import { DirtySwitchDialog } from "./RecordControls";
import {
  beginPendingLeave,
  useDraftSave,
  pendingDrafts,
  usePendingDrafts,
} from "./hooks/useWindowDraft";
import { emitAppEvent } from "./lib/appEvents";
import { useAnnouncement } from "./lib/announce";

/** Mounted while the window waits for an answer. */
function ClosePrompt({
  busy,
  error,
  onSaved,
  onDiscard,
  onCancel,
}: {
  busy: boolean;
  error: string;
  onSaved: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const subject = usePendingDrafts(onSaved, onCancel, "window");
  const draft = useDraftSave("window");
  return subject ? (
    <DirtySwitchDialog
      subject={subject}
      busy={busy || draft.saving}
      closingWindow
      error={error || draft.error}
      onSaveAndContinue={draft.save}
      onDiscard={onDiscard}
      onCancel={onCancel}
    />
  ) : null;
}

/** One listener for the native title bar and Alt+F4. The restore command
 * restarts the process directly and never needs to bypass a form guard. */
export function WindowCloseGuard() {
  const [prompting, setPrompting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The close dialog reads its own error.
  useAnnouncement(prompting ? "" : error, "assertive");
  const reportError = (message: string) => {
    // Route into the shell's unified notice stack when the workspace is mounted;
    // keep local fallback banner for pre-shell StartupGate / FirstLaunch screens.
    if (document.querySelector(".app-shell")) {
      setError("");
      emitAppEvent("window-close-error", message);
    } else {
      setError(message);
    }
  };

  useEffect(() => {
    if (!isTauri()) return;
    const listener = getCurrentWindow().onCloseRequested((event) => {
      if (!pendingDrafts("window")) return;
      event.preventDefault();
      // Restore restarts the process itself. Keep its progress or failure
      // visible instead of covering it with a disabled discard prompt.
      if (document.querySelector("dialog[open][data-restarting]")) return;
      // Record the failure count before an in-flight write can settle.
      flushSync(() => {
        setError("");
        setPrompting(true);
      });
    });
    void listener.catch(() =>
      reportError(
        "Window close protection is unavailable. Save edits before closing.",
      ),
    );
    return () => {
      void listener.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, []);

  async function closeWindow() {
    if (busy) return;
    const release = beginPendingLeave();
    setBusy(true);
    try {
      await getCurrentWindow().destroy();
      // Keep the pending-leave lease held while native destruction finishes so
      // delayed teardown cannot expose fallback actions.
    } catch {
      release();
      setBusy(false);
      reportError(
        pendingDrafts("window")
          ? "Could not close the window. Your edits are still open."
          : "Could not close the window. Try again.",
      );
    }
  }

  return prompting ? (
    <ClosePrompt
      busy={busy}
      error={error}
      onSaved={() => {
        // Acquire closeWindow's lease before unmounting ClosePrompt so
        // pendingLeaves never drops to zero across the handoff.
        void closeWindow();
        setPrompting(false);
      }}
      onDiscard={() => void closeWindow()}
      onCancel={() => {
        setPrompting(false);
        setError("");
      }}
    />
  ) : error ? (
    <div className="notice notice-error window-close-error is-dismissible">
      <p>{error}</p>
      <button
        type="button"
        className="btn btn-sm btn-quiet modal-close-btn"
        aria-label="Dismiss notice"
        title="Dismiss"
        onClick={() => {
          // This notice is outside the page, so no heading is near it.
          document.querySelector("main")?.focus({ preventScroll: true });
          setError("");
        }}
      >
        <CloseIcon />
      </button>
    </div>
  ) : null;
}
