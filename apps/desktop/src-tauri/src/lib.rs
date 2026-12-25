mod metadata;

use std::fs;
use std::process::Command;
use std::thread;
use std::time::Duration;
use vid_save_core::{DownloadJob, downloads_dir, list_jobs as load_all_jobs, write_heartbeat};

#[tauri::command]
fn list_jobs() -> Result<Vec<DownloadJob>, String> {
    load_all_jobs()
}

/// Opens ONLY the fixed Downloads\vid-save folder in Windows Explorer.
/// Never accepts an arbitrary path from the frontend.
#[tauri::command]
fn open_downloads_folder() -> Result<(), String> {
    let dir = downloads_dir()?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create downloads folder ({}): {e}", dir.display()))?;

    Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("Failed to open Explorer ({}): {e}", dir.display()))?;
    Ok(())
}

fn spawn_heartbeat_thread() {
    let _ = write_heartbeat();
    thread::spawn(|| loop {
        thread::sleep(Duration::from_secs(2));
        let _ = write_heartbeat();
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|_app| {
            spawn_heartbeat_thread();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            metadata::get_video_info,
            list_jobs,
            open_downloads_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
