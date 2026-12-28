import type { KeyboardEvent, ReactNode } from "react";
import { firstEscape, isSaveShortcut } from "../lib/dialogFocus";

/** One fact: its name, the sentence or the editor in its place, and what can
 * be done about it. */
export function FactRow({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="person-fact">
      <dt>{title}</dt>
      <dd>
        <div className="person-fact-text">{children}</div>
        {action && <div className="person-fact-action">{action}</div>}
      </dd>
    </div>
  );
}

/** The field of one fact, with Save and Cancel for that fact alone. */
export function FactForm({
  title,
  dirty,
  busy,
  onSave,
  onCancel,
  children,
}: {
  title: string;
  dirty?: boolean;
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const unchanged = dirty === false;
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (firstEscape(event.nativeEvent) && !busy) {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (isSaveShortcut(event.nativeEvent)) {
      event.preventDefault();
      if (!event.repeat && !unchanged) event.currentTarget.requestSubmit();
    }
  }
  return (
    <form
      noValidate
      className="person-form"
      aria-label={title}
      aria-busy={busy}
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !unchanged) onSave();
      }}
    >
      {children}
      {/* aria-disabled keeps focus on the button while the save runs. */}
      <div className="person-form-actions">
        <button
          className="btn btn-primary"
          type="submit"
          aria-disabled={busy || unchanged}
        >
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          className="btn"
          type="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
