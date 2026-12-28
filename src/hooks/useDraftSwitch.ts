import { useCallback, useEffect, useId, useState } from "react";

const DEFAULT_KEY = "__default__";

/** Guard actions that would replace inline editors with unsaved changes.
 * Tracks dirty and saving state per editor source so coexisting editors
 * cannot clear or overwrite each other's protection. */
export function useDraftSwitch() {
  const [dirtySources, setDirtySources] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [savingSources, setSavingSources] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pending, setPending] = useState<(() => void) | null>(null);

  const setDirtyFor = useCallback((sourceId: string, next: boolean) => {
    setDirtySources((prev) => {
      const has = prev.has(sourceId);
      if (has === next) return prev;
      const copy = new Set(prev);
      if (next) copy.add(sourceId);
      else copy.delete(sourceId);
      return copy;
    });
  }, []);

  const setSavingFor = useCallback((sourceId: string, next: boolean) => {
    setSavingSources((prev) => {
      const has = prev.has(sourceId);
      if (has === next) return prev;
      const copy = new Set(prev);
      if (next) copy.add(sourceId);
      else copy.delete(sourceId);
      return copy;
    });
  }, []);

  const setDirty = useCallback(
    (next: boolean) => setDirtyFor(DEFAULT_KEY, next),
    [setDirtyFor],
  );
  const setSaving = useCallback(
    (next: boolean) => setSavingFor(DEFAULT_KEY, next),
    [setSavingFor],
  );

  const dirty = dirtySources.size > 0;
  const saving = savingSources.size > 0;
  const isDirtyFor = useCallback(
    (sourceId: string) => dirtySources.has(sourceId),
    [dirtySources],
  );

  function change(action: () => void) {
    if (saving) return;
    if (dirty) setPending(() => action);
    else action();
  }
  function changeFor(sourceId: string, action: () => void) {
    if (saving) return;
    if (dirtySources.has(sourceId)) setPending(() => action);
    else action();
  }
  function discard() {
    setPending(null);
    pending?.();
  }
  const cancel = useCallback(() => setPending(null), []);

  return {
    dirty,
    setDirty,
    setDirtyFor,
    isDirtyFor,
    saving,
    setSaving,
    setSavingFor,
    change,
    changeFor,
    pending,
    discard,
    cancel,
  };
}

export type DraftSwitch = ReturnType<typeof useDraftSwitch>;

/** Tracks saving state for one editor source and clears it safely on unmount. */
export function useSourceSaving(edits: DraftSwitch, explicitSourceId?: string) {
  const generatedId = useId();
  const sourceId = explicitSourceId ?? generatedId;
  const { setSavingFor } = edits;
  useEffect(
    () => () => setSavingFor(sourceId, false),
    [sourceId, setSavingFor],
  );
  return useCallback(
    (saving: boolean) => setSavingFor(sourceId, saving),
    [sourceId, setSavingFor],
  );
}

export function useGuardedDraft<T>(
  initial: T,
  edits: DraftSwitch,
  extraDirty = false,
  explicitSourceId?: string,
) {
  const generatedId = useId();
  const sourceId = explicitSourceId ?? generatedId;
  const [data, setData] = useState(initial);
  const dirty = extraDirty || JSON.stringify(data) !== JSON.stringify(initial);
  const { setDirtyFor } = edits;
  useEffect(() => {
    setDirtyFor(sourceId, dirty);
    return () => setDirtyFor(sourceId, false);
  }, [sourceId, dirty, setDirtyFor]);
  return [data, setData] as const;
}
