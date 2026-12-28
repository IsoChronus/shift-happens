import type { KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { openModal, useModalDialog } from "../hooks/useModalDialog";
import { trapDialogFocus } from "../lib/dialogFocus";

type DialogName =
  | { "aria-label": string; "aria-labelledby"?: never }
  | { "aria-labelledby": string; "aria-label"?: never };

/** A dialog whose lifetime follows its owner. Only the owner can dismiss it,
 * so Escape and outside clicks honor the same draft and write guards. */
export function ModalDialog({
  busy,
  onOpen,
  onClose,
  onKeyDown,
  className,
  variant = "dialog",
  closedby = "any",
  nonDismissible = false,
  portal = false,
  isolateKeys = false,
  dataRestarting = false,
  children,
  ...name
}: DialogName & {
  busy: boolean;
  onOpen?: ((modal: HTMLDialogElement) => boolean | void) | undefined;
  onClose?: (() => void) | undefined;
  onKeyDown?: ((event: KeyboardEvent<HTMLDialogElement>) => void) | undefined;
  className?: string | undefined;
  variant?: "dialog" | "sheet" | undefined;
  closedby?: "any" | "closerequest" | "none" | undefined;
  /** Prevents Escape and backdrop clicks from closing (e.g. during restart). */
  nonDismissible?: boolean | undefined;
  portal?: boolean | undefined;
  isolateKeys?: boolean | undefined;
  /** Marks a process-restarting dialog so WindowCloseGuard keeps it visible. */
  dataRestarting?: boolean | undefined;
  children: ReactNode;
}) {
  const dialog = useModalDialog(onOpen);
  const locked = busy || nonDismissible || !onClose;
  const resolvedClass = className ?? (variant === "sheet" ? "sheet" : "dialog");
  const content = (
    <dialog
      {...name}
      tabIndex={-1}
      aria-busy={busy || undefined}
      closedby={locked ? "none" : closedby}
      data-restarting={dataRestarting ? "" : undefined}
      ref={dialog}
      className={resolvedClass}
      onKeyDown={(event) => {
        if (isolateKeys) event.stopPropagation();
        // One press can clear a search or close a dialog. A held key must
        // not close the next dialog, including via the browser's cancel.
        if (
          event.key === "Escape" &&
          event.repeat &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          return;
        }
        trapDialogFocus(event);
        onKeyDown?.(event);
      }}
      onCancel={(event) => {
        // React bubbles a nested confirmation's cancel event to its owner.
        event.stopPropagation();
        event.preventDefault();
        // A repeated Escape can't be prevented. The close event handles it.
        if (!locked && event.cancelable) onClose?.();
      }}
      onClose={(event) => {
        event.stopPropagation();
        const modal = event.currentTarget;
        if (event.target !== modal || modal.open || !modal.isConnected) return;
        // The browser closed the dialog itself. Reopen it, because only the
        // owner may dismiss it.
        openModal(modal);
        if (!locked) onClose?.();
      }}
    >
      {children}
    </dialog>
  );
  return portal ? createPortal(content, document.body) : content;
}
