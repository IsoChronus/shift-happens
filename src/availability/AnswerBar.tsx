import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { CloseIcon } from "../components/icons";
import { useKeepUndoBarsOpen } from "../lib/theme";

/** Long enough to read cleanly. Cards keep their own Undo. */
const SHOWN_MS = 8000;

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
  const barRef = useRef<HTMLDivElement>(null);
  const expire = useEffectEvent(() => onClose(false));
  useEffect(() => {
    if (held || busy || (keepOpen && onUndo !== null)) return;
    const timer = window.setTimeout(() => expire(), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [held, busy, keepOpen, onUndo]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const host = bar?.closest<HTMLElement>(".page.time-off");
    if (!bar || !host) return;
    let currentH = -1;
    const sync = () => {
      const rect = bar.getBoundingClientRect();
      const next =
        rect.height > 0
          ? Math.max(0, Math.ceil(window.innerHeight - rect.top) + 8)
          : 0;
      if (next === currentH) return;
      currentH = next;
      if (next > 0) host.style.setProperty("--off-answer-h", `${next}px`);
      else host.style.removeProperty("--off-answer-h");
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(bar);
    window.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
      host.style.removeProperty("--off-answer-h");
    };
  }, []);

  return (
    <div
      ref={barRef}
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
        <CloseIcon />
      </button>
    </div>
  );
}
