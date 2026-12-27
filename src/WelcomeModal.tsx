import { useNavigate } from "react-router";
import { CloseIcon, PaletteIcon } from "./components/icons";
import { ModalDialog } from "./components/ModalDialog";
import { routeByKey, welcomeTourAreas } from "./lib/appManifest";
import { SetupChecklist, type GuideSetup } from "./schedule/SetupChecklist";

interface WelcomeModalProps {
  setup: GuideSetup;
  onOpenTheme: () => void;
  onNavigate: () => void;
  onClose: (markCompleted: boolean) => void;
}

export function WelcomeModal({
  setup,
  onOpenTheme,
  onNavigate,
  onClose,
}: WelcomeModalProps) {
  const navigate = useNavigate();

  function dismiss() {
    onClose(true);
  }

  function jumpTo(path: string) {
    onClose(true);
    onNavigate();
    void navigate(path);
  }

  return (
    <ModalDialog
      busy={false}
      className="welcome-dialog"
      aria-labelledby="welcome-title"
      onClose={dismiss}
    >
      <div className="welcome-shell">
        <header className="welcome-top">
          <div className="welcome-hero">
            <img
              src="./icon.svg"
              alt=""
              width="32"
              height="32"
              className="welcome-icon"
            />
            <div>
              <h2 id="welcome-title">Welcome to Shift Happens</h2>
              <p className="welcome-lede">
                Everything stays private and offline on this computer. Press{" "}
                <kbd>?</kbd> anytime for keyboard shortcuts.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-quiet btn-sm modal-close-btn"
            aria-label="Close welcome guide (Esc)"
            title="Close (Esc)"
            onClick={dismiss}
          >
            <CloseIcon />
          </button>
        </header>

        <div className="welcome-body">
          <div className="welcome-pane">
            <section aria-labelledby="welcome-map-title">
              <h3 id="welcome-map-title" className="welcome-section-title">
                Where things live
              </h3>
              <ul className="ruled-list welcome-map">
                {welcomeTourAreas.map((area) => (
                  <li key={area.id} className="welcome-map-row">
                    <div className="welcome-map-copy">
                      <strong>{area.title}</strong>
                      <p>{area.summary}</p>
                    </div>
                    <div className="welcome-tour-routes">
                      {area.routeKeys.map((key) => (
                        <button
                          key={key}
                          type="button"
                          className="btn btn-sm"
                          onClick={() => jumpTo(routeByKey[key].path)}
                        >
                          {routeByKey[key].label}
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <SetupChecklist
              visible
              setup={setup}
              refresh={0}
              heading="Setup status"
              level={3}
              onNavigate={() => {
                onClose(true);
                onNavigate();
              }}
            />
          </div>
        </div>

        <footer className="welcome-footer">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onClose(true);
              onOpenTheme();
            }}
          >
            <PaletteIcon />
            Choose color theme…
          </button>
          <div className="cluster">
            <span className="fine-print">Open again anytime from Help</span>
            <button type="button" className="btn btn-primary" onClick={dismiss}>
              Done
            </button>
          </div>
        </footer>
      </div>
    </ModalDialog>
  );
}
