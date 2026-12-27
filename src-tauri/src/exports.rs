use crate::{
    database::DatabasePaths,
    error::{AppError, AppResult, CommandResult, ErrorCode},
    export_pdf::{self, PdfFont, PdfLayout},
    export_snapshot::{self, ExportDiagnostic, ExportFormat, ExportSnapshot},
    export_weekly_grid::{self, WeeklyGridOptions},
    export_xlsx,
    metadata::{MetadataClock, clock_timestamp},
    print_pages::{self, PagesChoice, PagesRequest, Paper, PrintPages, Sheet},
    safe_destination::{
        self, DestinationPolicy, OwnedTemporary, PreparedDestination, PreparedResult,
        SafeDestinationService,
    },
};
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path, sync::Arc};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PrintRequest {
    pub preview_format: Option<ExportFormat>,
    #[serde(default)]
    pub staff_copy: bool,
    #[serde(default)]
    pub compact_manager: bool,
    #[serde(default)]
    pub paper: Paper,
    pub schedule_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExportRequest {
    #[serde(default)]
    pub staff_copy: bool,
    #[serde(default)]
    pub compact_manager: bool,
    /// When true on a compact manager PDF, omits schedule notes, shift notes,
    /// and the exceptions appendix so the PDF matches the Shift log Summary preview.
    #[serde(default)]
    pub omit_notes: bool,
    #[serde(default)]
    pub paper: Paper,
    pub expected_revision: Option<i64>,
    pub schedule_id: String,
    pub destination_path: Option<String>,
    pub overwrite_token: Option<String>,
    /// Saves the pages for the wall or for people in place of the schedule's
    /// own document.
    pub pages: Option<PagesChoice>,
    /// What those pages were when they were last shown.
    pub expected_digest: Option<String>,
    /// Saves the Weekly Grid staff layout matching `WallGridPreview`.
    #[serde(default)]
    pub weekly_grid: Option<WeeklyGridOptions>,
}
#[derive(Serialize)]
pub struct ExportFile {
    pub format: ExportFormat,
    pub destination_path: String,
    pub file_size_bytes: u64,
    pub schedule_id: String,
    pub captured_revision: i64,
    pub exported_at_utc: String,
    pub assignment_count: usize,
    pub diagnostics: Vec<ExportDiagnostic>,
    pub omitted_diagnostic_count: usize,
}
pub async fn print_snapshot(
    paths: &DatabasePaths,
    clock: &dyn MetadataClock,
    request: PrintRequest,
) -> CommandResult<ExportSnapshot> {
    let pdf = matches!(request.preview_format, Some(ExportFormat::Pdf));
    match export_snapshot::read_snapshot(
        paths,
        &request.schedule_id,
        clock,
        export_snapshot::SnapshotOptions {
            format: request.preview_format.unwrap_or(ExportFormat::Print),
            staff_copy: request.staff_copy,
            compact_manager: request.compact_manager,
            sample: request.preview_format.is_some() && !pdf,
            omit_notes: false,
            wall_grid_mode: false,
        },
    )
    .await
    {
        // Paginate the same complete document as export, but send only a sample over IPC.
        Ok(mut data) if pdf => {
            let paper = request.paper;
            tauri::async_runtime::spawn_blocking(move || {
                let layout = export_pdf::preflight(&data)
                    .and_then(|font| export_pdf::layout(&data, &font, paper));
                match layout {
                    Ok(layout) => {
                        data.pdf_pages = Some(layout.counts());
                        data.rows.truncate(8);
                        CommandResult::Success {
                            data,
                            warnings: Vec::new(),
                        }
                    }
                    Err(error) => CommandResult::Failure { error },
                }
            })
            .await
            .unwrap_or_else(|_| CommandResult::Failure {
                error: export_xlsx::generation_error(),
            })
        }
        Ok(data) => CommandResult::Success {
            data,
            warnings: Vec::new(),
        },
        Err(error) => CommandResult::Failure { error },
    }
}
pub async fn export(
    paths: &DatabasePaths,
    clock: Arc<dyn MetadataClock>,
    destinations: Arc<SafeDestinationService>,
    mut request: ExportRequest,
    format: ExportFormat,
) -> CommandResult<ExportFile> {
    let Some(destination) = request.destination_path.take() else {
        return CommandResult::Canceled;
    };
    // An overwrite prompt needs no snapshot. On confirmation, observe the
    // destination again and build the document once, from a fresh read.
    let token = request.overwrite_token.take();
    let source = paths.main.clone();
    let service = destinations.clone();
    let prepared = match tauri::async_runtime::spawn_blocking(move || {
        prepare_output(
            &service,
            &source,
            &destination,
            format.name(),
            token.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(prepared)) => prepared,
        Ok(Err(result)) => return *result,
        Err(_) => {
            return CommandResult::Failure {
                error: export_xlsx::generation_error(),
            };
        }
    };
    let document = match read_document(paths, clock.as_ref(), request, format).await {
        Ok(document) => document,
        Err(error) => return CommandResult::Failure { error },
    };
    // The read has already rolled back AND closed the dedicated connection.
    // This closure owns no pool, connection, transaction, SQL row or database borrow.
    tauri::async_runtime::spawn_blocking(move || {
        save_export(
            &destinations,
            prepared,
            document,
            |doc| Ready::new(doc, format),
            |doc, file| doc.report(format, file),
        )
    })
    .await
    .unwrap_or_else(|_| CommandResult::Failure {
        error: export_xlsx::generation_error(),
    })
}
/// What goes in the file.
enum Document {
    Schedule(ExportSnapshot, Paper),
    WeeklyGrid(ExportSnapshot, Paper, WeeklyGridOptions),
    Pages {
        pages: PrintPages,
        exported_at_utc: String,
    },
}
async fn read_document(
    paths: &DatabasePaths,
    clock: &dyn MetadataClock,
    request: ExportRequest,
    format: ExportFormat,
) -> AppResult<Document> {
    let (document, current) = match (request.pages, request.weekly_grid) {
        (Some(pages), _) => {
            let request_pages = PagesRequest {
                schedule_id: request.schedule_id,
                pages,
            };
            let pages = print_pages::build(paths, request_pages).await?;
            // These pages can hold days of another schedule, which this one's
            // revision says nothing about.
            let current = request
                .expected_digest
                .is_none_or(|digest| digest == pages.digest);
            let exported_at_utc = clock_timestamp(clock)?;
            (
                Document::Pages {
                    pages,
                    exported_at_utc,
                },
                current,
            )
        }
        (None, Some(grid_options)) => {
            let snapshot = export_snapshot::read_snapshot(
                paths,
                &request.schedule_id,
                clock,
                export_snapshot::SnapshotOptions {
                    format,
                    staff_copy: true,
                    compact_manager: false,
                    sample: false,
                    omit_notes: true,
                    wall_grid_mode: true,
                },
            )
            .await?;
            let current = request
                .expected_revision
                .is_none_or(|revision| revision == snapshot.revision);
            (
                Document::WeeklyGrid(snapshot, request.paper, grid_options),
                current,
            )
        }
        (None, None) => {
            let snapshot = export_snapshot::read_snapshot(
                paths,
                &request.schedule_id,
                clock,
                export_snapshot::SnapshotOptions {
                    format,
                    staff_copy: request.staff_copy,
                    compact_manager: request.compact_manager,
                    sample: false,
                    omit_notes: request.omit_notes,
                    wall_grid_mode: false,
                },
            )
            .await?;
            let current = request
                .expected_revision
                .is_none_or(|revision| revision == snapshot.revision);
            (Document::Schedule(snapshot, request.paper), current)
        }
    };
    if current {
        Ok(document)
    } else {
        Err(AppError::new(
            ErrorCode::StaleRevision,
            "This schedule changed. Refresh the preview before exporting.",
        ))
    }
}
/// A document that passed its checks and can be written.
enum Ready<'a> {
    Text(&'a str),
    Workbook(&'a ExportSnapshot),
    Report(PdfFont, PdfLayout),
    WeeklyGrid(PdfFont, Vec<Sheet>, (f32, f32), &'a str),
    Pages(PdfFont, &'a PrintPages),
}
impl<'a> Ready<'a> {
    fn new(document: &'a Document, format: ExportFormat) -> AppResult<Self> {
        match (document, format) {
            (Document::Pages { pages, .. }, ExportFormat::Pdf) if pages.pages.is_empty() => {
                Err(AppError::new(
                    ErrorCode::NotFound,
                    "Nobody has a shift on these days, so there are no pages to save.",
                ))
            }
            (Document::Pages { pages, .. }, ExportFormat::Pdf) => Ok(Self::Pages(
                export_pdf::preflight_sheets(&pages.pages)?,
                pages,
            )),
            (Document::WeeklyGrid(snapshot, paper, options), ExportFormat::Pdf) => {
                let sheets = export_weekly_grid::build_sheets(snapshot, *paper, *options)?;
                let font = export_pdf::preflight_sheets_for(&sheets, snapshot.xlsx_available)?;
                Ok(Self::WeeklyGrid(
                    font,
                    sheets,
                    paper.size(),
                    &snapshot.schedule_name,
                ))
            }
            (Document::Schedule(snapshot, paper), ExportFormat::Pdf) => {
                let font = export_pdf::preflight(snapshot)?;
                let layout = export_pdf::layout(snapshot, &font, *paper)?;
                Ok(Self::Report(font, layout))
            }
            (Document::Schedule(snapshot, _), ExportFormat::Xlsx) => {
                export_xlsx::preflight(snapshot)?;
                Ok(Self::Workbook(snapshot))
            }
            (Document::Pages { .. } | Document::WeeklyGrid(..), _) => Err(AppError::new(
                ErrorCode::InvalidDestination,
                "These pages can only be saved as a PDF.",
            )),
            (Document::Schedule(_, _), ExportFormat::Print) => Err(AppError::new(
                ErrorCode::InvalidDestination,
                "Select XLSX or PDF for file export.",
            )),
        }
    }
    fn write(&self, temporary: &OwnedTemporary, destination: &Path) -> AppResult<()> {
        match self {
            Self::Text(content) => {
                let mut file = temporary.open_writer()?;
                file.write_all(content.as_bytes())
                    .and_then(|()| file.flush())
                    .map_err(|_| {
                        safe_destination::file_error(
                            ErrorCode::FileWriteFailed,
                            "The export file could not be written.",
                            destination,
                        )
                    })
            }
            Self::Workbook(snapshot) => export_xlsx::write(snapshot, temporary),
            Self::Report(font, layout) => export_pdf::write(font, layout, temporary),
            Self::WeeklyGrid(font, sheets, size, title) => {
                export_pdf::write_sheets(font, sheets, *size, title, temporary)
            }
            Self::Pages(font, pages) => export_pdf::write_sheets(
                font,
                &pages.pages,
                (pages.width, pages.height),
                &pages.schedule_name,
                temporary,
            ),
        }
    }
    fn validate(&self, temporary: &OwnedTemporary, size: u64) -> AppResult<()> {
        match self {
            Self::Text(content) => {
                use std::io::Read;
                if size != content.len() as u64 {
                    return Err(text_validation_error());
                }
                let mut file = temporary.open_writer()?;
                let mut buffer = [0; 8192];
                for expected in content.as_bytes().chunks(buffer.len()) {
                    let actual = &mut buffer[..expected.len()];
                    file.read_exact(actual)
                        .map_err(|_| text_validation_error())?;
                    if actual != expected {
                        return Err(text_validation_error());
                    }
                }
                Ok(())
            }
            Self::Workbook(snapshot) => export_xlsx::validate(snapshot, temporary),
            Self::Report(_, layout) => export_pdf::validate(layout, temporary),
            Self::WeeklyGrid(_, sheets, _, _) => export_pdf::validate_sheets(sheets, temporary),
            Self::Pages(_, pages) => export_pdf::validate_sheets(&pages.pages, temporary),
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextExportRequest {
    pub destination_path: Option<String>,
    pub overwrite_token: Option<String>,
    pub content: String,
}
#[derive(Serialize)]
pub struct TextExportFile {
    pub destination_path: String,
    pub file_size_bytes: u64,
}
const TEXT_EXPORT_LIMIT: usize = 4 * 1024 * 1024;

pub async fn export_text(
    paths: &DatabasePaths,
    destinations: Arc<SafeDestinationService>,
    request: TextExportRequest,
    extension: &'static str,
) -> CommandResult<TextExportFile> {
    let Some(destination) = request.destination_path else {
        return CommandResult::Canceled;
    };
    if request.content.is_empty() || request.content.len() > TEXT_EXPORT_LIMIT {
        return CommandResult::ValidationError {
            error: AppError::new(
                ErrorCode::ExportTextBudgetExceeded,
                "This export is empty or larger than the 4 MB limit.",
            ),
        };
    }
    if extension == "ics"
        && (!request.content.starts_with("BEGIN:VCALENDAR")
            || !request.content.trim_end().ends_with("END:VCALENDAR"))
    {
        return CommandResult::ValidationError {
            error: AppError::new(
                ErrorCode::ExportStructureInvalid,
                "The calendar file data is incomplete.",
            ),
        };
    }
    let source = paths.main.clone();
    let token = request.overwrite_token;
    let content = request.content;
    tauri::async_runtime::spawn_blocking(move || {
        let prepared = match prepare_output(
            &destinations,
            &source,
            &destination,
            extension,
            token.as_deref(),
        ) {
            Ok(prepared) => prepared,
            Err(result) => return *result,
        };
        save_export(
            &destinations,
            prepared,
            content,
            |text| Ok(Ready::Text(text)),
            |_, file| file,
        )
    })
    .await
    .unwrap_or_else(|_| CommandResult::Failure {
        error: export_xlsx::generation_error(),
    })
}

fn text_validation_error() -> AppError {
    AppError::new(
        ErrorCode::ExportValidationFailed,
        "The saved text did not match the export. No file was published.",
    )
}

impl Document {
    fn report(self, format: ExportFormat, file: TextExportFile) -> ExportFile {
        let TextExportFile {
            destination_path,
            file_size_bytes,
        } = file;
        match self {
            Document::Schedule(snapshot, _) | Document::WeeklyGrid(snapshot, _, _) => ExportFile {
                format,
                destination_path,
                file_size_bytes,
                schedule_id: snapshot.schedule_id,
                captured_revision: snapshot.revision,
                exported_at_utc: snapshot.exported_at_utc,
                assignment_count: snapshot.rows.len(),
                diagnostics: snapshot.diagnostics,
                omitted_diagnostic_count: snapshot.omitted_diagnostic_count,
            },
            Document::Pages {
                pages,
                exported_at_utc,
            } => ExportFile {
                format,
                destination_path,
                file_size_bytes,
                schedule_id: pages.schedule_id,
                captured_revision: pages.revision,
                exported_at_utc,
                assignment_count: pages.shifts,
                diagnostics: Vec::new(),
                omitted_diagnostic_count: 0,
            },
        }
    }
}

fn prepare_output<T>(
    destinations: &SafeDestinationService,
    source: &Path,
    destination: &str,
    extension: &str,
    token: Option<&str>,
) -> Result<PreparedDestination, Box<CommandResult<T>>> {
    match destinations.prepare(
        source,
        Path::new(destination),
        extension,
        token,
        DestinationPolicy::Manual,
    ) {
        Ok(PreparedResult::Ready(value)) => Ok(value),
        Ok(PreparedResult::RequiresOverwrite {
            destination_path,
            overwrite_token,
        }) => Err(Box::new(CommandResult::RequiresOverwrite {
            destination_path,
            overwrite_token,
        })),
        Err(error) => Err(Box::new(CommandResult::Failure { error })),
    }
}

/// Preflight borrows the document. Only a published file consumes it for reporting.
fn save_export<D, T>(
    destinations: &SafeDestinationService,
    prepared: PreparedDestination,
    document: D,
    preflight: impl FnOnce(&D) -> AppResult<Ready<'_>>,
    report: impl FnOnce(D, TextExportFile) -> T,
) -> CommandResult<T> {
    // A document that cannot be made fails here, before any temporary file exists.
    let ready = match preflight(&document) {
        Ok(ready) => ready,
        Err(error) => return CommandResult::Failure { error },
    };
    let mut temporary = match destinations.claim_temporary(&prepared, false) {
        Ok(temporary) => temporary,
        Err(error) => return CommandResult::Failure { error },
    };
    let result: AppResult<_> = (|| {
        ready.write(&temporary, prepared.final_path())?;
        let size = temporary.synchronize()?;
        ready.validate(&temporary, size)?;
        // Every writer, synchronizer and independent parser has been released.
        // Shared service rechecks exact observed state and performs publication.
        let warnings = destinations.publish(&prepared, &mut temporary, false)?;
        Ok((size, warnings))
    })();
    match result {
        Ok((file_size_bytes, warnings)) => {
            let destination_path = safe_destination::display_path(prepared.final_path());
            let data = report(
                document,
                TextExportFile {
                    destination_path,
                    file_size_bytes,
                },
            );
            CommandResult::Success { data, warnings }
        }
        Err(mut error) => {
            error.context.cleanup_warnings.extend(temporary.cleanup());
            CommandResult::Failure { error }
        }
    }
}
