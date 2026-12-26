mod metadata;

use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_notification::{NotificationExt, PermissionState};
use tauri_plugin_opener::OpenerExt;
use vid_save_core::{
    DownloadJob, DownloadRequest, ExtensionConnectionStatus, JobStatus, Settings, YtDlpInfo,
    YtDlpUpdateResult, allowed_download_dirs, can_cancel, can_delete_file, can_pause, can_remove,
    can_resume, clear_cookie_cache, clear_session_cookies, delete_file_inside_allowed_dirs,
    delete_job, detect_terminal_transitions, downloads_dir, heartbeat_path,
    inspect_native_host_ytdlp, kill_process_tree, load_job, load_settings, native_host_ytdlp_path,
    new_queued_job, now_millis, read_extension_last_seen, recover_stale_jobs, remove_heartbeat_at,
    resolve_host_exe_path, save_job, save_settings, seed_status_tracker, settings_path,
    update_ytdlp_binary, validate_download_dir, validate_download_request, write_app_path,
    write_heartbeat, write_job_cookies_from_session,
};

const PINNED_EXTENSION_ID: &str = "nclphdaahecnbcgggmloenilacidajbg";

static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);
static STOP_MONITOR: AtomicBool = AtomicBool::new(false);

const THIRD_PARTY_SUMMARY: &str =
    "Uses yt-dlp (Unlicense) and FFmpeg (GPLv3+, FFmpeg-Builds/FFmpeg-Builds).";

#[derive(Debug, Serialize)]
struct AppInfo {
    name: String,
    version: String,
    default_download_dir: String,
    third_party_summary: String,
}

#[derive(Debug, Serialize)]
struct ExtensionSetupInfo {
    extension_id: String,
    extension_dir: String,
    show_first_launch: bool,
}

fn strip_verbatim_prefix(path: PathBuf) -> String {
    let raw = path.to_string_lossy().into_owned();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

fn resolve_extension_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("extension");
        if bundled.join("manifest.json").is_file() {
            return Ok(bundled);
        }
    }
    if let Ok(exe_path) = std::env::current_exe()
        && let Some(dir) = exe_path.parent()
    {
        let side = dir.join("extension");
        if side.join("manifest.json").is_file() {
            return Ok(side);
        }
    }
    let dev_ext = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("extension");
    if dev_ext.join("manifest.json").is_file() {
        return Ok(fs::canonicalize(&dev_ext).unwrap_or(dev_ext));
    }
    Err("Bundled extension folder could not be found.".to_string())
}

#[tauri::command]
fn get_extension_connection_status() -> ExtensionConnectionStatus {
    read_extension_last_seen()
}

#[tauri::command]
fn get_extension_setup_info(app: AppHandle) -> Result<ExtensionSetupInfo, String> {
    let dir = resolve_extension_dir(&app)?;
    let settings_exists = settings_path().map(|p| p.exists()).unwrap_or(false);
    let settings = load_settings();
    let jobs = recover_stale_jobs().unwrap_or_default();
    let show_first_launch =
        !settings_exists && jobs.is_empty() && !settings.extension_guide_dismissed;

    Ok(ExtensionSetupInfo {
        extension_id: PINNED_EXTENSION_ID.to_string(),
        extension_dir: strip_verbatim_prefix(dir),
        show_first_launch,
    })
}

/// Opens ONLY the fixed bundled extension directory in Windows Explorer.
/// Never accepts an arbitrary path from the frontend.
#[tauri::command]
fn open_extension_folder(app: AppHandle) -> Result<(), String> {
    let dir = resolve_extension_dir(&app)?;
    let clean = strip_verbatim_prefix(dir);
    Command::new("explorer.exe")
        .arg(&clean)
        .spawn()
        .map_err(|e| format!("Failed to open extension folder ({clean}): {e}"))?;
    Ok(())
}

fn show_and_focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn resolve_open_dir() -> Result<PathBuf, String> {
    let settings = load_settings();
    match validate_download_dir(&settings.download_dir) {
        Ok(valid) => Ok(PathBuf::from(valid)),
        Err(_) => downloads_dir(),
    }
}

fn open_configured_downloads_folder() -> Result<(), String> {
    let dir = resolve_open_dir()?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create downloads folder ({}): {e}", dir.display()))?;
    Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("Failed to open Explorer ({}): {e}", dir.display()))?;
    Ok(())
}

fn cleanup_heartbeat() {
    if let Ok(path) = heartbeat_path() {
        remove_heartbeat_at(&path);
    }
    clear_session_cookies();
}

#[tauri::command]
fn get_app_info(app: AppHandle) -> AppInfo {
    let pkg = app.package_info();
    let default_dir = downloads_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    AppInfo {
        name: pkg.name.clone(),
        version: pkg.version.to_string(),
        default_download_dir: default_dir,
        third_party_summary: THIRD_PARTY_SUMMARY.to_string(),
    }
}

#[tauri::command]
fn get_settings() -> Settings {
    load_settings()
}

#[tauri::command]
fn update_settings(settings: Settings) -> Result<Settings, String> {
    let saved = save_settings(&settings)?;
    if !saved.use_browser_cookies {
        clear_cookie_cache();
    }
    Ok(saved)
}

#[tauri::command]
fn get_notification_permission(app: AppHandle) -> String {
    match app.notification().permission_state() {
        Ok(PermissionState::Granted) => "granted".to_string(),
        Ok(PermissionState::Denied) => "denied".to_string(),
        Ok(PermissionState::Prompt) | Ok(PermissionState::PromptWithRationale) => {
            "prompt".to_string()
        }
        Err(_) => "unavailable".to_string(),
    }
}

#[tauri::command]
fn list_jobs() -> Result<Vec<DownloadJob>, String> {
    recover_stale_jobs()
}

/// Opens ONLY the configured vid-save download folder (or default fallback) in Explorer.
/// Never accepts an arbitrary path from the frontend.
#[tauri::command]
fn open_downloads_folder() -> Result<(), String> {
    open_configured_downloads_folder()
}

fn spawn_host_worker(job_id: &str) -> Result<(), String> {
    let host_exe = resolve_host_exe_path()?;
    let mut cmd = Command::new(&host_exe);
    cmd.args(["--run-job", job_id])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to spawn vid-save-host worker ({}): {e}", host_exe.display()))?;
    Ok(())
}

#[tauri::command]
fn start_download(request: DownloadRequest) -> Result<DownloadJob, String> {
    let validated = validate_download_request(&request)?;
    let mut job = new_queued_job(validated);

    // Prepare per-job cookies from the extension session file before queueing if enabled.
    let job_cookie_path = if load_settings().use_browser_cookies {
        Some(write_job_cookies_from_session(&job.id, &job.url)?)
    } else {
        None
    };

    if let Err(e) = save_job(&job) {
        if let Some(ref cp) = job_cookie_path {
            let _ = fs::remove_file(cp);
        }
        return Err(format!("Failed to save download job: {e}"));
    }

    if let Err(err) = spawn_host_worker(&job.id) {
        if let Some(ref cp) = job_cookie_path {
            let _ = fs::remove_file(cp);
        }
        job.status = JobStatus::Failed;
        job.error = Some(err.clone());
        job.updated_at = now_millis();
        let _ = save_job(&job);
        return Err(err);
    }

    Ok(job)
}

#[tauri::command]
fn open_social_link(app: AppHandle, target: String) -> Result<(), String> {
    let url = match target.as_str() {
        "instagram" => "https://www.instagram.com/vishalv22_22/",
        "github" => "https://github.com/vishalv22",
        _ => return Err("Unsupported link target.".to_string()),
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("Failed to open link ({url}): {e}"))
}

#[tauri::command]
fn pause_job(job_id: String) -> Result<DownloadJob, String> {
    let mut job = load_job(&job_id)?;
    if !can_pause(job.status) {
        return Err(format!("Cannot pause a job in '{:?}' state.", job.status));
    }
    let old_ytdlp_pid = job.ytdlp_pid.take();
    let old_worker_pid = job.worker_pid.take();

    // Persist paused state & bump control_epoch BEFORE killing the process tree so
    // the dying worker can never overwrite the job back to failed/downloading.
    job.control_epoch = job.control_epoch.wrapping_add(1);
    job.status = JobStatus::Paused;
    job.speed_bytes_per_sec = Some(0.0);
    job.eta_seconds = None;
    job.stalled = false;
    job.updated_at = now_millis();
    save_job(&job)?;

    if let Some(pid) = old_ytdlp_pid {
        kill_process_tree(pid);
    }
    if let Some(pid) = old_worker_pid {
        kill_process_tree(pid);
    }
    Ok(job)
}

#[tauri::command]
fn cancel_job(job_id: String) -> Result<DownloadJob, String> {
    let mut job = load_job(&job_id)?;
    if !can_cancel(job.status) {
        return Err(format!("Cannot cancel a job in '{:?}' state.", job.status));
    }
    let old_ytdlp_pid = job.ytdlp_pid.take();
    let old_worker_pid = job.worker_pid.take();

    job.control_epoch = job.control_epoch.wrapping_add(1);
    job.status = JobStatus::Cancelled;
    job.speed_bytes_per_sec = Some(0.0);
    job.eta_seconds = None;
    job.stalled = false;
    job.updated_at = now_millis();
    save_job(&job)?;

    if let Some(pid) = old_ytdlp_pid {
        kill_process_tree(pid);
    }
    if let Some(pid) = old_worker_pid {
        kill_process_tree(pid);
    }
    Ok(job)
}

#[tauri::command]
fn resume_job(job_id: String) -> Result<DownloadJob, String> {
    let mut job = load_job(&job_id)?;
    if !can_resume(job.status) {
        return Err(format!("Cannot resume a job in '{:?}' state.", job.status));
    }

    job.control_epoch = job.control_epoch.wrapping_add(1);
    job.status = JobStatus::Queued;
    job.error = None;
    job.stalled = false;
    job.speed_bytes_per_sec = Some(0.0);
    job.eta_seconds = None;
    job.worker_pid = None;
    job.ytdlp_pid = None;
    // Reset per-run stream offsets so yt-dlp --continue doesn't double count;
    // keep progress_percent monotonic so the bar never jumps backward.
    job.stream_base_bytes = 0;
    job.last_stream_downloaded_bytes = 0;
    job.last_stream_total_bytes = None;
    job.last_bytes_moved_at = None;
    job.updated_at = now_millis();
    save_job(&job)?;

    if let Err(err) = spawn_host_worker(&job.id) {
        job.status = JobStatus::Failed;
        job.error = Some(err.clone());
        job.updated_at = now_millis();
        let _ = save_job(&job);
        return Err(err);
    }

    Ok(job)
}

#[tauri::command]
fn remove_job(job_id: String) -> Result<(), String> {
    let job = load_job(&job_id)?;
    if !can_remove(job.status) {
        return Err(format!(
            "Cannot remove a job in '{:?}' state. Pause or cancel it first.",
            job.status
        ));
    }
    delete_job(&job_id)
}

#[tauri::command]
fn delete_job_file(job_id: String) -> Result<(), String> {
    let job = load_job(&job_id)?;
    if !can_delete_file(job.status) {
        return Err("Only completed jobs can delete their output file.".to_string());
    }
    if let Some(ref output_path) = job.output_path {
        let allowed_dirs = allowed_download_dirs();
        delete_file_inside_allowed_dirs(output_path, &allowed_dirs)?;
    }
    delete_job(&job_id)
}

#[tauri::command]
fn clear_completed_jobs() -> Result<usize, String> {
    let jobs = recover_stale_jobs()?;
    let mut removed = 0usize;
    for job in jobs {
        if job.status == JobStatus::Completed {
            delete_job(&job.id)?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[tauri::command]
async fn get_ytdlp_info() -> Result<YtDlpInfo, String> {
    tauri::async_runtime::spawn_blocking(inspect_native_host_ytdlp)
        .await
        .map_err(|e| format!("Failed to inspect yt-dlp: {e}"))
}

/// Self-updates ONLY the writable native-host yt-dlp.exe copy (`%LOCALAPPDATA%\vid-save\native-host\yt-dlp.exe`).
/// Never touches the copy inside the app install directory.
#[tauri::command]
async fn update_ytdlp() -> Result<YtDlpUpdateResult, String> {
    let jobs = recover_stale_jobs().unwrap_or_default();
    let has_active = jobs.iter().any(|j| {
        matches!(
            j.status,
            JobStatus::Queued | JobStatus::Downloading | JobStatus::Merging
        )
    });
    if has_active {
        return Err(
            "Cannot update yt-dlp while downloads are active. Pause or wait for them to finish."
                .to_string(),
        );
    }

    let path = native_host_ytdlp_path()?;
    tauri::async_runtime::spawn_blocking(move || update_ytdlp_binary(&path))
        .await
        .map_err(|e| format!("yt-dlp update task failed: {e}"))?
}

/// Runs the background heartbeat writer (every 2s) and terminal-state notification
/// watcher (every 1s).
///
/// Design note: the download worker (`vid-save-host --run-job <id>`) runs detached
/// from this desktop app, so the app detects completion/failure transitions by
/// watching the job JSON files on disk. Doing this in Rust ensures notifications
/// still fire reliably even when the main window is hidden in the system tray.
fn spawn_background_monitor(app: AppHandle) {
    let _ = write_heartbeat();
    let initial_jobs = recover_stale_jobs().unwrap_or_default();
    let mut status_tracker = seed_status_tracker(&initial_jobs);

    thread::spawn(move || {
        let mut last_heartbeat = Instant::now();

        while !STOP_MONITOR.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_secs(1));
            if STOP_MONITOR.load(Ordering::SeqCst) {
                break;
            }

            if last_heartbeat.elapsed() >= Duration::from_secs(2) {
                let _ = write_heartbeat();
                last_heartbeat = Instant::now();
            }

            if let Ok(jobs) = recover_stale_jobs() {
                let settings = load_settings();
                let events = detect_terminal_transitions(
                    &mut status_tracker,
                    &jobs,
                    settings.notifications_enabled,
                );
                for event in events {
                    // Fail gracefully if OS notification permission is denied/unavailable.
                    let perm = app.notification().permission_state();
                    if matches!(perm, Ok(PermissionState::Denied)) {
                        eprintln!("[vid-save] notification skipped: permission denied");
                        continue;
                    }
                    if let Err(err) = app
                        .notification()
                        .builder()
                        .title(&event.title)
                        .body(&event.body)
                        .show()
                    {
                        eprintln!("[vid-save] notification failed: {err}");
                    }
                }
            }
        }

        cleanup_heartbeat();
    });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "Open vid-save", true, None::<&str>)?;
    let folder_item =
        MenuItem::with_id(app, "open_folder", "Open downloads folder", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &folder_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("vid-save")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_and_focus_main_window(app),
            "open_folder" => {
                if let Err(err) = open_configured_downloads_folder() {
                    eprintln!("[vid-save] tray open folder error: {err}");
                }
            }
            "quit" => {
                QUIT_REQUESTED.store(true, Ordering::SeqCst);
                STOP_MONITOR.store(true, Ordering::SeqCst);
                cleanup_heartbeat();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let _tray = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Must be registered FIRST so launching a second instance focuses the existing window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_and_focus_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        // Live update checks hit https://github.com/vishalv22/vid-save/releases/latest/download/latest.json
        // (configured in tauri.conf.json). That GitHub repo/release must exist before updates work live.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Record exact exe path so the native host can relaunch this app on downloads.
            if let Ok(exe_path) = std::env::current_exe() {
                let _ = write_app_path(&exe_path);
            }
            build_tray(app.handle())?;
            spawn_background_monitor(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !QUIT_REQUESTED.load(Ordering::SeqCst) && load_settings().minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    STOP_MONITOR.store(true, Ordering::SeqCst);
                    cleanup_heartbeat();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            metadata::get_video_info,
            get_app_info,
            get_extension_connection_status,
            get_extension_setup_info,
            open_extension_folder,
            get_settings,
            update_settings,
            get_notification_permission,
            list_jobs,
            open_downloads_folder,
            start_download,
            open_social_link,
            pause_job,
            cancel_job,
            resume_job,
            remove_job,
            delete_job_file,
            clear_completed_jobs,
            get_ytdlp_info,
            update_ytdlp
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit)
            && (QUIT_REQUESTED.load(Ordering::SeqCst) || !load_settings().minimize_to_tray)
        {
            STOP_MONITOR.store(true, Ordering::SeqCst);
            cleanup_heartbeat();
        }
    });
}
