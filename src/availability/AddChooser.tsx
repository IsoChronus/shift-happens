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

/** 1-click quick-save popover for chosen days, with an option to open the full
 * drawer when partial hours, notes, or repeating patterns are needed. */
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
  const [customDetails, setCustomDetails] = useState(false);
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
    // A shortcut can open a dialog over this. The keys are then the dialog's,
    // and closing it returns focus here.
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    // The backdrop blocks the page, so Tab stays inside until Escape.
    if (event.key !== "Tab") return;
    const controls = [
      ...(panel.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled)",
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
              {rangeWithYear(from, to, dayTitle)} ·{" "}
              {customDetails
                ? "Pick a kind to customize"
                : "1 click saves all-day"}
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
              <div className="off-chooser-kinds">
                {entryKinds
                  .filter((kind) => kind.group === group)
                  .map((kind) => (
                    <button
                      key={kind.label}
                      type="button"
                      className="off-chooser-kind"
                      disabled={busy}
                      onClick={() =>
                        customDetails
                          ? onChooseDetails(kind)
                          : onQuickSave(kind)
                      }
                    >
                      <span
                        className={`off-swatch is-${kind.looks}${kind.swatchClass ? ` ${kind.swatchClass}` : ""}`}
                        aria-hidden="true"
                      />
                      {kind.label}
                    </button>
                  ))}
              </div>
            </div>
          ))}
        </div>
        <div className="off-chooser-foot">
          <label className="off-chooser-toggle">
            <input
              type="checkbox"
              checked={customDetails}
              disabled={busy}
              onChange={(event) => setCustomDetails(event.target.checked)}
            />
            <span>Customize hours, notes or repeat</span>
          </label>
        </div>
      </div>
    </>
  );
}
