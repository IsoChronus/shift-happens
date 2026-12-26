import { onAppEvent } from "../lib/appEvents";
import { useEffect, useEffectEvent } from "react";

/** Calls `onChange` when a change started on another screen is saved, so this
 * screen can reload what it shows. Changes made here are handled locally; one
 * started here before this screen opened (you left and came back) counts as
 * another screen's, because the screen that started it is gone. */
export function useOtherScreenChanges(onChange: () => void) {
  useRecordChanges((_, fromElsewhere) => {
    if (fromElsewhere) onChange();
  });
}

function hashScreen(hash: string) {
  return hash.slice(1).split("?")[0] || "/";
}

export function useRecordChanges(
  onChange: (command: string, fromElsewhere: boolean) => void,
) {
  const changed = useEffectEvent(onChange);
  useEffect(() => {
    const opened = performance.now();
    return onAppEvent(
      "operation",
      ({ command, changesRecords, origin, started, status }) => {
        if (changesRecords && status === "success")
          changed(
            command,
            hashScreen(origin) !== hashScreen(window.location.hash) ||
              started < opened,
          );
      },
    );
  }, []);
}
