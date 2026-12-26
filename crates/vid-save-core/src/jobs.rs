use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::validate_url;

pub const PROGRESS_PREFIX: &str = "VIDSAVE_PROGRESS:";
pub const FILE_PREFIX: &str = "VIDSAVE_FILE:";
pub const STALL_THRESHOLD_MS: u64 = 10_000;
pub const DEAD_WORKER_STALE_MS: u64 = 15_000;
pub const UNEXPECTED_STOP_ERROR: &str = "Download stopped unexpectedly. Retry to continue.";

const FFMPEG_SIDECAR_NAME: &str = "ffmpeg-x86_64-pc-windows-msvc.exe";
const FFMPEG_EXE_NAME: &str = "ffmpeg.exe";
const MAX_FORMAT_ID_LEN: usize = 64;

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Downloading,
    Merging,
    Paused,
    Cancelled,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DownloadMode {
    Video,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DownloadJob {
    pub id: String,
    pub url: String,
    pub title: String,
    pub thumbnail_url: Option<String>,
    pub mode: DownloadMode,
    pub format_id: String,
    pub audio_format_id: Option<String>,
    pub label: String,
    pub size_bytes: Option<u64>,
    pub status: JobStatus,
    pub progress_percent: f64,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub speed_bytes_per_sec: Option<f64>,
    pub eta_seconds: Option<u64>,
    pub output_path: Option<String>,
    pub error: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub stalled: bool,
    #[serde(default)]
    pub stream_base_bytes: u64,
    #[serde(default)]
    pub last_stream_downloaded_bytes: u64,
    #[serde(default)]
    pub last_stream_total_bytes: Option<u64>,
    #[serde(default)]
    pub worker_pid: Option<u32>,
    #[serde(default)]
    pub ytdlp_pid: Option<u32>,
    #[serde(default)]
    pub control_epoch: u64,
    #[serde(default)]
    pub last_bytes_moved_at: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DownloadRequest {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    pub mode: String,
    pub format_id: String,
    #[serde(default)]
    pub audio_format_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidatedDownloadRequest {
    pub url: String,
    pub title: String,
    pub thumbnail_url: Option<String>,
    pub mode: DownloadMode,
    pub format_id: String,
    pub audio_format_id: Option<String>,
    pub label: String,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProgressUpdate {
    pub status: String,
    pub downloaded_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub speed_bytes_per_sec: Option<f64>,
    pub eta_seconds: Option<u64>,
    pub percent: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum OutputEvent {
    Progress(ProgressUpdate),
    FinalFile(String),
    Merging,
}

// --- Legal state transitions ---

pub fn can_pause(status: JobStatus) -> bool {
    matches!(status, JobStatus::Downloading | JobStatus::Merging)
}

pub fn can_resume(status: JobStatus) -> bool {
    matches!(
        status,
        JobStatus::Paused | JobStatus::Cancelled | JobStatus::Failed
    )
}

pub fn can_cancel(status: JobStatus) -> bool {
    matches!(
        status,
        JobStatus::Queued | JobStatus::Downloading | JobStatus::Merging | JobStatus::Paused
    )
}

pub fn can_remove(status: JobStatus) -> bool {
    matches!(
        status,
        JobStatus::Paused | JobStatus::Cancelled | JobStatus::Failed | JobStatus::Completed
    )
}

pub fn can_delete_file(status: JobStatus) -> bool {
    matches!(status, JobStatus::Completed)
}

// --- Combined progress & stall detection ---

/// Applies a single yt-dlp stream progress update using cumulative byte tracking
/// across sequential video and audio streams. Progress never decreases within a job,
/// and stays capped at 99% while status is `downloading`.
pub fn apply_progress_update(job: &mut DownloadJob, update: &ProgressUpdate, now_ms: u64) {
    let prev_cumulative = job.downloaded_bytes;

    if let Some(stream_dl) = update.downloaded_bytes {
        // When a new sequential stream starts, downloaded_bytes drops below the
        // previous stream's position: bank the previous stream into stream_base_bytes.
        if stream_dl < job.last_stream_downloaded_bytes {
            let completed_stream_bytes = job
                .last_stream_total_bytes
                .unwrap_or(job.last_stream_downloaded_bytes);
            job.stream_base_bytes = job.stream_base_bytes.saturating_add(completed_stream_bytes);
            job.last_stream_downloaded_bytes = stream_dl;
            job.last_stream_total_bytes = update.total_bytes;
        } else {
            job.last_stream_downloaded_bytes = stream_dl;
            if update.total_bytes.is_some() {
                job.last_stream_total_bytes = update.total_bytes;
            }
        }
        job.downloaded_bytes = job
            .stream_base_bytes
            .saturating_add(job.last_stream_downloaded_bytes);
    }

    let raw_percent = if let Some(known_total) = job.size_bytes.filter(|&t| t > 0) {
        job.total_bytes = Some(known_total);
        Some(((job.downloaded_bytes as f64 / known_total as f64) * 100.0).clamp(0.0, 99.0))
    } else {
        if update.total_bytes.is_some() {
            job.total_bytes = update.total_bytes;
        }
        update.percent.map(|p| p.clamp(0.0, 99.0))
    };

    if let Some(p) = raw_percent
        && job.status == JobStatus::Downloading
        && p > job.progress_percent
    {
        job.progress_percent = p;
    }

    // Speed is never None while downloading; default to 0.0 when missing.
    let speed = update.speed_bytes_per_sec.unwrap_or(0.0);
    job.speed_bytes_per_sec = Some(speed);
    job.eta_seconds = if speed > 0.0 {
        update.eta_seconds
    } else {
        None
    };

    let bytes_moved = job.downloaded_bytes > prev_cumulative;
    update_stall_state(job, bytes_moved, speed, now_ms);
}

/// Updates the `stalled` flag based on whether bytes moved or speed stayed 0 for 10s.
/// Returns `true` if `job.stalled` changed.
pub fn update_stall_state(
    job: &mut DownloadJob,
    bytes_moved: bool,
    speed: f64,
    now_ms: u64,
) -> bool {
    if job.status != JobStatus::Downloading {
        let changed = job.stalled;
        job.stalled = false;
        return changed;
    }

    let prev_stalled = job.stalled;
    if bytes_moved || speed > 0.0 {
        job.last_bytes_moved_at = Some(now_ms);
        job.stalled = false;
    } else {
        let anchor = *job.last_bytes_moved_at.get_or_insert(now_ms);
        if now_ms.saturating_sub(anchor) >= STALL_THRESHOLD_MS {
            job.stalled = true;
            job.speed_bytes_per_sec = Some(0.0);
            job.eta_seconds = None;
        }
    }
    job.stalled != prev_stalled
}

// --- Timestamps, IDs, Paths ---

/// Current Unix epoch time in milliseconds.
pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Generates a unique job ID containing only `[A-Za-z0-9_-]`.
pub fn generate_job_id() -> String {
    let ts = now_millis();
    let pid = std::process::id();
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{ts}-{pid:x}-{seq:x}")
}

/// Returns `%LOCALAPPDATA%\vid-save`.
pub fn app_data_dir() -> Result<PathBuf, String> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA")
        && !local.is_empty()
    {
        return Ok(PathBuf::from(local).join("vid-save"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE")
        && !home.is_empty()
    {
        return Ok(PathBuf::from(home)
            .join("AppData")
            .join("Local")
            .join("vid-save"));
    }
    Err("Could not determine LOCALAPPDATA directory.".to_string())
}

/// Returns `%LOCALAPPDATA%\vid-save\jobs`.
pub fn jobs_dir() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("jobs"))
}

/// Returns `%LOCALAPPDATA%\vid-save\app.heartbeat`.
pub fn heartbeat_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("app.heartbeat"))
}

/// Returns the fixed output folder `<USERPROFILE>\Downloads\vid-save`.
pub fn downloads_dir() -> Result<PathBuf, String> {
    if let Some(profile) = std::env::var_os("USERPROFILE")
        && !profile.is_empty()
    {
        return Ok(PathBuf::from(profile).join("Downloads").join("vid-save"));
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return Ok(PathBuf::from(home).join("Downloads").join("vid-save"));
    }
    Err("Could not determine user Downloads directory.".to_string())
}

/// Strictly checks format IDs against `^[A-Za-z0-9._-]+$` (max length 64, cannot start with `-`).
pub fn is_valid_format_id(id: &str) -> bool {
    !id.is_empty()
        && !id.starts_with('-')
        && id.len() <= MAX_FORMAT_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

/// Validates a job ID to prevent path traversal (`^[A-Za-z0-9_-]+$`).
pub fn is_valid_job_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Validates an incoming download request strictly.
pub fn validate_download_request(
    req: &DownloadRequest,
) -> Result<ValidatedDownloadRequest, String> {
    let url = validate_url(&req.url)?;

    let mode = match req.mode.trim().to_ascii_lowercase().as_str() {
        "video" => DownloadMode::Video,
        "audio" => DownloadMode::Audio,
        other => {
            return Err(format!(
                "Invalid download mode '{other}'. Expected 'video' or 'audio'."
            ));
        }
    };

    let format_id = req.format_id.trim();
    if !is_valid_format_id(format_id) {
        return Err("Invalid format_id: must match ^[A-Za-z0-9._-]+$.".to_string());
    }

    let audio_format_id = match (&req.audio_format_id, mode) {
        (Some(raw), DownloadMode::Video) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if is_valid_format_id(trimmed) {
                Some(trimmed.to_string())
            } else {
                return Err("Invalid audio_format_id: must match ^[A-Za-z0-9._-]+$.".to_string());
            }
        }
        (Some(raw), DownloadMode::Audio) => {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !is_valid_format_id(trimmed) {
                return Err("Invalid audio_format_id: must match ^[A-Za-z0-9._-]+$.".to_string());
            }
            None
        }
        (None, _) => None,
    };

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(300).collect::<String>())
        .unwrap_or_else(|| "Untitled video".to_string());

    let thumbnail_url = req
        .thumbnail_url
        .as_deref()
        .and_then(|raw| validate_url(raw).ok());

    let label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect::<String>())
        .unwrap_or_else(|| format_id.to_string());

    Ok(ValidatedDownloadRequest {
        url,
        title,
        thumbnail_url,
        mode,
        format_id: format_id.to_string(),
        audio_format_id,
        label,
        size_bytes: req.size_bytes,
    })
}

/// Constructs a new queued `DownloadJob` from a validated request.
pub fn new_queued_job(req: ValidatedDownloadRequest) -> DownloadJob {
    let now = now_millis();
    DownloadJob {
        id: generate_job_id(),
        url: req.url,
        title: req.title,
        thumbnail_url: req.thumbnail_url,
        mode: req.mode,
        format_id: req.format_id,
        audio_format_id: req.audio_format_id,
        label: req.label,
        size_bytes: req.size_bytes,
        status: JobStatus::Queued,
        progress_percent: 0.0,
        downloaded_bytes: 0,
        total_bytes: req.size_bytes,
        speed_bytes_per_sec: Some(0.0),
        eta_seconds: None,
        output_path: None,
        error: None,
        created_at: now,
        updated_at: now,
        stalled: false,
        stream_base_bytes: 0,
        last_stream_downloaded_bytes: 0,
        last_stream_total_bytes: None,
        worker_pid: None,
        ytdlp_pid: None,
        control_epoch: 0,
        last_bytes_moved_at: None,
    }
}

// --- Atomic job store ---

pub fn save_job_in_dir(dir: &Path, job: &DownloadJob) -> Result<PathBuf, String> {
    if !is_valid_job_id(&job.id) {
        return Err(format!("Invalid job id: {}", job.id));
    }
    fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create jobs directory ({}): {e}", dir.display()))?;

    let final_path = dir.join(format!("{}.json", job.id));
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = dir.join(format!("{}.json.{}.{seq}.tmp", job.id, std::process::id()));

    let json = serde_json::to_vec_pretty(job)
        .map_err(|e| format!("Failed to serialize job {}: {e}", job.id))?;

    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(&json)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write temp job file: {e}"));
    }

    if let Err(e) = fs::rename(&tmp_path, &final_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to rename temp job file into place: {e}"));
    }

    Ok(final_path)
}

pub fn save_job(job: &DownloadJob) -> Result<PathBuf, String> {
    save_job_in_dir(&jobs_dir()?, job)
}

pub fn load_job_in_dir(dir: &Path, id: &str) -> Result<DownloadJob, String> {
    if !is_valid_job_id(id) {
        return Err(format!("Invalid job id: {id}"));
    }
    let path = dir.join(format!("{id}.json"));
    let data = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read job file ({}): {e}", path.display()))?;
    serde_json::from_str(&data)
        .map_err(|e| format!("Failed to parse job file ({}): {e}", path.display()))
}

pub fn load_job(id: &str) -> Result<DownloadJob, String> {
    load_job_in_dir(&jobs_dir()?, id)
}

pub fn delete_job_in_dir(dir: &Path, id: &str) -> Result<(), String> {
    if !is_valid_job_id(id) {
        return Err(format!("Invalid job id: {id}"));
    }
    let path = dir.join(format!("{id}.json"));
    if path.exists() {
        fs::remove_file(&path)
            .map_err(|e| format!("Failed to remove job file ({}): {e}", path.display()))?;
    }
    Ok(())
}

pub fn delete_job(id: &str) -> Result<(), String> {
    delete_job_in_dir(&jobs_dir()?, id)
}

/// Deletes `output_path` ONLY if it resolves strictly inside `allowed_dirs`.
pub fn delete_file_inside_allowed_dirs(
    output_path: &str,
    allowed_dirs: &[PathBuf],
) -> Result<(), String> {
    let target = Path::new(output_path);
    if !target.exists() {
        return Ok(());
    }
    let canonical_target = fs::canonicalize(target)
        .map_err(|e| format!("Failed to resolve output file ({}): {e}", target.display()))?;

    for allowed_dir in allowed_dirs {
        let Ok(canonical_dir) = fs::canonicalize(allowed_dir) else {
            continue;
        };
        if canonical_target.starts_with(&canonical_dir) && canonical_target != canonical_dir {
            return fs::remove_file(&canonical_target).map_err(|e| {
                format!(
                    "Failed to delete file ({}): {e}",
                    canonical_target.display()
                )
            });
        }
    }

    Err("Refusing to delete file outside the allowed vid-save download folders.".to_string())
}

/// Deletes `output_path` ONLY if it resolves strictly inside `allowed_dir`.
pub fn delete_file_inside_dir(output_path: &str, allowed_dir: &Path) -> Result<(), String> {
    delete_file_inside_allowed_dirs(output_path, &[allowed_dir.to_path_buf()])
}

/// Terminal transition emitted for desktop notifications.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobNotificationEvent {
    pub job_id: String,
    pub status: JobStatus,
    pub title: String,
    pub body: String,
}

/// Truncates a notification body cleanly on char boundaries.
pub fn truncate_notification_text(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let keep = max_chars.saturating_sub(1);
    let prefix: String = trimmed.chars().take(keep).collect();
    format!("{prefix}…")
}

/// Detects new transitions to `completed` or `failed` since the previous poll snapshot.
/// - Call once at startup with `emit = false` (or `seed_status_tracker`) so pre-existing
///   completed/failed jobs never trigger notifications.
/// - Never emits twice for the same transition.
/// - When `notifications_enabled` is `false`, still updates `tracker` so re-enabling
///   later doesn't replay old notifications.
pub fn detect_terminal_transitions(
    tracker: &mut HashMap<String, JobStatus>,
    jobs: &[DownloadJob],
    notifications_enabled: bool,
) -> Vec<JobNotificationEvent> {
    let mut events = Vec::new();
    let mut active_ids = std::collections::HashSet::with_capacity(jobs.len());

    for job in jobs {
        active_ids.insert(job.id.as_str());
        let prev = tracker.insert(job.id.clone(), job.status);
        if !notifications_enabled || prev == Some(job.status) {
            continue;
        }
        match job.status {
            JobStatus::Completed => {
                events.push(JobNotificationEvent {
                    job_id: job.id.clone(),
                    status: JobStatus::Completed,
                    title: "Download complete".to_string(),
                    body: truncate_notification_text(&job.title, 100),
                });
            }
            JobStatus::Failed => {
                events.push(JobNotificationEvent {
                    job_id: job.id.clone(),
                    status: JobStatus::Failed,
                    title: "Download failed".to_string(),
                    body: truncate_notification_text(&job.title, 100),
                });
            }
            _ => {}
        }
    }

    tracker.retain(|id, _| active_ids.contains(id.as_str()));
    events
}

/// Seeds the notification status tracker on app startup without emitting any events.
pub fn seed_status_tracker(jobs: &[DownloadJob]) -> HashMap<String, JobStatus> {
    jobs.iter().map(|j| (j.id.clone(), j.status)).collect()
}

/// Lists all valid jobs in `dir`, newest first. Corrupt files are skipped.
pub fn list_jobs_in_dir(dir: &Path) -> Vec<DownloadJob> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut jobs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(job) = serde_json::from_str::<DownloadJob>(&raw) else {
            continue;
        };
        jobs.push(job);
    }

    jobs.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    jobs
}

pub fn list_jobs() -> Result<Vec<DownloadJob>, String> {
    Ok(list_jobs_in_dir(&jobs_dir()?))
}

/// Recovers any downloading/merging jobs whose worker PID is dead and `updated_at` is stale.
pub fn recover_stale_jobs_in_dir(dir: &Path, now_ms: u64) -> Vec<DownloadJob> {
    let mut jobs = list_jobs_in_dir(dir);
    for job in &mut jobs {
        if !matches!(job.status, JobStatus::Downloading | JobStatus::Merging) {
            continue;
        }
        if now_ms.saturating_sub(job.updated_at) <= DEAD_WORKER_STALE_MS {
            continue;
        }
        let alive = job.worker_pid.map(is_pid_alive).unwrap_or(false);
        if alive {
            continue;
        }
        job.status = JobStatus::Failed;
        job.error = Some(UNEXPECTED_STOP_ERROR.to_string());
        job.speed_bytes_per_sec = Some(0.0);
        job.eta_seconds = None;
        job.stalled = false;
        job.worker_pid = None;
        job.ytdlp_pid = None;
        job.updated_at = now_ms;
        let _ = save_job_in_dir(dir, job);
    }
    jobs
}

pub fn recover_stale_jobs() -> Result<Vec<DownloadJob>, String> {
    Ok(recover_stale_jobs_in_dir(&jobs_dir()?, now_millis()))
}

// --- Process helpers (Windows, no unsafe) ---

/// Returns true if a process with `pid` is currently running.
pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let mut cmd = Command::new("tasklist");
    cmd.args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(output) = cmd.output() else {
        return false;
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let quoted_pid = format!("\"{pid}\"");
    text.lines().any(|line| line.contains(&quoted_pid))
}

/// Kills a recorded process tree on Windows using `taskkill /PID <pid> /T /F`.
/// Safe to call even if the process already exited.
pub fn kill_process_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd.output();
}

/// Resolves `vid-save-host.exe` for spawning resume/retry workers from the desktop app:
/// 1. Installed location `%LOCALAPPDATA%\vid-save\native-host\vid-save-host.exe`
/// 2. Next to current executable
/// 3. Dev target build (`target\release` then `target\debug`)
pub fn resolve_host_exe_path() -> Result<PathBuf, String> {
    let mut searched = Vec::new();

    if let Ok(app_dir) = app_data_dir() {
        let installed = app_dir.join("native-host").join("vid-save-host.exe");
        if installed.is_file() {
            return Ok(installed);
        }
        searched.push(installed.display().to_string());
    }

    if let Ok(exe_path) = std::env::current_exe()
        && let Some(dir) = exe_path.parent()
    {
        for candidate in [
            dir.join("vid-save-host.exe"),
            dir.join("native-host").join("vid-save-host.exe"),
        ] {
            if candidate.is_file() {
                return Ok(candidate);
            }
            searched.push(candidate.display().to_string());
        }
    }

    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..");
    for profile in ["release", "debug"] {
        let candidate = repo_root.join("target").join(profile).join("vid-save-host.exe");
        if candidate.is_file() {
            return Ok(candidate);
        }
        searched.push(candidate.display().to_string());
    }

    Err(format!(
        "vid-save-host.exe not found. Run scripts/install-native-host.ps1 first. Searched: {}",
        searched.join(", ")
    ))
}

// --- Heartbeat ---

pub fn write_heartbeat_to(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create heartbeat dir ({}): {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!("heartbeat.{}.tmp", std::process::id()));
    let content = now_millis().to_string();
    fs::write(&tmp, content.as_bytes())
        .map_err(|e| format!("Failed to write heartbeat temp file: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to update heartbeat file: {e}")
    })
}

pub fn write_heartbeat() -> Result<(), String> {
    write_heartbeat_to(&heartbeat_path()?)
}

pub fn is_heartbeat_fresh_at(path: &Path, max_age: Duration) -> bool {
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(ts_ms) = raw.trim().parse::<u64>() else {
        return false;
    };
    let now = now_millis();
    now.saturating_sub(ts_ms) <= max_age.as_millis() as u64
}

pub fn is_heartbeat_fresh(max_age: Duration) -> bool {
    heartbeat_path()
        .map(|p| is_heartbeat_fresh_at(&p, max_age))
        .unwrap_or(false)
}

// --- ffmpeg resolution ---

pub fn resolve_ffmpeg_path() -> Result<PathBuf, String> {
    let mut searched = Vec::new();

    if let Ok(env_val) = std::env::var("VID_SAVE_FFMPEG") {
        let trimmed = env_val.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate.is_file() {
                return Ok(candidate);
            }
            searched.push(format!("VID_SAVE_FFMPEG ({})", candidate.display()));
        }
    }

    if let Ok(exe_path) = std::env::current_exe()
        && let Some(exe_dir) = exe_path.parent()
    {
        for name in [FFMPEG_EXE_NAME, FFMPEG_SIDECAR_NAME] {
            let candidate = exe_dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
            searched.push(candidate.display().to_string());
        }
    }

    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("apps")
        .join("desktop")
        .join("src-tauri")
        .join("binaries")
        .join(FFMPEG_SIDECAR_NAME);
    if dev_candidate.is_file() {
        return Ok(dev_candidate);
    }
    searched.push(dev_candidate.display().to_string());

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in [FFMPEG_EXE_NAME, FFMPEG_SIDECAR_NAME] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    searched.push(format!("PATH ({FFMPEG_EXE_NAME})"));

    Err(format!(
        "ffmpeg executable not found. Run scripts/fetch-ffmpeg.ps1 or set VID_SAVE_FFMPEG. Searched: {}",
        searched.join(", ")
    ))
}

// --- yt-dlp args & output parsing ---

pub fn build_download_args(
    job: &DownloadJob,
    ffmpeg_dir: &Path,
    output_dir: &Path,
) -> Vec<String> {
    build_download_args_with_cookies(job, ffmpeg_dir, output_dir, None)
}

pub fn build_download_args_with_cookies(
    job: &DownloadJob,
    ffmpeg_dir: &Path,
    output_dir: &Path,
    cookies_path: Option<&Path>,
) -> Vec<String> {
    let output_template = output_dir
        .join("%(title).180B [%(id)s].%(ext)s")
        .to_string_lossy()
        .into_owned();

    let progress_template = format!(
        "download:{PROGRESS_PREFIX}%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s"
    );
    let print_template = format!("after_move:{FILE_PREFIX}%(filepath)s");

    let mut args = vec![
        "--no-playlist".to_string(),
        "--continue".to_string(),
        "--newline".to_string(),
        "--no-colors".to_string(),
        "--no-quiet".to_string(),
        "--progress".to_string(),
        "--no-simulate".to_string(),
        "--windows-filenames".to_string(),
        "--ffmpeg-location".to_string(),
        ffmpeg_dir.to_string_lossy().into_owned(),
        "-o".to_string(),
        output_template,
        "--progress-template".to_string(),
        progress_template,
        "--print".to_string(),
        print_template,
    ];

    if let Some(cp) = cookies_path {
        args.push("--cookies".to_string());
        args.push(cp.to_string_lossy().into_owned());
    }

    match (job.mode, job.audio_format_id.as_deref()) {
        (DownloadMode::Video, Some(audio_id)) => {
            args.push("-f".to_string());
            args.push(format!("{}+{audio_id}", job.format_id));
            args.push("--merge-output-format".to_string());
            args.push("mp4".to_string());
        }
        (DownloadMode::Video, None) => {
            args.push("-f".to_string());
            args.push(job.format_id.clone());
        }
        (DownloadMode::Audio, _) => {
            args.push("-f".to_string());
            args.push(job.format_id.clone());
            args.push("-x".to_string());
            args.push("--audio-format".to_string());
            args.push("m4a".to_string());
        }
    }

    args.push("--".to_string());
    args.push(job.url.clone());
    args
}

pub fn parse_output_line(line: &str) -> Option<OutputEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Some(rest) = trimmed.strip_prefix(PROGRESS_PREFIX) {
        let parts: Vec<&str> = rest.split('|').collect();
        if parts.len() < 6 {
            return None;
        }
        let status = parts[0].trim().to_ascii_lowercase();
        let downloaded_bytes = parse_opt_u64(parts[1]);
        let total_exact = parse_opt_u64(parts[2]);
        let total_est = parse_opt_u64(parts[3]);
        let total_bytes = total_exact.or(total_est);
        let speed_bytes_per_sec = parse_opt_f64(parts[4]);
        let eta_seconds = parse_opt_u64(parts[5]);

        let percent = match (downloaded_bytes, total_bytes) {
            (Some(d), Some(t)) if t > 0 => Some(((d as f64 / t as f64) * 100.0).clamp(0.0, 100.0)),
            _ if status == "finished" => Some(100.0),
            _ => None,
        };

        return Some(OutputEvent::Progress(ProgressUpdate {
            status,
            downloaded_bytes,
            total_bytes,
            speed_bytes_per_sec,
            eta_seconds,
            percent,
        }));
    }

    if let Some(path) = trimmed.strip_prefix(FILE_PREFIX) {
        let path = path.trim();
        if !path.is_empty() {
            return Some(OutputEvent::FinalFile(path.to_string()));
        }
        return None;
    }

    if trimmed.starts_with("[Merger]")
        || trimmed.starts_with("[ExtractAudio]")
        || trimmed.starts_with("[VideoRemuxer]")
        || trimmed.starts_with("[Fixup")
        || trimmed.starts_with("[PostProcess]")
    {
        return Some(OutputEvent::Merging);
    }

    None
}

pub fn parse_already_downloaded_path(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("[download]")?.trim();
    let path = rest.strip_suffix("has already been downloaded")?.trim();
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

fn parse_opt_u64(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("na") || s.eq_ignore_ascii_case("none") {
        return None;
    }
    s.parse::<u64>().ok().or_else(|| {
        s.parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v.round() as u64)
    })
}

fn parse_opt_f64(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("na") || s.eq_ignore_ascii_case("none") {
        return None;
    }
    s.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "vid-save-core-test-{name}-{}-{}",
            std::process::id(),
            TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_job(size_bytes: Option<u64>) -> DownloadJob {
        let mut job = new_queued_job(
            validate_download_request(&DownloadRequest {
                url: "https://example.com/v".to_string(),
                title: Some("Clip".to_string()),
                thumbnail_url: None,
                mode: "video".to_string(),
                format_id: "135".to_string(),
                audio_format_id: Some("258".to_string()),
                label: Some("480p MP4".to_string()),
                size_bytes,
            })
            .unwrap(),
        );
        job.status = JobStatus::Downloading;
        job
    }

    #[test]
    fn combined_progress_is_monotonic_and_capped_at_99() {
        let mut job = make_job(Some(1000));

        // Stream 1: video (600 bytes)
        apply_progress_update(
            &mut job,
            &ProgressUpdate {
                status: "downloading".to_string(),
                downloaded_bytes: Some(300),
                total_bytes: Some(600),
                speed_bytes_per_sec: Some(100.0),
                eta_seconds: Some(7),
                percent: Some(50.0),
            },
            1000,
        );
        assert_eq!(job.progress_percent, 30.0);
        assert_eq!(job.downloaded_bytes, 300);

        apply_progress_update(
            &mut job,
            &ProgressUpdate {
                status: "downloading".to_string(),
                downloaded_bytes: Some(600),
                total_bytes: Some(600),
                speed_bytes_per_sec: Some(100.0),
                eta_seconds: Some(4),
                percent: Some(100.0),
            },
            2000,
        );
        assert_eq!(job.progress_percent, 60.0);

        // Stream 2 starts: downloaded drops from 600 -> 100
        apply_progress_update(
            &mut job,
            &ProgressUpdate {
                status: "downloading".to_string(),
                downloaded_bytes: Some(100),
                total_bytes: Some(400),
                speed_bytes_per_sec: Some(100.0),
                eta_seconds: Some(3),
                percent: Some(25.0),
            },
            3000,
        );
        assert_eq!(job.stream_base_bytes, 600);
        assert_eq!(job.downloaded_bytes, 700);
        assert_eq!(job.progress_percent, 70.0); // Never jumped back!

        // Exceeding estimate while still downloading stays capped at 99%
        apply_progress_update(
            &mut job,
            &ProgressUpdate {
                status: "downloading".to_string(),
                downloaded_bytes: Some(500),
                total_bytes: Some(400),
                speed_bytes_per_sec: Some(100.0),
                eta_seconds: Some(0),
                percent: Some(100.0),
            },
            4000,
        );
        assert_eq!(job.progress_percent, 99.0);
    }

    #[test]
    fn combined_progress_unknown_size_fallback_never_decreases() {
        let mut job = make_job(None);

        apply_progress_update(
            &mut job,
            &ProgressUpdate {
                status: "downloading".to_string(),
                downloaded_bytes: Some(800),
                total_bytes: Some(1000),
                speed_bytes_per_sec: None,
                eta_seconds: Some(2),
                percent: Some(80.0),
            },
            1000,
        );
        assert_eq!(job.progress_percent, 80.0);
        assert_eq!(job.speed_bytes_per_sec, Some(0.0)); // never None

        // Audio stream starts at 10% -> must NOT decrease below 80%
        apply_progress_update(
            &mut job,
            &ProgressUpdate {
                status: "downloading".to_string(),
                downloaded_bytes: Some(50),
                total_bytes: Some(500),
                speed_bytes_per_sec: Some(50.0),
                eta_seconds: Some(9),
                percent: Some(10.0),
            },
            2000,
        );
        assert_eq!(job.progress_percent, 80.0);
    }

    #[test]
    fn stall_detection_sets_after_10s_and_clears_on_movement() {
        let mut job = make_job(Some(1000));
        job.last_bytes_moved_at = Some(10_000);

        assert!(!update_stall_state(&mut job, false, 0.0, 15_000));
        assert!(!job.stalled);

        // Hits 10 seconds at zero speed -> stalled = true
        assert!(update_stall_state(&mut job, false, 0.0, 20_000));
        assert!(job.stalled);
        assert_eq!(job.speed_bytes_per_sec, Some(0.0));
        assert_eq!(job.eta_seconds, None);

        // Bytes move again -> clears stalled flag
        assert!(update_stall_state(&mut job, true, 512.0, 21_000));
        assert!(!job.stalled);
        assert_eq!(job.last_bytes_moved_at, Some(21_000));
    }

    #[test]
    fn legal_and_illegal_status_transitions() {
        assert!(can_pause(JobStatus::Downloading));
        assert!(can_pause(JobStatus::Merging));
        assert!(!can_pause(JobStatus::Queued));
        assert!(!can_pause(JobStatus::Paused));
        assert!(!can_pause(JobStatus::Completed));

        assert!(can_resume(JobStatus::Paused));
        assert!(can_resume(JobStatus::Cancelled));
        assert!(can_resume(JobStatus::Failed));
        assert!(!can_resume(JobStatus::Downloading));
        assert!(!can_resume(JobStatus::Completed));

        assert!(can_cancel(JobStatus::Queued));
        assert!(can_cancel(JobStatus::Downloading));
        assert!(can_cancel(JobStatus::Merging));
        assert!(can_cancel(JobStatus::Paused));
        assert!(!can_cancel(JobStatus::Completed));
        assert!(!can_cancel(JobStatus::Failed));

        assert!(can_remove(JobStatus::Paused));
        assert!(can_remove(JobStatus::Cancelled));
        assert!(can_remove(JobStatus::Failed));
        assert!(can_remove(JobStatus::Completed));
        assert!(!can_remove(JobStatus::Downloading));
        assert!(!can_remove(JobStatus::Queued));

        assert!(can_delete_file(JobStatus::Completed));
        assert!(!can_delete_file(JobStatus::Failed));
        assert!(!can_delete_file(JobStatus::Paused));
    }

    #[test]
    fn delete_file_inside_dir_blocks_path_traversal() {
        let allowed = temp_test_dir("allowed");
        let outside = temp_test_dir("outside");
        let safe_file = allowed.join("video.mp4");
        let outside_file = outside.join("secret.txt");
        fs::write(&safe_file, b"ok").unwrap();
        fs::write(&outside_file, b"nope").unwrap();

        // Refuses outside file
        assert!(delete_file_inside_dir(&outside_file.to_string_lossy(), &allowed).is_err());
        assert!(outside_file.exists());

        // Deletes file strictly inside allowed dir
        delete_file_inside_dir(&safe_file.to_string_lossy(), &allowed).unwrap();
        assert!(!safe_file.exists());

        let _ = fs::remove_dir_all(&allowed);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn recover_stale_jobs_marks_dead_stale_job_as_failed() {
        let dir = temp_test_dir("recover");
        let mut stale = make_job(Some(1000));
        stale.updated_at = 1000;
        stale.worker_pid = Some(999_999); // non-existent PID
        save_job_in_dir(&dir, &stale).unwrap();

        let mut paused = make_job(Some(1000));
        paused.status = JobStatus::Paused;
        paused.updated_at = 1000;
        save_job_in_dir(&dir, &paused).unwrap();

        let recovered = recover_stale_jobs_in_dir(&dir, 50_000);
        let r_stale = recovered.iter().find(|j| j.id == stale.id).unwrap();
        assert_eq!(r_stale.status, JobStatus::Failed);
        assert_eq!(r_stale.error.as_deref(), Some(UNEXPECTED_STOP_ERROR));

        let r_paused = recovered.iter().find(|j| j.id == paused.id).unwrap();
        assert_eq!(r_paused.status, JobStatus::Paused);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_download_request_accepts_valid_inputs() {
        let req = DownloadRequest {
            url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ".to_string(),
            title: Some("Big Buck Bunny".to_string()),
            thumbnail_url: Some("https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg".to_string()),
            mode: "video".to_string(),
            format_id: "401".to_string(),
            audio_format_id: Some("258".to_string()),
            label: Some("2160p60 MP4".to_string()),
            size_bytes: Some(732_311_706),
        };
        let validated = validate_download_request(&req).expect("valid request");
        assert_eq!(validated.mode, DownloadMode::Video);
        assert_eq!(validated.format_id, "401");
        assert_eq!(validated.audio_format_id.as_deref(), Some("258"));

        let audio_req = DownloadRequest {
            url: "https://example.com/a".to_string(),
            title: None,
            thumbnail_url: Some("javascript:alert(1)".to_string()),
            mode: "audio".to_string(),
            format_id: "140.drc-1".to_string(),
            audio_format_id: None,
            label: None,
            size_bytes: None,
        };
        let validated_audio = validate_download_request(&audio_req).expect("valid audio");
        assert_eq!(validated_audio.mode, DownloadMode::Audio);
        assert_eq!(validated_audio.thumbnail_url, None);
        assert_eq!(validated_audio.title, "Untitled video");
    }

    #[test]
    fn validate_download_request_rejects_bad_inputs() {
        let base = DownloadRequest {
            url: "https://example.com/v".to_string(),
            title: None,
            thumbnail_url: None,
            mode: "video".to_string(),
            format_id: "22".to_string(),
            audio_format_id: None,
            label: None,
            size_bytes: None,
        };

        let mut bad_url = base.clone();
        bad_url.url = "file:///C:/Windows/win.ini".to_string();
        assert!(validate_download_request(&bad_url).is_err());

        let mut bad_mode = base.clone();
        bad_mode.mode = "playlist".to_string();
        assert!(validate_download_request(&bad_mode).is_err());

        for bad_id in ["", "22;calc", "best video", "../18", "-f", "22+140"] {
            let mut r = base.clone();
            r.format_id = bad_id.to_string();
            assert!(
                validate_download_request(&r).is_err(),
                "expected error for {bad_id:?}"
            );
        }

        let mut bad_audio_id = base.clone();
        bad_audio_id.audio_format_id = Some("140 && whoami".to_string());
        assert!(validate_download_request(&bad_audio_id).is_err());
    }

    #[test]
    fn job_store_atomic_write_read_list_and_skips_corrupt() {
        let dir = temp_test_dir("store");

        let mut j1 = make_job(Some(1000));
        j1.created_at = 1000;
        let mut j2 = make_job(Some(2000));
        j2.created_at = 2000;

        save_job_in_dir(&dir, &j1).unwrap();
        save_job_in_dir(&dir, &j2).unwrap();
        fs::write(dir.join("corrupt.json"), "{ not valid json").unwrap();

        j1.status = JobStatus::Completed;
        j1.progress_percent = 100.0;
        save_job_in_dir(&dir, &j1).unwrap();
        let reloaded = load_job_in_dir(&dir, &j1.id).unwrap();
        assert_eq!(reloaded.status, JobStatus::Completed);

        let listed = list_jobs_in_dir(&dir);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, j2.id);
        assert_eq!(listed[1].id, j1.id);

        let has_tmp = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("tmp"));
        assert!(!has_tmp);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_download_args_includes_continue_and_modes() {
        let ffmpeg_dir = Path::new(r"C:\vid-save\bin");
        let out_dir = Path::new(r"C:\Users\me\Downloads\vid-save");
        let mut job = make_job(None);
        job.format_id = "134".to_string();
        job.audio_format_id = Some("140".to_string());

        let merge_args = build_download_args(&job, ffmpeg_dir, out_dir);
        assert!(merge_args.contains(&"--continue".to_string()));
        assert!(merge_args.contains(&"--no-quiet".to_string()));
        assert!(merge_args.contains(&"--progress".to_string()));
        assert!(merge_args.contains(&"--no-simulate".to_string()));
        assert!(merge_args.contains(&"134+140".to_string()));
        assert!(merge_args.contains(&"--merge-output-format".to_string()));
        assert!(merge_args.contains(&"mp4".to_string()));

        job.audio_format_id = None;
        let single_args = build_download_args(&job, ffmpeg_dir, out_dir);
        assert!(single_args.contains(&"134".to_string()));
        assert!(!single_args.contains(&"--merge-output-format".to_string()));

        job.mode = DownloadMode::Audio;
        job.format_id = "251".to_string();
        let audio_args = build_download_args(&job, ffmpeg_dir, out_dir);
        assert!(audio_args.contains(&"251".to_string()));
        assert!(audio_args.contains(&"-x".to_string()));
        assert!(audio_args.contains(&"--audio-format".to_string()));
        assert!(audio_args.contains(&"m4a".to_string()));
    }

    #[test]
    fn parse_output_line_handles_progress_merging_and_final_file() {
        let p = parse_output_line("VIDSAVE_PROGRESS:downloading|500|1000|NA|250.5|2")
            .expect("progress event");
        match p {
            OutputEvent::Progress(u) => {
                assert_eq!(u.status, "downloading");
                assert_eq!(u.downloaded_bytes, Some(500));
                assert_eq!(u.total_bytes, Some(1000));
                assert_eq!(u.speed_bytes_per_sec, Some(250.5));
                assert_eq!(u.eta_seconds, Some(2));
                assert_eq!(u.percent, Some(50.0));
            }
            _ => panic!("expected Progress"),
        }

        assert_eq!(
            parse_output_line("[Merger] Merging formats into \"clip.mp4\""),
            Some(OutputEvent::Merging)
        );
        assert_eq!(
            parse_output_line("VIDSAVE_FILE:C:\\Users\\me\\Downloads\\vid-save\\clip [id].mp4"),
            Some(OutputEvent::FinalFile(
                r"C:\Users\me\Downloads\vid-save\clip [id].mp4".to_string()
            ))
        );
    }

    #[test]
    fn delete_file_inside_allowed_dirs_supports_configured_and_default() {
        let configured = temp_test_dir("configured");
        let default_dir = temp_test_dir("default");
        let outside = temp_test_dir("outside2");

        let f_conf = configured.join("new.mp4");
        let f_def = default_dir.join("old.mp4");
        let f_out = outside.join("other.mp4");
        fs::write(&f_conf, b"1").unwrap();
        fs::write(&f_def, b"2").unwrap();
        fs::write(&f_out, b"3").unwrap();

        let allowed = vec![configured.clone(), default_dir.clone()];
        delete_file_inside_allowed_dirs(&f_conf.to_string_lossy(), &allowed).unwrap();
        assert!(!f_conf.exists());
        delete_file_inside_allowed_dirs(&f_def.to_string_lossy(), &allowed).unwrap();
        assert!(!f_def.exists());

        assert!(delete_file_inside_allowed_dirs(&f_out.to_string_lossy(), &allowed).is_err());
        assert!(f_out.exists());

        let _ = fs::remove_dir_all(&configured);
        let _ = fs::remove_dir_all(&default_dir);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn notification_transitions_skip_initial_dedupe_and_respect_toggle() {
        let mut old_done = make_job(Some(100));
        old_done.id = "old-done".to_string();
        old_done.status = JobStatus::Completed;

        let mut active = make_job(Some(100));
        active.id = "active-1".to_string();
        active.title = "A very long video title ".repeat(6);
        active.status = JobStatus::Downloading;

        // Seed at startup: pre-existing completed job must NOT notify.
        let mut tracker = seed_status_tracker(&[old_done.clone(), active.clone()]);
        assert!(detect_terminal_transitions(&mut tracker, &[old_done.clone(), active.clone()], true).is_empty());

        // Active job finishes -> single completion notification.
        active.status = JobStatus::Completed;
        let events = detect_terminal_transitions(&mut tracker, &[old_done.clone(), active.clone()], true);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].title, "Download complete");
        assert!(events[0].body.chars().count() <= 100);
        assert!(events[0].body.ends_with('…'));

        // Next poll with same state -> no duplicate notification.
        assert!(detect_terminal_transitions(&mut tracker, &[old_done.clone(), active.clone()], true).is_empty());

        // New job fails while notifications are disabled -> suppressed AND recorded.
        let mut failing = make_job(Some(100));
        failing.id = "fail-1".to_string();
        failing.status = JobStatus::Failed;
        assert!(detect_terminal_transitions(&mut tracker, &[old_done.clone(), active.clone(), failing.clone()], false).is_empty());

        // Turning notifications back on later must NOT replay old failure.
        assert!(detect_terminal_transitions(&mut tracker, &[old_done, active, failing], true).is_empty());
    }

    #[test]
    fn heartbeat_write_and_freshness_check() {
        let dir = temp_test_dir("hb");
        let hb = dir.join("app.heartbeat");
        assert!(!is_heartbeat_fresh_at(&hb, Duration::from_secs(5)));
        write_heartbeat_to(&hb).unwrap();
        assert!(is_heartbeat_fresh_at(&hb, Duration::from_secs(5)));
        let old = now_millis().saturating_sub(10_000);
        fs::write(&hb, old.to_string()).unwrap();
        assert!(!is_heartbeat_fresh_at(&hb, Duration::from_secs(5)));
        let _ = fs::remove_dir_all(&dir);
    }
}
