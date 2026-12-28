import { fileNameText, fileNameStem } from "./fileDetails";
import { save } from "@tauri-apps/plugin-dialog";
import { desktopInvoke, type Weekday } from "./ipc";
import type { PeriodWeeks } from "./periods";
import { timeOfDayCode, timeOfDayCodeTitle } from "./timeOfDay";

export type ExportFormat = "xlsx" | "pdf";
export type ExportCell =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "integer"; readonly value: number };
/** Mirrors `ExportDiagnosticCode` in `export_snapshot.rs`. */
type ExportDiagnosticCode =
  | "legacy_control_replaced"
  | "incomplete_employee_snapshot"
  | "unknown_assigned_employee";
export interface ExportDiagnostic {
  readonly code: ExportDiagnosticCode;
  readonly row: number | null;
  readonly field: string;
}
interface DetailField {
  readonly label: string;
  readonly value: string;
}
export interface ExportRow {
  readonly detail_key: string;
  readonly print_group?: number;
  readonly position_title?: string;
  readonly cells: readonly ExportCell[];
  readonly compact: readonly string[];
  readonly details: readonly DetailField[];
}
export interface ExportSnapshot {
  readonly compact_manager: boolean;
  readonly pdf_pages: { roster: number; appendix: number } | null;
  readonly assignment_count: number;
  readonly staff_copy: boolean;
  readonly schedule_id: string;
  readonly schedule_name: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly status: "draft" | "final";
  readonly archived_at: string | null;
  readonly revision: number;
  readonly exported_at_utc: string;
  readonly schedule_notes: string;
  readonly rows: readonly ExportRow[];
  readonly diagnostics: readonly ExportDiagnostic[];
  readonly omitted_diagnostic_count: number;
  readonly text_bytes: number;
  readonly xlsx_available: boolean;
}
export interface ExportFile {
  readonly format: ExportFormat;
  readonly destination_path: string;
  readonly file_size_bytes: number;
  readonly schedule_id: string;
  readonly captured_revision: number;
  readonly exported_at_utc: string;
  readonly assignment_count: number;
  readonly diagnostics: readonly ExportDiagnostic[];
  readonly omitted_diagnostic_count: number;
}
export const exportHeaders = [
  "Schedule date",
  "Operational day",
  "Holiday",
  "Holiday set",
  "Coverage",
  "Slot",
  "Position",
  "Shift",
  "Shift time",
  "Actual start",
  "Actual end",
  "Employee",
  "State",
  "Paid minutes",
  "Paid h:mm",
  "Lunch minutes",
  "Locked",
  "Source",
  "Manually edited",
  "Notes",
] as const;
export const compactHeaders = [
  "Date",
  "Day",
  "Holiday",
  "Slot",
  "Position",
  "Shift / time",
  "Actual time",
  "Employee / state",
  "Paid",
  "Flags",
] as const;
export const cellText = (cell: ExportCell | undefined) =>
  cell ? String(cell.value) : "";
/** The position and shift columns move between the full and compact tables. */
export function previewCellTitle(
  row: ExportRow | undefined,
  column: string | DetailField | undefined,
) {
  if (!row?.position_title) return;
  const heading =
    typeof column === "object" ? column.value && column.label : column;
  if (heading === "Position" || heading === "Position label")
    return row.position_title;
  // Some saved Midnight shifts use M for both the position and the template.
  if (
    (heading === "Shift" ||
      heading === "Shift / time" ||
      heading === "Shift label") &&
    row.position_title === timeOfDayCodeTitle.night &&
    cellText(row.cells[exportHeaders.indexOf("Shift")]) === timeOfDayCode.night
  )
    return row.position_title;
}
export type PrintLayoutMode = "wall_grid" | "summary" | "details";
export const buildPrintDto = (scheduleId: string, mode: PrintLayoutMode) =>
  desktopInvoke<ExportSnapshot>("build_print_dto", {
    request: {
      schedule_id: scheduleId,
      staff_copy: mode === "wall_grid",
      compact_manager: mode === "summary",
    },
  });
export type PagesPaper = "letter" | "a4";
export const previewExport = (
  schedule_id: string,
  preview_format: ExportFormat,
  staff_copy: boolean,
  compact_manager: boolean,
  paper: PagesPaper = "letter",
) =>
  desktopInvoke<ExportSnapshot>("build_print_dto", {
    request: {
      schedule_id,
      preview_format,
      staff_copy,
      compact_manager,
      paper,
    },
  });
export interface WeeklyGridPdfOptions {
  readonly week_start: Weekday;
  readonly size: "standard" | "large" | "fit";
}

export const exportSchedule = (
  scheduleId: string,
  format: ExportFormat,
  destinationPath: string | null,
  staffCopy: boolean,
  compactManager: boolean,
  expectedRevision: number,
  overwriteToken: string | null = null,
  paper: PagesPaper = "letter",
  options?: {
    readonly omitNotes?: boolean | undefined;
    readonly weeklyGrid?: WeeklyGridPdfOptions | undefined;
  },
) =>
  desktopInvoke<ExportFile>(
    format === "xlsx" ? "export_schedule_xlsx" : "export_schedule_pdf",
    {
      request: {
        schedule_id: scheduleId,
        staff_copy: staffCopy,
        compact_manager: compactManager,
        omit_notes: options?.omitNotes ?? false,
        expected_revision: expectedRevision,
        destination_path: destinationPath,
        overwrite_token: overwriteToken,
        paper,
        ...(options?.weeklyGrid ? { weekly_grid: options.weeklyGrid } : {}),
      },
    },
  );
/** Which pages to lay out: one for everyone, or a calendar for each person. */
export interface PagesChoice {
  readonly kind: "wall" | "people";
  readonly weeks: PeriodWeeks;
  /** Id of one of the listed ranges; null shows the likeliest one. */
  readonly range: string | null;
  readonly paper: PagesPaper;
  readonly week_start: Weekday;
  /** Null makes a page for everyone who has a shift on these days. */
  readonly people: readonly string[] | null;
}
/** One shape on a page, in points from the top left. A text's `y` is its
 * baseline, and `bold` is the width of the outline that thickens it. */
export type PrintMark =
  | {
      readonly kind: "fill";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly r: number;
      readonly gray: number;
    }
  | {
      readonly kind: "outline";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly r: number;
      readonly gray: number;
      readonly line: number;
      readonly dash: readonly number[];
    }
  | {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly size: number;
      readonly bold: number;
      readonly ink: "black" | "white";
      readonly text: string;
      readonly clip?: readonly [number, number, number, number] | null;
    };
export interface PrintPage {
  readonly label: string;
  readonly marks: readonly PrintMark[];
}
export interface PagesRange {
  readonly id: string;
  readonly label: string;
  /** Days of neighboring schedules the range reaches into. */
  readonly days_before: number;
  readonly days_after: number;
}
export interface PrintPages {
  readonly schedule_id: string;
  readonly schedule_name: string;
  readonly revision: number;
  readonly ranges: readonly PagesRange[];
  /** Index of the range these pages show. */
  readonly range: number;
  readonly people: readonly {
    readonly id: string;
    readonly name: string;
    readonly shifts: number;
  }[];
  readonly width: number;
  readonly height: number;
  readonly pages: readonly PrintPage[];
  /** Changes with anything on the pages, so a file matches its preview. */
  readonly digest: string;
}
export const buildPrintPages = (scheduleId: string, pages: PagesChoice) =>
  desktopInvoke<PrintPages>("build_print_pages", {
    request: { schedule_id: scheduleId, pages },
  });
/** Saves the pages in `preview`, or nothing if they would now differ. */
export const exportPages = (
  preview: PrintPages,
  pages: PagesChoice,
  destinationPath: string | null,
  overwriteToken: string | null,
) =>
  desktopInvoke<ExportFile>("export_schedule_pdf", {
    request: {
      schedule_id: preview.schedule_id,
      staff_copy: true,
      compact_manager: false,
      expected_revision: preview.revision,
      destination_path: destinationPath,
      overwrite_token: overwriteToken,
      pages,
      expected_digest: preview.digest,
    },
  });
/** Keep the contents and extension visible and well under Windows MAX_PATH. */
function exportFileName(
  format: ExportFormat,
  scheduleName: string,
  contents: string,
) {
  const suffix = ` - ${fileNameText(contents)}.${format}`;
  const stemLimit = Math.max(20, Math.min(100, 255 - suffix.length));
  return fileNameStem(fileNameText(scheduleName), stemLimit) + suffix;
}
export const chooseExportDestination = (
  format: ExportFormat,
  scheduleName: string,
  /** Who the file is for or what is in it, for the end of its name. */
  contents: string,
) =>
  save({
    title: `Save schedule as ${format === "xlsx" ? "Excel workbook" : "PDF"}`,
    defaultPath: exportFileName(format, scheduleName, contents),
    filters: [
      {
        name: format === "xlsx" ? "Excel workbook" : "PDF document",
        extensions: [format],
      },
    ],
  });

const LOCKED_COL = exportHeaders.indexOf("Locked");
const SOURCE_COL = exportHeaders.indexOf("Source");
const MANUAL_EDITED_COL = exportHeaders.indexOf("Manually edited");
const NOTES_COL = exportHeaders.indexOf("Notes");

/** Whether an export row carries manager annotations (notes, lock, or manual source/edit).
 * Reads the canonical `cells` columns populated by `src-tauri/src/export_snapshot/row.rs`. */
export function isAnnotatedExportRow(row: ExportRow): boolean {
  const locked = cellText(row.cells[LOCKED_COL]).trim();
  const source = cellText(row.cells[SOURCE_COL]).trim().toLowerCase();
  const edited = cellText(row.cells[MANUAL_EDITED_COL]).trim();
  const notes = cellText(row.cells[NOTES_COL]).trim();
  return (
    notes.length > 0 ||
    locked === "Yes" ||
    edited === "Yes" ||
    (source.length > 0 && source !== "generated")
  );
}

/** Counts shifts in a print snapshot that have notes, locks, or manual edits/sources. */
export function countAnnotatedRows(snapshot: ExportSnapshot): number {
  return snapshot.rows.filter(isAnnotatedExportRow).length;
}
