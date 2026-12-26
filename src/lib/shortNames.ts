import { staffNameKey } from "./staffLabels";

const SKIP_FIRST_TOKENS = new Set([
  "dr",
  "mr",
  "mrs",
  "ms",
  "mx",
  "prof",
  "rn",
  "np",
  "pa",
  "md",
  "do",
  "lpn",
  "cna",
  "de",
  "la",
  "del",
  "van",
  "von",
  "st",
  "san",
  "mc",
  "mac",
  "al",
  "el",
]);

/** What to call each person in a sentence: the first word of the name shown
 * elsewhere, or the whole name when two people share that word. Pass staff
 * whose display names `staffLabels` already told apart. */
export function shortNames(
  staff: readonly { readonly id: string; readonly display_name: string }[],
): ReadonlyMap<string, string> {
  const first = staff.map((e) => e.display_name.trim().split(/\s+/u)[0] ?? "");
  const uses = new Map<string, number>();
  for (const word of first) {
    const key = staffNameKey(word);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  return new Map(
    staff.map((e, i) => {
      const word = first[i]!;
      const normalized = word.replace(/\.+$/u, "").toLowerCase();
      // Comma-inverted names ("De La Cruz, Maria"), single-letter initials
      // ("J P Morgan"), honorifics, credentials, and surname prefixes don't
      // start with what people are called.
      const usable =
        !e.display_name.includes(",") &&
        ![...normalized].every((c) => c === ".") &&
        Array.from(normalized).length > 1 &&
        !/[.,]$/u.test(word) &&
        !SKIP_FIRST_TOKENS.has(normalized) &&
        uses.get(staffNameKey(word)) === 1;
      return [e.id, usable ? word : e.display_name];
    }),
  );
}
