import { useEffect, useEffectEvent, useRef } from "react";
import { observeFocusVisibility } from "../lib/revealInScroller";

const openModals = new Set<HTMLDialogElement>();
const modalListeners = new Set<() => void>();
let modalNotifyScheduled = false;

function scheduleModalNotify() {
  if (modalNotifyScheduled) return;
  modalNotifyScheduled = true;
  // Coalesce through a microtask so same-commit modal swaps (e.g. Search -> Help)
  // and StrictMode's synchronous effect replay settle before listeners inspect
  // the active modal stack.
  queueMicrotask(() => {
    modalNotifyScheduled = false;
    for (const listener of modalListeners) listener();
  });
}

/** Whether any native modal `<dialog>` other than `exclude` is currently open. */
export function hasOpenModal(exclude?: HTMLDialogElement | null): boolean {
  for (const modal of openModals) {
    if (modal !== exclude && modal.isConnected && modal.open) return true;
  }
  if (typeof document !== "undefined") {
    for (const dialog of document.querySelectorAll<HTMLDialogElement>(
      "dialog[open]",
    )) {
      if (dialog !== exclude) return true;
    }
  }
  return false;
}

/** Subscribe to settled changes in the active modal dialog stack. */
export function subscribeOpenModals(listener: () => void): () => void {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
}

/**
 * Opens a dialog as a native modal.
 *
 * When `onOpen` returns `true`, the caller placed focus inside the dialog
 * (e.g. across a docked-to-modal layout transition). Otherwise, when the dialog
 * contains an explicit `[autofocus]` field focus stays there, or moves to the
 * dialog container (`tabIndex={-1}`) so opening a modal never paints an
 * accidental focus ring on `<summary>`, top-right `Close`, or a destructive
 * confirmation button.
 */
export function openModal(
  modal: HTMLDialogElement,
  onOpen?: (modal: HTMLDialogElement) => boolean | void,
) {
  modal.showModal();
  if (onOpen?.(modal) === true) return;
  if (!modal.querySelector("[autofocus]")) modal.focus({ preventScroll: true });
}

function canRestoreFocus(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement) || !element.isConnected) return false;
  if (element.matches(":disabled") || element.closest("[inert]")) return false;
  return element.checkVisibility({ visibilityProperty: true });
}

/**
 * Shows the returned dialog as a native modal while the component is
 * mounted. Unmounting closes it and returns focus to the element that had it
 * before (unless a higher modal dialog owns focus), falling back to `<main>`
 * if that trigger disappeared or became hidden.
 */
export function useModalDialog(
  onOpen?: (modal: HTMLDialogElement) => boolean | void,
) {
  const dialog = useRef<HTMLDialogElement>(null);
  const handleOpen = useEffectEvent((modal: HTMLDialogElement) =>
    onOpen?.(modal),
  );
  useEffect(() => {
    const previous = document.activeElement;
    const modal = dialog.current;
    if (modal) {
      openModal(modal, handleOpen);
      openModals.add(modal);
      scheduleModalNotify();
    }
    const tracker = modal ? observeFocusVisibility(modal) : null;
    return () => {
      tracker?.disconnect();
      if (modal) {
        openModals.delete(modal);
        scheduleModalNotify();
      }
      const active = document.activeElement;
      const activeDialog =
        active instanceof Element ? active.closest("dialog[open]") : null;
      const inOtherModal = activeDialog !== null && activeDialog !== modal;
      modal?.close();
      if (inOtherModal) return;
      if (canRestoreFocus(previous)) {
        previous.focus({ preventScroll: true });
      } else {
        document.querySelector("main")?.focus({ preventScroll: true });
      }
    };
  }, []);
  return dialog;
}
