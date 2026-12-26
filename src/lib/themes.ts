export type ThemeCategory = "Standard" | "Accessibility";

export interface ThemeDefinition {
  readonly id: ThemePreference;
  readonly name: string;
  readonly category: ThemeCategory;
  readonly description: string;
  readonly badge?: string;
  /** Preview colors: [wall, board, ink, highlight]. */
  readonly swatches: readonly [string, string, string, string];
  readonly colorScheme: "dark" | "light" | "system";
}

const THEME_IDS = [
  "system",
  "dark",
  "light",
  "paper-sepia",
  "high-contrast-dark",
  "high-contrast-light",
  "colorblind-safe",
] as const;

export type ThemePreference = (typeof THEME_IDS)[number];

/** Maps retired developer-palette theme IDs from older databases cleanly to
 * the closest clinical or accessibility preset without altering stored data. */
const LEGACY_THEME_MAP: Readonly<Record<string, ThemePreference>> = {
  "clinical-calm": "light",
  "catppuccin-latte": "light",
  "rose-pine-dawn": "paper-sepia",
  "solarized-light": "paper-sepia",
  "everforest-light": "paper-sepia",
  nord: "dark",
  "catppuccin-mocha": "dark",
  "tokyo-night": "dark",
  "gruvbox-dark": "dark",
  "rose-pine": "dark",
  "solarized-dark": "dark",
  dracula: "dark",
};

const THEME_CATEGORIES: readonly ThemeCategory[] = [
  "Standard",
  "Accessibility",
];

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: "system",
    name: "Follow Windows",
    category: "Standard",
    description: "Matches your Windows light or dark mode automatically.",
    badge: "Auto",
    swatches: ["#0f1820", "#fdfdfc", "#16202a", "#1b4e9b"],
    colorScheme: "system",
  },
  {
    id: "dark",
    name: "Slate Dark",
    category: "Standard",
    description: "Default cool slate designed for calm daily scheduling.",
    badge: "Default",
    swatches: ["#0f1820", "#16222c", "#e8eef2", "#f4d35e"],
    colorScheme: "dark",
  },
  {
    id: "light",
    name: "Crisp Light",
    category: "Standard",
    description: "Clean daylight board with blueprint navy controls.",
    swatches: ["#e3e8eb", "#fdfdfc", "#16202a", "#1b4e9b"],
    colorScheme: "light",
  },
  {
    id: "paper-sepia",
    name: "Warm Paper",
    category: "Standard",
    description: "Low-glare warm paper and dark ink for long schedule reviews.",
    badge: "Low glare",
    swatches: ["#ebe0ca", "#faf3e3", "#3d3122", "#9e630c"],
    colorScheme: "light",
  },
  {
    id: "high-contrast-dark",
    name: "High Contrast Dark",
    category: "Accessibility",
    description: "Maximum legibility on pure black with crisp borders.",
    badge: "WCAG AAA",
    swatches: ["#000000", "#050505", "#ffffff", "#ffd700"],
    colorScheme: "dark",
  },
  {
    id: "high-contrast-light",
    name: "High Contrast Light",
    category: "Accessibility",
    description: "Pure white surface, pure black ink, and bold 7:1+ borders.",
    badge: "WCAG AAA",
    swatches: ["#e6e6e6", "#ffffff", "#000000", "#004c99"],
    colorScheme: "light",
  },
  {
    id: "colorblind-safe",
    name: "Colorblind Safe",
    category: "Accessibility",
    description:
      "Okabe-Ito sky blue, amber, and navy palette safe for all CVD types.",
    badge: "CVD safe",
    swatches: ["#e6ecf2", "#fafcfe", "#0d1b2a", "#8f3700"],
    colorScheme: "light",
  },
];

const THEME_ID_SET: ReadonlySet<string> = new Set(THEME_IDS);

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && THEME_ID_SET.has(value);
}

/** Accepts current presets as well as legacy theme IDs stored in existing DBs. */
export function normalizeThemePreference(
  value: unknown,
): ThemePreference | null {
  if (isThemePreference(value)) return value;
  if (typeof value === "string" && value in LEGACY_THEME_MAP) {
    return LEGACY_THEME_MAP[value] ?? null;
  }
  return null;
}

export function getThemeDefinition(id: ThemePreference): ThemeDefinition {
  return THEMES.find((t) => t.id === id) ?? THEMES[1]!;
}

export function themeGroups() {
  return THEME_CATEGORIES.map((category) => ({
    category,
    group: THEMES.filter((item) => item.category === category),
  })).filter(({ group }) => group.length > 0);
}
