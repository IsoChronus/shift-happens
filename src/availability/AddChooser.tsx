import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { dayTitle, rangeWithYear } from "../lib/calendar";
import { entryKinds, type EntryKind } from "./entryKinds";

const GROUPS = ["Time off", "Availability"] as const;

/** Explicit quick-save vs details popover for chosen calendar days. */
export function AddChooser({
  name,
  from,
  to,
  at,
  busy = false,
  onQuickSave,
  onChooseDetails,
  onClose,
}: {
  name: string;
  from: string;
  to: string;
  at: { readonly x: number; readonly y: number };
  busy?: boolean;
  onQuickSave: (kind: EntryKind) => void;
  onChooseDetails: (kind: EntryKind) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const left = Math.max(
      pad,
      Math.min(at.x, window.innerWidth - rect.width - pad),
    );
    const top = Math.max(
      pad,
      Math.min(at.y, window.innerHeight - rect.height - pad),
    );
    setPos({ left, top });
  }, [at.x, at.y]);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = [
      ...(panel.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled)",
      ) ?? []),
    ];
    const index = controls.findIndex((b) => b === document.activeElement);
    if (index < 0 || index === (event.shiftKey ? 0 : controls.length - 1)) {
      event.preventDefault();
      controls.at(event.shiftKey ? -1 : 0)?.focus();
    }
  });
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(".off-chooser-kind")?.focus();
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  return (
    <>
      <div className="board-ctx-backdrop" onClick={onClose} />
      <div
        ref={panel}
        className="off-chooser"
        role="dialog"
        aria-modal="true"
        aria-labelledby="off-chooser-title"
        style={{ left: pos.left, top: pos.top }}
      >
        <header>
          <p id="off-chooser-title">
            <b>{name}</b>
            <span>
              {rangeWithYear(from, to, dayTitle)} · click to save all-day, or
              Details for hours/notes
            </span>
          </p>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-label="Cancel"
            onClick={onClose}
          >
            ✕
          </button>
        </header>
        <div className="off-chooser-groups">
          {GROUPS.map((group) => (
            <div key={group} className="off-chooser-group">
              <span className="off-chooser-group-label">{group}</span>
              <div className="off-chooser-rows">
                {entryKinds
                  .filter((kind) => kind.group === group)
                  .map((kind) => (
                    <div key={kind.label} className="off-chooser-row">
                      <button
                        type="button"
                        className="off-chooser-kind"
                        disabled={busy}
                        onClick={() => onQuickSave(kind)}
                      >
                        <span
                          className={`off-swatch is-${kind.looks}${kind.swatchClass ? ` ${kind.swatchClass}` : ""}`}
                          aria-hidden="true"
                        />
                        <span>{kind.label}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet off-chooser-details"
                        disabled={busy}
                        title={`Add ${kind.label} with custom hours, notes, or repeat`}
                        onClick={() => onChooseDetails(kind)}
                      >
                        Details…
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
