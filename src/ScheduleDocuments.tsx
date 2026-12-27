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
  exportHeaders,
  exportSchedule,
  previewCellTitle,
  previewExport,
  type ExportFile,
  type ExportSnapshot,
  type PagesChoice,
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

interface ExportOptions {
  readonly staffCopy: boolean;
}

function ExportSample({ data }: { data: ExportSnapshot }) {
  const headers = exportHeaders;
  const columns = headers
    .map((_, i) => i)
    .filter((i) => !data.staff_copy || (i < 16 && i !== 3 && i !== 4));
  const includedColumnNames = columns.map((i) => headers[i]).filter(Boolean);
  return (
    <div className="export-sample-card">
      <div className="export-sample-head">
        <strong>
          Preview rows ({data.rows.length} of {data.assignment_count} shifts)
        </strong>
        <span className="fine-print">
          {includedColumnNames.length} columns:{" "}
          {includedColumnNames.slice(0, 6).join(", ")}
          {includedColumnNames.length > 6
            ? ` + ${includedColumnNames.length - 6} more`
            : ""}
          {!data.staff_copy && data.schedule_notes
            ? " · Includes schedule notes"
            : ""}
        </span>
      </div>
      <div className="table-wrap export-sample-table">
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
                    {cellText(r.cells[i])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
  const { staffCopy } = options;
  const sample = useAsyncQuery(
    JSON.stringify([schedule.id, schedule.revision, "xlsx", staffCopy]),
    async () => {
      const result = await previewExport(
        schedule.id,
        "xlsx",
        staffCopy,
        false,
        "letter",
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
          "xlsx",
          preview.schedule_name,
          staffCopy ? "Staff" : "Manager",
        ),
      (path, token) =>
        exportSchedule(
          schedule.id,
          "xlsx",
          path,
          staffCopy,
          false,
          preview.revision,
          token,
          "letter",
        ),
    );
  }
  const info = preview
    ? `${plural(preview.assignment_count, "shift")}, ${staffCopy ? "Staff copy" : "Manager detail"}`
    : "Excel workbook (.xlsx)";
  useAnnouncement(sample.loading ? "Loading preview…" : null);
  useAnnouncement(sample.error, "assertive");
  useAnnouncement(
    busy ? "Creating and checking the file… Keep this window open." : null,
  );
  useAnnouncement(
    [notice, describeWarnings(warnings)].filter(Boolean).join(" "),
    "polite",
    file ?? notice,
  );
  return (
    <>
      <PrintBar
        back="Schedule"
        onBack={onClose}
        busy={locked}
        title="Excel workbook"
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
          {busy ? "Exporting…" : "Export as Excel…"}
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
                      onOptionsChange({ staffCopy: staff });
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
                  : "Includes the schedule ID, shift notes, schedule notes, coverage and edit flags."}
              </p>
            </div>
            <div className="print-studio-group">
              <span className="out-config-label">Workbook format</span>
              <p className="fine-print">
                Excel workbook (.xlsx) with AutoFilter, print layout, non-Latin
                text, and a Notes sheet when notes exist. Up to{" "}
                <span className="display">100,000</span> rows. Need a PDF? Use
                the <strong>Print &amp; PDF</strong> tab.
              </p>
            </div>
            <HowItWorks label="About exported files">
              <p>
                Exported files aren&rsquo;t encrypted, so save them in a folder
                only authorized staff can access. Workbooks support up to{" "}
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
            <div className="print-studio-notices">
              {!staffCopy && <UnsavedNotesNotice count={unsavedNotes} />}
              {changed && !busy && (
                <ScheduleChanged onReload={onReload} busy={locked} />
              )}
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
                    <h3>Excel file saved</h3>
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
                    announceKey={file}
                  />
                </div>
              )}
            </div>
            {sample.loading && <p className="status-line">Loading preview…</p>}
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
            {preview && <ExportSample data={preview} />}
          </div>
        </div>
      </div>
      {confirmation && (
        <RecordConfirmation
          title="Replace this existing Excel file?"
          confirmLabel="Replace Excel file"
          danger
          busy={busy}
          confirmDisabled={changed}
          onConfirm={() => {
            if (preview && !changed) void save.confirm();
          }}
          onCancel={save.cancel}
        >
          {changed && (
            <p className="notice notice-error">
              The schedule changed while this dialog was open. Cancel and reload
              the schedule before exporting.
            </p>
          )}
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

type TopStudioTab = "print" | "export" | "phone";
type PrintSubMode = "wall" | "people" | "weekly" | "log";

const TOP_TABS: readonly { id: TopStudioTab; label: string }[] = [
  { id: "print", label: "Print & PDF" },
  { id: "export", label: "Excel workbook" },
  { id: "phone", label: "Phone calendar" },
];
const TOP_TAB_IDS = TOP_TABS.map((t) => t.id);

function initialTopTab(tab: StudioTab): TopStudioTab {
  if (tab === "export" || tab === "phone") return tab;
  return "print";
}

function initialPrintMode(tab: StudioTab): PrintSubMode {
  if (tab === "people" || tab === "weekly") return tab;
  if (tab === "summary") return "log";
  return "wall";
}

/** Unified 3-tab Output Studio layered over the schedule:
 * Print & PDF (Wall calendar, Each person, Weekly grid, Shift log — each with Print & Save PDF),
 * Excel workbook (.xlsx), and Phone calendar (.ics & QR). */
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
    staffCopy: true,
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
    });
  }

  function switchPrintMode(next: PrintSubMode) {
    if (busy || next === printMode) return;
    save.clearResult();
    flushSync(() => {
      setPrintMode(next);
      if (next === "wall" || next === "people") {
        setChoice((cur) => ({ ...cur, kind: next }));
      } else if (next === "weekly") {
        setLayout((cur) => ({ ...cur, mode: "wall_grid" }));
      } else {
        setLayout((cur) => ({
          ...cur,
          mode: cur.mode === "details" ? "details" : "summary",
        }));
      }
    });
  }

  const onTabKeyDown = useTablistKeys(TOP_TAB_IDS, topTab, switchTopTab);

  // Intercept Ctrl/Cmd+P inside Output Studio so fonts are ready on Wall/People
  // and dark file-export chrome never prints on the Excel tab.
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
          "Excel workbook exports save to a file. Switch to Print & PDF to print.",
        );
        return;
      }
      if (
        topTab === "print" &&
        (printMode === "wall" || printMode === "people")
      ) {
        printTriggerRef.current?.();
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
        className="segmented print-studio-seg print-studio-seg-grid"
        role="group"
        aria-label="Print layout"
      >
        {(
          [
            ["wall", "Wall calendar"],
            ["people", "Each person"],
            ["weekly", "Weekly grid"],
            ["log", "Shift log"],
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

  const usesPrintPages =
    topTab === "print" && (printMode === "wall" || printMode === "people");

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
          {usesPrintPages ? (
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
              />
              <PhoneCalendarPanel
                key={schedule.id + ":" + schedule.revision}
                schedule={schedule}
                roster={roster}
                onReload={onReload}
                onBusyChange={setExportBusy}
              />
            </>
          ) : (
            <PrintLayouts
              schedule={schedule}
              weekStart={weekStart}
              unsavedNotes={unsavedNotes}
              onReload={onReload}
              choice={
                printMode === "weekly"
                  ? { ...layout, mode: "wall_grid" }
                  : {
                      ...layout,
                      mode: layout.mode === "details" ? "details" : "summary",
                    }
              }
              onChoose={(next) => setLayout(next)}
              pagesPaper={choice.paper}
              onPaper={(paper) => setChoice({ ...choice, paper })}
              save={save}
              back="Schedule"
              studioTabs={studioTabs}
              modeSwitcher={printModeSwitcher}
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
