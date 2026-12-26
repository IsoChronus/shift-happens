/** Match the desktop's stable_text_order_key, including per-character case folding. */
export function textSearchKey(value: string) {
  return Array.from(value.normalize("NFC"), (c) => c.toLowerCase())
    .join("")
    .normalize("NFC");
}

/** Diacritic- and case-folded search key for UI staff/position filtering. */
export function foldSearchText(value: string) {
  return textSearchKey(
    value
      .normalize("NFD")
      .replace(/\p{Diacritic}+/gu, "")
      .normalize("NFC"),
  );
}

export function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "1 shift", "3 shifts"; pass `many` for irregular plurals. */
export function plural(count: number, one: string, many = one + "s") {
  return `${count} ${count === 1 ? one : many}`;
}

export const peopleCount = (count: number) => plural(count, "person", "people");

// HTML maxlength counts UTF-16 code units. Rust counts Unicode scalars after trimming.
const whitespace = /\p{White_Space}/u;
function trimmed(value: string) {
  // Scan only the edges. A trailing whitespace regex retries every position
  // inside a long run of spaces pasted between two words.
  let start = 0;
  let end = value.length;
  while (start < end && whitespace.test(value[start]!)) start++;
  while (end > start && whitespace.test(value[end - 1]!)) end--;
  return value.slice(start, end);
}

export function nameError(value: string, field: string) {
  const text = trimmed(value);
  if (!text) return field + " is required.";
  if (text.length > 240 || (text.length > 120 && Array.from(text).length > 120))
    return field + " must be 120 characters or fewer.";
  if (/[\p{Cc}\u2028\u2029]/u.test(text))
    return field + " cannot contain line breaks or control characters.";
  return "";
}

/** Matches text.rs, including CRLF pasted from Windows. */
export function normalizedNote(value: string | null) {
  return trimmed(value ?? "").replace(/\r\n?/g, "\n");
}

export function notesError(value: string | null) {
  const text = normalizedNote(value);
  if (/[^\P{Cc}\n\t]/u.test(text))
    return "Remove control characters from the note. Tabs and line breaks are allowed.";
  return text.length > 8000 ||
    (text.length > 4000 && Array.from(text).length > 4000)
    ? "Shorten notes to 4,000 characters."
    : "";
}
