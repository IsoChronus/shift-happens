import { useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { announce, useAnnouncement } from "../lib/announce";
import { LoadError } from "../RecordControls";
import { FactRow } from "./FactRow";

interface NameLink {
  label_key: string;
  label: string;
}

/**
 * The last enabled control in the same form that comes before `row`.
 * Unchosen options are skipped, so a second keypress cannot change a choice.
 */
function controlBefore(row: HTMLElement | null): HTMLElement | null {
  const scope = row?.closest(
    "form, .person-facts, .person-sheet, section, main",
  );
  if (!row || !scope) return null;
  const controls = scope.querySelectorAll<HTMLElement>(
    "button:enabled:not([aria-pressed='false']), input:enabled, select:enabled, textarea:enabled",
  );
  let found: HTMLElement | null = null;
  for (const control of controls) {
    if (
      !row.contains(control) &&
      row.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_PRECEDING
    )
      found = control;
  }
  if (found) return found;
  return (
    row
      .closest(".person-sheet, section, main")
      ?.querySelector<HTMLElement>(
        "h2[tabindex], h1[tabindex], .person-facts",
      ) ?? null
  );
}

/** Sheet names a schedule import remembered for this employee. */
export function ImportNames({
  employeeId,
  readOnly = false,
  asRow = false,
}: {
  employeeId: string;
  readOnly?: boolean;
  asRow?: boolean;
}) {
  const names = useCommandQuery(employeeId, () =>
    desktopInvoke<NameLink[]>("list_import_names", {
      request: { employee_id: employeeId },
    }),
  );
  // Forgotten names leave the list here. A second read could fail and leave
  // a name on screen after it was forgotten.
  const [forgotten, setForgotten] = useState<readonly string[]>([]);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useWriteGuard(busy, "a saved import name", !!error);
  useAnnouncement(error, "assertive");
  const chips = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  async function forget(link: NameLink, index: number) {
    setBusy(true);
    setError("");
    try {
      readCommandResult(
        await desktopInvoke<null>(
          "remove_import_name",
          { request: { label_key: link.label_key } },
          () => ({ findings: true }),
        ),
      );
      setForgotten((current) => [...current, link.label_key]);
      setConfirmKey(null);
      announce(
        `Removed the saved match for "${link.label}". A name that matches exactly one active employee can still connect automatically.`,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      // The pressed button was disabled, and leaves with its chip. Focus moves
      // to the button now in its place, or the one before it. When the last
      // chip goes this row goes too, so focus moves to the form control before
      // it.
      const before = controlBefore(chips.current);
      focusAfterRender(() => {
        const buttons = chips.current?.querySelectorAll("button");
        return buttons?.[Math.min(index, buttons.length - 1)] ?? before;
      }, true);
    }
  }
  if (names.error)
    return readOnly ? null : (
      <LoadError
        message={`Names remembered from schedule imports could not be loaded. ${names.error}`}
        onRetry={names.reload}
      />
    );
  const list = names.stale
    ? []
    : (names.data ?? []).filter((link) => !forgotten.includes(link.label_key));
  if (!list.length && !error) return null;
  const confirming = list.find((link) => link.label_key === confirmKey) ?? null;
  const confirmingIndex = confirming
    ? list.findIndex((link) => link.label_key === confirming.label_key)
    : -1;
  const content = (
    <div className={asRow ? "import-names-inline" : "import-names-known"}>
      {!asRow && (
        <span className="import-names-label">
          Also matched in schedule imports as
        </span>
      )}
      <div className="import-names-chips" ref={chips}>
        {list.map((link) => (
          <span className="import-alias-chip" key={link.label_key}>
            <span>{link.label}</span>
            {!readOnly && (
              <button
                type="button"
                className="import-alias-remove"
                disabled={busy}
                aria-expanded={confirmKey === link.label_key}
                aria-label={`Forget ${link.label}`}
                title={`Forget "${link.label}"`}
                onClick={() =>
                  setConfirmKey((cur) =>
                    cur === link.label_key ? null : link.label_key,
                  )
                }
              >
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      {confirming && !readOnly && (
        <div
          className="inline-confirm-bar"
          role="group"
          aria-label={`Confirm forgetting ${confirming.label}`}
        >
          <span className="fine-print">
            Forget &ldquo;{confirming.label}&rdquo;?
          </span>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={busy}
            onClick={() => void forget(confirming, confirmingIndex)}
          >
            Forget
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy}
            onClick={() => setConfirmKey(null)}
          >
            Keep
          </button>
        </div>
      )}
      {error && <span className="import-alias-error">{error}</span>}
    </div>
  );
  return asRow ? <FactRow title="Import names">{content}</FactRow> : content;
}
