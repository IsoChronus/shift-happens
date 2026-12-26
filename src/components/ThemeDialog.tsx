import { CloseIcon } from "./icons";
import { ModalDialog } from "./ModalDialog";
import { ThemeCard } from "./ThemeCard";
import { themeGroups, type ThemePreference } from "../lib/themes";

/** Compact theme switcher opened from the sidebar footer or Command palette. */
export function ThemeDialog({
  onClose,
  theme,
  error,
  selectTheme,
  onOpenAppearance,
}: {
  onClose: () => void;
  theme: ThemePreference;
  error?: string | undefined;
  selectTheme: (theme: ThemePreference) => void;
  onOpenAppearance?: (() => void) | undefined;
}) {
  return (
    <ModalDialog
      busy={false}
      onClose={onClose}
      className="dialog theme-modal"
      aria-labelledby="theme-title"
    >
      <div className="theme-modal-head">
        <div>
          <h2 id="theme-title">Color theme</h2>
          <p className="fine-print">
            Changes apply immediately and are saved to this workspace.
          </p>
        </div>
        <div className="cluster">
          {onOpenAppearance && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={onOpenAppearance}
            >
              Appearance settings…
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-quiet modal-close-btn"
            aria-label="Close theme dialog (Esc)"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {error && <p className="notice notice-error">{error}</p>}

      <div className="theme-modal-sections">
        {themeGroups().map(({ category, group }) => (
          <section key={category} className="theme-modal-section">
            <h3 className="theme-modal-cat">{category}</h3>
            <div className="theme-modal-grid">
              {group.map((def) => (
                <ThemeCard
                  key={def.id}
                  theme={def}
                  selected={theme === def.id}
                  onSelect={selectTheme}
                  showActive
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </ModalDialog>
  );
}
