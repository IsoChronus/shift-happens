import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { LoadError } from "./RecordControls";
import { CloseIcon } from "./components/icons";
import { ModalDialog } from "./components/ModalDialog";
import { ThemeCard } from "./components/ThemeCard";
import { useAsyncQuery } from "./hooks/useCommandQuery";
import { useAnnouncement } from "./lib/announce";
import { routeByKey, welcomeTourAreas } from "./lib/appManifest";
import { nextSetupItem } from "./lib/setup";
import { THEMES, type ThemePreference } from "./lib/themes";
import type { GuideSetup } from "./schedule/SetupChecklist";

interface WelcomeModalProps {
  setup: GuideSetup;
  theme: ThemePreference;
  themeError?: string | undefined;
  onSelectTheme: (theme: ThemePreference) => void;
  onNavigate: () => void;
  onClose: (markCompleted: boolean) => void;
}

const STEPS = [
  { id: 1, label: "Workspace tour" },
  { id: 2, label: "Theme & setup" },
] as const;

export function WelcomeModal({
  setup,
  theme,
  themeError,
  onSelectTheme,
  onNavigate,
  onClose,
}: WelcomeModalProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const navigate = useNavigate();
  const [step, setStep] = useState<number>(1);
  const {
    data,
    stale,
    error: setupError,
    reload,
  } = useAsyncQuery(
    setup.active && step >= 2 && !setup.items ? setup.key : null,
    setup.load,
  );
  const setupItems = setup.items ?? (setup.active && stale ? null : data);
  useAnnouncement(
    setup.active && step >= 2 && !setupError && setupItems === null
      ? "Checking setup progress…"
      : null,
  );

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    titleRef.current?.focus();
  }, [step]);

  function jumpTo(path: string) {
    onClose(true);
    onNavigate();
    void navigate(path);
  }

  const readyCount = setupItems
    ? setupItems.filter((item) => item.state === "ok").length
    : 0;
  const totalCount = setupItems?.length ?? 0;
  const progressPct = totalCount
    ? Math.round((readyCount / totalCount) * 100)
    : 0;
  const next = setupItems && nextSetupItem(setupItems);
  const required = next?.state === "blocking" ? next : null;

  return (
    <ModalDialog
      busy={false}
      className="welcome-dialog"
      aria-labelledby="welcome-title"
      onClose={() => onClose(step >= STEPS.length)}
    >
      <div className="welcome-shell">
        <header className="welcome-top">
          <nav className="welcome-stepper" aria-label="Welcome guide steps">
            {STEPS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="welcome-step-btn"
                aria-current={step === item.id ? "step" : undefined}
                onClick={() => setStep(item.id)}
              >
                <span className="welcome-step-num">{item.id}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          <button
            type="button"
            className="btn btn-quiet btn-sm modal-close-btn"
            aria-label="Close welcome guide (Esc)"
            title="Close (Esc)"
            onClick={() => onClose(true)}
          >
            <CloseIcon />
          </button>
        </header>

        <div ref={bodyRef} className="welcome-body">
          {step === 1 && (
            <div className="welcome-pane">
              <div className="welcome-hero">
                <img
                  src="./icon.svg"
                  alt=""
                  width="36"
                  height="36"
                  className="welcome-icon"
                />
                <div>
                  <h2 id="welcome-title" ref={titleRef} tabIndex={-1}>
                    How Shift Happens is organized
                  </h2>
                  <p className="welcome-lede">
                    Everything stays private and offline on this computer.
                    Choose any area below to jump straight there, or press{" "}
                    <kbd>?</kbd> anytime for keyboard shortcuts.
                  </p>
                </div>
              </div>

              <div className="welcome-tour-grid">
                {welcomeTourAreas.map((area) => (
                  <article key={area.id} className="welcome-tour-card">
                    <h3>{area.title}</h3>
                    <p>{area.summary}</p>
                    <div className="welcome-tour-routes">
                      {area.routeKeys.map((key) => (
                        <button
                          key={key}
                          type="button"
                          className="tag welcome-route-chip"
                          onClick={() => jumpTo(routeByKey[key].path)}
                        >
                          {routeByKey[key].label} →
                        </button>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="welcome-pane">
              <div>
                <h2 id="welcome-title" ref={titleRef} tabIndex={-1}>
                  Color theme &amp; setup status
                </h2>
                <p className="welcome-lede">
                  Common shifts, positions, weekly needs, and holidays are
                  preloaded. Switch themes anytime from the sidebar footer.
                </p>
              </div>

              {themeError && (
                <p className="notice notice-error">{themeError}</p>
              )}

              <div className="welcome-theme-grid">
                {THEMES.map((def) => (
                  <ThemeCard
                    key={def.id}
                    theme={def}
                    selected={theme === def.id}
                    onSelect={onSelectTheme}
                    showActive
                  />
                ))}
              </div>

              <section
                className="panel-quiet"
                aria-labelledby="welcome-setup-heading"
              >
                <div className="cluster-between">
                  <h3 id="welcome-setup-heading">Setup checklist</h3>
                  {setupItems && (
                    <span className="welcome-progress-label">
                      {readyCount} of {totalCount} ready ({progressPct}%)
                    </span>
                  )}
                </div>
                {setupError ? (
                  <LoadError message={setupError} onRetry={reload} />
                ) : setupItems === null ? (
                  <p className="status-line">Checking setup progress…</p>
                ) : (
                  <ul className="welcome-checklist">
                    {setupItems.map((item) => (
                      <li key={item.key} className="welcome-check-row">
                        <div className="welcome-check-copy">
                          <div className="cluster">
                            <span
                              className={
                                item.state === "ok"
                                  ? "tag tag-ok"
                                  : item.state === "blocking"
                                    ? "tag tag-danger"
                                    : "tag tag-warn"
                              }
                            >
                              {item.tag}
                            </span>
                            <strong>{item.title}</strong>
                          </div>
                          <p className="field-help">{item.detail}</p>
                        </div>
                        <button
                          type="button"
                          className={
                            item.state === "ok"
                              ? "btn btn-sm"
                              : "btn btn-primary btn-sm"
                          }
                          onClick={() => jumpTo(item.path)}
                        >
                          {item.state === "ok" ? "Review" : "Set up"}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}
        </div>

        <footer className="welcome-footer">
          <span className="fine-print">
            Step {step} of {STEPS.length} · Open again anytime from Help
          </span>
          <div className="cluster">
            {step > 1 && (
              <button type="button" className="btn" onClick={() => setStep(1)}>
                Back
              </button>
            )}
            {step < STEPS.length ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setStep(2)}
              >
                Continue
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (required) jumpTo(required.path);
                  else onClose(true);
                }}
              >
                {required ? `Open ${required.title}` : "Done"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </ModalDialog>
  );
}
