use vid_save_core::{VideoInfo, fetch_video_info_sync};

/// Tauri command: thin wrapper around `vid_save_core::fetch_video_info_sync`.
#[tauri::command]
pub async fn get_video_info(url: String) -> Result<VideoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_video_info_sync(&url))
        .await
        .map_err(|e| format!("Metadata task failed: {e}"))?
}
