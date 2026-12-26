import { useSyncExternalStore } from "react";
import { createSubscribers } from "./appEvents";

interface ShellContextInfo {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly badge?: string | undefined;
  readonly tone?: "neutral" | "ok" | "warn" | "danger" | undefined;
}

let context: ShellContextInfo | null = null;
const contextUpdates = createSubscribers();

export function setShellContext(next: ShellContextInfo | null) {
  if (
    context?.label === next?.label &&
    context?.detail === next?.detail &&
    context?.badge === next?.badge &&
    context?.tone === next?.tone
  )
    return;
  context = next;
  contextUpdates.notify();
}

export function useShellContext() {
  return useSyncExternalStore(contextUpdates.subscribe, () => context);
}

let setupAlert = false;
const setupUpdates = createSubscribers();

export function setShellSetupAlert(next: boolean) {
  if (setupAlert === next) return;
  setupAlert = next;
  setupUpdates.notify();
}

export function useShellSetupAlert() {
  return useSyncExternalStore(setupUpdates.subscribe, () => setupAlert);
}
