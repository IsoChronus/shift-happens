import { Component, type ReactNode } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { CopyButton } from "./CopyPath";
import { routeByKey } from "../lib/appManifest";

function errorDetails(error: unknown): string {
  if (isRouteErrorResponse(error)) {
    return `${error.status} ${error.statusText}${
      typeof error.data === "string" && error.data ? `\n${error.data}` : ""
    }`;
  }
  if (error instanceof Error) {
    return error.stack ? `${error.message}\n\n${error.stack}` : error.message;
  }
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return String(error);
  }
}

function goHash(path: string) {
  window.location.hash = `#${path}`;
  window.location.reload();
}

/** Themed recovery screen when a route or component throws during render. */
export function ErrorFallback({
  error,
  onReset,
}: {
  error: unknown;
  onReset?: (() => void) | undefined;
}) {
  const detail = errorDetails(error);
  return (
    <main className="startup-screen" aria-labelledby="app-error-title">
      <div className="startup-card">
        <div className="startup-brand-row">
          <div className="brand">
            <img src="./icon.svg" alt="" width="30" height="30" />
            <span className="brand-name">Shift Happens</span>
          </div>
          <span className="tag tag-danger">Unexpected error</span>
        </div>
        <div className="stack">
          <h1 id="app-error-title">Something went wrong on this screen</h1>
          <p className="muted">
            Your saved schedule data is safe on this computer. Try reloading
            this screen or return to Inbox.
          </p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (onReset) onReset();
                else window.location.reload();
              }}
            >
              Try again
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => goHash(routeByKey.inbox.path)}
            >
              Return to Inbox
            </button>
          </div>
          <div className="cluster rule-top" style={{ paddingTop: 10 }}>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => goHash(routeByKey.backup.path)}
            >
              Open Backup
            </button>
            {detail && (
              <CopyButton
                text={detail}
                label="Copy error details"
                copied="Error details copied"
              />
            )}
          </div>
          {detail && (
            <details className="code-disclosure">
              <summary>Technical details</summary>
              <pre className="code-block">{detail}</pre>
            </details>
          )}
        </div>
      </div>
    </main>
  );
}

/** React Router errorElement for uncaught render/loader errors. */
export function RouteErrorFallback() {
  const error = useRouteError();
  return <ErrorFallback error={error} />;
}

/** Root React error boundary catching render failures above or outside routes. */
export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { error: unknown }
> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    if (this.state.error !== null) {
      return (
        <ErrorFallback
          error={this.state.error}
          onReset={() => this.setState({ error: null })}
        />
      );
    }
    return this.props.children;
  }
}
