import { useEffect, useRef } from "react";

/**
 * Opens a dialog as a native modal.
 *
 * When the dialog contains an explicit `[autofocus]` field, focus stays there.
 * Otherwise focus moves to the dialog container (`tabIndex={-1}`) so opening a
 * modal never paints an accidental focus ring on `<summary>`, top-right `Close`,
 * or a destructive confirmation button.
 */
export function openModal(modal: HTMLDialogElement) {
  modal.showModal();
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
 * before, falling back to `<main>` if that trigger disappeared or became hidden.
 */
export function useModalDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const modal = dialog.current;
    if (modal) openModal(modal);
    return () => {
      modal?.close();
      if (canRestoreFocus(previous)) {
        previous.focus({ preventScroll: true });
      } else {
        document.querySelector("main")?.focus({ preventScroll: true });
      }
    };
  }, []);
  return dialog;
}
