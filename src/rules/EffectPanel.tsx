import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";

export interface EffectItem {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly to?: string;
}

const MOST = 5;

/** Only format the visible rows. A sorted list can stop at its rule limit. */
export function EffectList<T>({
  items,
  count = items.length,
  format,
}: {
  items: readonly T[];
  count?: number;
  format: (item: T) => EffectItem;
}) {
  const [all, setAll] = useState(false);
  const listId = useId();
  const visible = all ? count : Math.min(count, MOST);
  const shown = visible === items.length ? items : items.slice(0, visible);
  if (shown.length === 0) return null;
  return (
    <>
      <ul id={listId} className="rules-effect-list">
        {shown.map((item) => {
          const { id, name, detail, to } = format(item);
          return (
            <li key={id}>
              {to ? (
                <Link className="rules-effect-link" to={to}>
                  <span className="rules-effect-link-text">
                    <strong>{name}</strong>
                    <span>{detail}</span>
                  </span>
                  <span className="rules-effect-arrow" aria-hidden="true">
                    ›
                  </span>
                </Link>
              ) : (
                <>
                  <strong>{name}</strong>
                  <span>{detail}</span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {count > MOST && (
        <button
          type="button"
          className="btn btn-quiet"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show all ${count}`}
        </button>
      )}
    </>
  );
}

/** What the selected rule does, beside its sentence. */
export function EffectPanel({
  when,
  title,
  children,
  notes = [],
}: {
  /** "In Jan 3 – Jan 30, if you save this" */
  when?: string;
  title: string;
  children?: ReactNode;
  /** What the counts leave out. */
  notes?: readonly string[];
}) {
  const id = useId();
  return (
    <section className="rules-aside" aria-labelledby={id}>
      {when && <p className="rules-aside-when">{when}</p>}
      <h2 id={id}>{title}</h2>
      {children}
      {notes.length > 0 && (
        <div className="rules-aside-notes">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}
    </section>
  );
}
