mod accepted_findings;
mod availability_pto;
mod availability_rules;
mod backup;
mod backup_cli;
mod backup_sqlite;
mod cli;
mod commands;
mod coverage;
mod database;
mod date_coverage;
mod diagnostics;
mod editor_analysis;
mod editor_history;
mod employee_restrictions;
mod employees;
mod entry_intervals;
mod error;
mod export_cli;
mod export_pdf;
mod export_snapshot;
mod export_weekly_grid;
mod export_xlsx;
mod exports;
mod generation;
mod generation_diagnostic;
mod generation_inputs;
mod generation_snapshot;
mod holidays;
mod local_values;
mod metadata;
mod position_restrictions;
mod positions;
mod print_pages;
mod records;
mod restore;
mod roster_import;
mod roster_labels;
mod roster_review;
mod rule_facts;
mod safe_destination;
mod schedule_assignments;
mod schedule_editor;
mod schedule_import;
mod schedule_sources;
mod schedule_write;
mod schedules;
mod scheduling_rules;
mod set_schedules;
mod settings;
mod shift_templates;
mod shift_time;
mod startup;
mod target_restrictions;
mod template_restrictions;
mod text;
mod validation;
mod validation_snapshot;
mod week_copy;
mod workbook;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::Manager;

/// Locked during async startup so `get_startup_status` awaits completion without
/// freezing the main Win32 UI thread inside `setup()`.
pub(crate) struct StartupGate(pub(crate) Arc<tauri::async_runtime::Mutex<()>>);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SavedWindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

struct WindowStateStore {
    path: PathBuf,
    latest: Mutex<Option<SavedWindowState>>,
}

pub(crate) fn persist_window_state(app: &tauri::AppHandle) {
    let Some(store) = app.try_state::<WindowStateStore>() else {
        return;
    };
    let state = store.latest.lock().ok().and_then(|guard| guard.clone());
    let Some(state) = state else {
        return;
    };
    if let Ok(json) = serde_json::to_vec(&state) {
        if let Some(parent) = store.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&store.path, json);
    }
}

fn normal_bounds(window: &tauri::WebviewWindow) -> Option<SavedWindowState> {
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    if size.width < 320 || size.height < 240 {
        return None;
    }
    Some(SavedWindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: false,
    })
}

fn remember_window_state(window: &tauri::WebviewWindow) {
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let Ok(maximized) = window.is_maximized() else {
        return;
    };
    // Keep the last normal bounds for Restore Down. Read window properties
    // before locking since native calls can dispatch another window event.
    let bounds = if maximized {
        None
    } else {
        normal_bounds(window)
    };
    if let Some(store) = window.try_state::<WindowStateStore>()
        && let Ok(mut latest) = store.latest.lock()
    {
        if let Some(bounds) = bounds {
            *latest = Some(bounds);
        } else if maximized && let Some(saved) = latest.as_mut() {
            saved.maximized = true;
        }
    }
}

// The state file and monitor work area use outer pixels. Tauri sets the
// client size, so subtract the frame once on the destination monitor.
fn set_outer_size(window: &tauri::WebviewWindow, width: u32, height: u32) {
    if let (Ok(outer), Ok(inner)) = (window.outer_size(), window.inner_size()) {
        let _ = window.set_size(tauri::PhysicalSize::new(
            width.saturating_sub(outer.width.saturating_sub(inner.width)),
            height.saturating_sub(outer.height.saturating_sub(inner.height)),
        ));
    }
}

fn apply_saved_or_clamped_bounds(window: &tauri::WebviewWindow, path: Option<&PathBuf>) {
    let monitors = window.available_monitors().unwrap_or_default();
    let saved = path
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice::<SavedWindowState>(&bytes).ok());

    if let Some(saved) = saved {
        // Restore only when at least a 120x80 corner falls inside an active monitor work area.
        let matching = monitors.iter().find(|monitor| {
            let area = monitor.work_area();
            let left = area.position.x;
            let top = area.position.y;
            let right = left + area.size.width as i32;
            let bottom = top + area.size.height as i32;
            let win_right = saved.x + saved.width as i32;
            let win_bottom = saved.y + saved.height as i32;
            win_right > left + 120
                && saved.x < right - 120
                && win_bottom > top + 80
                && saved.y < bottom - 80
        });
        if let Some(monitor) = matching {
            let area = monitor.work_area();
            let width = saved.width.min(area.size.width).max(720);
            let height = saved.height.min(area.size.height).max(520);
            let max_x = area.position.x + (area.size.width.saturating_sub(width)) as i32;
            let max_y = area.position.y + (area.size.height.saturating_sub(height)) as i32;
            let x = saved.x.clamp(area.position.x, max_x.max(area.position.x));
            let y = saved.y.clamp(area.position.y, max_y.max(area.position.y));
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
            set_outer_size(window, width, height);
            if saved.maximized {
                remember_window_state(window);
                let _ = window.maximize();
            }
            return;
        }
    }

    // Clamp the configured default bounds so 1080p@150% or 768p laptops never push below the taskbar.
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let area = monitor.work_area();
        if let Ok(current) = window.outer_size() {
            let clamped_w = current
                .width
                .min(area.size.width.saturating_sub(16).max(720));
            let clamped_h = current
                .height
                .min(area.size.height.saturating_sub(16).max(520));
            if clamped_w < current.width || clamped_h < current.height {
                set_outer_size(window, clamped_w, clamped_h);
                let _ = window.center();
            }
        }
    }
}

fn is_allowed_navigation(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "about" => url.as_str() == "about:blank",
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            #[cfg(debug_assertions)]
            Some("127.0.0.1" | "localhost") => url.port() == Some(1420),
            _ => false,
        },
        _ => false,
    }
}

// The single-instance plugin forwards arguments and exits 0 before setup.
// A CLI operation must never report success without running. Claim the same
// named mutex as the pinned Windows plugin instead of registering a forwarder.
#[cfg(windows)]
#[allow(unsafe_code, reason = "Windows named mutex calls have no safe wrapper")]
fn claim_cli_instance(identifier: &str) -> std::os::windows::io::OwnedHandle {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::Threading::CreateMutexW,
    };
    let name: Vec<_> = format!("{identifier}-sim")
        .encode_utf16()
        .chain(Some(0))
        .collect();
    // SAFETY: default attributes and a live, nul-terminated name. Only the
    // object's lifetime matters, so the thread need not acquire ownership.
    let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if raw.is_null() {
        cli_blocked(&error::AppError::new(
            error::ErrorCode::DatabaseUnavailable,
            "Could not check whether Shift Happens is running. The command did not run.",
        ));
    }
    // SAFETY: read the creation status before another Windows call.
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        cli_busy();
    }
    // SAFETY: CreateMutexW returned a new, non-null handle we own.
    unsafe { OwnedHandle::from_raw_handle(raw) }
}

// The plugin can see a busy mutex before there is a window to forward to.
// A window that appeared since that check can belong to the first process.
#[cfg(windows)]
#[allow(
    unsafe_code,
    reason = "Windows message window calls have no safe wrapper"
)]
fn owns_instance_window(identifier: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowThreadProcessId};
    let wide = |s: String| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let class = wide(format!("{identifier}-sic"));
    let name = wide(format!("{identifier}-siw"));
    // SAFETY: Both arguments are live, null-terminated UTF-16 strings.
    let window = unsafe { FindWindowW(class.as_ptr(), name.as_ptr()) };
    if window.is_null() {
        return false;
    }
    let mut owner = 0;
    // SAFETY: owner is writable. A vanished window returns zero.
    let thread = unsafe { GetWindowThreadProcessId(window, &mut owner) };
    thread != 0 && owner == std::process::id()
}

fn cli_busy() -> ! {
    cli_blocked(&error::AppError::new(
        error::ErrorCode::DatabaseBusy,
        "The command did not run. Close Shift Happens or wait for the other command to finish, then retry.",
    ))
}

fn cli_blocked(error: &error::AppError) -> ! {
    use std::io::Write;
    let _ = writeln!(
        std::io::stderr(),
        "{}",
        serde_json::json!({ "status": "blocked", "error": error })
    );
    std::process::exit(1)
}

pub fn run() {
    let context = tauri::generate_context!();
    let cli = cli::local_cli();
    #[cfg(windows)]
    let _cli_instance = cli.map(|_| {
        cli::attach_console();
        claim_cli_instance(&context.config().identifier)
    });
    diagnostics::use_fallback_directory(&context.config().identifier);
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        diagnostics::panic(info);
        default_hook(info);
    }));
    let builder = tauri::Builder::default();
    let builder = if cli.is_some() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let focused = window
                    .unminimize()
                    .and_then(|()| window.show())
                    .and_then(|()| window.set_focus());
                if focused.is_err() {
                    diagnostics::event("window_focus_failed");
                }
            }
        }))
    };
    let builder = commands::register(builder)
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            #[cfg(windows)]
            if cli.is_none() && !owns_instance_window(&app.config().identifier) {
                diagnostics::event("second_instance_exited");
                app.handle().cleanup_before_exit();
                std::process::exit(0);
            }
            let resolved = database::resolve_database_paths(
                || {
                    app.path().app_local_data_dir().map_err(|_| {
                        error::AppError::new(
                            error::ErrorCode::DatabaseUnavailable,
                            "The application data directory is unavailable.",
                        )
                    })
                },
                cfg!(debug_assertions),
            );
            // Also require exclusive access to the actual data directory
            // before any CLI, window or database work.
            let resolved = resolved.and_then(|paths| match database::lock_directory(&paths)? {
                Some(lock) => {
                    app.manage(lock);
                    Ok(paths)
                }
                None => {
                    diagnostics::event("second_instance_exited");
                    app.handle().cleanup_before_exit();
                    if cli.is_some() {
                        cli_busy();
                    }
                    show_busy_notice();
                    std::process::exit(0);
                }
            });
            // Existing explicit local CLI operations also pass the first-party
            // instance gate; a second launch cannot bypass it with arguments.
            if let Some(run) = cli {
                if let Err(error) = &resolved {
                    app.handle().cleanup_before_exit();
                    cli_blocked(error);
                }
                run();
                app.handle().cleanup_before_exit();
                std::process::exit(0);
            }
            // The main window is configured with `create: false` for this order.
            let window = app.config().app.windows.iter().find(|w| w.label == "main");
            let window = window.ok_or("The main window is not configured.")?;
            let state_path = app
                .path()
                .app_local_data_dir()
                .ok()
                .map(|dir| dir.join("window-state.json"));
            if let Some(path) = state_path.clone() {
                app.manage(WindowStateStore {
                    path,
                    latest: Mutex::new(None),
                });
            }
            let main_window = tauri::WebviewWindowBuilder::from_config(app.handle(), window)?
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .on_navigation(is_allowed_navigation)
                .on_document_title_changed(|win, title| {
                    let _ = win.set_title(&title);
                })
                .build()?;
            apply_saved_or_clamped_bounds(&main_window, state_path.as_ref());
            remember_window_state(&main_window);
            let event_window = main_window.clone();
            let event_handle = app.handle().clone();
            main_window.on_window_event(move |event| match event {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                    remember_window_state(&event_window);
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    remember_window_state(&event_window);
                    persist_window_state(&event_handle);
                }
                tauri::WindowEvent::Destroyed => persist_window_state(&event_handle),
                _ => {}
            });
            app.manage(backup::BackupRuntime::default());
            // Run database inspection, pending restores, and migrations off the
            // Win32 UI thread so the window stays responsive while opening.
            let startup_gate = Arc::new(tauri::async_runtime::Mutex::new(()));
            let startup_lock = tauri::async_runtime::block_on(startup_gate.clone().lock_owned());
            app.manage(StartupGate(startup_gate));
            let startup_handle = app.handle().clone();
            std::thread::spawn(move || {
                let _guard = startup_lock;
                let context = match resolved {
                    Ok(paths) => {
                        diagnostics::use_database_directory(&paths.directory);
                        // An absent database waits for the first-launch screen.
                        let outcome = tauri::async_runtime::block_on(startup::start_database(
                            paths,
                            Arc::new(metadata::SystemMetadataClock),
                            false,
                        ));
                        if let Some(state) = outcome.state {
                            startup_handle.manage(state);
                        }
                        outcome.context
                    }
                    Err(error) => startup::StartupContext::unresolved(error),
                };
                diagnostics::startup(&context.report());
                startup_handle.manage(context);
                diagnostics::mark_started();
            });
            // A blocked database still has a main shell and preservation IPC.
            Ok(())
        });
    // Tauri's event loop exits the process itself. Returning here means Tauri
    // could not build, or its event loop panicked: window creation (WebView2)
    // runs inside the loop and panics on failure.
    let failure = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| builder.run(context)));
    let started = diagnostics::started();
    let logged = match &failure {
        Ok(Ok(())) => return,
        Ok(Err(error)) => diagnostics::runtime_failure(started, Some(&format!("{error:?}"))),
        Err(_) => diagnostics::runtime_failure(started, None),
    };
    show_failure(started, logged);
    std::process::exit(1);
}

#[cfg_attr(
    windows,
    allow(unsafe_code, reason = "one Windows call with no safe wrapper")
)]
fn show_busy_notice() {
    let text = "Shift Happens is already running another task (such as a backup or export). Wait for it to finish, then open Shift Happens again.";
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND, MessageBoxW,
        };
        let wide = |value: &str| -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() };
        let (text, caption) = (wide(text), wide("Shift Happens"));
        let shown = std::thread::spawn(move || {
            // SAFETY: both strings are live, null-terminated UTF-16; no owner window.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    text.as_ptr(),
                    caption.as_ptr(),
                    MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND,
                );
            }
        });
        let _ = shown.join();
    }
    #[cfg(not(windows))]
    eprintln!("{text}");
}

/// Release builds have no console, so without this the app would vanish silently.
#[cfg_attr(
    windows,
    allow(unsafe_code, reason = "one Windows call with no safe wrapper")
)]
fn show_failure(started: bool, logged: bool) {
    let mut text = String::from(if started {
        "Shift Happens stopped unexpectedly. Open it again to continue."
    } else {
        "Shift Happens couldn't start. Try opening it again. If it still doesn't start, restart Windows and try once more."
    });
    if logged && let Some(file) = diagnostics::log_file() {
        text.push_str("\n\nDetails were saved to the log:\n");
        text.push_str(&safe_destination::display_path(&file));
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MessageBoxW,
        };
        let wide = |value: &str| -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() };
        let (text, caption) = (wide(&text), wide("Shift Happens"));
        // A new thread owns no windows, so the box's modal loop cannot dispatch
        // messages into the stopped event loop's windows on this thread.
        let shown = std::thread::spawn(move || {
            // SAFETY: both strings are live, null-terminated UTF-16; no owner window.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    text.as_ptr(),
                    caption.as_ptr(),
                    MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
                );
            }
        });
        let _ = shown.join();
    }
    #[cfg(not(windows))]
    eprintln!("{text}");
}
