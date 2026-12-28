import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from "react";
import { useColumnHover } from "../hooks/useColumnHover";

export type StaffMatrixCellState = "allowed" | "blocked" | "excluded";

/**
 * Shared accessible grid container for Staff × Target matrices
 * (used by both People → Roles & Matrix and Setup → Shift/Position Restrictions).
 */
export function StaffTargetMatrix({
  regionLabel,
  tableLabel,
  wrapClassName,
  wrapStyle,
  tableClassName,
  ignoreHoverSelector,
  busy = false,
  tableProps,
  head,
  body,
  foot,
}: {
  regionLabel: string;
  tableLabel: string;
  wrapClassName?: string | undefined;
  wrapStyle?: CSSProperties | undefined;
  tableClassName?: string | undefined;
  ignoreHoverSelector?: string | undefined;
  busy?: boolean | undefined;
  tableProps: ComponentPropsWithoutRef<"table">;
  head: ReactNode;
  body: ReactNode;
  foot?: ReactNode | undefined;
}) {
  const columnHover = useColumnHover(ignoreHoverSelector);
  return (
    <div
      className={wrapClassName ?? "role-matrix-wrap"}
      style={wrapStyle}
      role="region"
      aria-label={regionLabel}
    >
      <table
        {...tableProps}
        {...columnHover}
        className={tableClassName ?? "role-matrix-table"}
        role="grid"
        aria-label={tableLabel}
        aria-busy={busy || undefined}
      >
        <thead>{head}</thead>
        <tbody>{body}</tbody>
        {foot && <tfoot>{foot}</tfoot>}
      </table>
    </div>
  );
}

/**
 * Shared keyboard-roving toggle cell for Staff × Target matrices.
 * Renders a consistent 32px-minimum checkbox button with clear allowed,
 * blocked/off, profile-excluded, and saving states.
 */
export function StaffMatrixToggleCell({
  state,
  busy = false,
  disabled = false,
  tabIndex,
  ariaLabel,
  title,
  tdClassName,
  buttonClassName,
  blockedGlyph = "",
  srText,
  onToggle,
}: {
  state: StaffMatrixCellState;
  busy?: boolean | undefined;
  disabled?: boolean | undefined;
  tabIndex: number;
  ariaLabel?: string | undefined;
  title: string;
  tdClassName?: string | undefined;
  buttonClassName?: string | undefined;
  /** Glyph shown when state is "blocked" ("" for RoleMatrix off hatch, "✕" for explicit restriction block). */
  blockedGlyph?: string | undefined;
  /** Optional screen-reader-only description inside the button when ariaLabel is omitted. */
  srText?: string | undefined;
  onToggle: () => void;
}) {
  const allowed = state === "allowed";
  const excluded = state === "excluded";
  const classes = [
    buttonClassName ?? "rm-cell-btn",
    allowed ? "is-allowed" : "hatch-off",
    state === "blocked" ? "is-blocked" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <td className={tdClassName}>
      <button
        type="button"
        className={classes}
        tabIndex={tabIndex}
        role="checkbox"
        aria-checked={allowed}
        aria-disabled={excluded || disabled || busy}
        aria-label={ariaLabel}
        title={title}
        onClick={() => {
          if (!excluded && !disabled && !busy) onToggle();
        }}
      >
        {busy ? "…" : allowed ? "✓" : excluded ? "—" : blockedGlyph}
        {srText && <span className="visually-hidden">{srText}</span>}
      </button>
    </td>
  );
}
