import { useId, useState, type ReactNode } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { useReviewPages } from "../hooks/useReviewPages";

export function ReviewDialog({
  title,
  subtitle,
  onClose,
  busy = false,
  className = "",
  footer,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  className?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <ModalDialog
      portal
      className={`dialog plan-review ${className}`.trim()}
      aria-labelledby={titleId}
      busy={busy}
      onClose={onClose}
    >
      <header className="plan-review-head">
        <div className="plan-review-title-wrap">
          <h2 id={titleId}>{title}</h2>
          {subtitle && <div className="plan-review-sub">{subtitle}</div>}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={onClose}
        >
          Close
        </button>
      </header>
      <div className="plan-review-body">{children}</div>
      {footer && <footer className="plan-review-footer">{footer}</footer>}
    </ModalDialog>
  );
}

export function ReviewTable<T>({
  headers,
  rows,
  render,
}: {
  headers: readonly string[];
  rows: readonly T[];
  render: (row: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const pages = useReviewPages(rows, page, setPage, "rows");
  return (
    <div className="review-results">
      {pages.top}
      <div className="table-wrap" key={pages.page}>
        <table className="data-table">
          <thead>
            <tr>
              {headers.map((h) => (
                <th scope="col" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pages.visible.map((row, i) => (
              <tr key={i}>{render(row)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages.bottom}
    </div>
  );
}
