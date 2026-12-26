import { displayLocalDate } from "./localDate";

export const IMPORT_BYTE_LIMIT = 2_000_000;

export async function readImportFile(file: File) {
  const size = file.size;
  if (size > IMPORT_BYTE_LIMIT) throw new Error("Choose a file up to 2 MB.");
  try {
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength !== size) throw new Error();
    return bytes;
  } catch {
    throw new Error(
      "Couldn't read this file. If it changed since you chose it, choose it again.",
    );
  }
}

export async function readWorkbook(file: File) {
  return Array.from(new Uint8Array(await readImportFile(file)));
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

/** 24-hour clinical local timestamp: "Jan 5, 2026 1945". */
export function formatLocalTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const y = String(parsed.getFullYear()).padStart(4, "0");
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  const hh = String(parsed.getHours()).padStart(2, "0");
  const mm = String(parsed.getMinutes()).padStart(2, "0");
  return `${displayLocalDate(`${y}-${m}-${d}`)} ${hh}${mm}`;
}

export function fileNameText(value: string) {
  return [...value]
    .map((c) => (c < " " || '<>:"/\\|?*'.includes(c) ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}
/** Windows limits names in UTF-16 units. Keep each Unicode scalar intact. */
export function fileNameStem(text: string, limit: number) {
  // Windows checks device names before the first dot, even with an extension.
  const reserved =
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
  let name = reserved.test(text) ? "_" : "";
  for (const c of text) {
    if (name.length + c.length > limit) break;
    name += c;
  }
  return name.replace(/[. ]+$/, "") || "schedule";
}
