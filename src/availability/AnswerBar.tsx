import {
  useEffect,
  useEffectEvent,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useKeepUndoBarsOpen } from "../lib/theme";

/** Long enough to read the sentence twice. The cards keep their own Undo. */
const SHOWN_MS = 12000;

/** What was just answered, with Undo. It goes away by itself, but not while
 * it is pointed at, focused, busy saving, or when "Keep undo bars open" is on. */
export function AnswerBar({
  children,
  busy,
  onUndo,
  onClose,
}: {
  children: ReactNode;
  busy: boolean;
  /** Left out when several were answered together. */
  onUndo: ((event: MouseEvent<HTMLButtonElement>) => void) | null;
  onClose: (byHand: boolean, event?: MouseEvent<HTMLButtonElement>) => void;
}) {
  const keepOpen = useKeepUndoBarsOpen();
  const [held, setHeld] = useState(false);
  const expire = useEffectEvent(() => onClose(false));
  useEffect(() => {
    if (held || busy || (keepOpen && onUndo !== null)) return;
    const timer = window.setTimeout(() => expire(), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [held, busy, keepOpen, onUndo]);
  return (
    <div
      className="result-bar off-answer"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={(event) =>
        setHeld(event.currentTarget.matches(":focus-within"))
      }
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          !event.currentTarget.matches(":hover")
        )
          setHeld(false);
      }}
    >
      <span>{children}</span>
      {onUndo && (
        <button
          type="button"
          aria-disabled={busy}
          onClick={(event) => {
            if (!busy) onUndo(event);
          }}
        >
          Undo
        </button>
      )}
      <button
        type="button"
        className="off-answer-close"
        aria-label="Close this message"
        title="Close"
        onClick={(event) => onClose(true, event)}
      >
        ✕
      </button>
    </div>
  );
}
