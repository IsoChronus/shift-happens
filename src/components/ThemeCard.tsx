import { CheckIcon } from "./icons";
import type { ThemeDefinition, ThemePreference } from "../lib/themes";

function MiniPreviewPane({
  themeId,
  colorScheme,
}: {
  themeId: Exclude<ThemePreference, "system">;
  colorScheme: "dark" | "light";
}) {
  return (
    <span
      className="theme-preview"
      data-theme={themeId}
      data-color-scheme={colorScheme}
    >
      <span className="theme-mini-rail">
        <span className="theme-mini-bar is-active" />
        <span className="theme-mini-bar is-dim" />
        <span className="theme-mini-bar is-dim" />
      </span>
      <span className="theme-mini-board">
        <span className="theme-mini-head">
          <span className="theme-mini-title" />
          <span className="theme-mini-cta" />
        </span>
        <span className="theme-mini-magnets">
          <span className="tod-day" />
          <span className="tod-evening" />
          <span className="tod-night" />
        </span>
      </span>
    </span>
  );
}

export function ThemeCard({
  theme,
  selected,
  onSelect,
  showActive = false,
}: {
  theme: ThemeDefinition;
  selected: boolean;
  onSelect: (id: ThemePreference) => void;
  showActive?: boolean;
}) {
  return (
    <button
      type="button"
      className={selected ? "theme-card is-active" : "theme-card"}
      aria-pressed={selected}
      onClick={() => onSelect(theme.id)}
    >
      <span
        className={`theme-card-mini-ui${theme.id === "system" ? " is-system" : ""}`}
        aria-hidden="true"
      >
        {theme.id === "system" ? (
          <>
            <span className="theme-preview-half is-dark">
              <MiniPreviewPane themeId="dark" colorScheme="dark" />
            </span>
            <span className="theme-preview-half is-light">
              <MiniPreviewPane themeId="light" colorScheme="light" />
            </span>
          </>
        ) : (
          <MiniPreviewPane
            themeId={theme.id}
            colorScheme={theme.colorScheme === "dark" ? "dark" : "light"}
          />
        )}
      </span>
      <span className="theme-card-meta">
        <span className="theme-card-title">
          <strong>{theme.name}</strong>
          {selected && showActive && (
            <span
              className="theme-card-check"
              aria-label="Active theme"
              title="Active theme"
            >
              <CheckIcon />
            </span>
          )}
        </span>
        {theme.badge && <span className="tag">{theme.badge}</span>}
      </span>
      <span className="theme-card-desc">{theme.description}</span>
    </button>
  );
}
