import { useRef, useState } from "react";
import { submitBeforeSwitch, type RecordMetadata } from "../lib/records";
import { useFocusAfterRender } from "./useFocusAfterRender";
import { useRecordMutation, type MutationOptions } from "./useRecordMutation";
import { useWriteGuard } from "./useWindowDraft";

type Destination<Row, Meta = undefined> =
  | { kind: "row"; row: Row; meta?: Meta }
  | { kind: "new"; meta?: Meta }
  | { kind: "close" };

/** Keep the destination with the submitted save, including when a second
 * confirmation is needed to deactivate a record. Canceling or failing a
 * save leaves no pending navigation for the next submission. */
export function useRecordSwitch<Row extends RecordMetadata, Meta = undefined>({
  subject,
  onBusyChange,
  current,
  dirty,
  open,
  close,
  refresh,
  added,
}: {
  subject: string;
  onBusyChange?: (busy: boolean) => void;
  current: Row | null | undefined;
  dirty: boolean;
  open: (row: Row | null, meta?: Meta) => void;
  close: () => void;
  refresh: () => void;
  /** Called with a new record that stays open once saved, so that the page can
   * drop the filters that would leave it out of the list. */
  added?: (row: Row) => void;
}) {
  const [pending, setPending] = useState<Destination<Row, Meta> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const listHeading = useRef<HTMLParagraphElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const mutation = useRecordMutation(onBusyChange);
  // Archiving and reordering can write without ever opening a dirty form.
  useWriteGuard(mutation.busy, subject, mutation.feedback?.failed);

  function focusDetail() {
    focusAfterRender(() => detailHeading.current);
  }

  function move(target: Destination<Row, Meta>) {
    mutation.setFeedback(null);
    if (target.kind === "close") {
      close();
      focusAfterRender(() => listHeading.current);
    } else {
      open(target.kind === "new" ? null : target.row, target.meta);
      focusDetail();
    }
  }

  function requestSwitch(target: Destination<Row, Meta>) {
    if (mutation.busy) return;
    if (
      target.kind === "row" &&
      current?.id === target.row.id &&
      target.row.revision <= current.revision
    )
      return;
    if (dirty) setPending(target);
    else move(target);
  }

  function saveOptions(message: string): MutationOptions<Row> {
    return {
      success: pending ? null : message,
      onSuccess: (row) => {
        refresh();
        if (!current && !pending) added?.(row);
        move(pending ?? { kind: "row", row });
      },
      onFailure: focusDetail,
    };
  }

  function archiveOptions(message: string): MutationOptions<Row> {
    return {
      success: message,
      onSuccess: () => {
        refresh();
        move({ kind: "close" });
      },
      onFailure: focusDetail,
    };
  }

  const switchDialog = pending && {
    onSaveAndContinue: () => {
      // requestSubmit dispatches onSubmit synchronously for valid forms.
      submitBeforeSwitch(formRef.current);
      setPending(null);
    },
    onDiscard: () => {
      setPending(null);
      move(pending);
    },
    onCancel: () => setPending(null),
  };
  return {
    ...mutation,
    listHeading,
    detailHeading,
    formRef,
    requestSwitch,
    saveOptions,
    archiveOptions,
    switchDialog,
  };
}
