pub mod cookies;
pub mod jobs;
pub mod settings;
pub mod ytdlp_update;

pub use cookies::{
    BrowserCookie, NO_BROWSER_COOKIES_MSG, TempCookieFile, YOUTUBE_COOKIES_BLOCKED_MSG,
    clear_cookie_cache, clear_session_cookies, cookie_domains_for_url, cookies_cache_dir,
    create_fetch_cookie_file_from_session, filter_cookies_for_url, format_netscape_cookies,
    is_youtube_signin_or_bot_error, is_youtube_url, job_cookies_path, merge_cookies,
    parse_netscape_cookies, read_session_cookies_for_url, read_session_cookies_for_url_from,
    restrict_file_permissions, session_cookies_path, write_job_cookies_for_url,
    write_job_cookies_from_session, write_netscape_cookies_file, write_session_cookies_merged,
    write_session_cookies_merged_to,
};
pub use jobs::{
    DEAD_WORKER_STALE_MS, DownloadJob, DownloadMode, DownloadRequest, JobNotificationEvent,
    JobStatus, OutputEvent, ProgressUpdate, STALL_THRESHOLD_MS, UNEXPECTED_STOP_ERROR,
    ValidatedDownloadRequest, app_data_dir, apply_progress_update, build_download_args,
    build_download_args_with_cookies, can_cancel, can_delete_file, can_pause, can_remove,
    can_resume, delete_file_inside_allowed_dirs, delete_file_inside_dir, delete_job,
    delete_job_in_dir, detect_terminal_transitions, downloads_dir, generate_job_id,
    heartbeat_path, is_heartbeat_fresh, is_heartbeat_fresh_at, is_pid_alive, is_valid_format_id,
    is_valid_job_id, jobs_dir, kill_process_tree, list_jobs, list_jobs_in_dir, load_job,
    load_job_in_dir, new_queued_job, now_millis, parse_already_downloaded_path, parse_output_line,
    recover_stale_jobs, recover_stale_jobs_in_dir, resolve_ffmpeg_path, resolve_host_exe_path,
    save_job, save_job_in_dir, seed_status_tracker, truncate_notification_text,
    update_stall_state, validate_download_request, write_heartbeat, write_heartbeat_to,
};
pub use settings::{
    ExtensionConnectionStatus, Settings, allowed_download_dirs, app_path_file,
    extension_last_seen_path, load_settings, load_settings_from, read_extension_last_seen,
    read_extension_last_seen_from, read_validated_app_path, remove_heartbeat_at, save_settings,
    save_settings_to, settings_path, validate_download_dir, write_app_path, write_app_path_to,
    write_extension_last_seen, write_extension_last_seen_to,
};
pub use ytdlp_update::{
    YtDlpInfo, YtDlpUpdateResult, get_ytdlp_version, inspect_native_host_ytdlp,
    native_host_ytdlp_path, parse_ytdlp_version, update_ytdlp_binary,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use url::Url;

const YTDLP_TIMEOUT: Duration = Duration::from_secs(60);
const YTDLP_SIDECAR_NAME: &str = "yt-dlp-x86_64-pc-windows-msvc.exe";
const YTDLP_EXE_NAME: &str = "yt-dlp.exe";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VideoInfo {
    pub id: String,
    pub title: String,
    pub uploader: Option<String>,
    pub duration_seconds: Option<f64>,
    pub thumbnail_url: Option<String>,
    pub webpage_url: String,
    pub extractor: Option<String>,
    pub video_options: Vec<VideoOption>,
    pub audio_options: Vec<AudioOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VideoOption {
    pub format_id: String,
    pub label: String,
    pub height: u32,
    pub fps: Option<u32>,
    pub container: String,
    pub has_audio: bool,
    pub audio_format_id: Option<String>,
    pub size_bytes: Option<u64>,
    pub size_is_estimate: bool,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AudioOption {
    pub format_id: String,
    pub label: String,
    pub bitrate_kbps: u32,
    pub container: String,
    pub size_bytes: Option<u64>,
    pub size_is_estimate: bool,
    pub is_default: bool,
}

#[derive(Debug, Clone)]
struct RawAudioCandidate {
    format_id: String,
    bitrate_kbps: u32,
    container: String,
    size_bytes: Option<u64>,
    size_is_estimate: bool,
}

#[derive(Debug, Clone)]
struct RawVideoCandidate {
    format_id: String,
    height: u32,
    fps: Option<u32>,
    container: String,
    has_audio: bool,
    tbr: f64,
    size_bytes: Option<u64>,
    size_is_estimate: bool,
}

/// Validates that `input` is a non-empty `http://` or `https://` URL with a host.
pub fn validate_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Please enter a video URL.".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("Invalid URL: URLs cannot start with '-'.".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!(
                "Unsupported URL scheme '{other}'. Only http and https URLs are allowed."
            ));
        }
    }
    if parsed.host_str().map(str::is_empty).unwrap_or(true) {
        return Err("Invalid URL: missing host name.".to_string());
    }
    Ok(parsed.as_str().to_string())
}

/// Resolves the yt-dlp binary in required priority order:
/// 1. `VID_SAVE_YTDLP` environment variable
/// 2. Next to the current app executable
/// 3. Dev binaries folder (`apps/desktop/src-tauri/binaries/yt-dlp-x86_64-pc-windows-msvc.exe`)
/// 4. System `PATH`
pub fn resolve_ytdlp_path() -> Result<PathBuf, String> {
    let mut searched = Vec::new();

    // 1. Environment variable override
    if let Ok(env_val) = std::env::var("VID_SAVE_YTDLP") {
        let trimmed = env_val.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate.is_file() {
                return Ok(candidate);
            }
            searched.push(format!("VID_SAVE_YTDLP ({})", candidate.display()));
        }
    }

    // 2. Next to the app executable
    if let Ok(exe_path) = std::env::current_exe()
        && let Some(exe_dir) = exe_path.parent()
    {
        for name in [YTDLP_EXE_NAME, YTDLP_SIDECAR_NAME] {
            let candidate = exe_dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
            searched.push(candidate.display().to_string());
        }
    }

    // 3. Dev binaries folder
    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("apps")
        .join("desktop")
        .join("src-tauri")
        .join("binaries")
        .join(YTDLP_SIDECAR_NAME);
    if dev_candidate.is_file() {
        return Ok(dev_candidate);
    }
    searched.push(dev_candidate.display().to_string());

    // 4. PATH
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in [YTDLP_EXE_NAME, YTDLP_SIDECAR_NAME] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    searched.push(format!("PATH ({YTDLP_EXE_NAME})"));

    Err(format!(
        "yt-dlp executable not found. Run scripts/fetch-ytdlp.ps1 or set VID_SAVE_YTDLP. Searched: {}",
        searched.join(", ")
    ))
}

/// Runs yt-dlp with separate arguments (never via shell) and enforces a 60s timeout.
pub fn run_ytdlp_json(ytdlp_path: &Path, url: &str) -> Result<String, String> {
    run_ytdlp_json_with_cookies(ytdlp_path, url, None)
}

/// Runs yt-dlp with an optional temporary Netscape cookies file.
pub fn run_ytdlp_json_with_cookies(
    ytdlp_path: &Path,
    url: &str,
    cookies_path: Option<&Path>,
) -> Result<String, String> {
    let mut cmd = Command::new(ytdlp_path);
    cmd.args(["--dump-single-json", "--no-playlist", "--no-warnings"]);
    if let Some(cp) = cookies_path {
        cmd.arg("--cookies").arg(cp);
    }
    cmd.args(["--", url])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start yt-dlp ({}): {e}", ytdlp_path.display()))?;

    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture yt-dlp stdout.".to_string())?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture yt-dlp stderr.".to_string())?;

    // Drain stdout and stderr concurrently to avoid pipe deadlocks on large JSON outputs.
    let stdout_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr_pipe.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });

    let deadline = Instant::now() + YTDLP_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "yt-dlp timed out after {} seconds while fetching video info.",
                        YTDLP_TIMEOUT.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(100));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Failed while waiting for yt-dlp: {e}"));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();

    if !status.success() {
        return Err(format_ytdlp_error_with_cookies(
            &stderr,
            status.code(),
            url,
            cookies_path.is_some(),
        ));
    }

    if stdout.trim().is_empty() {
        return Err("yt-dlp returned empty metadata output.".to_string());
    }

    Ok(stdout)
}

/// Fetches and normalizes metadata for a video URL using the local yt-dlp binary.
pub fn fetch_video_info_sync(raw_url: &str) -> Result<VideoInfo, String> {
    fetch_video_info_with_cookies(raw_url, None)
}

/// Fetches and normalizes metadata with an optional temporary Netscape cookies file.
pub fn fetch_video_info_with_cookies(
    raw_url: &str,
    cookies_path: Option<&Path>,
) -> Result<VideoInfo, String> {
    let url = validate_url(raw_url)?;
    let ytdlp_path = resolve_ytdlp_path()?;
    let raw_json = run_ytdlp_json_with_cookies(&ytdlp_path, &url, cookies_path)?;
    normalize_ytdlp_json(&raw_json)
}

/// Formats yt-dlp errors, returning the exact friendly YouTube message when YouTube
/// still blocks a request even with browser cookies attached.
pub fn format_ytdlp_error_with_cookies(
    stderr: &str,
    exit_code: Option<i32>,
    url: &str,
    used_cookies: bool,
) -> String {
    if used_cookies && is_youtube_url(url) && is_youtube_signin_or_bot_error(stderr) {
        return YOUTUBE_COOKIES_BLOCKED_MSG.to_string();
    }
    format_ytdlp_error(stderr, exit_code)
}


pub fn format_ytdlp_error(stderr: &str, exit_code: Option<i32>) -> String {
    let cleaned: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| line.strip_prefix("ERROR:").map(str::trim).unwrap_or(line))
        .filter(|line| !line.is_empty())
        .collect();

    if cleaned.is_empty() {
        return match exit_code {
            Some(code) => format!("yt-dlp failed with exit code {code}."),
            None => "yt-dlp failed unexpectedly.".to_string(),
        };
    }

    let joined = cleaned.join(" | ");
    const MAX_LEN: usize = 400;
    if joined.chars().count() > MAX_LEN {
        let truncated: String = joined.chars().take(MAX_LEN).collect();
        format!("{truncated}...")
    } else {
        joined
    }
}

/// Parses and normalizes yt-dlp `--dump-single-json` output into `VideoInfo`.
pub fn normalize_ytdlp_json(raw_json: &str) -> Result<VideoInfo, String> {
    let root: Value = serde_json::from_str(raw_json)
        .map_err(|e| format!("Failed to parse yt-dlp metadata JSON: {e}"))?;

    let entry = extract_primary_entry(&root)?;

    let id = non_empty_string(entry.get("id"))
        .ok_or_else(|| "Metadata is missing a video id.".to_string())?;
    let title = non_empty_string(entry.get("title")).unwrap_or_else(|| id.clone());
    let uploader =
        non_empty_string(entry.get("uploader")).or_else(|| non_empty_string(entry.get("channel")));
    let duration_seconds = entry
        .get("duration")
        .and_then(Value::as_f64)
        .filter(|d| d.is_finite() && *d >= 0.0);
    let thumbnail_url = extract_thumbnail_url(entry);
    let webpage_url = non_empty_string(entry.get("webpage_url"))
        .or_else(|| non_empty_string(entry.get("original_url")))
        .unwrap_or_default();
    let extractor = non_empty_string(entry.get("extractor_key"))
        .or_else(|| non_empty_string(entry.get("extractor")));

    let formats = entry
        .get("formats")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut raw_videos: Vec<RawVideoCandidate> = Vec::new();
    let mut raw_audios: Vec<RawAudioCandidate> = Vec::new();

    for fmt in formats {
        if !fmt.is_object() {
            continue;
        }
        let Some(format_id) = non_empty_string(fmt.get("format_id")) else {
            continue;
        };

        let container = non_empty_string(fmt.get("ext"))
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_else(|| "unknown".to_string());

        if is_unusable_format(fmt, &container) {
            continue;
        }

        let vcodec = non_empty_string(fmt.get("vcodec")).map(|s| s.to_ascii_lowercase());
        let acodec = non_empty_string(fmt.get("acodec")).map(|s| s.to_ascii_lowercase());
        let height = fmt
            .get("height")
            .and_then(value_to_positive_u32);

        let has_video = match vcodec.as_deref() {
            Some("none") => false,
            Some(_) => height.is_some(),
            None => height.is_some(),
        };
        let has_audio = matches!(acodec.as_deref(), Some(codec) if codec != "none");

        if !has_video && !has_audio {
            continue;
        }

        let (size_bytes, size_is_estimate) = extract_size(fmt);

        if has_video {
            let Some(height) = height else {
                continue;
            };
            let fps = fmt.get("fps").and_then(value_to_positive_rounded_u32);
            let tbr = fmt
                .get("tbr")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
                .or_else(|| {
                    fmt.get("vbr")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite() && *v > 0.0)
                })
                .unwrap_or(0.0);

            raw_videos.push(RawVideoCandidate {
                format_id,
                height,
                fps,
                container,
                has_audio,
                tbr,
                size_bytes,
                size_is_estimate,
            });
        } else {
            let bitrate_kbps = fmt
                .get("abr")
                .and_then(value_to_positive_rounded_u32)
                .or_else(|| fmt.get("tbr").and_then(value_to_positive_rounded_u32))
                .unwrap_or(0);

            raw_audios.push(RawAudioCandidate {
                format_id,
                bitrate_kbps,
                container,
                size_bytes,
                size_is_estimate,
            });
        }
    }

    let all_audio_options = build_audio_options(raw_audios);
    let video_options = build_video_options(raw_videos, &all_audio_options);
    let audio_options = bucket_audio_options(all_audio_options);

    Ok(VideoInfo {
        id,
        title,
        uploader,
        duration_seconds,
        thumbnail_url,
        webpage_url,
        extractor,
        video_options,
        audio_options,
    })
}

fn extract_primary_entry(root: &Value) -> Result<&Value, String> {
    if !root.is_object() {
        return Err("Unexpected metadata format: expected JSON object.".to_string());
    }
    if root.get("formats").and_then(Value::as_array).is_some() {
        return Ok(root);
    }
    if let Some(entries) = root.get("entries").and_then(Value::as_array)
        && let Some(first) = entries.iter().find(|e| e.is_object())
    {
        return Ok(first);
    }
    Ok(root)
}

fn non_empty_string(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn extract_thumbnail_url(entry: &Value) -> Option<String> {
    if let Some(url) = non_empty_string(entry.get("thumbnail")) {
        return Some(url);
    }
    entry
        .get("thumbnails")
        .and_then(Value::as_array)
        .and_then(|list| {
            list.iter()
                .rev()
                .find_map(|item| non_empty_string(item.get("url")))
        })
}

fn is_unusable_format(fmt: &Value, container: &str) -> bool {
    if matches!(
        container,
        "mhtml" | "jpg" | "jpeg" | "png" | "webp" | "vtt" | "srt" | "ttml"
    ) {
        return true;
    }
    if let Some(note) = non_empty_string(fmt.get("format_note"))
        && note.to_ascii_lowercase().contains("storyboard")
    {
        return true;
    }
    if let Some(protocol) = non_empty_string(fmt.get("protocol"))
        && protocol.to_ascii_lowercase().contains("mhtml")
    {
        return true;
    }
    false
}

fn value_to_positive_u32(val: &Value) -> Option<u32> {
    val.as_u64()
        .and_then(|v| u32::try_from(v).ok())
        .or_else(|| {
            val.as_f64()
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v.round() as u32)
        })
        .filter(|v| *v > 0)
}

fn value_to_positive_rounded_u32(val: &Value) -> Option<u32> {
    val.as_f64()
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.round() as u32)
        .filter(|v| *v > 0)
}

fn value_to_positive_u64(val: &Value) -> Option<u64> {
    val.as_u64()
        .or_else(|| {
            val.as_f64()
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v.round() as u64)
        })
        .filter(|v| *v > 0)
}

fn extract_size(fmt: &Value) -> (Option<u64>, bool) {
    if let Some(exact) = fmt.get("filesize").and_then(value_to_positive_u64) {
        return (Some(exact), false);
    }
    if let Some(approx) = fmt.get("filesize_approx").and_then(value_to_positive_u64) {
        return (Some(approx), true);
    }
    (None, false)
}

fn display_container(container: &str) -> String {
    match container {
        "mp4" => "MP4".to_string(),
        "webm" => "WebM".to_string(),
        "mkv" => "MKV".to_string(),
        "mov" => "MOV".to_string(),
        "m4a" => "M4A".to_string(),
        "mp3" => "MP3".to_string(),
        "aac" => "AAC".to_string(),
        "ogg" => "OGG".to_string(),
        "opus" => "Opus".to_string(),
        "flac" => "FLAC".to_string(),
        "wav" => "WAV".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

fn video_container_rank(container: &str) -> u8 {
    match container {
        "mp4" => 0,
        "mov" => 1,
        "mkv" => 2,
        "webm" => 3,
        _ => 4,
    }
}

fn audio_container_rank(container: &str) -> u8 {
    match container {
        "m4a" => 0,
        "mp3" => 1,
        "mp4" => 2,
        "aac" => 3,
        "ogg" => 4,
        "opus" => 5,
        "webm" => 6,
        _ => 7,
    }
}

fn build_audio_options(candidates: Vec<RawAudioCandidate>) -> Vec<AudioOption> {
    let mut best_by_key: HashMap<(u32, String), RawAudioCandidate> = HashMap::new();

    for cand in candidates {
        let key = (cand.bitrate_kbps, cand.container.clone());
        match best_by_key.get(&key) {
            Some(existing) if !is_better_audio(&cand, existing) => {}
            _ => {
                best_by_key.insert(key, cand);
            }
        }
    }

    let mut deduped: Vec<RawAudioCandidate> = best_by_key.into_values().collect();
    deduped.sort_by(|a, b| {
        b.bitrate_kbps
            .cmp(&a.bitrate_kbps)
            .then_with(|| audio_container_rank(&a.container).cmp(&audio_container_rank(&b.container)))
            .then_with(|| b.size_bytes.unwrap_or(0).cmp(&a.size_bytes.unwrap_or(0)))
            .then_with(|| a.format_id.cmp(&b.format_id))
    });

    deduped
        .into_iter()
        .enumerate()
        .map(|(idx, cand)| {
            let disp = display_container(&cand.container);
            let label = if cand.bitrate_kbps > 0 {
                format!("{} kbps {disp}", cand.bitrate_kbps)
            } else {
                disp
            };
            AudioOption {
                format_id: cand.format_id,
                label,
                bitrate_kbps: cand.bitrate_kbps,
                container: cand.container,
                size_bytes: cand.size_bytes,
                size_is_estimate: cand.size_bytes.is_some() && cand.size_is_estimate,
                is_default: idx == 0,
            }
        })
        .collect()
}

const AUDIO_TARGET_BITRATES: [u32; 5] = [320, 192, 128, 96, 64];
const M4A_PREFERENCE_TOLERANCE_KBPS: u32 = 8;

/// Buckets deduplicated audio options into at most 5 general sizes targeting
/// roughly 320, 192, 128, 96, and 64 kbps. Within each bucket, prefers M4A
/// over other containers when bitrates are close to the nearest candidate.
fn bucket_audio_options(options: Vec<AudioOption>) -> Vec<AudioOption> {
    if options.is_empty() {
        return options;
    }

    let mut buckets: [Vec<AudioOption>; 5] = Default::default();
    for opt in options {
        let best_idx = AUDIO_TARGET_BITRATES
            .iter()
            .enumerate()
            .min_by_key(|(_, target)| opt.bitrate_kbps.abs_diff(**target))
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        buckets[best_idx].push(opt);
    }

    let mut selected: Vec<AudioOption> = Vec::with_capacity(AUDIO_TARGET_BITRATES.len());
    for (idx, bucket) in buckets.into_iter().enumerate() {
        if bucket.is_empty() {
            continue;
        }
        let target = AUDIO_TARGET_BITRATES[idx];
        let min_diff = bucket
            .iter()
            .map(|a| a.bitrate_kbps.abs_diff(target))
            .min()
            .unwrap_or(0);
        let threshold = min_diff.saturating_add(M4A_PREFERENCE_TOLERANCE_KBPS);

        let mut close: Vec<AudioOption> = bucket
            .into_iter()
            .filter(|a| a.bitrate_kbps.abs_diff(target) <= threshold)
            .collect();

        close.sort_by(|a, b| {
            (a.container != "m4a")
                .cmp(&(b.container != "m4a"))
                .then_with(|| a.bitrate_kbps.abs_diff(target).cmp(&b.bitrate_kbps.abs_diff(target)))
                .then_with(|| audio_container_rank(&a.container).cmp(&audio_container_rank(&b.container)))
                .then_with(|| b.size_bytes.is_some().cmp(&a.size_bytes.is_some()))
                .then_with(|| {
                    (b.size_bytes.is_some() && !b.size_is_estimate)
                        .cmp(&(a.size_bytes.is_some() && !a.size_is_estimate))
                })
                .then_with(|| b.size_bytes.unwrap_or(0).cmp(&a.size_bytes.unwrap_or(0)))
                .then_with(|| a.format_id.cmp(&b.format_id))
        });

        if let Some(winner) = close.into_iter().next() {
            selected.push(winner);
        }
    }

    selected.sort_by(|a, b| {
        b.bitrate_kbps
            .cmp(&a.bitrate_kbps)
            .then_with(|| audio_container_rank(&a.container).cmp(&audio_container_rank(&b.container)))
            .then_with(|| b.size_bytes.unwrap_or(0).cmp(&a.size_bytes.unwrap_or(0)))
            .then_with(|| a.format_id.cmp(&b.format_id))
    });

    for (idx, opt) in selected.iter_mut().enumerate() {
        opt.is_default = idx == 0;
    }

    selected
}

fn is_better_audio(cand: &RawAudioCandidate, existing: &RawAudioCandidate) -> bool {
    let cand_has_size = cand.size_bytes.is_some();
    let ex_has_size = existing.size_bytes.is_some();
    if cand_has_size != ex_has_size {
        return cand_has_size;
    }
    let cand_exact = cand_has_size && !cand.size_is_estimate;
    let ex_exact = ex_has_size && !existing.size_is_estimate;
    if cand_exact != ex_exact {
        return cand_exact;
    }
    cand.size_bytes.unwrap_or(0) > existing.size_bytes.unwrap_or(0)
}

fn pick_best_audio_for_video<'a>(
    video_container: &str,
    audio_options: &'a [AudioOption],
) -> Option<&'a AudioOption> {
    if audio_options.is_empty() {
        return None;
    }
    let preferred = match video_container {
        "mp4" | "mov" => &["m4a", "mp4", "aac"][..],
        "webm" => &["webm", "opus", "ogg"][..],
        _ => &["m4a", "mp4", "aac"][..],
    };
    audio_options
        .iter()
        .find(|a| preferred.contains(&a.container.as_str()))
        .or_else(|| audio_options.first())
}

fn build_video_options(
    candidates: Vec<RawVideoCandidate>,
    audio_options: &[AudioOption],
) -> Vec<VideoOption> {
    let mut best_by_key: HashMap<(u32, Option<u32>, String), RawVideoCandidate> = HashMap::new();

    for cand in candidates {
        let key = (cand.height, cand.fps, cand.container.clone());
        match best_by_key.get(&key) {
            Some(existing) if !is_better_video(&cand, existing) => {}
            _ => {
                best_by_key.insert(key, cand);
            }
        }
    }

    let mut deduped: Vec<RawVideoCandidate> = best_by_key.into_values().collect();

    // When both MP4 and WebM exist at the same height+fps, keep only MP4.
    let mp4_qualities: HashSet<(u32, Option<u32>)> = deduped
        .iter()
        .filter(|c| c.container == "mp4")
        .map(|c| (c.height, c.fps))
        .collect();
    deduped.retain(|c| c.container != "webm" || !mp4_qualities.contains(&(c.height, c.fps)));

    // Hide video options below 360p when any option at 360p or higher exists.
    if deduped.iter().any(|c| c.height >= 360) {
        deduped.retain(|c| c.height >= 360);
    }

    deduped.sort_by(|a, b| {
        b.height
            .cmp(&a.height)
            .then_with(|| b.fps.unwrap_or(0).cmp(&a.fps.unwrap_or(0)))
            .then_with(|| video_container_rank(&a.container).cmp(&video_container_rank(&b.container)))
            .then_with(|| b.tbr.total_cmp(&a.tbr))
            .then_with(|| a.format_id.cmp(&b.format_id))
    });

    deduped
        .into_iter()
        .enumerate()
        .map(|(idx, cand)| {
            let (audio_format_id, size_bytes, size_is_estimate) = if cand.has_audio {
                (
                    None,
                    cand.size_bytes,
                    cand.size_bytes.is_some() && cand.size_is_estimate,
                )
            } else if let Some(audio) = pick_best_audio_for_video(&cand.container, audio_options) {
                let (combined_size, combined_est) = match (cand.size_bytes, audio.size_bytes) {
                    (Some(vs), Some(a_size)) => (Some(vs.saturating_add(a_size)), true),
                    _ => (None, false),
                };
                (Some(audio.format_id.clone()), combined_size, combined_est)
            } else {
                (
                    None,
                    cand.size_bytes,
                    cand.size_bytes.is_some() && cand.size_is_estimate,
                )
            };

            let disp = display_container(&cand.container);
            let fps_suffix = match cand.fps {
                Some(f) if f > 30 => format!("{f}"),
                _ => String::new(),
            };
            let label = format!("{}p{fps_suffix} {disp}", cand.height);

            VideoOption {
                format_id: cand.format_id,
                label,
                height: cand.height,
                fps: cand.fps,
                container: cand.container,
                has_audio: cand.has_audio,
                audio_format_id,
                size_bytes,
                size_is_estimate,
                is_default: idx == 0,
            }
        })
        .collect()
}

fn is_better_video(cand: &RawVideoCandidate, existing: &RawVideoCandidate) -> bool {
    let cand_has_size = cand.size_bytes.is_some();
    let ex_has_size = existing.size_bytes.is_some();
    if cand_has_size != ex_has_size {
        return cand_has_size;
    }
    if (cand.tbr - existing.tbr).abs() > f64::EPSILON {
        return cand.tbr > existing.tbr;
    }
    if cand.has_audio != existing.has_audio {
        return cand.has_audio;
    }
    let cand_exact = cand_has_size && !cand.size_is_estimate;
    let ex_exact = ex_has_size && !existing.size_is_estimate;
    if cand_exact != ex_exact {
        return cand_exact;
    }
    cand.format_id < existing.format_id
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_FIXTURE: &str = include_str!("../tests/fixtures/sample_video.json");

    #[test]
    fn url_validation_accepts_http_and_https() {
        assert_eq!(
            validate_url("https://www.youtube.com/watch?v=aqz-KE-bpKQ").unwrap(),
            "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
        );
        assert_eq!(
            validate_url("  http://example.com/video  ").unwrap(),
            "http://example.com/video"
        );
    }

    #[test]
    fn url_validation_rejects_disallowed_inputs() {
        assert!(validate_url("").is_err());
        assert!(validate_url("   ").is_err());
        assert!(validate_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("ftp://example.com/file.mp4").is_err());
        assert!(validate_url("--exec calc.exe").is_err());
        assert!(validate_url("not a url").is_err());
    }

    #[test]
    fn normalize_extracts_top_level_fields() {
        let info = normalize_ytdlp_json(SAMPLE_FIXTURE).expect("fixture should normalize");
        assert_eq!(info.id, "sample123");
        assert_eq!(info.title, "Sample Test Video");
        assert_eq!(info.uploader.as_deref(), Some("Test Channel"));
        assert_eq!(info.duration_seconds, Some(125.5));
        assert_eq!(
            info.thumbnail_url.as_deref(),
            Some("https://example.com/thumb.jpg")
        );
        assert_eq!(info.webpage_url, "https://example.com/watch?v=sample123");
        assert_eq!(info.extractor.as_deref(), Some("youtube"));
    }

    #[test]
    fn normalize_skips_storyboard_and_unusable_formats() {
        let info = normalize_ytdlp_json(SAMPLE_FIXTURE).expect("fixture should normalize");
        assert!(
            info.video_options
                .iter()
                .all(|v| v.format_id != "sb0" && v.format_id != "none0")
        );
        assert!(
            info.audio_options
                .iter()
                .all(|a| a.format_id != "sb0" && a.format_id != "none0")
        );
    }

    #[test]
    fn normalize_audio_options_sorted_deduped_and_prefers_m4a() {
        let info = normalize_ytdlp_json(SAMPLE_FIXTURE).expect("fixture should normalize");
        // Two 128 kbps m4a formats deduplicate keeping exact-size 140.
        // In bucketing: 160 kbps WebM maps to the 192 target (tie with 128 -> higher target);
        // 128 kbps M4A and 128 kbps WebM both map to 128, and M4A wins.
        let labels: Vec<&str> = info.audio_options.iter().map(|a| a.label.as_str()).collect();
        assert_eq!(labels, vec!["160 kbps WebM", "128 kbps M4A"]);

        assert!(info.audio_options[0].is_default);
        assert!(!info.audio_options[1].is_default);

        // 160 kbps WebM uses filesize_approx -> estimate = true
        assert_eq!(info.audio_options[0].format_id, "251");
        assert_eq!(info.audio_options[0].size_bytes, Some(2_000_000));
        assert!(info.audio_options[0].size_is_estimate);

        // 128 kbps M4A kept format_id 140 (exact size) over 140-approx and 250 WebM
        assert_eq!(info.audio_options[1].format_id, "140");
        assert_eq!(info.audio_options[1].size_bytes, Some(1_600_000));
        assert!(!info.audio_options[1].size_is_estimate);
    }

    fn make_audio(id: &str, bitrate_kbps: u32, container: &str, size_bytes: Option<u64>) -> AudioOption {
        AudioOption {
            format_id: id.to_string(),
            label: format!("{} kbps {}", bitrate_kbps, display_container(container)),
            bitrate_kbps,
            container: container.to_string(),
            size_bytes,
            size_is_estimate: false,
            is_default: false,
        }
    }

    #[test]
    fn bucket_audio_reduces_many_formats_to_max_five_nearest_targets() {
        let many = vec![
            make_audio("a384", 384, "m4a", Some(30_000_000)),
            make_audio("a320", 320, "webm", Some(25_000_000)),
            make_audio("a310", 310, "webm", Some(24_000_000)),
            make_audio("a256", 256, "m4a", Some(20_000_000)),
            make_audio("a195", 195, "m4a", Some(15_000_000)),
            make_audio("a165", 165, "webm", Some(13_000_000)),
            make_audio("a135", 135, "webm", Some(10_500_000)),
            make_audio("a128", 128, "webm", Some(10_000_000)),
            make_audio("a98", 98, "webm", Some(7_800_000)),
            make_audio("a90", 90, "webm", Some(7_200_000)),
            make_audio("a65", 65, "webm", Some(5_200_000)),
            make_audio("a48", 48, "m4a", Some(3_800_000)),
        ];
        let bucketed = bucket_audio_options(many);
        assert_eq!(bucketed.len(), 5);
        let ids: Vec<&str> = bucketed.iter().map(|a| a.format_id.as_str()).collect();
        assert_eq!(ids, vec!["a320", "a195", "a128", "a98", "a65"]);
        assert_eq!(bucketed.iter().filter(|a| a.is_default).count(), 1);
        assert!(bucketed[0].is_default);
    }

    #[test]
    fn bucket_audio_prefers_m4a_when_close_but_not_when_far() {
        let formats = vec![
            make_audio("w128", 128, "webm", Some(10_000_000)),
            make_audio("m132", 132, "m4a", Some(10_300_000)),
            make_audio("w65", 65, "webm", Some(5_200_000)),
            make_audio("m49", 49, "m4a", Some(3_800_000)),
        ];
        let bucketed = bucket_audio_options(formats);
        let ids: Vec<&str> = bucketed.iter().map(|a| a.format_id.as_str()).collect();
        // 132 m4a (diff 4) is within 8 kbps of 128 webm (diff 0) -> M4A wins.
        // 49 m4a (diff 15) is more than 8 kbps worse than 65 webm (diff 1) -> WebM wins.
        assert_eq!(ids, vec!["m132", "w65"]);
    }

    #[test]
    fn bucket_audio_returns_what_exists_when_fewer_formats() {
        let two = vec![
            make_audio("m192", 192, "m4a", Some(15_000_000)),
            make_audio("w64", 64, "webm", Some(5_000_000)),
        ];
        let bucketed = bucket_audio_options(two);
        let ids: Vec<&str> = bucketed.iter().map(|a| a.format_id.as_str()).collect();
        assert_eq!(ids, vec!["m192", "w64"]);
        assert!(bucketed[0].is_default);
        assert!(!bucketed[1].is_default);

        assert!(bucket_audio_options(vec![]).is_empty());
    }

    #[test]
    fn video_audio_pairing_still_uses_unbucketed_m4a() {
        let json = r#"{
            "id": "pair1",
            "title": "Pairing Test",
            "formats": [
                {
                    "format_id": "137",
                    "ext": "mp4",
                    "height": 1080,
                    "fps": 30,
                    "vcodec": "avc1",
                    "acodec": "none",
                    "tbr": 4000,
                    "filesize": 40000000
                },
                {
                    "format_id": "250",
                    "ext": "webm",
                    "vcodec": "none",
                    "acodec": "opus",
                    "abr": 65,
                    "filesize": 5000000
                },
                {
                    "format_id": "139",
                    "ext": "m4a",
                    "vcodec": "none",
                    "acodec": "mp4a",
                    "abr": 49,
                    "filesize": 3800000
                }
            ]
        }"#;
        let info = normalize_ytdlp_json(json).expect("should normalize");
        // Audio options bucket drops 49 m4a in favor of closer 65 webm
        assert_eq!(info.audio_options.len(), 1);
        assert_eq!(info.audio_options[0].format_id, "250");
        // Video option pairing still picks 139 m4a for mp4 compatibility
        assert_eq!(info.video_options.len(), 1);
        assert_eq!(info.video_options[0].audio_format_id.as_deref(), Some("139"));
        assert_eq!(info.video_options[0].size_bytes, Some(43_800_000));
        assert!(info.video_options[0].size_is_estimate);
    }

    #[test]
    fn normalize_video_options_sorted_deduped_paired_and_size_flags() {
        let info = normalize_ytdlp_json(SAMPLE_FIXTURE).expect("fixture should normalize");
        // 1440p WebM has no MP4 peer so it is kept.
        // 1080p60 WebM (303) is dropped because 1080p60 MP4 (299) exists.
        // 240p MP4 (160) is hidden because >= 360p options exist.
        let labels: Vec<&str> = info.video_options.iter().map(|v| v.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["1440p WebM", "1080p60 MP4", "720p MP4", "480p MP4", "360p MP4"]
        );

        // Only first (best) is default
        assert_eq!(
            info.video_options.iter().filter(|v| v.is_default).count(),
            1
        );
        assert!(info.video_options[0].is_default);

        // 1440p WebM-only kept and paired with WebM 251 (approx 2_000_000)
        let v1440_webm = &info.video_options[0];
        assert_eq!(v1440_webm.format_id, "271");
        assert_eq!(v1440_webm.audio_format_id.as_deref(), Some("251"));
        assert_eq!(v1440_webm.size_bytes, Some(62_000_000));
        assert!(v1440_webm.size_is_estimate);

        // 1080p60 MP4 deduplicated: 299 (with size 40_000_000) beats 299-nosize; paired with M4A 140 (1_600_000)
        let v1080_mp4 = &info.video_options[1];
        assert_eq!(v1080_mp4.format_id, "299");
        assert!(!v1080_mp4.has_audio);
        assert_eq!(v1080_mp4.audio_format_id.as_deref(), Some("140"));
        assert_eq!(v1080_mp4.size_bytes, Some(41_600_000));
        assert!(v1080_mp4.size_is_estimate);

        // 720p MP4 progressive (has_audio = true) keeps exact filesize, no audio_format_id
        let v720 = &info.video_options[2];
        assert_eq!(v720.format_id, "22");
        assert!(v720.has_audio);
        assert_eq!(v720.audio_format_id, None);
        assert_eq!(v720.size_bytes, Some(15_000_000));
        assert!(!v720.size_is_estimate);

        // 480p MP4 video-only with no size -> stays null even when paired with known audio
        let v480 = &info.video_options[3];
        assert_eq!(v480.format_id, "135");
        assert_eq!(v480.audio_format_id.as_deref(), Some("140"));
        assert_eq!(v480.size_bytes, None);
        assert!(!v480.size_is_estimate);

        // 360p MP4 progressive with filesize_approx -> estimate = true
        let v360 = &info.video_options[4];
        assert_eq!(v360.format_id, "18");
        assert!(v360.has_audio);
        assert_eq!(v360.audio_format_id, None);
        assert_eq!(v360.size_bytes, Some(6_500_000));
        assert!(v360.size_is_estimate);
    }

    #[test]
    fn normalize_keeps_sub_360p_when_no_higher_option_exists() {
        let json = r#"{
            "id": "tiny1",
            "title": "Tiny Clip",
            "formats": [
                {
                    "format_id": "160",
                    "ext": "mp4",
                    "height": 240,
                    "fps": 30,
                    "vcodec": "avc1",
                    "acodec": "mp4a",
                    "filesize": 1000000
                }
            ]
        }"#;
        let info = normalize_ytdlp_json(json).expect("should normalize");
        assert_eq!(info.video_options.len(), 1);
        assert_eq!(info.video_options[0].label, "240p MP4");
        assert!(info.video_options[0].is_default);
    }

    #[test]
    fn normalize_rejects_bad_json_without_panicking() {
        assert!(normalize_ytdlp_json("not json").is_err());
        assert!(normalize_ytdlp_json("[]").is_err());
        assert!(normalize_ytdlp_json("{}").is_err());
    }

    #[test]
    fn format_ytdlp_error_cleans_and_trims() {
        let msg = format_ytdlp_error("  ERROR: [youtube] xyz: Video unavailable\n\n", Some(1));
        assert_eq!(msg, "[youtube] xyz: Video unavailable");
        assert_eq!(format_ytdlp_error("", Some(2)), "yt-dlp failed with exit code 2.");

        // With cookies on YouTube sign-in/bot error -> exact friendly message
        assert_eq!(
            format_ytdlp_error_with_cookies(
                "ERROR: [youtube] xyz: Sign in to confirm you're not a bot",
                Some(1),
                "https://www.youtube.com/watch?v=abc",
                true,
            ),
            YOUTUBE_COOKIES_BLOCKED_MSG
        );

        // Without cookies -> unchanged raw formatted error (mapped by UI as before)
        assert_eq!(
            format_ytdlp_error_with_cookies(
                "ERROR: [youtube] xyz: Sign in to confirm you're not a bot",
                Some(1),
                "https://www.youtube.com/watch?v=abc",
                false,
            ),
            "[youtube] xyz: Sign in to confirm you're not a bot"
        );
    }

    #[test]
    #[ignore = "Live network test against YouTube; run with --ignored --nocapture"]
    fn live_youtube_metadata() {
        let url = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
        let info = fetch_video_info_sync(url).expect("live get_video_info failed");
        println!(
            "TITLE={} | VIDEO_OPTIONS={} | AUDIO_OPTIONS={} | DEFAULT_VIDEO={:?} | DEFAULT_AUDIO={:?}",
            info.title,
            info.video_options.len(),
            info.audio_options.len(),
            info.video_options.first().map(|v| (&v.label, v.size_bytes, v.size_is_estimate)),
            info.audio_options.first().map(|a| (&a.label, a.size_bytes, a.size_is_estimate)),
        );
        assert!(!info.title.is_empty());
        assert!(!info.video_options.is_empty());
        assert!(!info.audio_options.is_empty());
    }
}
