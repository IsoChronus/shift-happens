import { useCallback, useEffect, useRef, type MouseEvent } from "react";

/** Highlight the column under the pointer without rendering every table cell.
 * The first column holds row labels. Group headings span several columns. */
export function useColumnHover(skipRows?: string, lastColumn?: number) {
  const highlighted = useRef<HTMLTableCellElement[]>([]);
  const activeColumn = useRef<number | null>(null);

  const clear = useCallback(() => {
    for (const cell of highlighted.current)
      cell.removeAttribute("data-hover-col");
    highlighted.current = [];
    activeColumn.current = null;
  }, []);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("dialog:modal")
      )
        clear();
    };
    window.addEventListener("blur", clear);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      window.removeEventListener("blur", clear);
      document.removeEventListener("focusin", onFocusIn, true);
      clear();
    };
  }, [clear]);

  useEffect(() => {
    clear();
  }, [skipRows, lastColumn, clear]);

  function onMouseOver(event: MouseEvent<HTMLTableElement>) {
    const table = event.currentTarget;
    const cell =
      event.target instanceof Element
        ? event.target.closest<HTMLTableCellElement>("td, th")
        : null;
    if (
      cell &&
      activeColumn.current === cell.cellIndex &&
      highlighted.current.includes(cell) &&
      highlighted.current.every(
        (marked) =>
          marked.isConnected &&
          marked.closest("table") === table &&
          marked.cellIndex === cell.cellIndex,
      )
    )
      return;
    clear();
    if (
      !cell ||
      cell.closest("table") !== table ||
      (skipRows && cell.closest(skipRows))
    )
      return;
    const column = cell.cellIndex;
    if (column < 1 || (lastColumn !== undefined && column > lastColumn)) return;
    activeColumn.current = column;
    for (const row of table.rows) {
      if (skipRows && row.matches(skipRows)) continue;
      const match = row.cells[column];
      if (!match) continue;
      match.setAttribute("data-hover-col", "");
      highlighted.current.push(match);
    }
  }

  return { onMouseOver, onMouseLeave: clear };
}
