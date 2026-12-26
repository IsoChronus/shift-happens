import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CopyPath } from "./components/CopyPath";
import { ModalDialog } from "./components/ModalDialog";
import { useAsyncQuery } from "./hooks/useCommandQuery";
import { useContentPlacement } from "./hooks/useContentPlacement";
import { useFileSave } from "./hooks/useFileSave";
import { useScheduleChanged } from "./hooks/useScheduleChanged";
import { panelProps, tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { announce, useAnnouncement } from "./lib/announce";
import type { AssignmentIndex } from "./lib/board";
import { hasPrimaryModifier } from "./lib/dialogFocus";
import { describeWarnings } from "./lib/errors";
import {
  cellText,
  chooseExportDestination,
  compactHeaders,
  exportHeaders,
  exportSchedule,
  previewCellTitle,
  previewExport,
  type ExportFile,
  type ExportFormat,
  type ExportSnapshot,
  type PagesChoice,
  type PagesPaper,
} from "./lib/exports";
import { formatFileSize, formatLocalTimestamp } from "./lib/fileDetails";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { readCommandResult, type Weekday } from "./lib/ipc";
import { localDateOrdinal, parseLocalDate } from "./lib/localDate";
import { PERIOD_WEEKS, type PeriodWeeks } from "./lib/periods";
import type { Schedule } from "./lib/schedules";
import { plural } from "./lib/text";
import {
  Confirmation as RecordConfirmation,
  HowItWorks,
} from "./RecordControls";
import {
  Diagnostics,
  Failure,
  ScheduleChanged,
  UnsavedNotesNotice,
} from "./schedule/OutputNotices";
import { PhoneCalendarPanel } from "./schedule/PhoneCalendarPanel";
import { PrintBar } from "./schedule/PrintBar";
import { PrintLayouts, type LayoutChoice } from "./schedule/PrintLayouts";
import { PrintPages } from "./schedule/PrintPages";

const formats: readonly {
  value: ExportFormat;
  title: string;
  detail: string;
  limit: string;
}[] = [
  {
    value: "xlsx",
    title: "Excel workbook (.xlsx)",
    detail:
      "Includes non-Latin text, print layout, AutoFilter, and a Notes sheet when notes exist.",
    limit: "100,000",
  },
  {
    value: "pdf",
    title: "PDF document (.pdf)",
    detail: "Supports Latin letters and common clinical punctuation.",
    limit: "10,000",
  },
];

interface ExportOptions {
  readonly format: ExportFormat;
  readonly staffCopy: boolean;
  readonly summary: boolean;
  readonly paper: PagesPaper;
}

function ExportSample({
  data,
  format,
}: {
  data: ExportSnapshot;
  format: ExportFormat;
}) {
  const pdf = format === "pdf";
  const headers = pdf ? compactHeaders : exportHeaders;
  const columns = headers
    .map((_, i) => i)
    .filter(
      (i) => !data.staff_copy || (pdf ? i < 9 : i < 16 && i !== 3 && i !== 4),
    );
  return (
    <div className="export-sample-card">
      <details className="export-sample" open>
        <summary>
          Sample rows ({data.rows.length} of {data.assignment_count} shifts)
        </summary>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {columns.map((i) => (
                  <th key={i}>{headers[i]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, n) => (
                <tr key={n}>
                  {columns.map((i) => (
                    <td key={i} title={previewCellTitle(r, headers[i])}>
                      {pdf ? r.compact[i] : cellText(r.cells[i])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {!data.staff_copy && !data.compact_manager && pdf && data.rows[0] && (
        <details className="export-sample">
          <summary>First shift · additional PDF details</summary>
          <dl className="facts">
            <div>
              <dt>Schedule notes</dt>
              <dd>{data.schedule_notes || "None"}</dd>
            </div>
            {exportHeaders.map((h, i) => (
              <div key={h}>
                <dt>{h}</dt>
                <dd title={previewCellTitle(data.rows[0], h)}>
                  {cellText(data.rows[0]?.cells[i]) || "—"}
                </dd>
              </div>
            ))}
            {data.rows[0].details.map((field) => (
              <div key={field.label}>
                <dt>{field.label}</dt>
                <dd title={previewCellTitle(data.rows[0], field)}>
                  {field.value || "—"}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

function ExportStudioPane({
  unsavedNotes,
  schedule,
  options,
  onOptionsChange,
  onReload,
  studioTabs,
  onClose,
  onBusyChange,
}: {
  unsavedNotes: number;
  schedule: Schedule;
  options: ExportOptions;
  onOptionsChange: (next: ExportOptions) => void;
  onReload: () => void;
  studioTabs: ReactNode;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { format, staffCopy, summary, paper } = options;
  const compactManager = !staffCopy && format === "pdf" && summary;
  const sample = useAsyncQuery(
    JSON.stringify([
      schedule.id,
      schedule.revision,
      format,
      staffCopy,
      compactManager,
      paper,
    ]),
    async () => {
      const result = await previewExport(
        schedule.id,
        format,
        staffCopy,
        compactManager,
        paper,
      );
      if ("error" in result) return { failure: result.error, snapshot: null };
      return { failure: null, snapshot: readCommandResult(result) };
    },
  );
  const save = useFileSave<ExportFile>("Export");
  const { busy, failure, file, confirmation, notice, warnings, clearResult } =
    save;
  const locked = busy || Boolean(confirmation);
  useEffect(() => {
    onBusyChange(locked);
    return () => onBusyChange(false);
  }, [locked, onBusyChange]);
  const exportButton = useRef<HTMLButtonElement>(null);
  const sampleFailure = sample.currentData?.failure;
  const currentSample = sample.currentData?.snapshot ?? null;
  const changed =
    useScheduleChanged(schedule, currentSample) ||
    failure?.code === "stale_revision";
  const preview = changed ? null : currentSample;
  const controlsDisabled = locked || changed;
  function start() {
    if (controlsDisabled || !preview) return;
    void save.start(
      () =>
        chooseExportDestination(
          format,
          preview.schedule_name,
          staffCopy ? "Staff" : compactManager ? "Manager summary" : "Manager",
        ),
      (path, token) =>
        exportSchedule(
          schedule.id,
          format,
          path,
          staffCopy,
          compactManager,
          preview.revision,
          token,
          paper,
        ),
    );
  }
  const label = (f: ExportFormat) => (f === "xlsx" ? "Excel" : "PDF");
  const pdfPages = preview?.pdf_pages;
  const info = pdfPages
    ? `${plural(pdfPages.roster + pdfPages.appendix, "page")} (${paper === "a4" ? "A4" : "Letter"}), ${staffCopy ? "Staff PDF" : compactManager ? "Manager summary" : "Manager PDF"}`
    : preview
      ? `${plural(preview.assignment_count, "shift")}, ${staffCopy ? "Staff copy" : "Manager detail"}`
      : "Excel (.xlsx) or PDF";
  useAnnouncement(
    sample.loading
      ? format === "pdf"
        ? "Counting PDF pages…"
        : "Loading preview…"
      : null,
  );
  useAnnouncement(
    pdfPages
      ? `${plural(pdfPages.roster + pdfPages.appendix, "page")}: roster ${pdfPages.roster}${staffCopy ? "" : `, ${compactManager ? "exceptions and notes" : "assignment details"} ${pdfPages.appendix}`}.`
      : null,
  );
  useAnnouncement(sample.error, "assertive");
  useAnnouncement(
    busy ? "Creating and checking the file… Keep this window open." : null,
  );
  const hasNotes =
    !!file?.diagnostics.length || !!file?.omitted_diagnostic_count;
  useAnnouncement(
    [notice, describeWarnings(warnings), hasNotes && "Review the notes below."]
      .filter(Boolean)
      .join(" "),
    "polite",
    file ?? notice,
  );
  return (
    <>
      <PrintBar
        back="Schedule"
        onBack={onClose}
        busy={locked}
        title="Excel & PDF"
        schedule={schedule}
        info={info}
        tabs={studioTabs}
      >
        <button
          ref={exportButton}
          type="button"
          className="btn btn-primary"
          aria-disabled={controlsDisabled || !preview}
          onClick={start}
        >
          {busy ? "Exporting…" : `Export as ${label(format)}…`}
        </button>
      </PrintBar>
      <div className="print-studio-grid">
        <aside
          className="print-studio-rail export-controls"
          aria-label="Export settings"
        >
          <div className="print-studio-rail-body">
            <div className="print-studio-group">
              <span className="out-config-label">Audience &amp; privacy</span>
              <div
                className="segmented print-studio-seg"
                role="group"
                aria-label="Export audience"
              >
                {[true, false].map((staff) => (
                  <button
                    key={String(staff)}
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={staffCopy === staff}
                    onClick={() => {
                      onOptionsChange({ ...options, staffCopy: staff });
                      clearResult();
                    }}
                  >
                    {staff ? "Staff copy" : "Manager detail"}
                  </button>
                ))}
              </div>
              <p className="fine-print">
                {staffCopy
                  ? "Includes names, shifts and scheduled hours. Omits notes, internal IDs and editing history."
                  : compactManager
                    ? "Includes every shift, plus schedule notes, shift notes and open, locked or edited shifts."
                    : format === "pdf"
                      ? "Includes schedule and shift notes, internal IDs and full assignment records."
                      : "Includes the schedule ID, shift notes, schedule notes, coverage and edit flags."}
              </p>
            </div>
            <div className="print-studio-group">
              <fieldset
                className="out-formats out-formats-rail"
                disabled={controlsDisabled}
              >
                <legend className="out-config-label">File format</legend>
                {formats.map((f) => (
                  <label key={f.value} className="out-format">
                    <input
                      type="radio"
                      name="studio-export-format"
                      value={f.value}
                      checked={format === f.value}
                      onChange={() => {
                        onOptionsChange({ ...options, format: f.value });
                        clearResult();
                      }}
                    />
                    <span>
                      <span className="out-format-title">{f.title}</span>
                      <span className="out-format-detail">
                        {f.detail} Up to{" "}
                        <span className="display">{f.limit}</span> rows.
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
            {format === "pdf" && (
              <div className="print-studio-group">
                <span className="out-config-label">Paper size</span>
                <div
                  className="segmented print-studio-seg"
                  role="group"
                  aria-label="PDF paper size"
                >
                  {(["letter", "a4"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={paper === option}
                      onClick={() => {
                        onOptionsChange({ ...options, paper: option });
                        clearResult();
                      }}
                    >
                      {option === "a4" ? "A4" : "Letter"}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!staffCopy && format === "pdf" && (
              <div className="print-studio-group">
                <span className="out-config-label">Manager PDF layout</span>
                <div
                  className="segmented print-studio-seg"
                  role="group"
                  aria-label="Manager PDF layout"
                >
                  {[true, false].map((compact) => (
                    <button
                      key={String(compact)}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={summary === compact}
                      onClick={() => {
                        onOptionsChange({ ...options, summary: compact });
                        clearResult();
                      }}
                    >
                      {compact ? "Compact summary" : "Full details"}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <HowItWorks label="About exported files">
              <p>
                Exported files aren&rsquo;t encrypted, so save them in a folder
                only authorized staff can access. Both formats support up to{" "}
                <span className="display">64</span> MB of text.
              </p>
              <p>
                Each export uses the schedule as it is right now. Paid hours use
                clock time with no daylight-saving adjustment.
              </p>
            </HowItWorks>
          </div>
        </aside>
        <div className="print-studio-canvas">
          <div className="export-studio-stage export-controls">
            {!staffCopy && <UnsavedNotesNotice count={unsavedNotes} />}
            {changed && !busy && <ScheduleChanged onReload={onReload} />}
            {busy && (
              <p className="status-line">
                Creating and checking the file… Keep this window open.
              </p>
            )}
            {notice && <p className="notice notice-info">{notice}</p>}
            {failure && !changed && (
              <Failure
                error={failure}
                onRetry={() => {
                  exportButton.current?.focus();
                  start();
                }}
              />
            )}
            {warnings.length > 0 && (
              <div className="notice notice-warn">
                {warnings.map((w, i) => (
                  <p key={i}>
                    {w.message}{" "}
                    <span className="literal">
                      {w.context.destination_path}
                    </span>
                  </p>
                ))}
              </div>
            )}
            {file && (
              <div className="out-result">
                <div className="cluster">
                  <h3>{label(file.format)} file saved</h3>
                  <CopyPath path={file.destination_path} />
                </div>
                <dl className="facts">
                  <dt>File</dt>
                  <dd className="literal">{file.destination_path}</dd>
                  <dt>Size</dt>
                  <dd>{formatFileSize(file.file_size_bytes)}</dd>
                  <dt>Shifts</dt>
                  <dd className="display">
                    {file.assignment_count.toLocaleString()}
                  </dd>
                  <dt>Saved</dt>
                  <dd>{formatLocalTimestamp(file.exported_at_utc)}</dd>
                </dl>
                <Diagnostics
                  values={file.diagnostics}
                  omitted={file.omitted_diagnostic_count}
                />
              </div>
            )}
            {sample.loading && (
              <p className="status-line">
                {format === "pdf" ? "Counting PDF pages…" : "Loading preview…"}
              </p>
            )}
            {sampleFailure && !changed && (
              <Failure error={sampleFailure} onRetry={sample.reload} />
            )}
            {sample.error && (
              <p className="notice notice-error">
                {sample.error}{" "}
                <button
                  className="btn"
                  onClick={(event) => {
                    focusNearestHeading(event);
                    sample.reload();
                  }}
                >
                  Retry
                </button>
              </p>
            )}
            {preview && <ExportSample data={preview} format={format} />}
          </div>
        </div>
      </div>
      {confirmation && !changed && (
        <RecordConfirmation
          title={`Replace this existing ${label(format)} file?`}
          confirmLabel={`Replace ${label(format)} file`}
          danger
          busy={busy}
          onConfirm={() => {
            if (preview) void save.confirm();
          }}
          onCancel={save.cancel}
        >
          <p>Schedule: {schedule.name}</p>
          <p className="literal">{confirmation.destination_path}</p>
          <p>
            This replaces the existing file once the new export passes its
            checks. If the file changes first, you&rsquo;ll be asked to pick it
            again.
          </p>
        </RecordConfirmation>
      )}
    </>
  );
}

/** The smallest number of weeks that shows the whole schedule. */
function wholeSchedule({ start_date, end_date }: Schedule): PeriodWeeks {
  const start = parseLocalDate(start_date);
  const end = parseLocalDate(end_date);
  const days =
    start.ok && end.ok
      ? localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1
      : 0;
  return PERIOD_WEEKS.find((weeks) => weeks * 7 >= days) ?? 6;
}

export type StudioTab =
  "wall" | "people" | "weekly" | "summary" | "export" | "phone";

type TopStudioTab = "print" | "summary" | "export" | "phone";
type PrintSubMode = "wall" | "people" | "weekly";

const TOP_TABS: readonly { id: TopStudioTab; label: string }[] = [
  { id: "print", label: "Print & wall" },
  { id: "summary", label: "Summary & log" },
  { id: "export", label: "Excel & PDF" },
  { id: "phone", label: "Phone calendar" },
];
const TOP_TAB_IDS = TOP_TABS.map((t) => t.id);

function initialTopTab(tab: StudioTab): TopStudioTab {
  if (tab === "summary" || tab === "export" || tab === "phone") return tab;
  return "print";
}

function initialPrintMode(tab: StudioTab): PrintSubMode {
  if (tab === "people" || tab === "weekly") return tab;
  return "wall";
}

/** Unified 4-tab Output Studio layered over the schedule: Print & wall
 * (Wall page, Each person, Weekly grid), Summary & log, Excel & PDF,
 * and Phone calendar. */
export function PrintDialog({
  unsavedNotes,
  schedule,
  roster,
  onReload,
  weekStart,
  initialTab = "wall",
  onClose,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  weekStart: Weekday;
  unsavedNotes: number;
  onReload: () => void;
  initialTab?: StudioTab | undefined;
  onClose: () => void;
}) {
  const [topTab, setTopTab] = useState<TopStudioTab>(() =>
    initialTopTab(initialTab),
  );
  const [printMode, setPrintMode] = useState<PrintSubMode>(() =>
    initialPrintMode(initialTab),
  );
  const [exportBusy, setExportBusy] = useState(false);
  const [exportOptions, setExportOptions] = useState<ExportOptions>({
    format: "xlsx",
    staffCopy: true,
    summary: true,
    paper: "letter",
  });
  const [choice, setChoice] = useState<PagesChoice>(() => ({
    kind: initialTab === "people" ? "people" : "wall",
    weeks: wholeSchedule(schedule),
    range: null,
    paper: "letter",
    week_start: weekStart,
    people: null,
  }));
  const [layout, setLayout] = useState<LayoutChoice>({
    mode: initialTab === "summary" ? "summary" : "wall_grid",
    size: "standard",
  });
  const save = useFileSave<ExportFile>("Export");
  const { busy: pagesBusy, confirmation } = save;
  const busy = pagesBusy || Boolean(confirmation) || exportBusy;
  const content = useRef<HTMLDivElement>(null);
  const printTriggerRef = useRef<(() => void) | null>(null);
  const phoneActionsRef = useRef<{
    saveIcs: () => void;
    printQr: () => void;
    canSave: boolean;
    canPrint: boolean;
  }>({ saveIcs: () => {}, printQr: () => {}, canSave: false, canPrint: false });
  const [phoneActionState, setPhoneActionState] = useState({
    canSave: false,
    canPrint: false,
  });

  useContentPlacement(content, (control) => {
    if (busy) return;
    flushSync(onClose);
    control.click();
  });

  function switchTopTab(next: TopStudioTab) {
    if (busy || next === topTab) return;
    save.clearResult();
    flushSync(() => {
      setTopTab(next);
      if (next === "summary") {
        setLayout((cur) => ({
          ...cur,
          mode: cur.mode === "details" ? "details" : "summary",
        }));
      } else if (next === "print" && printMode === "weekly") {
        setLayout((cur) => ({ ...cur, mode: "wall_grid" }));
      }
    });
  }

  function switchPrintMode(next: PrintSubMode) {
    if (busy || next === printMode) return;
    save.clearResult();
    flushSync(() => {
      setPrintMode(next);
      if (next === "wall" || next === "people") {
        setChoice((cur) => ({ ...cur, kind: next }));
      } else {
        setLayout((cur) => ({ ...cur, mode: "wall_grid" }));
      }
    });
  }

  const onTabKeyDown = useTablistKeys(TOP_TAB_IDS, topTab, switchTopTab);

  // Intercept Ctrl/Cmd+P inside Output Studio so fonts are ready on Wall/People
  // and dark file-export chrome never prints on the Excel & PDF tab.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        !hasPrimaryModifier(event) ||
        event.shiftKey ||
        event.key.toLowerCase() !== "p"
      )
        return;
      event.preventDefault();
      if (busy) return;
      if (topTab === "export") {
        announce(
          "Excel & PDF exports save to a file. Switch to Print & wall or Summary & log to print.",
        );
        return;
      }
      if (topTab === "print" && printMode !== "weekly") {
        printTriggerRef.current?.();
        return;
      }
      if (topTab === "phone") {
        if (phoneActionsRef.current.canPrint) phoneActionsRef.current.printQr();
        else announce("Select a staff member and shift to print a QR slip.");
        return;
      }
      window.print();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, topTab, printMode]);

  const studioTabs = (
    <div
      className="segmented studio-tabs"
      role="tablist"
      aria-label="Output format"
      onKeyDown={onTabKeyDown}
    >
      {TOP_TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          {...tabProps(topTab === t.id, `studio-tab-${t.id}`)}
          aria-controls="studio-tabpanel"
          disabled={busy}
          onClick={() => switchTopTab(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );

  const printModeSwitcher = (
    <div className="print-studio-group">
      <span className="out-config-label">Page layout</span>
      <div
        className="segmented print-studio-seg"
        role="group"
        aria-label="Print layout"
      >
        {(
          [
            ["wall", "Wall page"],
            ["people", "Each person"],
            ["weekly", "Weekly grid"],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            disabled={busy}
            aria-pressed={printMode === mode}
            onClick={() => switchPrintMode(mode)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <>
      <ModalDialog
        portal
        className="print-dialog print-page"
        aria-labelledby="print-title"
        closedby="closerequest"
        busy={busy}
        onClose={onClose}
      >
        <div
          ref={content}
          id="studio-tabpanel"
          className="print-page-content"
          {...panelProps(`studio-tab-${topTab}`)}
        >
          {topTab === "print" && printMode !== "weekly" ? (
            <PrintPages
              schedule={schedule}
              choice={choice}
              onChoose={(next) => {
                setChoice(next);
                if (next.kind !== printMode) setPrintMode(next.kind);
              }}
              save={save}
              studioTabs={studioTabs}
              modeSwitcher={printModeSwitcher}
              printRef={printTriggerRef}
              onReload={onReload}
              onClose={onClose}
            />
          ) : topTab === "export" ? (
            <ExportStudioPane
              schedule={schedule}
              unsavedNotes={unsavedNotes}
              options={exportOptions}
              onOptionsChange={setExportOptions}
              onReload={onReload}
              studioTabs={studioTabs}
              onClose={onClose}
              onBusyChange={setExportBusy}
            />
          ) : topTab === "phone" ? (
            <>
              <PrintBar
                back="Schedule"
                onBack={onClose}
                busy={busy}
                title="Phone calendar"
                schedule={schedule}
                info="Apple Calendar, Google & Outlook"
                tabs={studioTabs}
              >
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !phoneActionState.canPrint}
                  onClick={() => phoneActionsRef.current.printQr()}
                >
                  Print QR slip
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !phoneActionState.canSave}
                  onClick={() => phoneActionsRef.current.saveIcs()}
                >
                  {busy ? "Saving…" : "Save .ics…"}
                </button>
              </PrintBar>
              <PhoneCalendarPanel
                key={schedule.id + ":" + schedule.revision}
                schedule={schedule}
                roster={roster}
                onReload={onReload}
                onBusyChange={setExportBusy}
                actionsRef={phoneActionsRef}
                onActionsStateChange={setPhoneActionState}
              />
            </>
          ) : (
            <PrintLayouts
              schedule={schedule}
              weekStart={weekStart}
              unsavedNotes={unsavedNotes}
              onReload={onReload}
              choice={
                topTab === "print"
                  ? { ...layout, mode: "wall_grid" }
                  : {
                      ...layout,
                      mode: layout.mode === "details" ? "details" : "summary",
                    }
              }
              onChoose={(next) => setLayout(next)}
              pagesPaper={choice.paper}
              onPaper={(paper) => setChoice({ ...choice, paper })}
              back="Schedule"
              studioTabs={studioTabs}
              modeSwitcher={topTab === "print" ? printModeSwitcher : undefined}
              onBack={onClose}
            />
          )}
        </div>
      </ModalDialog>
      {confirmation && (
        <RecordConfirmation
          title="Replace this existing PDF file?"
          confirmLabel="Replace PDF file"
          danger
          busy={pagesBusy}
          onConfirm={() => void save.confirm()}
          onCancel={save.cancel}
        >
          <p>Schedule: {schedule.name}</p>
          <p className="literal">{confirmation.destination_path}</p>
          <p>
            This replaces the existing file once the new PDF passes its checks.
            If the file changes first, you&rsquo;ll be asked to pick it again.
          </p>
        </RecordConfirmation>
      )}
    </>
  );
}
