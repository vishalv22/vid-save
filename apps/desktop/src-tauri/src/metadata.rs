use vid_save_core::{
    VideoInfo, create_fetch_cookie_file_from_session, fetch_video_info_sync,
    fetch_video_info_with_cookies, load_settings,
};

/// Tauri command: thin wrapper around `vid_save_core::fetch_video_info_sync`.
/// When "Use my browser login for downloads" is ON, reuses site-matched cookies
/// received from the extension during this session via a self-deleting temp file.
#[tauri::command]
pub async fn get_video_info(url: String) -> Result<VideoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if load_settings().use_browser_cookies {
            let temp_cookies = create_fetch_cookie_file_from_session(&url)?;
            fetch_video_info_with_cookies(&url, Some(temp_cookies.path()))
        } else {
            fetch_video_info_sync(&url)
        }
    })
    .await
    .map_err(|e| format!("Metadata task failed: {e}"))?
}
