import { useAnnouncement } from "../lib/announce";
import { focusNearestHeading } from "../lib/focusNearestHeading";

const message = "Your previous current schedule was archived or removed.";

/** The saved current schedule points at a plan that is missing or archived.
 * Showing another plan never repairs it; only an explicit choice does. */
export function StaleCurrentNotice({
  busy,
  onSetCurrent,
  onClear,
}: {
  busy: boolean;
  onSetCurrent?: (() => void) | undefined;
  onClear: () => void;
}) {
  // A warning found on load, not an interruption: read it politely once.
  useAnnouncement(message);
  return (
    <div className="notice notice-warn notice-inline" role="status">
      <p>{message}</p>
      <div className="cluster-tight">
        {onSetCurrent && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={(event) => {
              focusNearestHeading(event);
              onSetCurrent();
            }}
          >
            {busy ? "Saving…" : "Set this schedule as current"}
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          disabled={busy}
          onClick={(event) => {
            // The notice goes away once the selection is cleared.
            focusNearestHeading(event);
            onClear();
          }}
        >
          Clear current
        </button>
      </div>
    </div>
  );
}
