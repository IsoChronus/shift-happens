import { useSyncExternalStore } from "react";
import { localToday } from "../lib/localDate";
import { localMinutes } from "../lib/localTime";

// Share one clock across the status rail, lighting schedule and date views.
// React only rerenders a subscriber when its own snapshot changes.
const listeners = new Set<() => void>();
let timer: number;

function scheduleTick() {
  timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000));
}

function tick() {
  window.clearTimeout(timer);
  scheduleTick();
  for (const notify of listeners) notify();
}

function onVisibilityChange() {
  if (document.visibilityState === "visible") tick();
}

export function onLocalMinute(notify: () => void) {
  if (!listeners.size) {
    scheduleTick();
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.clearTimeout(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
}

export function useLocalToday() {
  return useSyncExternalStore(onLocalMinute, localToday);
}

export function useLocalMinutes() {
  return useSyncExternalStore(onLocalMinute, localMinutes);
}
