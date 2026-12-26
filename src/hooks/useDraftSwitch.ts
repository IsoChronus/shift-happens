import { useEffect, useState } from "react";

/** Guard actions that would replace an inline editor with unsaved changes. */
export function useDraftSwitch() {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  function change(action: () => void) {
    if (saving) return;
    if (dirty) setPending(() => action);
    else action();
  }
  function discard() {
    setPending(null);
    pending?.();
  }
  return {
    dirty,
    setDirty,
    saving,
    setSaving,
    change,
    pending,
    discard,
    cancel: () => setPending(null),
  };
}

export type DraftSwitch = ReturnType<typeof useDraftSwitch>;

export function useGuardedDraft<T>(initial: T, edits: DraftSwitch) {
  const [data, setData] = useState(initial);
  const dirty = JSON.stringify(data) !== JSON.stringify(initial);
  const { setDirty } = edits;
  useEffect(() => {
    setDirty(dirty);
    return () => setDirty(false);
  }, [dirty, setDirty]);
  return [data, setData] as const;
}
