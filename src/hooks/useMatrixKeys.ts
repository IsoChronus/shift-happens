import {
  useState,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

/** Rows that PageUp and PageDown move through. */
const PAGE_ROWS = 10;

interface GridPosition {
  r: number;
  c: number;
}

function gridCell(table: HTMLTableElement, { r, c }: GridPosition) {
  const body = table.tBodies[0];
  if (!body) return null;
  const row = r < body.rows.length ? body.rows[r] : table.tFoot?.rows[0];
  return row?.cells[c] ?? null;
}

function focusTarget(cell: HTMLTableCellElement): HTMLElement {
  return cell.querySelector("button") ?? cell;
}

function gridPosition(
  table: HTMLTableElement,
  target: EventTarget,
): GridPosition | null {
  if (!(target instanceof Element)) return null;
  const cell = target.closest("td, th");
  const row = cell?.parentElement;
  const body = table.tBodies[0];
  if (
    !(cell instanceof HTMLTableCellElement) ||
    !(row instanceof HTMLTableRowElement) ||
    !body
  )
    return null;
  if (row.parentElement === body)
    return { r: row.sectionRowIndex, c: cell.cellIndex };
  if (row.parentElement === table.tFoot)
    return { r: body.rows.length, c: cell.cellIndex };
  return null;
}

function reveal(table: HTMLTableElement, cell: HTMLTableCellElement) {
  const wrap = table.parentElement;
  if (!wrap) return;
  const view = wrap.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  const left = view.left + wrap.clientLeft;
  const top = view.top + wrap.clientTop;
  if (cell.parentElement?.parentElement !== table.tFoot) {
    const from = top + (table.tHead?.offsetHeight ?? 0);
    const to = top + wrap.clientHeight - (table.tFoot?.offsetHeight ?? 0);
    if (box.top < from) wrap.scrollTop -= from - box.top;
    else if (box.bottom > to) wrap.scrollTop += box.bottom - to;
  }
  if (cell.cellIndex > 0) {
    const from = left + (table.tHead?.rows[0]?.cells[0]?.offsetWidth ?? 0);
    const to = left + wrap.clientWidth;
    if (box.left < from) wrap.scrollLeft -= from - box.left;
    else if (box.right > to) wrap.scrollLeft += box.right - to;
  }
  cell.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Keep one Tab stop in a grid of staff and shift controls. A hidden row or
 * column can return after filtering, so keep the keys and the last location. */
export function useMatrixKeys(
  rowKeys: readonly string[],
  colKeys: readonly string[],
  emptyTarget?: RefObject<HTMLElement | null>,
) {
  const [cursor, setCursor] = useState({ row: "", col: "", r: 0, c: 0 });
  const indexOf = (keys: readonly string[], key: string, last: number) => {
    const at = keys.indexOf(key);
    return at >= 0 ? at : Math.max(0, Math.min(last, keys.length - 1));
  };
  const stop: GridPosition = {
    r: indexOf(rowKeys, cursor.row, cursor.r),
    c: indexOf(colKeys, cursor.col, cursor.c),
  };
  const tabStop = (r: number, c: number) =>
    r === stop.r && c === stop.c ? 0 : -1;
  const tableRef = useRef<HTMLTableElement>(null);
  const focused = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const lost = focused.current;
    if (!lost || lost.isConnected) return;
    focused.current = null;
    const table = tableRef.current;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const cell = table && gridCell(table, stop);
    if (cell && table) {
      focusTarget(cell).focus({ preventScroll: true });
      reveal(table, cell);
    } else emptyTarget?.current?.focus();
  });

  function onGridFocus(e: FocusEvent<HTMLTableElement>) {
    const at = gridPosition(e.currentTarget, e.target);
    if (!at) return;
    const row = rowKeys[at.r];
    const col = colKeys[at.c];
    if (row === undefined || col === undefined) return;
    focused.current = e.target;
    setCursor((prev) =>
      prev.row === row && prev.col === col && prev.r === at.r && prev.c === at.c
        ? prev
        : { row, col, r: at.r, c: at.c },
    );
  }

  function onGridBlur(e: FocusEvent<HTMLTableElement>) {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
      focused.current = null;
  }

  function onGridKeyDown(e: KeyboardEvent<HTMLTableElement>) {
    if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.shiftKey)
      return;
    const table = e.currentTarget;
    const at = gridPosition(table, e.target);
    if (!at) return;
    const lastRow = rowKeys.length - 1;
    const lastCol = colKeys.length - 1;
    if (lastRow < 0 || lastCol < 0) return;
    let { r, c } = at;
    if (e.ctrlKey) {
      if (e.key !== "Home" && e.key !== "End") return;
      r = e.key === "Home" ? 0 : lastRow;
      c = e.key === "Home" ? 0 : lastCol;
    } else {
      switch (e.key) {
        case "ArrowRight":
          c = Math.min(c + 1, lastCol);
          break;
        case "ArrowLeft":
          c = Math.max(c - 1, 0);
          break;
        case "ArrowDown":
          r = Math.min(r + 1, lastRow);
          break;
        case "ArrowUp":
          r = Math.max(r - 1, 0);
          break;
        case "PageDown":
          r = Math.min(r + PAGE_ROWS, lastRow);
          break;
        case "PageUp":
          r = Math.max(r - PAGE_ROWS, 0);
          break;
        case "Home":
          c = 0;
          break;
        case "End":
          c = lastCol;
          break;
        default:
          return;
      }
    }
    e.preventDefault();
    const cell = gridCell(table, { r, c });
    if (!cell) return;
    focusTarget(cell).focus({ preventScroll: true });
    reveal(table, cell);
  }

  return {
    stop,
    tabStop,
    tableProps: {
      ref: tableRef,
      onFocus: onGridFocus,
      onBlur: onGridBlur,
      onKeyDown: onGridKeyDown,
    },
  };
}
