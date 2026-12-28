import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { CopyPath } from "../components/CopyPath";
import { PrintIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { useFileSave } from "../hooks/useFileSave";
import { useScheduleChanged } from "../hooks/useScheduleChanged";
import { announce, useAnnouncement } from "../lib/announce";
import { describeWarnings } from "../lib/errors";
import {
  buildPrintDto,
  chooseExportDestination,
  countAnnotatedRows,
  exportSchedule,
  type ExportFile,
  type PagesChoice,
  type PrintLayoutMode,
} from "../lib/exports";
import { formatFileSize, formatLocalTimestamp } from "../lib/fileDetails";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import type { Weekday } from "../lib/ipc";
import type { Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  Diagnostics,
  Failure,
  ScheduleChanged,
  UnsavedNotesNotice,
} from "./OutputNotices";
import {
  PrintPreview,
  type WallPaper,
  type WallPreviewMeta,
  type WallSize,
} from "./PrintPreview";
import { useStableHandler } from "./useStableHandler";

/** Which of these layouts to show, and the text size of the weekly grid. */
export interface LayoutChoice {
  readonly mode: PrintLayoutMode;
  readonly size: WallSize;
}

/** The longer printouts: a table for each week, a list of shifts, or the full
 * record with notes. They print from the page itself, over several sheets. */
export function PrintLayouts({
  unsavedNotes,
  schedule,
  onReload,
  weekStart,
  choice,
  onChoose,
  pagesPaper,
  onPaper,
  save,
  zoomMode,
  onZoomMode,
  barActionsSlot,
  railSlot,
  printRef,
}: {
  schedule: Schedule;
  weekStart: Weekday;
  unsavedNotes: number;
  onReload: () => void;
  choice: LayoutChoice;
  onChoose: (choice: LayoutChoice) => void;
  /** The paper of the wall page and the calendars, which all layouts share. */
  pagesPaper: PagesChoice["paper"];
  onPaper: (paper: PagesChoice["paper"]) => void;
  save: ReturnType<typeof useFileSave<ExportFile>>;
  zoomMode: "fit" | "100" | "125";
  onZoomMode: (mode: "fit" | "100" | "125") => void;
  barActionsSlot: HTMLElement | null;
  railSlot: HTMLElement | null;
  printRef?: RefObject<(() => void) | null> | undefined;
}) {
  const { mode: layoutMode, size } = choice;
  const paper: WallPaper = pagesPaper === "a4" ? "A4" : "Letter";
  const {
    busy: savingPdf,
    failure: pdfFailure,
    file: savedPdf,
    confirmation: pdfConfirmation,
    notice: pdfNotice,
    warnings: pdfWarnings,
    clearResult: clearPdfResult,
  } = save;
  const locked = savingPdf || Boolean(pdfConfirmation);
  const [wallMeta, setWallMeta] = useState<WallPreviewMeta | null>(null);
  const [showAllDetails, setShowAllDetails] = useState(false);
  const [stageWidth, setStageWidth] = useState(960);
  const [activeWeek, setActiveWeek] = useState(0);
  const [printHintState, setPrintHintState] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRaf = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStageWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const {
    currentData,
    loading,
    error: notice,
    reload: retry,
  } = useAsyncQuery(
    JSON.stringify([schedule.id, schedule.revision, layoutMode]),
    async () => {
      const result = await buildPrintDto(schedule.id, layoutMode);
      if ("error" in result) return { failure: result.error, snapshot: null };
      if (result.status !== "success")
        throw new Error("The print page could not be loaded.");
      // Keep the DOM bounded even when the desktop response is unexpected.
      if (result.data.rows.length > 10_000)
        throw new Error("The print preview exceeds its row limit.");
      return { failure: null, snapshot: result.data };
    },
  );
  const failure = currentData?.failure;
  const snapshot = currentData?.snapshot ?? null;
  const changed =
    useScheduleChanged(schedule, snapshot) ||
    pdfFailure?.code === "stale_revision";
  const preview = changed ? null : snapshot;
  const canPrint = !locked && Boolean(preview);
  const printHintKey = `${schedule.id}:${schedule.revision}:${layoutMode}`;
  const printHint =
    !canPrint && printHintState?.key === printHintKey
      ? printHintState.message
      : null;
  const triggerPrint = useStableHandler(() => {
    if (canPrint) {
      setPrintHintState(null);
      window.print();
      return;
    }
    const message = locked
      ? "Wait for the current PDF action to finish before printing."
      : changed
        ? "Reload the schedule before printing."
        : loading
          ? "Wait for the print preview to finish loading before printing."
          : failure || notice
            ? "Fix or retry the print preview error before printing."
            : "The print preview is not ready to print.";
    setPrintHintState({ key: printHintKey, message });
    announce(message);
  });
  useEffect(() => {
    if (!printRef) return;
    printRef.current = triggerPrint;
    return () => {
      printRef.current = null;
    };
  }, [printRef, triggerPrint]);
  const annotatedCount =
    preview && layoutMode === "details" ? countAnnotatedRows(preview) : 0;

  function savePdf() {
    if (locked || !preview) return;
    const isGrid = layoutMode === "wall_grid";
    const isSummary = layoutMode === "summary";
    const suffix = isGrid
      ? "Weekly grid"
      : isSummary
        ? "Manager summary"
        : "Manager log";
    void save.start(
      () => chooseExportDestination("pdf", preview.schedule_name, suffix),
      (path, token) =>
        exportSchedule(
          schedule.id,
          "pdf",
          path,
          isGrid,
          isSummary,
          preview.revision,
          token,
          pagesPaper,
          isGrid
            ? { weeklyGrid: { week_start: weekStart, size } }
            : isSummary
              ? { omitNotes: true }
              : undefined,
        ),
    );
  }

  // Natural sheet width in CSS px reflects the chosen landscape paper size across all layouts.
  const naturalSheetWidth =
    (paper === "A4" ? (297 / 25.4 - 1) * 96 : 10 * 96) + 60;
  const effectiveZoom =
    zoomMode === "100"
      ? 1
      : zoomMode === "125"
        ? 1.25
        : Math.max(
            0.55,
            Math.min(1, (stageWidth - 48) / Math.max(1, naturalSheetWidth)),
          );
  const hasWallWarning = Boolean(
    wallMeta &&
    (wallMeta.cramped > 0 || (size === "fit" && wallMeta.spill > 0)),
  );

  const wallSummary =
    wallMeta && preview && layoutMode === "wall_grid"
      ? [
          `${plural(wallMeta.pages, "page")}, ${paper}.`,
          wallMeta.cramped > 0 &&
            `${wallMeta.cramped} staff ${wallMeta.cramped === 1 ? "name wraps" : "names wrap"} onto multiple lines.`,
          size === "fit" &&
            wallMeta.spill > 0 &&
            `${wallMeta.spill} ${wallMeta.spill === 1 ? "week needs" : "weeks need"} extra pages at minimum readable size.`,
        ]
          .filter(Boolean)
          .join(" ")
      : null;
  useAnnouncement(wallSummary);
  useAnnouncement(loading ? "Preparing print preview…" : null);
  useAnnouncement(
    savingPdf ? "Creating and checking the PDF… Keep this window open." : null,
  );
  useAnnouncement(
    [pdfNotice, describeWarnings(pdfWarnings)].filter(Boolean).join(" "),
    "polite",
    savedPdf ?? pdfNotice,
  );
  useAnnouncement(notice, "assertive");

  function chooseLayout(mode: PrintLayoutMode) {
    if (mode === layoutMode || locked) return;
    clearPdfResult();
    onChoose({ ...choice, mode });
    // The next layout opens at its top.
    setActiveWeek(0);
  }

  /** Marks the week that shows the most of itself. A marked week keeps the
   * mark while no other shows more, because a short last week can't reach the
   * top of the preview. */
  function markWeekInView() {
    const stage = stageRef.current;
    if (!stage) return;
    const height = stage.clientHeight;
    const top = stage.getBoundingClientRect().top;
    const shown = [
      ...stage.querySelectorAll<HTMLElement>("[data-wall-week]"),
    ].map((sheet) => {
      const box = sheet.getBoundingClientRect();
      const visible =
        Math.min(box.bottom, top + height) - Math.max(box.top, top);
      // In whole percent, so a part of a pixel makes no difference.
      return Math.round((100 * visible) / Math.min(box.height, height));
    });
    if (!shown.length) return;
    const most = Math.max(...shown);
    setActiveWeek((week) =>
      shown[week] === most ? week : shown.indexOf(most),
    );
  }

  function handleScroll() {
    if (scrollRaf.current !== null) return;
    scrollRaf.current = window.requestAnimationFrame(() => {
      scrollRaf.current = null;
      markWeekInView();
    });
  }

  function jumpToWeek(index: number) {
    setActiveWeek(index);
    const target = stageRef.current?.querySelector<HTMLElement>(
      `[data-wall-week="${index}"]`,
    );
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    target?.scrollIntoView({
      behavior: reduce ? "instant" : "smooth",
      block: "start",
    });
  }

  const dockInfo =
    layoutMode !== "wall_grid"
      ? `Landscape ${paper}`
      : wallMeta && preview
        ? `${plural(wallMeta.pages, "page")}, landscape ${paper}`
        : `Landscape ${paper}`;

  const barActions = (
    <>
      <button
        type="button"
        className="btn btn-sm"
        aria-disabled={locked || !preview}
        onClick={savePdf}
      >
        {savingPdf ? "Saving PDF…" : "Save PDF…"}
      </button>
      <button
        type="button"
        className="btn btn-sm btn-primary"
        disabled={!canPrint}
        onClick={triggerPrint}
      >
        <PrintIcon />
        Print
      </button>
    </>
  );

  const railControls = (
    <>
      {layoutMode !== "wall_grid" && (
        <div className="print-studio-group">
          <span className="out-config-label">Report detail</span>
          <div
            className="segmented print-studio-seg"
            role="group"
            aria-label="Summary or full log"
          >
            <button
              type="button"
              aria-pressed={layoutMode === "summary"}
              title="Compact summary table"
              onClick={() => chooseLayout("summary")}
            >
              Summary
            </button>
            <button
              type="button"
              aria-pressed={layoutMode === "details"}
              title="Manager detail · Full shift log"
              onClick={() => chooseLayout("details")}
            >
              Full log
            </button>
          </div>
          <p className="fine-print">
            {layoutMode === "summary"
              ? "Compact chronological table of every scheduled shift."
              : "Complete manager record with schedule notes, shift notes, and IDs."}
          </p>
          {layoutMode === "details" &&
            preview &&
            annotatedCount > 0 &&
            annotatedCount < preview.rows.length && (
              <>
                <label className="choice-line">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={showAllDetails}
                    onChange={(e) => setShowAllDetails(e.target.checked)}
                  />
                  <span>
                    Include all {preview.rows.length} shifts in preview &amp;
                    print ({annotatedCount} with notes, locks, or edits)
                  </span>
                </label>
                <p className="fine-print">
                  Save PDF always exports the complete manager log.
                </p>
              </>
            )}
        </div>
      )}

      <div className="print-studio-group">
        <span className="out-config-label">Landscape paper</span>
        <div
          className="segmented print-studio-seg"
          role="group"
          aria-label="Landscape paper"
        >
          {(["letter", "a4"] as const).map((option) => (
            <button
              key={option}
              type="button"
              disabled={locked}
              aria-pressed={pagesPaper === option}
              onClick={() => {
                clearPdfResult();
                onPaper(option);
              }}
            >
              {option === "a4" ? "A4" : "Letter"}
            </button>
          ))}
        </div>
      </div>

      {layoutMode === "wall_grid" && (
        <>
          <div className="print-studio-group">
            <span className="out-config-label">Text &amp; fit</span>
            <div
              className="segmented print-studio-seg"
              role="group"
              aria-label="Weekly grid size"
            >
              {(
                [
                  ["standard", "Standard"],
                  ["large", "Larger"],
                  ["fit", "Fit week"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  disabled={locked}
                  aria-pressed={size === value}
                  onClick={() => {
                    clearPdfResult();
                    onChoose({ ...choice, size: value });
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {wallMeta && preview && (
            <div className="print-studio-status">
              <div className="print-studio-status-top">
                <span
                  className={`tag ${hasWallWarning ? "tag-warn" : "tag-ok"} display`}
                >
                  {wallMeta.pages} {wallMeta.pages === 1 ? "page" : "pages"} ·{" "}
                  {paper}
                </span>
                <span className="fine-print">Print at 100%</span>
              </div>
              {wallMeta.sparse && (
                <p className="fine-print">
                  Large roster: each week shows only staff scheduled that week.
                </p>
              )}
              {hasWallWarning && (
                <div className="notice notice-warn">
                  {wallMeta.cramped > 0 && (
                    <span>
                      {wallMeta.cramped} staff{" "}
                      {wallMeta.cramped === 1 ? "name wraps" : "names wrap"}{" "}
                      onto multiple lines.{" "}
                    </span>
                  )}
                  {size === "fit" && wallMeta.spill > 0 && (
                    <span>
                      {wallMeta.spill}{" "}
                      {wallMeta.spill === 1 ? "week needs" : "weeks need"} extra
                      pages at minimum readable size.
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </>
  );

  return (
    <>
      {barActionsSlot && createPortal(barActions, barActionsSlot)}
      {railSlot && createPortal(railControls, railSlot)}
      <div className="print-studio-canvas">
        {(changed ||
          failure ||
          pdfFailure ||
          notice ||
          pdfNotice ||
          printHint ||
          savedPdf ||
          (layoutMode === "details" && unsavedNotes > 0) ||
          (preview &&
            preview.diagnostics.length + preview.omitted_diagnostic_count >
              0)) && (
          <div className="print-studio-notices export-controls">
            {changed && (
              <ScheduleChanged onReload={onReload} busy={loading || locked} />
            )}
            {printHint && !pdfNotice && (
              <p className="notice notice-info" role="status">
                {printHint}
              </p>
            )}
            {savedPdf && (
              <div className="notice notice-success">
                <div className="cluster">
                  <strong>PDF saved and verified</strong>
                  <span className="display">
                    {formatFileSize(savedPdf.file_size_bytes)} ·{" "}
                    {formatLocalTimestamp(savedPdf.exported_at_utc)}
                  </span>
                  <CopyPath path={savedPdf.destination_path} />
                </div>
                <p className="literal">{savedPdf.destination_path}</p>
              </div>
            )}
            {pdfNotice && !savedPdf && (
              <p className="notice notice-info">{pdfNotice}</p>
            )}
            {pdfWarnings.length > 0 && (
              <p className="notice notice-warn">
                {describeWarnings(pdfWarnings)}
              </p>
            )}
            {pdfFailure && !changed && (
              <Failure error={pdfFailure} onRetry={savePdf} />
            )}
            {failure && <Failure error={failure} onRetry={retry} />}
            {notice && (
              <div className="notice notice-error export-controls">
                <p>{notice}</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={(event) => {
                    focusNearestHeading(event);
                    retry();
                  }}
                >
                  Try again
                </button>
              </div>
            )}
            {layoutMode === "details" && (
              <UnsavedNotesNotice count={unsavedNotes} />
            )}
            {preview && (
              <Diagnostics
                values={preview.diagnostics}
                omitted={preview.omitted_diagnostic_count}
                announceKey={preview}
              />
            )}
          </div>
        )}
        <div
          ref={stageRef}
          className="print-studio-stage"
          onScroll={handleScroll}
          onScrollEnd={markWeekInView}
        >
          {loading && <p className="status-line">Preparing print preview…</p>}
          {preview && (
            <div
              className="print-studio-zoom-frame"
              data-paper={paper}
              style={
                {
                  "--preview-zoom": String(effectiveZoom),
                } as React.CSSProperties
              }
            >
              <PrintPreview
                snapshot={preview}
                mode={layoutMode}
                weekStart={weekStart}
                paper={paper}
                size={size}
                previewZoom={effectiveZoom}
                showAllDetails={showAllDetails}
                onWallMetaChange={(meta) => {
                  setWallMeta(meta);
                  markWeekInView();
                }}
              />
            </div>
          )}
        </div>

        {preview && (
          <div
            className="print-studio-dock export-controls"
            role="toolbar"
            aria-label="Preview navigation and zoom"
          >
            <span className="fine-print">{dockInfo}</span>
            {layoutMode === "wall_grid" &&
              wallMeta &&
              wallMeta.weekCount > 1 && (
                <div
                  className="segmented print-studio-weeks"
                  role="group"
                  aria-label="Jump to week"
                >
                  {Array.from({ length: wallMeta.weekCount }, (_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={activeWeek === idx}
                      onClick={() => jumpToWeek(idx)}
                    >
                      Wk {idx + 1}
                    </button>
                  ))}
                </div>
              )}
            <div className="segmented" role="group" aria-label="Preview zoom">
              {(
                [
                  ["fit", `Fit (${Math.round(effectiveZoom * 100)}%)`],
                  ["100", "100%"],
                  ["125", "125%"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={zoomMode === val}
                  onClick={() => onZoomMode(val)}
                >
                  {val === "fit" && zoomMode !== "fit" ? "Fit" : lbl}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
