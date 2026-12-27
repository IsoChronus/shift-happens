import {
  use,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  type RefObject,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { ChevronDownIcon, CloseIcon, SearchIcon } from "../components/icons";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { announce, useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { hasPrimaryModifier } from "../lib/dialogFocus";
import { getOpenCandidates } from "../lib/scheduleEditor";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import type { BoardFocus } from "../schedule/boardFocus";
import { useRejectedAssignment } from "../schedule/useAssignmentCandidates";
import type { useAssignmentEdits } from "../schedule/useAssignmentEdits";
import type { BoardView } from "../schedule/useBoardPreferences";
import type { RunOperation } from "../schedule/useWorkspaceOperation";
import { CommandActionsContext } from "./commandActions";
import { CommandHelpPreview, CommandOptions } from "./CommandOptions";
import {
  hasWord,
  isHelpQuery,
  readRecents,
  recordRecent,
  searchCommands,
  stripCommandPrefix,
  useCommandItems,
  type CommandItem,
} from "./commands";
import { exampleOpenings, examplesFor } from "./examples";
import { carriedText, carryText } from "./opener";
import { movesOf, outcomeOf, spoken } from "./outcome";
import { buildBook, parse } from "./parse";
import { previewKey, previewOf } from "./preview";
import { resolve, type ReadOnly } from "./resolve";
import { useChangeCheck } from "./useChangeCheck";
import { backText, useSaving, type OpenPlan } from "./useSaving";
import type { TypeItHandle, useTypeIt } from "./useTypeIt";
import { fold } from "./words";

/** The board follows once typing pauses, because it can be large. Every letter
 * starts this wait and the next one again, also one that changes nothing. */
const BOARD_DELAY_MS = 150;
/** Longer than between two letters, so that nothing is read out in between. */
const SPEAK_DELAY_MS = 700;

interface Option {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
}

const onBoard = (selector: string) =>
  document.querySelector<HTMLElement>(`.sb-wrap ${selector}`);
const nameOf = (employeeId: string) =>
  onBoard(`button[data-board-key="name-${CSS.escape(employeeId)}"]`);
/** The topmost thing on this day that can take the focus. */
const placeOn = (date: string, { openRows, rows }: AssignmentIndex) => {
  const shiftOf = (from: readonly Assignment[]) => {
    const row = from.find((one) => one.schedule_date === date);
    return row && onBoard(`button[data-board-key="shift-${row.id}"]`);
  };
  return (
    shiftOf(openRows) ??
    onBoard(`button[data-board-key$="${date}"]:not([data-board-key^="cov"])`) ??
    shiftOf(rows) ??
    document.querySelector<HTMLElement>(`[data-day="${date}"] button`) ??
    onBoard(`button[data-board-key="coverage-${date}"]`)
  );
};
/** A click on a choice leaves the caret in the field. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

function whyReadOnly({ status, archived_at }: Schedule): ReadOnly | null {
  if (archived_at)
    return {
      text: "This schedule is archived, so it can’t be changed.",
      callOff: false,
    };
  return status === "final"
    ? {
        text: "This schedule is final. Reopen it as a draft to change it.",
        callOff: true,
      }
    : null;
}

const isStageableKind = (kind: string | undefined): boolean =>
  kind === "assign" || kind === "open" || kind === "swap" || kind === "off";

/**
 * The floating omni-composer at the bottom of the board. It shows color-coded
 * parsed tokens, previews changes live on the board, supports multi-action
 * batch staging (Shift+Enter or "+ Stage"), and saves sequentially with full
 * rule checks.
 */
export function TypeItBar({
  handle,
  plan,
  batch: { staged, setStaged, batchState, setBatchState, applyingBatch },
  schedules: availableSchedules,
  view,
  busy,
  refresh,
  field,
  edits,
  runOperation,
  setBoardFocus,
  setFeedback,
  onStep,
  onReload,
  onView,
  onCallOff,
  onFound,
  onClose,
}: {
  handle: Ref<TypeItHandle>;
  plan: OpenPlan;
  batch: ReturnType<typeof useTypeIt>["batch"];
  schedules: readonly Schedule[] | undefined;
  view: BoardView;
  busy: boolean;
  /** Null while what decides who can work is being read again. */
  refresh: number | null;
  field: RefObject<HTMLInputElement | null>;
  edits: Pick<
    ReturnType<typeof useAssignmentEdits>,
    "editFor" | "batchEdit" | "performSwap" | "undoSteps"
  >;
  runOperation: RunOperation;
  setBoardFocus: Dispatch<SetStateAction<BoardFocus | null>>;
  setFeedback: Parameters<typeof useSaving>[0]["setFeedback"];
  onStep: (direction: "undo" | "redo") => void;
  onReload: () => void;
  onView: (view: BoardView) => void;
  onCallOff: (shift: string, absent: string) => void;
  /** Closes the field and goes on at this place of the board. */
  onFound: (find: () => HTMLElement | null) => void;
  /** Closes the field and goes back to where the focus was. */
  onClose: () => void;
}) {
  const { schedule, roster, policy } = plan;
  const actions = use(CommandActionsContext);
  if (!actions) throw new Error("The field needs the shell's actions.");
  const { items, isLoading, hasFailed, schedules } = useCommandItems(
    actions,
    availableSchedules,
  );
  const navigate = useNavigate();
  const id = useId();
  const today = useLocalToday();
  const [text, setText] = useState(() => carriedText(schedule.id) ?? "");
  /** Typed in since the field opened or the last change was saved. */
  const [isTouched, setTouched] = useState(false);
  /** Selected ID, null for the default or an empty string for no selection. */
  const [cursor, setCursor] = useState<string | null>(null);
  /** "auto" lists pages and actions when the text is not a change. */
  const [list, setList] = useState<"auto" | "open" | "closed">("auto");
  const [recentIds] = useState(readRecents);
  const mainButton = useRef<HTMLButtonElement>(null);
  const isKeyboard = useRef(false);
  /** The view that a preview left. It comes back if nothing is saved. */
  const [leftView, setLeftView] = useState<BoardView | null>(null);
  const paused = batchState === "paused";
  const typed = text.trim();

  useEffect(() => field.current?.focus(), [field]);

  // What the text means
  const readOnly = useMemo(() => whyReadOnly(schedule), [schedule]);
  const { start_date: first, end_date: last } = schedule;
  const book = useMemo(
    () => buildBook(roster, { first, last, today }),
    [roster, first, last, today],
  );
  const others = useMemo(
    () => schedules.filter((s) => s.id !== schedule.id && !s.archived_at),
    [schedules, schedule.id],
  );
  // Help queries can contain complete edit commands. Never treat them as edits.
  const help = isHelpQuery(typed);
  const change = help ? "" : typed;
  const reading = useMemo(
    () => resolve(parse(change, book), book, others, readOnly),
    [change, book, others, readOnly],
  );
  // Let a directly typed change start its own check first. Suggestions
  // share one delayed read and never block the field or a staged batch.
  const openings = useMemo(
    () => (readOnly || applyingBatch ? [] : exampleOpenings(book)),
    [book, readOnly, applyingBatch],
  );
  const { currentData: lists, reload: reloadExamples } = useCommandQuery(
    refresh !== null && openings.length
      ? JSON.stringify([schedule.id, schedule.revision, refresh, openings])
      : null,
    () => getOpenCandidates(schedule, openings),
    300,
  );
  useRejectedAssignment((id) => {
    if (refresh !== null && openings.includes(id)) reloadExamples();
  });
  const { examples, checked } = useMemo(
    () => examplesFor(book, readOnly ? null : plan, lists),
    [book, readOnly, plan, lists],
  );
  const check = useChangeCheck(
    reading,
    schedule,
    roster,
    policy,
    refresh,
    checked,
  );
  const outcome = useMemo(
    () => outcomeOf(reading, check, book, readOnly === null),
    [reading, check, book, readOnly],
  );

  const {
    save,
    saved: shiftsSaved,
    forget,
    timeOff,
    withShifts,
    takeBack,
  } = useSaving({
    plan,
    busy,
    runOperation,
    setFeedback,
    edits,
    onSaved: (saved, pause) => {
      if (text !== saved) return;
      setLeftView(null);
      if (batchState !== "idle") {
        // Keep the original command staged until its write succeeds, even
        // when the preview changes or the confirmation dialog is canceled.
        setStaged(staged.slice(1));
        const nextItem = staged[1];
        const automatic =
          batchState === "checking" ||
          batchState === "saving" ||
          batchState === "retrying";
        if (automatic && nextItem && !pause) {
          setBatchState("checking");
          setText(nextItem.text);
          return;
        }
        setBatchState("idle");
      }
      setText("");
      setTouched(false);
      setCursor(null);
    },
  });

  function write(next: string) {
    if (applyingBatch) return;
    if (paused && !next.trim()) setBatchState("idle");
    forget();
    setText(next);
    setTouched(true);
    setCursor(null);
    setList("auto");
  }

  // Resolve against the live schedule, but only apply what was reviewed.
  // An open slot can now have a holder, or a name can resolve to another ID.
  function stagedEffect() {
    const { action } = reading;
    if (
      !action ||
      !isStageableKind(action.kind) ||
      !outcome.isReady ||
      !outcome.byEnter
    )
      return null;
    const moves = movesOf(action, check).map(([id, to]) => [
      id,
      roster.get(id)?.assigned_employee_id,
      to,
    ]);
    const request = check.timeOff?.exactRequest;
    if (request === "ambiguous") return null;
    const timeOff =
      action.kind === "off"
        ? [
            action.id,
            action.first,
            action.last,
            request?.id,
            request?.revision,
            check.timeOff?.locked.map((r) => r.id),
            check.timeOff?.elsewhere.map((r) => r.id),
          ]
        : null;
    const peopleChecked = check.swap ?? (check.person ? [check.person] : []);
    const warnings = peopleChecked.flatMap((person) =>
      person.candidate.warnings.map((w) => w.warning_id || w.code),
    );
    // Hash structural reasons and tones rather than raw hour text so queuing
    // two shifts for the same person does not false-pause when weekly hours rise.
    const reasonKeys = peopleChecked.flatMap((person) => [
      person.employeeId,
      person.tone,
      person.assignable,
      ...person.reasons.map((r) => `${r.kind}:${r.tag}`),
    ]);
    return JSON.stringify([
      schedule.id,
      action.kind,
      moves,
      timeOff,
      warnings,
      reasonKeys,
      outcome.tone,
    ]);
  }
  const currentTargetIds = (): readonly string[] => {
    const { action } = reading;
    if (!action) return [];
    switch (action.kind) {
      case "assign":
        return [action.row.id];
      case "open":
        return action.rows.map((row) => row.id);
      case "swap":
        return [action.first.id, action.second.id];
      case "off":
        return [`off:${action.id}:${action.first}:${action.last}`];
      default:
        return [];
    }
  };
  const canStage =
    typed !== "" &&
    !busy &&
    !applyingBatch &&
    !check.isChecking &&
    stagedEffect() !== null;

  function stageCurrent() {
    const effect = stagedEffect();
    if (!canStage || !effect) return;
    const summaryLabel =
      [reading.who, reading.what, reading.when].filter(Boolean).join(" · ") ||
      typed;
    const targetIds = currentTargetIds();
    const targetSet = new Set(targetIds);
    const entry = {
      effect,
      text: typed,
      label: summaryLabel,
      targetIds,
    };
    let replaced = false;
    let nextCount = 0;
    setStaged((prev) => {
      if (paused && prev[0]) {
        replaced = true;
        nextCount = prev.length;
        return [{ ...entry, id: prev[0].id }, ...prev.slice(1)];
      }
      const filtered = prev.filter(
        (existing) => !existing.targetIds.some((tid) => targetSet.has(tid)),
      );
      replaced = filtered.length < prev.length;
      nextCount = filtered.length + 1;
      return [...filtered, { ...entry, id: (prev.at(-1)?.id ?? 0) + 1 }];
    });
    announce(
      replaced
        ? paused
          ? `Updated staged change: ${summaryLabel}.`
          : `Replaced earlier staged edit for the same shift (${plural(nextCount, "change")} staged).`
        : `Staged ${summaryLabel} (${plural(nextCount, "change")} staged).`,
    );
    setBatchState("idle");
    forget();
    setText("");
    setTouched(false);
    setCursor(null);
    field.current?.focus();
  }

  function startBatchApply() {
    if (staged.length === 0 || busy || applyingBatch || typed) return;
    field.current?.focus();
    setBatchState("checking");
    setText(staged[0]!.text);
    setCursor(null);
    setList("closed");
  }

  // A successful save advances the field in onSaved. If the editor is idle
  // and still showing the submitted command, the save failed or was canceled.
  const runBatchStep = useEffectEvent(() => {
    if (!applyingBatch || busy || check.isChecking) return;
    if (batchState === "saving" || batchState === "retrying") {
      setBatchState("paused");
      return;
    }
    const head = staged[0];
    if (!head || text !== head.text) return;
    const { action } = reading;
    if (!action || stagedEffect() !== head.effect) {
      // Leave the changed command in the field for explicit review.
      setBatchState("paused");
      setFeedback({
        message:
          "Batch paused. The next change no longer matches its preview. Review it before saving.",
        failed: true,
        stale: false,
      });
      field.current?.focus();
      return;
    }
    setBatchState("saving");
    save(action, check, book, text);
  });
  useEffect(() => {
    if (!applyingBatch || busy || check.isChecking) return;
    const timer = window.setTimeout(() => runBatchStep(), 40);
    return () => window.clearTimeout(timer);
  }, [
    applyingBatch,
    batchState,
    busy,
    check.isChecking,
    text,
    outcome.isReady,
  ]);

  // The board shows it before it is saved
  const preview = useMemo(() => {
    if (!change) return null;
    if (
      reading.action?.kind === "off" &&
      (!check.timeOff || check.timeOff.exactRequest === "ambiguous")
    )
      return null;
    return previewOf(reading, check, book);
  }, [change, reading, check, book]);
  const key = useMemo(() => previewKey(preview), [preview]);
  const shownKey = useRef<string | null>(null);
  function present() {
    if (shownKey.current === key) return;
    shownKey.current = key;
    const [person] = preview?.litEmployees ?? [];
    const changesShifts = Boolean(preview?.moves ?? reading.rank);
    if (view !== "employees" && (changesShifts || preview?.timeOff)) {
      setLeftView(view);
      onView("employees");
    }
    flushSync(() => setBoardFocus(preview));
    if (person === undefined) return;
    // The open shifts are the top row, and a change often fills or adds one.
    const board = document.querySelector(".sb-wrap");
    if (changesShifts) board?.scrollTo({ top: 0 });
    // The board has moved to the day. The names stick to its left edge, so
    // scrolling to one would move it back to the first day.
    const left = board?.scrollLeft ?? 0;
    nameOf(person)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    board?.scrollTo({ left });
  }
  const presentLater = useEffectEvent(present);
  useEffect(() => {
    const timer = window.setTimeout(
      () => presentLater(),
      key === null ? 0 : BOARD_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [key, text]);
  useEffect(
    () => () =>
      setBoardFocus((shown) => (shown?.source === "type-it" ? null : shown)),
    [setBoardFocus],
  );

  // Pages and actions
  const found = useMemo(
    () => searchCommands(items, typed, recentIds),
    [items, typed, recentIds],
  );
  const usualItems = useMemo(
    () => searchCommands(items, "", recentIds),
    [items, recentIds],
  );
  // The button always has something to list, also beside a typed change.
  const isUsual = !help && list === "open" && found.length === 0;
  const matches = isUsual ? usualItems : found;
  const [best] = found;
  const typedFolded = fold(typed);
  const startsPage =
    best !== undefined &&
    typedFolded !== "" &&
    (fold(best.label).startsWith(typedFolded) ||
      fold(stripCommandPrefix(best.label)).startsWith(typedFolded));
  const isPlainQuestion =
    typed !== "" &&
    !reading.action &&
    !reading.rank &&
    // A page called "Weekly needs" is a better guess than the word "weekday",
    // and "light theme" than "night".
    (outcome.choices.length === 0 ||
      (reading.isUnknown &&
        (startsPage || (best !== undefined && hasWord(best, typed)))));
  const isCommand =
    help || (isPlainQuestion && (reading.isOther || reading.isUnknown));
  const isAuto =
    list === "auto" && (isCommand || (isPlainQuestion && startsPage));
  const isListOpen =
    !applyingBatch &&
    (list === "open" || isAuto) &&
    (matches.length > 0 || isLoading || hasFailed);

  // The line under the field: choices, or a few lines to try
  const person = reading.action?.kind === "person" ? reading.action.id : null;
  const page = person && items.find((item) => item.id === `emp-${person}`);
  const choices: readonly Option[] = typed
    ? [
        ...(page
          ? [
              {
                id: page.id,
                label: `Open ${book.person(person).short}’s page`,
                run: () => choose(page),
              },
            ]
          : []),
        ...(isCommand ? [] : outcome.choices).map((choice, index) => ({
          id: String(index),
          label: choice.label,
          run: () => {
            if ("text" in choice) {
              write(choice.text);
              return;
            }
            carryText(choice.scheduleId, text);
            void navigate(scheduleHref(choice.scheduleId));
          },
        })),
      ]
    : [];
  const hasChoices = choices.length > 0;
  const options =
    help || applyingBatch || check.timeOff?.exactRequest === "ambiguous"
      ? []
      : hasChoices
        ? choices
        : typed === ""
          ? examples.map((example): Option => ({
              id: `example-${encodeURIComponent(example.text)}`,
              label: example.label,
              run: () => write(example.text),
            }))
          : [];

  const shown = isListOpen ? matches : options;
  const count = shown.length;
  const at =
    cursor === null
      ? isAuto && count > 0
        ? 0
        : -1
      : shown.findIndex((item) => item.id === cursor);
  const activeId =
    at < 0
      ? undefined
      : isListOpen
        ? `${id}-pages-${matches[at]!.id}`
        : `${id}-option-${options[at]!.id}`;

  function leave() {
    if (applyingBatch) return;
    if (staged.length > 0)
      announce(`Closed Type. Kept ${plural(staged.length, "staged change")}.`);
    if (leftView && view === "employees") onView(leftView);
    onClose();
  }
  useImperativeHandle(handle, () => ({ leave, saved: shiftsSaved }));

  function choose(item: CommandItem) {
    if (applyingBatch) return;
    recordRecent(item.id);
    // Closing first gives the focus back, so that a dialog the command opens
    // returns it there.
    flushSync(leave);
    item.run();
  }

  function act() {
    const { action } = reading;
    if (!action || !outcome.isReady || busy || applyingBatch) return;
    switch (action.kind) {
      case "go": {
        // The fairness view has no days.
        if (view === "fairness") onView("employees");
        present();
        onFound(() => placeOn(action.date, roster));
        return;
      }
      case "person":
        onView("employees");
        present();
        onFound(() => nameOf(action.id));
        return;
      case "sick":
        onCallOff(action.row.id, action.id);
        return;
      default:
        if (paused) setBatchState("retrying");
        save(action, check, book, text);
    }
  }

  function move(step: 1 | -1) {
    isKeyboard.current = true;
    const next = at + step;
    if (next >= count && !isListOpen && matches.length > 0) {
      setList("open");
      setCursor(matches[0]!.id);
    } else setCursor(shown[next < -1 ? count - 1 : next]?.id ?? "");
  }

  function onFieldKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat || applyingBatch) return;
      if (event.shiftKey) {
        if (canStage) stageCurrent();
        else if (typed) announce("Finish the change before staging it.");
        return;
      }
      if (cursor && at < 0) {
        // A vanished choice must not submit the typed change instead.
        setCursor(null);
        return;
      }
      if (at >= 0) {
        if (isListOpen) choose(matches[at]!);
        else options[at]!.run();
      } else if (typed === "" && staged.length > 0 && !applyingBatch) {
        startBatchApply();
      } else if (outcome.isReady && !outcome.byEnter)
        mainButton.current?.focus();
      else act();
      return;
    }
    if (applyingBatch) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    const letter = event.key.toLowerCase();
    if (
      hasPrimaryModifier(event) &&
      !event.altKey &&
      (letter === "z" || letter === "y") &&
      !text &&
      !isTouched
    ) {
      event.preventDefault();
      if (!event.repeat)
        onStep(letter === "z" && !event.shiftKey ? "undo" : "redo");
    }
  }

  // The sentence beside the field
  const isEmpty = typed === "";
  const lastOff = isEmpty ? timeOff : null;
  const activeCommandItem = isListOpen && at >= 0 ? matches[at] : undefined;
  const command =
    isListOpen && (isAuto || isCommand) && at >= 0 ? matches[at] : null;
  const isWaiting = !isEmpty && (busy || check.isChecking);
  let sentence = outcome.text;
  if (isEmpty && staged.length > 0 && !applyingBatch)
    sentence = `${plural(staged.length, "change")} staged. Press Enter to apply all, or keep typing to add another.`;
  else if (isEmpty)
    sentence = readOnly
      ? `${readOnly.text} You can still find people, days and pages.`
      : "Names, shifts and dates work in any order. Pages and actions work too.";
  if (lastOff)
    sentence = lastOff.isBack
      ? backText(lastOff)
      : `${lastOff.name} is off ${lastOff.days}. Undo doesn’t cover time off.`;
  if (lastOff && !lastOff.isBack && lastOff.planned > 0 && !busy) {
    if (lastOff.opened < lastOff.planned)
      sentence += ` Opened ${lastOff.opened} of ${plural(lastOff.planned, "shift")}.`;
    if (lastOff.opened)
      sentence += withShifts
        ? " Taking it back returns the shifts it opened."
        : " Taking it back leaves the shifts as they are now.";
  }
  if (help)
    sentence = found.length
      ? "Choose a Help answer."
      : "No matching Help answers.";
  if (command) sentence = `Press Enter for “${command.label}”.`;

  const said = isEmpty
    ? ""
    : isWaiting
      ? ""
      : isListOpen && matches.length > 0 && (isAuto || isCommand)
        ? `${plural(matches.length, "page or action", "pages and actions")} found. ${sentence}`
        : help
          ? sentence
          : spoken(reading, outcome);
  const [told, setTold] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTold(said), SPEAK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [said, text]);
  useAnnouncement(said && told === said ? said : null);

  // Above a page to open, the words were not a change to the schedule.
  const tokenChips: readonly {
    kind: "who" | "what" | "when";
    label: string;
  }[] =
    isEmpty || (isListOpen && isAuto)
      ? []
      : [
          ...(reading.who
            ? [{ kind: "who" as const, label: reading.who }]
            : []),
          ...(reading.what
            ? [{ kind: "what" as const, label: reading.what }]
            : []),
          ...(reading.when
            ? [{ kind: "when" as const, label: reading.when }]
            : []),
        ];
  const tone = isEmpty || isListOpen ? "plain" : outcome.tone;

  return (
    <section
      className="type-it"
      aria-label="Type the change"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        // Leave composition to the IME without canceling a board selection.
        if (event.nativeEvent.isComposing) {
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        if (event.repeat || applyingBatch) return;
        if (isListOpen) {
          field.current?.focus();
          setList("closed");
          setCursor(null);
        } else if (
          document.activeElement === field.current &&
          text.trim() !== ""
        ) {
          write("");
          field.current?.focus();
        } else leave();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setList("closed");
          setCursor(null);
        }
      }}
    >
      <div className="type-it-main">
        <div className="type-it-find">
          <label className="type-it-field">
            <SearchIcon />
            <input
              ref={field}
              type="text"
              role="combobox"
              aria-label="Find or type a change"
              aria-autocomplete="list"
              aria-expanded={isListOpen || options.length > 0}
              aria-controls={
                isListOpen
                  ? `${id}-pages`
                  : options.length
                    ? `${id}-options`
                    : undefined
              }
              aria-activedescendant={activeId}
              aria-describedby={`${id}-result`}
              autoComplete="off"
              spellCheck={false}
              placeholder="Find, or type a change"
              readOnly={applyingBatch}
              value={text}
              onChange={(event) => write(event.target.value)}
              onKeyDown={onFieldKey}
            />
          </label>
          {text && !applyingBatch && (
            <button
              type="button"
              className="type-it-clear"
              aria-label="Clear text"
              title="Clear text"
              onMouseDown={keepFocus}
              onClick={() => {
                write("");
                field.current?.focus();
              }}
            >
              <CloseIcon />
            </button>
          )}
          <button
            type="button"
            className="type-it-more"
            disabled={applyingBatch}
            aria-label="Pages and actions"
            title="Pages and actions"
            aria-expanded={isListOpen}
            aria-controls={isListOpen ? `${id}-pages` : undefined}
            onMouseDown={keepFocus}
            onClick={() => {
              field.current?.focus();
              setCursor(null);
              setList(isListOpen ? "closed" : "open");
            }}
          >
            <ChevronDownIcon />
          </button>
          {isListOpen && (
            <div className="type-it-pages" onMouseDown={keepFocus}>
              <CommandOptions
                id={`${id}-pages`}
                items={matches}
                query={isUsual ? "" : typed}
                activeIndex={at}
                onActivate={setCursor}
                onChoose={choose}
                keyboardNavRef={isKeyboard}
              />
              <CommandHelpPreview item={activeCommandItem} />
              {(isLoading || hasFailed) && (
                <p>
                  {isLoading
                    ? "Reading people and schedules…"
                    : "Some people or schedules couldn’t load."}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="type-it-result">
          {tokenChips.length > 0 && (
            <p className="type-it-chips">
              {tokenChips.map((chip) => (
                <b
                  key={`${chip.kind}-${chip.label}`}
                  className={`chip-${chip.kind}`}
                >
                  {chip.label}
                </b>
              ))}
            </p>
          )}
          <p
            id={`${id}-result`}
            className={`type-it-text${tone === "plain" ? "" : ` is-${tone}`}`}
          >
            {sentence}
          </p>
        </div>
        {lastOff && !lastOff.isBack && (
          <button
            type="button"
            className="btn"
            aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              field.current?.focus();
              takeBack();
            }}
          >
            Take the time off back
          </button>
        )}
        {!isEmpty && check.error && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              field.current?.focus();
              onReload();
            }}
          >
            Try again
          </button>
        )}
        {canStage && (
          <button
            type="button"
            className="btn type-it-stage-btn"
            title={
              paused
                ? "Replace the paused change (Shift+Enter)"
                : "Queue this change and keep typing more (Shift+Enter)"
            }
            onClick={stageCurrent}
          >
            {paused ? "Update staged" : "+ Stage"}{" "}
            <kbd aria-hidden="true">Shift+Enter</kbd>
          </button>
        )}
        {!isEmpty && !command && outcome.button && (
          <button
            ref={mainButton}
            type="button"
            className="btn btn-primary"
            aria-disabled={busy || applyingBatch || !outcome.isReady}
            onClick={() => {
              if (busy || applyingBatch || !outcome.isReady) return;
              field.current?.focus();
              act();
            }}
          >
            {busy ? "Saving…" : outcome.button}
            {outcome.byEnter && at < 0 && !busy && (
              <kbd aria-hidden="true">Enter</kbd>
            )}
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-quiet modal-close-btn type-it-close"
          aria-label={
            staged.length
              ? "Close command bar and keep staged changes (Esc)"
              : "Close command bar (Esc)"
          }
          title={
            staged.length
              ? "Close and keep staged changes (Esc)"
              : "Close (Esc)"
          }
          disabled={applyingBatch}
          onClick={leave}
        >
          <CloseIcon />
        </button>
      </div>
      {staged.length > 0 && (
        <div
          className="type-it-staged"
          role="region"
          aria-label="Staged changes"
        >
          <div className="type-it-staged-pills">
            <span className="type-it-staged-label">
              Staged ({staged.length}):
            </span>
            {staged.map((item, idx) => {
              const isActiveStep = idx === 0 && applyingBatch;
              const isPausedStep = idx === 0 && paused;
              return (
                <span
                  key={item.id}
                  title={item.text}
                  className={`type-it-staged-pill${isActiveStep ? " is-applying" : ""}${isPausedStep ? " is-paused" : ""}`}
                >
                  {!applyingBatch ? (
                    <button
                      type="button"
                      className="type-it-staged-pill-edit"
                      title={`Edit: ${item.text}`}
                      onClick={() => {
                        setStaged((prev) =>
                          prev.filter((s) => s.id !== item.id),
                        );
                        setBatchState("idle");
                        write(item.text);
                        field.current?.focus();
                      }}
                    >
                      {idx + 1}. {item.label}
                    </button>
                  ) : (
                    <span>
                      {idx + 1}. {item.label}
                    </span>
                  )}
                  {!applyingBatch && (
                    <button
                      type="button"
                      className="type-it-staged-pill-remove"
                      aria-label={`Remove staged change ${item.label}`}
                      onClick={() => {
                        field.current?.focus();
                        if (paused && idx === 0) write("");
                        setStaged((prev) =>
                          prev.filter((s) => s.id !== item.id),
                        );
                      }}
                    >
                      <CloseIcon />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
          <div className="cluster-tight">
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={applyingBatch}
              onClick={() => {
                field.current?.focus();
                if (paused) write("");
                setStaged([]);
              }}
            >
              Clear staged
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy || applyingBatch || !isEmpty}
              onClick={startBatchApply}
            >
              {applyingBatch
                ? `Applying (${staged.length} left)…`
                : !isEmpty
                  ? "Stage or clear the text to apply all"
                  : `Apply all ${plural(staged.length, "change")}`}
            </button>
          </div>
        </div>
      )}
      {options.length > 0 && (
        <div className="type-it-try">
          {!hasChoices && <span id={`${id}-try`}>Try</span>}
          <div
            id={`${id}-options`}
            role="listbox"
            aria-labelledby={hasChoices ? `${id}-result` : `${id}-try`}
            onMouseDown={keepFocus}
          >
            {options.map((option, index) => (
              <button
                key={option.id}
                id={`${id}-option-${option.id}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={!isListOpen && index === at}
                onClick={option.run}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
