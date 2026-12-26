import { useEffect, useRef, useState, type RefObject } from "react";
import { useWindowDraft } from "../hooks/useWindowDraft";
import type { SavedEdit } from "../schedule/editSentence";
import { useStableHandler } from "../schedule/useStableHandler";
import { carriedText, dropCarried, registerTypeIt } from "./opener";

export interface TypeItHandle {
  readonly leave: () => void;
  readonly saved: (edits: readonly SavedEdit[]) => void;
}

interface StagedCommand {
  readonly effect: string;
  readonly id: number;
  readonly text: string;
  readonly label: string;
  readonly targetIds: readonly string[];
}

/**
 * Whether the field over the board is open. The field keeps what is typed to
 * itself, so that a letter never draws the workspace again.
 */
export function useTypeIt({
  scheduleId,
  isLoaded,
  offered,
  interrupted,
  onStart,
  focusAfterRender,
  title,
}: {
  scheduleId: string;
  isLoaded: boolean;
  /** This screen has a board for it. */
  offered: boolean;
  /** Another tool is open now, which ends this one. */
  interrupted: boolean;
  /** Closes the other tools and clears what they put on the board. */
  onStart: () => void;
  focusAfterRender: (target: () => HTMLElement | null | undefined) => void;
  title: RefObject<HTMLElement | null>;
}) {
  // The workspace is keyed by schedule. Other tools can replace the bar
  // without discarding changes that haven't been applied yet.
  const [staged, setStaged] = useState<readonly StagedCommand[]>([]);
  const [batchState, setBatchState] = useState<
    "idle" | "checking" | "saving" | "paused" | "retrying"
  >("idle");
  const stagedCount = staged.length;
  useWindowDraft(stagedCount > 0, "staged changes in Type");
  // Text that came along from another schedule opens it by itself.
  const [isAsked, setAsked] = useState(() => carriedText(scheduleId) !== null);
  const isOpen = isAsked && offered && !interrupted;
  if (isAsked && isLoaded && !isOpen) setAsked(false);
  // An interrupted or unloaded field keeps the queue, but cannot advance it.
  if (!isOpen && batchState !== "idle") setBatchState("idle");
  const applyingBatch =
    isOpen && batchState !== "idle" && batchState !== "paused";
  // The field took the text over when it first drew.
  useEffect(() => {
    if (isLoaded) dropCarried();
  }, [isLoaded]);
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<TypeItHandle>(null);
  const attachBar = useStableHandler((handle: TypeItHandle | null) => {
    bar.current = handle;
  });
  const saved = useStableHandler((edits: readonly SavedEdit[]) => {
    bar.current?.saved(edits);
  });
  /** Had the focus before, and gets it back. */
  const before = useRef<Element | null>(null);

  function close() {
    setAsked(false);
    const { current } = before;
    focusAfterRender(() =>
      current instanceof HTMLElement &&
      current !== document.body &&
      current.isConnected &&
      current.checkVisibility()
        ? current
        : title.current,
    );
  }
  /** The field puts back what it changed on the board, then closes. */
  function leave() {
    if (bar.current) bar.current.leave();
    else close();
  }
  const open = useStableHandler(() => {
    if (!isOpen) {
      before.current = document.activeElement;
      onStart();
      setAsked(true);
    } else if (document.activeElement === field.current) leave();
    else field.current?.focus();
  });
  useEffect(
    () => (offered ? registerTypeIt(open) : undefined),
    [offered, open],
  );
  return {
    isOpen,
    batch: { staged, setStaged, batchState, setBatchState, applyingBatch },
    stagedCount,
    clearStaged: () => setStaged([]),
    field,
    attachBar,
    saved,
    open,
    leave,
    /** Puts it away and goes back to where the focus was. */
    close,
    /** Puts it away and goes on at what was found. */
    finish: (find: () => HTMLElement | null) => {
      setAsked(false);
      focusAfterRender(() => find() ?? title.current);
    },
    /** Another tool takes its place. */
    end: () => setAsked(false),
  } as const;
}
