import { ImportFilePicker } from "../components/ImportFilePicker";
import { useFileSave } from "../hooks/useFileSave";
import { useReviewPages } from "../hooks/useReviewPages";
import { guardWrite, useDialogDraft } from "../hooks/useWindowDraft";
import { Confirmation, DirtySwitchDialog } from "../RecordControls";
import {
  Fragment,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { CopyButton } from "../components/CopyPath";
import { ModalDialog } from "../components/ModalDialog";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  buildSafeCsv,
  chooseCsvDestination,
  downloadTextFallback,
  textExportWriter,
  type TextExportFile,
} from "../lib/calendarExport";
import { describeError } from "../lib/errors";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import {
  formatFileSize,
  IMPORT_BYTE_LIMIT,
  readImportFile,
  readWorkbook,
} from "../lib/fileDetails";
import { staffNameKey } from "../lib/staffLabels";
import { nameError, plural } from "../lib/text";
import { errorText } from "../lib/recordFeedback";
import { useAnnouncement } from "../lib/announce";

const headers = [
  "First name",
  "Last name",
  "Display name",
  "Employment type",
  "Holiday group",
];
const employmentTypes = ["Full-time", "Part-time", "PRN"];
const holidayGroups = ["None", "A", "B"];

// Keep an unrecognized or differently spelled source value visible until
// it is corrected. A select with no matching option shows its first item.
function importOptions(options: readonly string[], current: string) {
  const values =
    current && !options.includes(current) ? [current, ...options] : options;
  return values.map((value) => (
    <option key={value} value={value}>
      {value}
    </option>
  ));
}

interface Row {
  row: number;
  cells: string[];
  error: string | null;
  duplicate: boolean;
}
interface ImportPreview {
  rows: Row[];
  active_employees: number;
  scheduling_limit: number;
}

// The desktop omits blank rows. Keep spreadsheet row numbers stable when
// checking corrections or reopening the same source.
function reviewSheet(rows: Row[], edits: Record<number, string[]> = {}) {
  const sheet: string[][] = [headers];
  for (const row of rows) {
    while (sheet.length < row.row - 1) sheet.push([]);
    sheet.push(edits[row.row] ?? row.cells);
  }
  return sheet;
}

type Decision = "skip" | "add" | "";
type ReviewFilter = "all" | "add" | "matches" | "invalid" | "skipped";

function formatTypeAndGroup(cells: readonly string[]) {
  const empType = cells[3]?.trim() ?? "";
  const group = cells[4]?.trim() ?? "";
  if (!empType && !group) return "—";
  if (empType && !group) return `${empType} · None`;
  if (!empType && group) return `Group ${group}`;
  return `${empType} · ${group}`;
}

function decodeText(bytes: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      "This file isn't UTF-8 text. In Excel, save it as CSV UTF-8 or XLSX, then choose it again.",
    );
  }
}

// Files were measured before decoding. Pasted text needs a byte count only
// when three UTF-8 bytes per UTF-16 code unit could put it over the limit.
function parsePaste(text: string) {
  if (
    text.length > IMPORT_BYTE_LIMIT ||
    (text.length * 3 > IMPORT_BYTE_LIMIT &&
      new TextEncoder().encode(text).length > IMPORT_BYTE_LIMIT)
  )
    throw new Error("Use a roster up to 2 MB.");
  return parseSheet(text);
}

// Roster fields are single-line text. Respect quoted commas and doubled quotes
// while keeping the spreadsheet's original row numbers in any error.
function parseSheet(source: string) {
  const text = source.replace(/^\uFEFF/, "");
  // Excel can use a semicolon as the regional list separator. Detect it
  // from the fixed header so punctuation in a person's name has no effect.
  const header = text.split(/[\r\n]/, 1)[0] ?? "";
  const delimiter = header.includes("\t")
    ? "\t"
    : header.includes(";")
      ? ";"
      : ",";
  // Pasted cells hold quotation marks as typed: Excel adds its own only around
  // a cell with a tab or line break.
  const tabbed = delimiter === "\t";
  function parseLine(line: string, index: number) {
    const cells: string[] = [];
    // Show all unexpected values together so clearing the field is explicit.
    function endCell() {
      if (cells.length < headers.length) cells.push(value);
      else if (value.trim()) {
        if (cells.length === headers.length) cells.push(value);
        else cells[headers.length] += delimiter + value;
      }
    }
    let value = "",
      start = 0,
      quoted = false,
      closed = false;
    const invalid = () =>
      new Error(`Check quotation marks or line breaks on row ${index + 1}.`);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch !== '"') value += ch;
        else if (line[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (ch === delimiter) {
        endCell();
        value = "";
        start = i + 1;
        closed = false;
      } else if (ch === '"' && !value && !closed) quoted = true;
      else if (tabbed && closed) {
        // The cell goes on after its closing mark, as in "Bob" Smith, so the
        // marks are part of the text.
        value = line.slice(start).split("\t", 1)[0]!;
        i = start + value.length - 1;
        closed = false;
      } else if (closed || (ch === '"' && !tabbed)) throw invalid();
      else value += ch;
    }
    if (quoted) throw invalid();
    endCell();
    // Like XLSX, ignore empty columns after the last named header.
    if (index === 0) while (cells.at(-1)?.trim() === "") cells.pop();
    return cells;
  }

  // Excel can save many formatted empty rows below the list. Keep a blank
  // row only when data follows it and needs its original spreadsheet number.
  const content = new RegExp("[^\\s" + delimiter + "]");
  const rows: string[][] = [];
  let start = 0;
  let index = -1;
  for (let end = 0; end <= text.length; end++) {
    const ch = text[end];
    if (end < text.length && ch !== "\r" && ch !== "\n") continue;
    const line = text.slice(start, end);
    if (ch === "\r" && text[end + 1] === "\n") end++;
    start = end + 1;
    index++;
    if (!line || !content.test(line)) continue;
    const quoted = line.includes('"') ? parseLine(line, index) : undefined;
    if (quoted?.every((cell) => !cell.trim())) continue;
    if (index > 1000) throw new Error("Import up to 1,000 people at a time.");
    while (rows.length < index) rows.push([]);
    rows.push(quoted ?? parseLine(line, index));
  }
  return rows;
}

const ImportRow = memo(function ImportRow({
  row: r,
  busy,
  decision,
  label,
  editedCells,
  editing,
  matchSource,
  conflict,
  onToggleEdit,
  onEditCell,
  onRevertRow,
  onSkipInvalid,
  onRecheck,
  onDecide,
  setLabels,
}: {
  row: Row;
  busy: boolean;
  decision: Decision;
  label: string | undefined;
  editedCells: readonly string[] | undefined;
  editing: boolean;
  matchSource: string | undefined;
  conflict: string | undefined;
  onToggleEdit: (row: number) => void;
  onEditCell: (row: number, col: number, value: string) => void;
  onRevertRow: (row: number) => void;
  onSkipInvalid: (row: number) => void;
  onRecheck: () => void;
  onDecide: (row: number, choice: Decision, pressed: HTMLButtonElement) => void;
  setLabels: Dispatch<SetStateAction<Record<number, string>>>;
}) {
  useAnnouncement(conflict);
  const cells = editedCells ?? r.cells;
  const employmentType = cells[3]?.trim() ?? "";
  const holidayGroup = cells[4]?.trim() || "None";
  const showEditor = Boolean(r.error && (editing || editedCells));
  const fullName = `${cells[0]?.trim() ?? ""} ${cells[1]?.trim() ?? ""}`.trim();
  return (
    <Fragment>
      <tr className={r.error ? "is-roster-invalid" : undefined}>
        <th scope="row">{r.row}</th>
        <td>
          {r.error ? (
            <>
              <span>{fullName || "Missing name"}</span>
              {cells[2]?.trim() && <small>{cells[2]}</small>}
            </>
          ) : (
            <>
              {cells[0]} {cells[1]}
              {r.duplicate && decision === "add" ? (
                <label className="roster-inline-label">
                  Display name
                  <input
                    aria-label={`Display name for row ${r.row}`}
                    disabled={busy}
                    aria-invalid={!!conflict}
                    aria-describedby={
                      conflict ? "name-conflict-" + r.row : undefined
                    }
                    value={label ?? cells[2] ?? ""}
                    placeholder={cells[0] + " " + cells[1]}
                    onChange={(e) => {
                      const value = e.target.value;
                      setLabels((current) => ({ ...current, [r.row]: value }));
                    }}
                  />
                  {conflict && (
                    <small
                      className="field-error"
                      id={"name-conflict-" + r.row}
                    >
                      {conflict}
                    </small>
                  )}
                </label>
              ) : (
                <>
                  {cells[2]?.trim() && <small>{cells[2]}</small>}
                  {conflict && (
                    <small
                      className="field-error"
                      id={"name-conflict-" + r.row}
                    >
                      {conflict}
                    </small>
                  )}
                </>
              )}
            </>
          )}
        </td>
        <td>{formatTypeAndGroup(cells)}</td>
        <td>
          {r.error ? (
            <div className="roster-review-error">
              <span className="tag tag-danger">Invalid</span>
              <span role="note">{r.error}</span>
            </div>
          ) : r.duplicate ? (
            <div className="roster-review-match">
              <span className="tag tag-warn">Name match</span>
              <small className="muted">
                {matchSource ?? "Matches existing or earlier row"}
              </small>
            </div>
          ) : (
            <span className="tag tag-ok">New</span>
          )}
        </td>
        <td>
          {r.error ? (
            <div className="cluster" style={{ gap: 6 }}>
              {editedCells ? (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={busy}
                  onClick={() => onSkipInvalid(r.row)}
                >
                  Skip
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  aria-expanded={showEditor}
                  onClick={() => onToggleEdit(r.row)}
                >
                  {showEditor ? "Close" : "Fix"}
                </button>
              )}
              {!editedCells && !showEditor && (
                <span className="muted">Skipped</span>
              )}
            </div>
          ) : (
            <div
              className="segmented roster-row-seg"
              role="group"
              aria-label={`Action for row ${r.row}`}
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={decision === "add"}
                onClick={(e) => onDecide(r.row, "add", e.currentTarget)}
              >
                {r.duplicate ? "Add separately" : "Add"}
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={decision === "skip"}
                onClick={(e) => onDecide(r.row, "skip", e.currentTarget)}
              >
                Skip
              </button>
            </div>
          )}
        </td>
      </tr>
      {showEditor && (
        <tr className="roster-fix-row">
          <td colSpan={5}>
            <div
              className="roster-fix-panel"
              role="group"
              aria-label={`Fix invalid row ${r.row}`}
            >
              <div className="roster-fix-fields">
                <label>
                  First name
                  <input
                    disabled={busy}
                    value={cells[0] ?? ""}
                    onChange={(e) => onEditCell(r.row, 0, e.target.value)}
                  />
                </label>
                <label>
                  Last name
                  <input
                    disabled={busy}
                    value={cells[1] ?? ""}
                    onChange={(e) => onEditCell(r.row, 1, e.target.value)}
                  />
                </label>
                <label>
                  Display name
                  <input
                    disabled={busy}
                    placeholder="Optional"
                    value={cells[2] ?? ""}
                    onChange={(e) => onEditCell(r.row, 2, e.target.value)}
                  />
                </label>
                <label>
                  Employment type
                  <select
                    disabled={busy}
                    value={employmentType}
                    onChange={(e) => onEditCell(r.row, 3, e.target.value)}
                  >
                    <option value="">Type…</option>
                    {importOptions(employmentTypes, employmentType)}
                  </select>
                </label>
                <label>
                  Holiday group
                  <select
                    disabled={busy}
                    value={holidayGroup}
                    onChange={(e) => onEditCell(r.row, 4, e.target.value)}
                  >
                    {importOptions(holidayGroups, holidayGroup)}
                  </select>
                </label>
                {r.cells[5] !== undefined && (
                  <label>
                    Extra columns (clear to fix)
                    <input
                      disabled={busy}
                      value={cells[5] ?? ""}
                      onChange={(e) => onEditCell(r.row, 5, e.target.value)}
                    />
                  </label>
                )}
              </div>
              <div className="roster-fix-actions">
                <span className="fine-print">
                  {editedCells
                    ? "Re-validate to apply fixes, or Skip to leave this row out."
                    : "Edit the fields above, or Skip to leave this row out."}
                </span>
                <div className="cluster" style={{ gap: 6 }}>
                  {editedCells && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={onRecheck}
                      >
                        {busy ? "Checking…" : "Re-validate edits"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => onRevertRow(r.row)}
                      >
                        Revert
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    disabled={busy}
                    onClick={() => onSkipInvalid(r.row)}
                  >
                    Skip row
                  </button>
                </div>
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
});

const isNameMatch = (r: Row) => r.duplicate && !r.error;

function displayName(row: Row, label?: string) {
  return label?.trim() || row.cells[0]?.trim() + " " + row.cells[1]?.trim();
}

export function RosterImport({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (n: number) => void;
}) {
  const [inputMode, setInputMode] = useState<"file" | "paste">("file");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileHeaders, setFileHeaders] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [templateNotice, setTemplateNotice] = useState("");
  const templateSave = useFileSave<TextExportFile>("Export");
  const inFlightRef = useRef(false);
  const fileInspectSeq = useRef(0);
  const source = inputMode === "file" ? (file ?? "") : text;
  // Back to source keeps the review intact while a replacement is prepared.
  const [previous, setPrevious] = useState<{
    source: File | string;
    data: ImportPreview;
    corrected: boolean;
  } | null>(null);
  const [atSource, setAtSource] = useState(true);
  const [replacing, setReplacing] = useState(false);
  const review = atSource ? null : previous?.data;
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [page, setPage] = useState(0);
  function selectFilter(next: ReviewFilter) {
    setFilter(next);
    setPage(0);
  }
  const rows = review?.rows;
  const [choices, setChoices] = useState<Record<number, Decision>>({});
  const [labels, setLabels] = useState<Record<number, string>>({});
  const [rowEdits, setRowEdits] = useState<Record<number, string[]>>({});
  const [openFixRows, setOpenFixRows] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const hasInlineFixes = Object.keys(rowEdits).length > 0;
  const edited =
    previous?.corrected ||
    hasInlineFixes ||
    Object.keys(choices).length > 0 ||
    Object.keys(labels).length > 0;
  const recover = edited && previous?.source !== source ? previous : null;
  const subject = "the roster import";
  const { requestClose, confirmation } = useDialogDraft(
    !!text.trim() || !!file || !!rows || edited,
    subject,
    onClose,
  );
  const detectedColumns = useMemo(() => {
    if (inputMode === "file") return fileHeaders;
    if (!text.trim()) return null;
    try {
      const parsed = parsePaste(text.split(/[\r\n]/, 1)[0] ?? "");
      return parsed[0] ?? null;
    } catch {
      return null;
    }
  }, [inputMode, fileHeaders, text]);

  function inspectFileHeaders(nextFile: File | null) {
    const seq = ++fileInspectSeq.current;
    setFileHeaders(null);
    if (!nextFile || /\.(xlsx)$/i.test(nextFile.name)) return;
    void nextFile
      .slice(0, 4096)
      .text()
      .then((chunk) => {
        if (seq !== fileInspectSeq.current) return;
        const firstLine = chunk.split(/[\r\n]/, 1)[0] ?? "";
        if (!firstLine.trim()) return;
        try {
          const parsed = parseSheet(firstLine);
          setFileHeaders(parsed[0] ?? null);
        } catch {
          setFileHeaders(null);
        }
      })
      .catch(() => {
        if (seq === fileInspectSeq.current) setFileHeaders(null);
      });
  }

  async function downloadTemplate() {
    if (busy || templateSave.busy) return;
    setTemplateNotice("");
    const filename = "shift-happens-employees.csv";
    const build = () => buildSafeCsv(headers, []);
    if (await downloadTextFallback(filename, build, "text/csv;charset=utf-8")) {
      setTemplateNotice(`Downloaded ${filename}.`);
      return;
    }
    await templateSave.start(
      () => chooseCsvDestination(filename),
      textExportWriter("export_report_csv", build),
    );
  }
  const onEditCell = useCallback(
    (rowNum: number, col: number, value: string) => {
      setRowEdits((prev) => {
        const base = prev[rowNum] ?? rows?.find((r) => r.row === rowNum)?.cells;
        const next = [...(base ?? [])];
        while (next.length <= col) next.push("");
        next[col] = value;
        return { ...prev, [rowNum]: next };
      });
    },
    [rows],
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  const tableBody = useRef<HTMLTableSectionElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const decision = (r: Row): Decision =>
    choices[r.row] ?? (r.error ? "skip" : r.duplicate ? "" : "add");
  const selected = rows?.filter((r) => decision(r) === "add") ?? [];
  const nameMatches = rows?.filter(isNameMatch) ?? [];
  const invalidRows = rows?.filter((r) => !!r.error) ?? [];
  const skippedRows =
    rows?.filter((r) => !r.error && decision(r) === "skip") ?? [];
  const matchSources = useMemo(() => {
    const out = new Map<number, string>();
    if (!rows) return out;
    const seenFull = new Map<string, number>();
    const seenDisplay = new Map<string, number>();
    const byRow = new Map<number, Row>();
    for (const r of rows) {
      if (r.error) continue;
      byRow.set(r.row, r);
      const firstKey = staffNameKey(r.cells[0] ?? "");
      const lastKey = staffNameKey(r.cells[1] ?? "");
      const fullKey = `${firstKey}\n${lastKey}`;
      const disp = displayName(r, r.cells[2]);
      const dispKey = staffNameKey(disp);
      if (r.duplicate) {
        const earlier = seenFull.get(fullKey) ?? seenDisplay.get(dispKey);
        if (earlier !== undefined) {
          const prev = byRow.get(earlier);
          const prevName = prev ? displayName(prev, prev.cells[2]) : disp;
          out.set(r.row, `Matches row ${earlier} (“${prevName}”)`);
        } else {
          out.set(r.row, `Matches existing staff (“${disp}”)`);
        }
      }
      if (!seenFull.has(fullKey)) seenFull.set(fullKey, r.row);
      if (!seenDisplay.has(dispKey)) seenDisplay.set(dispKey, r.row);
    }
    return out;
  }, [rows]);
  const toggleFixRow = useCallback((rowNum: number) => {
    setOpenFixRows((prev) => {
      const next = new Set(prev);
      if (next.has(rowNum)) next.delete(rowNum);
      else next.add(rowNum);
      return next;
    });
  }, []);
  const revertRow = useCallback((rowNum: number) => {
    setRowEdits((prev) => {
      if (!(rowNum in prev)) return prev;
      const next = { ...prev };
      delete next[rowNum];
      return next;
    });
  }, []);
  const skipInvalidRow = useCallback((rowNum: number) => {
    setRowEdits((prev) => {
      if (!(rowNum in prev)) return prev;
      const next = { ...prev };
      delete next[rowNum];
      return next;
    });
    setOpenFixRows((prev) => {
      if (!prev.has(rowNum)) return prev;
      const next = new Set(prev);
      next.delete(rowNum);
      return next;
    });
  }, []);
  const filteredRows =
    rows?.filter((r) => {
      if (filter === "add") return decision(r) === "add";
      if (filter === "matches") return isNameMatch(r);
      if (filter === "invalid") return !!r.error;
      if (filter === "skipped") return !r.error && decision(r) === "skip";
      return true;
    }) ?? [];
  const pages = useReviewPages(filteredRows, page, setPage, "rows", busy);
  const projected = (review?.active_employees ?? 0) + selected.length;
  const undecidedCount = rows?.filter((r) => !decision(r)).length ?? 0;
  const undecided = undecidedCount > 0;
  // Validate duplicate display names symmetrically across all selected rows.
  const conflicts = new Map<number, string>();
  const selectedByName = new Map<string, number[]>();
  for (const r of selected) {
    const editedLabel = labels[r.row];
    const name = displayName(r, editedLabel ?? r.cells[2]);
    if (editedLabel !== undefined) {
      const nameErr = nameError(name, "Display name");
      if (nameErr) {
        conflicts.set(r.row, nameErr);
        continue;
      }
    }
    const key = staffNameKey(name);
    const group = selectedByName.get(key) ?? [];
    group.push(r.row);
    selectedByName.set(key, group);
  }
  for (const group of selectedByName.values()) {
    if (group.length <= 1) continue;
    for (const rowNum of group) {
      if (conflicts.has(rowNum)) continue;
      const others = group
        .filter((n) => n !== rowNum)
        .map((n) => `row ${n}`)
        .join(", ");
      conflicts.set(
        rowNum,
        `Conflicts with ${others}. Change the display name or skip one of the rows.`,
      );
    }
  }
  const canImport =
    selected.length > 0 &&
    !undecided &&
    !hasInlineFixes &&
    conflicts.size === 0 &&
    !busy;
  const summary = rows
    ? `${selected.length} to add · ${skippedRows.length} skipped · ${invalidRows.length} invalid${conflicts.size > 0 ? " · Resolve display name errors to continue" : ""}${undecided ? ` · Decide ${plural(undecidedCount, "name match")} to continue` : ""}`
    : "";
  const overLimit =
    review && projected > review.scheduling_limit
      ? `This selection would bring active staff to ${projected.toLocaleString()}. Schedule generation requires ${review.scheduling_limit.toLocaleString()} or fewer. Skip rows or deactivate profiles before generating a schedule.`
      : "";
  useAnnouncement(summary);
  useAnnouncement(overLimit, "assertive");
  useAnnouncement(error, "assertive");
  const decide = useCallback(
    (row: number, choice: Decision, pressed: HTMLButtonElement) => {
      const at = pressed.closest("tr")?.sectionRowIndex ?? 0;
      setChoices((current) => ({ ...current, [row]: choice }));
      // Under "To add" and "Skipped" the row leaves the list. Focus moves to
      // the same choice in the row now in its place, or the one before it.
      focusAfterRender(() => {
        const shown = tableBody.current?.rows;
        const next = shown?.[Math.min(at, shown.length - 1)];
        return (
          next?.querySelector<HTMLElement>("button[aria-pressed='false']") ??
          filters.current?.querySelector<HTMLElement>(
            "button[aria-pressed='true']",
          )
        );
      }, true);
    },
    [focusAfterRender],
  );
  function resolveAllMatches(choice: Decision) {
    setChoices((current) => {
      const next = { ...current };
      for (const r of rows ?? []) if (isNameMatch(r)) next[r.row] = choice;
      return next;
    });
  }
  async function preview(input: File | string, recheck = false) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      const prior = previous?.source === input ? previous : null;
      const request = prior
        ? { rows: reviewSheet(prior.data.rows, recheck ? rowEdits : undefined) }
        : typeof input === "string"
          ? { rows: parsePaste(input) }
          : /\.xlsx$/i.test(input.name)
            ? { workbook: await readWorkbook(input) }
            : { rows: parseSheet(decodeText(await readImportFile(input))) };
      const data = readCommandResult(
        await desktopInvoke<ImportPreview>("preview_employee_import", {
          request,
        }),
      );
      // Recheck the old rows against today's staff. An ordinary Add can never
      // authorize a new duplicate, and a replacement starts with no approvals.
      const keptChoices: Record<number, Decision> = {};
      const keptLabels: Record<number, string> = {};
      let resetFilter = !prior || recheck;
      if (prior) {
        const original = new Map(prior.data.rows.map((r) => [r.row, r]));
        for (const row of data.rows) {
          const before = original.get(row.row);
          if (
            before?.duplicate !== row.duplicate ||
            before?.error !== row.error
          )
            resetFilter = true;
          if (!before || before.error || row.error) continue;
          const choice = choices[row.row];
          if (
            choice === "skip" ||
            (choice && row.duplicate === before.duplicate)
          )
            keptChoices[row.row] = choice;
          const label = labels[row.row];
          if (row.duplicate && label !== undefined) keptLabels[row.row] = label;
        }
      }
      setChoices(keptChoices);
      setLabels(keptLabels);
      if (resetFilter) selectFilter("all");
      if (!prior || recheck) {
        setRowEdits({});
        setOpenFixRows(new Set());
      }
      setPrevious({
        source: input,
        data,
        corrected: recheck || !!prior?.corrected,
      });
      setAtSource(false);
      focusAfterRender(() => heading.current, true);
    } catch (e) {
      setError(errorText(e));
      focusAfterRender(
        () =>
          recheck || input !== source ? heading.current : previewButton.current,
        true,
      );
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }
  async function commit() {
    if (!canImport || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      const request = selected.map((r) => ({
        cells:
          labels[r.row] === undefined
            ? r.cells
            : r.cells.map((cell, i) => (i === 2 ? labels[r.row]! : cell)),
        allow_duplicate: r.duplicate && choices[r.row] === "add",
      }));
      onSaved(
        readCommandResult(
          await guardWrite(subject, () =>
            desktopInvoke<number>("create_employee_batch", { request }),
          ),
        ),
      );
    } catch (e) {
      setError(errorText(e));
      focusAfterRender(() => importButton.current, true);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }
  return (
    <ModalDialog
      closedby="closerequest"
      className="dialog roster-import"
      aria-labelledby="import-title"
      busy={busy}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      {replacing && (
        <DirtySwitchDialog
          subject="the previous roster review"
          onCancel={() => setReplacing(false)}
          onDiscard={() => {
            setReplacing(false);
            void preview(source);
          }}
        />
      )}
      {templateSave.confirmation && (
        <Confirmation
          title="Replace existing CSV template?"
          confirmLabel="Replace file"
          danger
          busy={templateSave.busy}
          onCancel={templateSave.cancel}
          onConfirm={() => void templateSave.confirm()}
        >
          <p>
            A file already exists at{" "}
            <span className="literal">
              {templateSave.confirmation.destination_path}
            </span>
            . Replace it with the blank roster template?
          </p>
        </Confirmation>
      )}
      <div className="roster-import-head">
        <h2 id="import-title" ref={heading} tabIndex={-1}>
          {rows ? "Review people" : "Import roster"}
        </h2>
      </div>
      {rows ? (
        <>
          <p className="field-help" style={{ margin: 0 }}>
            New people start with the usual hours for their employment type.
            Nobody already in the list is changed.
          </p>
          <div className="roster-review-bar">
            <div
              ref={filters}
              className="segmented"
              role="group"
              aria-label="Filter reviewed rows"
            >
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => selectFilter("all")}
              >
                All ({rows.length})
              </button>
              {(selected.length > 0 || filter === "add") && (
                <button
                  type="button"
                  aria-pressed={filter === "add"}
                  onClick={() => selectFilter("add")}
                >
                  To add ({selected.length})
                </button>
              )}
              {(nameMatches.length > 0 || filter === "matches") && (
                <button
                  type="button"
                  aria-pressed={filter === "matches"}
                  onClick={() => selectFilter("matches")}
                >
                  Matches ({nameMatches.length})
                </button>
              )}
              {(invalidRows.length > 0 || filter === "invalid") && (
                <button
                  type="button"
                  aria-pressed={filter === "invalid"}
                  onClick={() => selectFilter("invalid")}
                >
                  Invalid ({invalidRows.length})
                </button>
              )}
              {(skippedRows.length > 0 || filter === "skipped") && (
                <button
                  type="button"
                  aria-pressed={filter === "skipped"}
                  onClick={() => selectFilter("skipped")}
                >
                  Skipped ({skippedRows.length})
                </button>
              )}
            </div>
            {nameMatches.length > 0 && (
              <div className="cluster" style={{ gap: 6 }}>
                <span className="fine-print">Matches:</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => resolveAllMatches("skip")}
                >
                  Skip all
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => resolveAllMatches("add")}
                >
                  Add all separately
                </button>
              </div>
            )}
          </div>
          {pages.top}
          <div className="table-wrap import-scroll" key={filter + pages.page}>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Person</th>
                  <th scope="col">Type / group</th>
                  <th scope="col">Review</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody ref={tableBody}>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted">
                      No rows match this filter.
                    </td>
                  </tr>
                ) : (
                  pages.visible.map((r) => (
                    <ImportRow
                      key={r.row}
                      row={r}
                      busy={busy}
                      decision={decision(r)}
                      label={labels[r.row]}
                      editedCells={rowEdits[r.row]}
                      editing={openFixRows.has(r.row)}
                      matchSource={matchSources.get(r.row)}
                      conflict={conflicts.get(r.row)}
                      onToggleEdit={toggleFixRow}
                      onEditCell={onEditCell}
                      onRevertRow={revertRow}
                      onSkipInvalid={skipInvalidRow}
                      onRecheck={() => {
                        if (previous) void preview(previous.source, true);
                      }}
                      setLabels={setLabels}
                      onDecide={decide}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
          {pages.bottom}
          <p className="summary-line">{summary}</p>
          {overLimit && <p className="notice notice-warn">{overLimit}</p>}
        </>
      ) : (
        <>
          <p className="field-help" style={{ margin: 0 }}>
            Upload an Excel (.xlsx), CSV, or TSV file, or paste cells with the 5
            template headers (up to 1,000 people, 2 MB).
          </p>
          {edited && (
            <p className="field-help">
              {recover
                ? "Previewing a different roster replaces your corrections and choices."
                : "Preview this source again to keep your corrections and review choices."}
            </p>
          )}
          <div className="roster-template-bar">
            <div
              className="segmented"
              role="group"
              aria-label="Roster source method"
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={inputMode === "file"}
                onClick={() => {
                  setInputMode("file");
                  setText("");
                  setError("");
                }}
              >
                Upload file
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={inputMode === "paste"}
                onClick={() => {
                  setInputMode("paste");
                  setFile(null);
                  inspectFileHeaders(null);
                  setError("");
                }}
              >
                Paste cells
              </button>
            </div>
            <div className="cluster">
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || templateSave.busy}
                onClick={() => void downloadTemplate()}
              >
                {templateSave.busy ? "Saving…" : "Download CSV template"}
              </button>
              <CopyButton
                text={headers.join("\t")}
                label="Copy headers"
                copied="Headers copied"
              />
            </div>
          </div>
          {(templateNotice ||
            templateSave.file ||
            templateSave.notice ||
            templateSave.failure) && (
            <p
              className={`notice ${templateSave.failure ? "notice-error" : templateSave.file || templateNotice ? "notice-success" : ""}`}
            >
              {templateSave.failure
                ? describeError(templateSave.failure)
                : templateSave.file
                  ? `Saved template to ${templateSave.file.destination_path}`
                  : templateNotice || templateSave.notice}
            </p>
          )}
          {detectedColumns && (
            <div className="roster-col-map" aria-label="Detected columns">
              {headers.map((h, idx) => {
                const found = detectedColumns[idx]?.trim();
                const optional = h === "Holiday group";
                const matched =
                  found && found.toLowerCase() === h.toLowerCase();
                return (
                  <span
                    key={h}
                    className={`tag ${
                      found || !optional
                        ? matched
                          ? "tag-ok"
                          : found
                            ? "tag-warn"
                            : "tag-danger"
                        : "tag-muted"
                    }`}
                  >
                    {idx + 1}. {h}
                    {optional && " (optional)"}
                    {found && !matched ? ` (“${found}”)` : ""}
                  </span>
                );
              })}
            </div>
          )}
          {inputMode === "file" ? (
            file ? (
              <div className="roster-file-card">
                <div className="cluster">
                  <strong>{file.name}</strong>
                  <span className="display roster-file-meta">
                    {file.size > IMPORT_BYTE_LIMIT
                      ? `${file.size.toLocaleString()} bytes`
                      : formatFileSize(file.size)}
                  </span>
                  {/\.xlsx$/i.test(file.name) && (
                    <span className="tag tag-info">
                      Excel workbook (.xlsx) · first visible sheet validated on
                      preview
                    </span>
                  )}
                </div>
                <button
                  className="btn btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setFile(null);
                    inspectFileHeaders(null);
                    setError("");
                    focusAfterRender(() => fileInput.current);
                  }}
                >
                  Choose another file
                </button>
              </div>
            ) : (
              <ImportFilePicker
                ref={fileInput}
                accept=".xlsx,.csv,.tsv"
                maxBytes={IMPORT_BYTE_LIMIT}
                label="Drop a spreadsheet here, or click to browse"
                help="Accepts .xlsx, .csv, or .tsv · Types: Full-time, Part-time, PRN · Groups: A, B, None"
                busy={busy}
                onFile={(nextFile) => {
                  setFile(nextFile);
                  setText("");
                  inspectFileHeaders(nextFile);
                  setError("");
                  focusAfterRender(() => previewButton.current, true);
                }}
              />
            )
          ) : (
            <label>
              Paste spreadsheet cells (with header row · Types: Full-time,
              Part-time, PRN · Groups: A, B, None)
              <textarea
                disabled={busy}
                value={text}
                rows={6}
                placeholder={headers.join(",")}
                onChange={(e) => {
                  setText(e.target.value);
                  setError("");
                }}
              />
            </label>
          )}
        </>
      )}
      {error && <p className="notice notice-error">{error}</p>}
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={requestClose}
        >
          Cancel
        </button>
        {rows ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setAtSource(true);
                setError("");
                focusAfterRender(() => heading.current);
              }}
            >
              Back to source
            </button>
            {hasInlineFixes && previous && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void preview(previous.source, true)}
              >
                {busy ? "Checking…" : "Re-validate edits"}
              </button>
            )}
            <button
              ref={importButton}
              type="button"
              className={hasInlineFixes ? "btn" : "btn btn-primary"}
              disabled={!canImport}
              onClick={() => void commit()}
            >
              {busy && !hasInlineFixes
                ? "Importing…"
                : `Import ${selected.length} ${selected.length === 1 ? "person" : "people"}`}
            </button>
          </>
        ) : (
          <>
            {recover && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void preview(recover.source)}
              >
                Return to previous review
              </button>
            )}
            <button
              ref={previewButton}
              type="button"
              className="btn btn-primary"
              disabled={busy || (!text.trim() && !file)}
              onClick={() => {
                if (recover) setReplacing(true);
                else void preview(source);
              }}
            >
              {busy ? "Reading…" : "Preview roster"}
            </button>
          </>
        )}
      </div>
    </ModalDialog>
  );
}
