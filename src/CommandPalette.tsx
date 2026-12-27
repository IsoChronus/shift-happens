import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { CloseIcon, SearchIcon } from "./components/icons";
import { ModalDialog } from "./components/ModalDialog";
import type { CommandActions } from "./typeIt/commandActions";
import { CommandHelpPreview, CommandOptions } from "./typeIt/CommandOptions";
import {
  readRecents,
  recordRecent,
  searchCommands,
  useCommandItems,
  type CommandItem,
} from "./typeIt/commands";

interface CommandPaletteProps {
  onClose: () => void;
  actions: CommandActions;
}

/** Each opening starts a fresh search with the current staff and schedules. */
export function CommandPalette({ onClose, actions }: CommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recentIds] = useState(readRecents);
  const keyboardNavRef = useRef(false);
  const { items, isLoading, hasFailed } = useCommandItems(actions);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(
    () => searchCommands(items, query, recentIds),
    [items, query, recentIds],
  );
  // Clamp back to 0 whenever the active item filters out so Enter always works.
  const matchedIndex =
    selectedId === null
      ? 0
      : filtered.findIndex((item) => item.id === selectedId);
  const activeIndex =
    filtered.length === 0 ? -1 : matchedIndex >= 0 ? matchedIndex : 0;
  const activeItem = activeIndex >= 0 ? filtered[activeIndex] : undefined;

  function highlight(index: number) {
    setSelectedId(filtered[index]?.id ?? null);
  }

  function choose(item: CommandItem) {
    recordRecent(item.id);
    onClose();
    item.run();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const len = filtered.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (len === 0) return;
      keyboardNavRef.current = true;
      if (event.key === "ArrowDown")
        highlight(activeIndex + 1 < len ? activeIndex + 1 : 0);
      else highlight(activeIndex > 0 ? activeIndex - 1 : len - 1);
      if (event.target !== inputRef.current) inputRef.current?.focus();
      return;
    }
    if (event.target !== inputRef.current) return;
    if (event.key === "PageDown" && len > 0) {
      event.preventDefault();
      keyboardNavRef.current = true;
      highlight(Math.min(len - 1, activeIndex + 6));
      return;
    }
    if (event.key === "PageUp" && len > 0) {
      event.preventDefault();
      keyboardNavRef.current = true;
      highlight(Math.max(0, activeIndex - 6));
      return;
    }
    if (event.key === "Escape" && query.trim() !== "") {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setSelectedId(null);
      return;
    }
    if (event.key === "Enter" && activeItem) {
      event.preventDefault();
      if (!event.repeat) choose(activeItem);
    }
  }

  return (
    <ModalDialog
      busy={false}
      className="cmdk-dialog"
      aria-label="Command palette"
      onKeyDown={handleKeyDown}
      onClose={onClose}
    >
      <div className="cmdk-shell">
        <div className="cmdk-input-row">
          <span className="cmdk-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            autoComplete="off"
            spellCheck={false}
            aria-label="Jump to an employee, schedule, screen, action, or help answer"
            aria-expanded={filtered.length > 0}
            aria-controls="cmdk-listbox"
            aria-activedescendant={
              activeItem ? `cmdk-listbox-${activeItem.id}` : undefined
            }
            className="cmdk-input"
            placeholder="Search people, schedules, screens, or type ? for help…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedId(null);
            }}
          />
          {query && (
            <button
              type="button"
              className="btn btn-quiet btn-sm modal-close-btn"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setQuery("");
                setSelectedId(null);
                inputRef.current?.focus();
              }}
            >
              <CloseIcon />
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet btn-sm modal-close-btn"
            aria-label="Close command palette (Esc)"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <p className="visually-hidden" role="status">
          {filtered.length === 0
            ? "No matches"
            : `${filtered.length} ${filtered.length === 1 ? "match" : "matches"}`}
        </p>
        {filtered.length === 0 && (
          <p className="cmdk-empty">
            No matching staff, schedules, screens, actions, or help topics.
          </p>
        )}
        <CommandOptions
          id="cmdk-listbox"
          items={filtered}
          query={query}
          activeIndex={activeIndex}
          onActivate={setSelectedId}
          onChoose={choose}
          keyboardNavRef={keyboardNavRef}
        />
        <CommandHelpPreview item={activeItem} />
        <footer className="cmdk-footer">
          <span>
            {isLoading ? (
              "Refreshing staff & schedules…"
            ) : hasFailed ? (
              "Some staff or schedule records couldn’t load."
            ) : (
              <>
                <kbd>?</kbd> search help
              </>
            )}
          </span>
          <span className="cmdk-footer-keys">
            <kbd>↑↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd>{" "}
            {query ? "clear" : "close"}
          </span>
        </footer>
      </div>
    </ModalDialog>
  );
}
