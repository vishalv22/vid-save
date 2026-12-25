use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::validate_url;

pub const PROGRESS_PREFIX: &str = "VIDSAVE_PROGRESS:";
pub const FILE_PREFIX: &str = "VIDSAVE_FILE:";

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
        return Ok(PathBuf::from(home).join("AppData").join("Local").join("vid-save"));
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
        speed_bytes_per_sec: None,
        eta_seconds: None,
        output_path: None,
        error: None,
        created_at: now,
        updated_at: now,
    }
}

/// Writes a job atomically (temp file -> flush -> rename) inside `dir`.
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

/// Loads one job by ID from `dir`.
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

/// Writes the current timestamp (Unix ms) to `path`.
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

/// Returns true if the heartbeat file exists and is within `max_age`.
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

/// Resolves the ffmpeg binary in order:
/// 1. `VID_SAVE_FFMPEG` env var
/// 2. Next to the current executable (`ffmpeg.exe` / sidecar name)
/// 3. Dev sidecar folder (`apps/desktop/src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe`)
/// 4. System `PATH`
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

/// Builds the exact yt-dlp CLI arguments for downloading a job (never via shell).
pub fn build_download_args(
    job: &DownloadJob,
    ffmpeg_dir: &Path,
    output_dir: &Path,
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

/// Parses one stdout line from yt-dlp into a structured `OutputEvent`.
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

/// Checks if a yt-dlp stdout line reports that the file was already downloaded.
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
    s.parse::<u64>()
        .ok()
        .or_else(|| s.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).map(|v| v.round() as u64))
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
            assert!(validate_download_request(&r).is_err(), "expected error for {bad_id:?}");
        }

        let mut bad_audio_id = base.clone();
        bad_audio_id.audio_format_id = Some("140 && whoami".to_string());
        assert!(validate_download_request(&bad_audio_id).is_err());
    }

    #[test]
    fn job_store_atomic_write_read_list_and_skips_corrupt() {
        let dir = temp_test_dir("store");

        let mut j1 = new_queued_job(
            validate_download_request(&DownloadRequest {
                url: "https://example.com/1".to_string(),
                title: Some("First".to_string()),
                thumbnail_url: None,
                mode: "video".to_string(),
                format_id: "18".to_string(),
                audio_format_id: None,
                label: Some("360p MP4".to_string()),
                size_bytes: Some(1000),
            })
            .unwrap(),
        );
        j1.created_at = 1000;

        let mut j2 = new_queued_job(
            validate_download_request(&DownloadRequest {
                url: "https://example.com/2".to_string(),
                title: Some("Second".to_string()),
                thumbnail_url: None,
                mode: "audio".to_string(),
                format_id: "140".to_string(),
                audio_format_id: None,
                label: Some("128 kbps M4A".to_string()),
                size_bytes: Some(2000),
            })
            .unwrap(),
        );
        j2.created_at = 2000;

        save_job_in_dir(&dir, &j1).unwrap();
        save_job_in_dir(&dir, &j2).unwrap();

        // Corrupt file must be skipped without crashing.
        fs::write(dir.join("corrupt.json"), "{ not valid json").unwrap();

        // Update j1 atomically and reload.
        j1.status = JobStatus::Completed;
        j1.progress_percent = 100.0;
        save_job_in_dir(&dir, &j1).unwrap();
        let reloaded = load_job_in_dir(&dir, &j1.id).unwrap();
        assert_eq!(reloaded.status, JobStatus::Completed);

        let listed = list_jobs_in_dir(&dir);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, j2.id); // newest first
        assert_eq!(listed[1].id, j1.id);

        // No leftover .tmp files
        let has_tmp = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("tmp"));
        assert!(!has_tmp);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_download_args_video_merge_single_and_audio() {
        let ffmpeg_dir = Path::new(r"C:\vid-save\bin");
        let out_dir = Path::new(r"C:\Users\me\Downloads\vid-save");

        let mut job = new_queued_job(
            validate_download_request(&DownloadRequest {
                url: "https://example.com/v".to_string(),
                title: Some("Clip".to_string()),
                thumbnail_url: None,
                mode: "video".to_string(),
                format_id: "134".to_string(),
                audio_format_id: Some("140".to_string()),
                label: Some("360p MP4".to_string()),
                size_bytes: None,
            })
            .unwrap(),
        );

        let merge_args = build_download_args(&job, ffmpeg_dir, out_dir);
        assert!(merge_args.contains(&"--no-simulate".to_string()));
        assert!(merge_args.contains(&"--windows-filenames".to_string()));
        assert!(merge_args.contains(&"134+140".to_string()));
        assert!(merge_args.contains(&"--merge-output-format".to_string()));
        assert!(merge_args.contains(&"mp4".to_string()));
        assert_eq!(merge_args.last().map(String::as_str), Some("https://example.com/v"));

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

        let est = parse_output_line("VIDSAVE_PROGRESS:downloading|250|NA|1000|NA|NA")
            .expect("progress estimate");
        match est {
            OutputEvent::Progress(u) => {
                assert_eq!(u.total_bytes, Some(1000));
                assert_eq!(u.percent, Some(25.0));
                assert_eq!(u.speed_bytes_per_sec, None);
                assert_eq!(u.eta_seconds, None);
            }
            _ => panic!("expected Progress"),
        }

        assert_eq!(
            parse_output_line("[Merger] Merging formats into \"clip.mp4\""),
            Some(OutputEvent::Merging)
        );
        assert_eq!(
            parse_output_line("[ExtractAudio] Destination: clip.m4a"),
            Some(OutputEvent::Merging)
        );
        assert_eq!(
            parse_output_line("VIDSAVE_FILE:C:\\Users\\me\\Downloads\\vid-save\\clip [id].mp4"),
            Some(OutputEvent::FinalFile(
                r"C:\Users\me\Downloads\vid-save\clip [id].mp4".to_string()
            ))
        );
        assert_eq!(parse_output_line("[download] 10% of 5MiB"), None);
    }

    #[test]
    fn heartbeat_write_and_freshness_check() {
        let dir = temp_test_dir("hb");
        let hb = dir.join("app.heartbeat");
        assert!(!is_heartbeat_fresh_at(&hb, Duration::from_secs(5)));
        write_heartbeat_to(&hb).unwrap();
        assert!(is_heartbeat_fresh_at(&hb, Duration::from_secs(5)));

        // Write stale timestamp (10s ago)
        let old = now_millis().saturating_sub(10_000);
        fs::write(&hb, old.to_string()).unwrap();
        assert!(!is_heartbeat_fresh_at(&hb, Duration::from_secs(5)));
        let _ = fs::remove_dir_all(&dir);
    }
}
