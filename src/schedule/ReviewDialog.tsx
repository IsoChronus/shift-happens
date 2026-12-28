import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CloseIcon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";
import { useReviewPages } from "../hooks/useReviewPages";
import {
  ReviewDialogContext,
  type DialogShellMeta,
  type ReviewDialogHostApi,
} from "./reviewDialogContext";

/** Persistent outer dialog shell so lazy chunks, data loading, forms, and
 * post-create confirmations never unmount/remount consecutive <dialog> nodes. */
export function ReviewDialogHost({
  initialTitle,
  onClose,
  children,
}: {
  initialTitle: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const [hosted, setHosted] = useState<{
    owner: symbol | null;
    meta: DialogShellMeta;
  }>({ owner: null, meta: { title: initialTitle } });
  const hostApi = useMemo<ReviewDialogHostApi>(
    () => ({
      set: (owner, next) => setHosted({ owner, meta: next }),
      clear: (owner) =>
        setHosted((current) =>
          current.owner === owner
            ? { owner: null, meta: { title: initialTitle } }
            : current,
        ),
    }),
    [initialTitle],
  );
  const meta = hosted.owner === null ? { title: initialTitle } : hosted.meta;
  const activeClose = meta.onClose ?? onClose;
  const busy = meta.busy ?? false;
  return (
    <ModalDialog
      portal
      className={`dialog plan-review ${meta.className ?? ""}`.trim()}
      aria-labelledby={titleId}
      busy={busy}
      onClose={activeClose}
    >
      <header className="plan-review-head">
        <div className="plan-review-title-wrap">
          <h2 id={titleId}>{meta.title}</h2>
          {meta.subtitle && (
            <div className="plan-review-sub">{meta.subtitle}</div>
          )}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-quiet modal-close-btn"
          aria-label="Close dialog (Esc)"
          title="Close (Esc)"
          disabled={busy}
          onClick={activeClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="plan-review-body">
        <ReviewDialogContext.Provider value={hostApi}>
          {children}
        </ReviewDialogContext.Provider>
      </div>
      {meta.footer && (
        <footer className="plan-review-footer">{meta.footer}</footer>
      )}
    </ModalDialog>
  );
}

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
  const host = useContext(ReviewDialogContext);
  const ownerRef = useRef<symbol | null>(null);
  const titleId = useId();
  const meta = useMemo<DialogShellMeta>(
    () => ({ title, subtitle, busy, className, footer, onClose }),
    [title, subtitle, busy, className, footer, onClose],
  );
  useLayoutEffect(() => {
    if (!host) return;
    if (ownerRef.current === null) ownerRef.current = Symbol("ReviewDialog");
    host.set(ownerRef.current, meta);
  }, [host, meta]);
  useLayoutEffect(() => {
    if (!host) return;
    return () => {
      if (ownerRef.current !== null) host.clear(ownerRef.current);
    };
  }, [host]);

  if (host) return <>{children}</>;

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
          className="btn btn-sm btn-quiet modal-close-btn"
          aria-label="Close dialog (Esc)"
          title="Close (Esc)"
          disabled={busy}
          onClick={onClose}
        >
          <CloseIcon />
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
  rowKey,
  render,
}: {
  headers: readonly string[];
  rows: readonly T[];
  rowKey?: ((row: T, index: number) => string | number) | undefined;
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
              <tr
                key={
                  rowKey
                    ? rowKey(row, pages.page * 50 + i)
                    : `${pages.page}-${i}`
                }
              >
                {render(row)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages.bottom}
    </div>
  );
}
