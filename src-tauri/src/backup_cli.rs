//! Local backup CLI. The source is classified once as an existing database and
//! then copied by `manual_backup`; its file set is not rechecked during the copy.
use crate::{
    backup::{BackupRuntime, ClassifiedStartupBackupSource, ManualBackupRequest, manual_backup},
    database::{DatabasePaths, inspect_cli_database, inspect_database_file_set, open_normal_pool},
    error::{AppError, AppResult, CommandResult, ErrorCode},
    metadata::SystemMetadataClock,
};
use std::sync::Arc;

// History is optional. Never write to a workspace awaiting restore or
// switch a rollback-journal source to WAL just to record the copy.
async fn history_pool(paths: &DatabasePaths) -> AppResult<Option<sqlx::SqlitePool>> {
    crate::restore::require_no_pending_restore(paths)?;
    let state = inspect_cli_database(paths).await?;
    if state.current && state.wal {
        return open_normal_pool(paths).await.map(Some);
    }
    Ok(None)
}

async fn run(
    source: String,
    destination: String,
) -> AppResult<CommandResult<crate::backup::BackupFile>> {
    let paths = DatabasePaths::cli_path(source, ErrorCode::BackupSourceInvalid)?;
    let file_set = inspect_database_file_set(&paths)?;
    let clock = Arc::new(SystemMetadataClock);
    let classified =
        ClassifiedStartupBackupSource::from_classified(&paths, &file_set, clock.clone())?;
    let history = history_pool(&paths).await;
    let pool = history.as_ref().ok().and_then(Option::as_ref);
    let runtime = BackupRuntime::default();
    let mut result = crate::cli::with_overwrite(destination, async |path, overwrite_token| {
        manual_backup(
            classified.path.clone(),
            pool,
            clock.clone(),
            &runtime,
            ManualBackupRequest {
                destination_path: Some(path),
                overwrite_token,
            },
        )
        .await
    })
    .await;
    if let Some(pool) = pool {
        pool.close().await;
    }
    if history.is_err()
        && let Ok(CommandResult::Success { warnings, .. }) = &mut result
    {
        warnings.push(crate::backup::metadata_warning());
    }
    result
}
pub fn execute(mut args: impl Iterator<Item = String>) {
    let result = match args.next().zip(args.next()) {
        Some((source, destination)) if args.next().is_none() => {
            tauri::async_runtime::block_on(run(source, destination))
        }
        _ => Err(AppError::new(
            ErrorCode::InvalidDestination,
            "Usage: ShiftHappens --backup-database ABSOLUTE_DATABASE_PATH ABSOLUTE_DESTINATION_PATH. Existing destinations require interactive confirmation.",
        )),
    };
    crate::cli::finish_file_command(result);
}
