import type { CSSProperties } from "react";

const SHIFT_COLOR = /^#[0-9A-Fa-f]{6}$/;

const isShiftColor = (color: string | null | undefined): color is string =>
  typeof color === "string" && SHIFT_COLOR.test(color);

export function swatchStyle(
  color: string | null | undefined,
): CSSProperties | undefined {
  return isShiftColor(color)
    ? ({ "--swatch": color } as CSSProperties)
    : undefined;
}

/** sRGB channels (0–1) of a #RRGGBB color. */
const channels = (color: string) =>
  [1, 3, 5].map(
    (offset) => parseInt(color.slice(offset, offset + 2), 16) / 255,
  );

/** Linearize an sRGB channel (0–1). */
const toLinear = (v: number) =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

/** Encode a linear sRGB channel back to sRGB (0–1). */
const fromLinear = (v: number) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

/** Convert sRGB (0–1) to OKLCH (L in 0–1, C >= 0, h in radians). */
function rgbToOklch(r: number, g: number, b: number): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
  );
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, okb), Math.atan2(okb, a)];
}

/** Convert OKLCH back to linear sRGB. */
function oklchToLinearRgb(
  L: number,
  C: number,
  h: number,
): [number, number, number] {
  const a = C * Math.cos(h);
  const okb = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * okb;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * okb;
  const s_ = L - 0.0894841775 * a - 1.291485548 * okb;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** Gamut-mapped OKLCH → #rrggbb (reduces chroma smoothly if outside sRGB). */
function oklchToHex(L: number, C: number, h: number): string {
  let lo = 0;
  let hi = C;
  let rgb = oklchToLinearRgb(L, C, h);
  const inGamut = ([r, g, b]: [number, number, number]) =>
    r >= -0.001 &&
    r <= 1.001 &&
    g >= -0.001 &&
    g <= 1.001 &&
    b >= -0.001 &&
    b <= 1.001;
  if (!inGamut(rgb)) {
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      const candidate = oklchToLinearRgb(L, mid, h);
      if (inGamut(candidate)) {
        lo = mid;
        rgb = candidate;
      } else {
        hi = mid;
      }
    }
  }
  const toHex = (v: number) =>
    Math.round(
      Math.max(0, Math.min(1, fromLinear(Math.max(0, Math.min(1, v))))) * 255,
    )
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

function deriveAccentPair(rgb: number[]): { light: string; dark: string } {
  const [r = 0.85, g = 0.88, b = 0.92] = rgb;
  const [, C, h] = rgbToOklch(r, g, b);
  const chromatic = C >= 0.018;
  const lightC = chromatic ? Math.min(0.16, Math.max(C * 2.1, 0.115)) : 0.015;
  const lightL = chromatic ? 0.47 : 0.44;
  const darkC = chromatic ? Math.min(0.135, Math.max(C * 1.9, 0.095)) : 0.015;
  const darkL = chromatic ? 0.75 : 0.72;
  return {
    light: oklchToHex(lightL, lightC, h),
    dark: oklchToHex(darkL, darkC, h),
  };
}

// A draft can repeat the same shift color across hundreds of comparisons.
const styles = new Map<string, CSSProperties>();

export function comparisonAccent(
  color: string | null | undefined,
): CSSProperties | undefined {
  if (!isShiftColor(color)) return undefined;
  const cached = styles.get(color);
  if (cached) return cached;
  const accent = deriveAccentPair(channels(color));
  const style = {
    "--magnet-accent-light": accent.light,
    "--magnet-accent-dark": accent.dark,
  } as CSSProperties;
  if (styles.size >= 256) styles.clear();
  styles.set(color, style);
  return style;
}
