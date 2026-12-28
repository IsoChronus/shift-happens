import { useRef, useState } from "react";
import { Link } from "react-router";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce } from "../lib/announce";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import {
  deleteSchedule,
  planChoiceDetails,
  type Schedule,
} from "../lib/schedules";
import { plural } from "../lib/text";
import { Confirmation } from "../RecordControls";
import { planLabel } from "../year/yearPlan";
import { forgetUnkept, useUnkeptDrafts } from "./unkeptDraftList";

/** Drafts that were built and then left without keeping or discarding them. */
export function UnkeptDrafts({
  schedules,
  onDiscarded,
}: {
  schedules: readonly Schedule[];
  onDiscarded?: () => void;
}) {
  const waiting = useUnkeptDrafts(schedules);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const [discarding, setDiscarding] = useState<Schedule | null>(null);
  const [busy, setBusy] = useState(false);
  const [discardError, setDiscardError] = useState("");
  if (!waiting.length) return null;
  const details = planChoiceDetails(schedules);

  const labelFor = (schedule: Schedule) =>
    [planLabel(schedule), details.get(schedule.id)].filter(Boolean).join(" · ");

  async function confirmDiscard() {
    if (!discarding || busy) return;
    setBusy(true);
    setDiscardError("");
    const target = discarding;
    const label = labelFor(target);
    try {
      const result = await deleteSchedule(target.id, target.revision, true);
      if (result.status === "stale_revision") {
        setDiscardError(
          "This draft changed after it was loaded. Open it to review before discarding.",
        );
        onDiscarded?.();
        return;
      }
      readCommandResult(result);
      forgetUnkept(target.id);
      setDiscarding(null);
      announce(`Discarded the draft for ${label}.`);
      onDiscarded?.();
    } catch (cause) {
      setDiscardError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const discardDialog = discarding && (
    <Confirmation
      title="Discard this unkept draft?"
      danger
      busy={busy}
      confirmLabel="Discard draft"
      busyLabel="Discarding…"
      onCancel={() => {
        if (busy) return;
        setDiscarding(null);
        setDiscardError("");
      }}
      onConfirm={() => void confirmDiscard()}
    >
      <p>
        The draft for <strong>{labelFor(discarding)}</strong> and its shifts
        will be permanently deleted. This cannot be undone.
      </p>
      {discardError && <p className="notice notice-error">{discardError}</p>}
    </Confirmation>
  );

  if (waiting.length === 1) {
    const schedule = waiting[0]!;
    const label = labelFor(schedule);
    return (
      <>
        <div ref={rootRef} className="notice notice-warn notice-inline">
          <p>
            The new draft for {label} has not been kept yet. Open it to review
            or discard.
          </p>
          <div className="cluster">
            <Link
              className="btn btn-sm btn-primary"
              data-unkept-id={schedule.id}
              to={`/?open=generate&id=${encodeURIComponent(schedule.id)}`}
              aria-label={`Open the draft for ${label}`}
            >
              Open
            </Link>
            <button
              type="button"
              className="btn btn-sm"
              aria-label={`Keep the draft for ${label}`}
              onClick={(event) => {
                focusNearestHeading(event);
                forgetUnkept(schedule.id);
                announce(`Kept the draft for ${label}.`);
              }}
            >
              Keep
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-label={`Discard the draft for ${label}`}
              aria-haspopup="dialog"
              onClick={() => {
                setDiscardError("");
                setDiscarding(schedule);
              }}
            >
              Discard…
            </button>
          </div>
        </div>
        {discardDialog}
      </>
    );
  }

  return (
    <>
      <div ref={rootRef} className="notice notice-warn">
        <p>
          {plural(waiting.length, "new draft has", "new drafts have")} not been
          kept yet. Open a draft to review or discard it.
        </p>
        <details>
          <summary>Review unkept drafts ({waiting.length})</summary>
          <ul className="ruled-list unkept-drafts-list">
            {waiting.map((schedule, index) => {
              const label = labelFor(schedule);
              return (
                <li key={schedule.id} className="cluster">
                  <span>{label}</span>
                  <span className="cluster push">
                    <Link
                      className="btn btn-sm btn-primary"
                      data-unkept-id={schedule.id}
                      to={`/?open=generate&id=${encodeURIComponent(schedule.id)}`}
                      aria-label={`Open the draft for ${label}`}
                    >
                      Open
                    </Link>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={`Keep the draft for ${label}`}
                      onClick={(event) => {
                        const nextId =
                          waiting[index + 1]?.id ?? waiting[index - 1]?.id;
                        if (nextId) {
                          focusAfterRender(
                            () =>
                              rootRef.current?.querySelector<HTMLElement>(
                                `[data-unkept-id="${CSS.escape(nextId)}"]`,
                              ) ??
                              rootRef.current?.querySelector<HTMLElement>(
                                "a, button",
                              ),
                          );
                        } else {
                          focusNearestHeading(event);
                        }
                        forgetUnkept(schedule.id);
                        announce(`Kept the draft for ${label}.`);
                      }}
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      aria-label={`Discard the draft for ${label}`}
                      aria-haspopup="dialog"
                      onClick={() => {
                        setDiscardError("");
                        setDiscarding(schedule);
                      }}
                    >
                      Discard…
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      </div>
      {discardDialog}
    </>
  );
}
