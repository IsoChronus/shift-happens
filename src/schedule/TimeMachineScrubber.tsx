import { useRef, useState, type MouseEvent } from "react";
import { CloseIcon } from "../components/icons";
import { formatHours } from "../lib/duration";
import type { BoardHistory } from "../lib/scheduleEditor";

export interface EditCheckpoint {
  readonly id: string;
  readonly label: string;
  readonly pos: number;
  readonly openCount: number;
  readonly otMinutes: number;
}

/** Previews and checkpoints follow retained history IDs as steps change.
 * Single-step Undo/Redo lives in BoardTopBar; this bar owns scrubbing and checkpoints. */
export function TimeMachineScrubber({
  history,
  checkpoints,
  openCount,
  otMinutes,
  disabled,
  onClickCapture,
  onAddCheckpoint,
  onStep,
  onRedoSteps,
  onClose,
}: {
  history: BoardHistory;
  recentLog?: readonly { action: string; time: string }[];
  checkpoints: readonly EditCheckpoint[];
  openCount: number;
  otMinutes: number;
  disabled: boolean;
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  onAddCheckpoint: (checkpoint: EditCheckpoint) => void;
  onStep: (steps: number) => void;
  onRedoSteps: (steps: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onClose: () => void;
}) {
  const undoCount = history.undo_count;
  const redoCount = history.redo_count;
  const total = undoCount + redoCount;
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [checkpointName, setCheckpointName] = useState("");
  const title = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLButtonElement>(null);
  const currentPos = undoCount;
  const previewPos = previewId ? history.step_ids.indexOf(previewId) : -1;
  const shownPos = previewPos < 0 ? currentPos : previewPos;
  const delta = shownPos - currentPos;

  const currentLabel = history.undo?.summary ?? "Earliest retained state";

  function jumpTo(targetPos: number) {
    const diff = targetPos - currentPos;
    // The jump button disappears and the chosen checkpoint becomes disabled.
    title.current?.focus();
    if (diff < 0) onStep(-diff);
    else if (diff > 0) onRedoSteps(diff);
    setPreviewId(null);
  }

  function addCheckpoint() {
    const id = history.step_ids[currentPos];
    if (disabled || !id) return;
    let label =
      checkpointName.trim() || checkpoints.find((cp) => cp.id === id)?.label;
    if (!label) {
      const used = new Set(checkpoints.map((cp) => cp.label));
      let number = 1;
      while (used.has(`Checkpoint ${number}`)) number++;
      label = `Checkpoint ${number}`;
    }
    onAddCheckpoint({
      id,
      label,
      pos: currentPos,
      openCount,
      otMinutes,
    });
    setCheckpointName("");
  }

  return (
    <section
      className="tm-scrubber"
      role="region"
      aria-label="Schedule edit timeline"
      onClickCapture={onClickCapture}
    >
      <div className="tm-head">
        <div className="tm-title" tabIndex={-1} ref={title}>
          <strong>Edit timeline</strong>
          <span className="fine-print">
            Step {currentPos} of {total} · Latest: {currentLabel}
          </span>
        </div>
        <div className="cluster" style={{ gap: 6 }}>
          {delta !== 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={disabled}
              onClick={() => jumpTo(shownPos)}
            >
              {delta < 0
                ? `Jump back ${-delta} ${-delta === 1 ? "step" : "steps"}`
                : `Jump forward ${delta} ${delta === 1 ? "step" : "steps"}`}
            </button>
          )}
          <div className="tm-pin-form">
            <input
              type="text"
              className="tm-pin-input"
              value={checkpointName}
              placeholder="Checkpoint label…"
              aria-label="Checkpoint label"
              onChange={(e) => setCheckpointName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (!e.repeat) pin.current?.click();
              }}
            />
            <button
              ref={pin}
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={addCheckpoint}
              title="Pin this exact edit step so you can return to it later"
            >
              Pin step {currentPos}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={onClose}
            aria-label="Close edit timeline"
            title="Close edit timeline (Esc)"
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {total > 0 && (
        <div className="tm-track-row">
          <span className="fine-print">Start (0)</span>
          <input
            type="range"
            className="tm-range"
            min={0}
            max={total}
            step={1}
            value={shownPos}
            disabled={disabled}
            aria-label="Scrub edit history position"
            onChange={(e) =>
              setPreviewId(history.step_ids[Number(e.target.value)] ?? null)
            }
          />
          <span className="fine-print">Latest ({total})</span>
        </div>
      )}

      {checkpoints.length > 0 && (
        <div className="tm-pills">
          {checkpoints.map((cp) => (
            <button
              key={cp.id}
              type="button"
              className={`tm-pill is-checkpoint${cp.pos === currentPos ? " is-current" : ""}`}
              disabled={disabled || cp.pos === currentPos || cp.pos > total}
              onClick={() => jumpTo(cp.pos)}
              title={`Jump to checkpoint "${cp.label}" (step ${cp.pos} · ${cp.openCount} open · ${formatHours(cp.otMinutes)} OT)`}
            >
              <span>⚑ {cp.label}</span>
              <small>
                Step {cp.pos} · {cp.openCount} open ·{" "}
                {formatHours(cp.otMinutes)} OT
              </small>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
