import { useEffect, useMemo, useRef, type RefObject } from "react";
import { BoltIcon, HelpIcon, NavIcon, WelcomeIcon } from "../components/icons";
import type { CommandItem } from "./commands";

function CommandGroupIcon({ group }: { group: CommandItem["group"] }) {
  switch (group) {
    case "Quick actions":
      return <BoltIcon />;
    case "People":
      return <NavIcon routeKey="employees" />;
    case "Schedules":
      return <NavIcon routeKey="schedule" />;
    case "Help answers":
      return <HelpIcon />;
    case "Screens":
      return <WelcomeIcon />;
  }
}

export function CommandHelpPreview({
  item,
}: {
  item: CommandItem | undefined;
}) {
  if (!item || item.group !== "Help answers") return null;
  const text = item.previewParagraphs?.[0] ?? item.detail;
  if (!text) return null;
  return (
    <div
      className="cmdk-help-preview"
      role="region"
      aria-label="Help answer preview"
    >
      <strong>{item.label}</strong>
      <p>{text}</p>
    </div>
  );
}

function highlightPattern(query: string) {
  const cleaned = query.trim().replace(/^\?+/, "").trim();
  if (!cleaned) return null;
  const terms = [...new Set(cleaned.split(/\s+/))].sort(
    (a, b) => b.length - a.length,
  );
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(${escaped.join("|")})`, "gi");
}

function highlightMatch(text: string, pattern: RegExp | null) {
  if (!pattern) return text;
  const parts = text.split(pattern);
  if (parts.length <= 1) return text;
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark className="cmdk-hl" key={idx}>
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

interface CommandOptionsProps {
  /** The list's id. An option's id is this and its item's id. */
  id: string;
  items: readonly CommandItem[];
  query: string;
  /** The highlighted option. -1 for none. */
  activeIndex: number;
  onActivate: (id: string) => void;
  onChoose: (item: CommandItem) => void;
  /** True after an arrow key moved the highlight. The list scrolls then, and
   * the mouse has not moved even though another option is under it. */
  keyboardNavRef: RefObject<boolean>;
}

/** The listbox under a search field. The field keeps the focus. */
export function CommandOptions({
  id,
  items,
  query,
  activeIndex,
  onActivate,
  onChoose,
  keyboardNavRef,
}: CommandOptionsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  // Group options under semantic ARIA listbox groups so headings are announced.
  const groups = useMemo(() => {
    const pattern = highlightPattern(query);
    const result: {
      heading: string;
      rows: {
        item: CommandItem;
        index: number;
        label: ReturnType<typeof highlightMatch>;
        detail: ReturnType<typeof highlightMatch>;
      }[];
    }[] = [];
    items.forEach((item, index) => {
      const heading = item.recent ? "Recent" : item.group;
      const row = {
        item,
        index,
        label: highlightMatch(item.label, pattern),
        detail: highlightMatch(item.detail, pattern),
      };
      const last = result.at(-1);
      if (last && last.heading === heading) last.rows.push(row);
      else result.push({ heading, rows: [row] });
    });
    return result;
  }, [items, query]);
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-cmdk-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, query]);
  return (
    <div
      ref={listRef}
      id={id}
      className="cmdk-list"
      role="listbox"
      aria-label="Matching commands"
      hidden={items.length === 0}
    >
      {groups.map((group, groupIndex) => {
        const headingId = `${id}-group-${groupIndex}`;
        return (
          <div
            key={`${group.heading}-${groupIndex}`}
            role="group"
            aria-labelledby={headingId}
          >
            <div id={headingId} className="cmdk-group-label">
              {group.heading}
            </div>
            {group.rows.map(({ item, index, label, detail }) => (
              <button
                key={item.id}
                id={`${id}-${item.id}`}
                data-cmdk-index={index}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={index === activeIndex}
                className={`cmdk-item${index === activeIndex ? " is-active" : ""}`}
                onMouseMove={() => {
                  if (keyboardNavRef.current) {
                    keyboardNavRef.current = false;
                    return;
                  }
                  onActivate(item.id);
                }}
                onClick={() => onChoose(item)}
              >
                <span className="cmdk-item-icon" aria-hidden="true">
                  <CommandGroupIcon group={item.group} />
                </span>
                <div className="cmdk-item-main">
                  <strong>{label}</strong>
                  <span className="cmdk-item-detail">{detail}</span>
                </div>
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
