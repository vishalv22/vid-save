use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use vid_save_core::{
    BrowserCookie, DownloadJob, DownloadRequest, JobStatus, OutputEvent, TempCookieFile,
    apply_progress_update, build_download_args_with_cookies, downloads_dir,
    filter_cookies_for_url, format_ytdlp_error_with_cookies, is_heartbeat_fresh, job_cookies_path,
    load_job, load_settings, new_queued_job, now_millis, parse_already_downloaded_path,
    parse_output_line, resolve_ffmpeg_path, resolve_ytdlp_path, save_job, update_stall_state,
    validate_download_dir, validate_download_request, write_extension_last_seen,
    write_job_cookies_for_url, write_session_cookies_merged,
};

const HOST_NAME: &str = "com.vidsave.host";
const HOST_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Guard limit for incoming extension -> host messages (allows per-site cookie jars).
const MAX_INCOMING_MESSAGE_BYTES: usize = 512 * 1024;

/// Chrome's strict maximum size for host -> extension messages (1 MB).
const MAX_OUTGOING_MESSAGE_BYTES: usize = 1024 * 1024;

/// Maximum age before the desktop app heartbeat is considered stale.
const HEARTBEAT_MAX_AGE: Duration = Duration::from_secs(5);

/// Minimum interval between progress file writes while downloading (~2x/sec).
const PROGRESS_WRITE_INTERVAL: Duration = Duration::from_millis(500);

/// Wake interval inside worker loop so 10s stall detection fires even if yt-dlp goes silent.
const WORKER_TICK_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Deserialize)]
struct IncomingMessage {
    id: String,
    #[serde(rename = "type")]
    msg_type: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    cookies: Option<Vec<BrowserCookie>>,
    #[serde(flatten)]
    extra: Value,
}

#[derive(Debug, Serialize, PartialEq)]
struct OutgoingMessage {
    id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl OutgoingMessage {
    fn success(id: String, result: Value) -> Self {
        Self {
            id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    fn error(id: String, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            result: None,
            error: Some(message.into()),
        }
    }
}

/// Clears `HANDLE_FLAG_INHERIT` on std handles so detached child processes never
/// hold open Chrome's Native Messaging stdout/stdin pipe handles after the host exits.
#[cfg(windows)]
fn clear_std_handle_inheritance() {
    const STD_INPUT_HANDLE: u32 = (-10i32) as u32;
    const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
    const STD_ERROR_HANDLE: u32 = (-12i32) as u32;
    const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;

    unsafe extern "system" {
        fn GetStdHandle(n_std_handle: u32) -> isize;
        fn SetHandleInformation(h_object: isize, dw_mask: u32, dw_flags: u32) -> i32;
    }

    // SAFETY: GetStdHandle returns a process std handle (or 0/-1 if invalid);
    // SetHandleInformation only clears HANDLE_FLAG_INHERIT so children don't inherit
    // the parent's pipe handles. The parent itself continues using the handles normally.
    unsafe {
        for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let handle = GetStdHandle(which);
            if handle != 0 && handle != -1 {
                let _ = SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

#[cfg(not(windows))]
fn clear_std_handle_inheritance() {}

/// Reads a single Chrome Native Messaging frame (4-byte LE length + UTF-8 JSON bytes).
/// Returns `Ok(None)` on clean EOF at the start of a frame.
fn read_message<R: Read>(reader: &mut R) -> io::Result<Option<Vec<u8>>> {
    let mut len_buf = [0u8; 4];
    match reader.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }

    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "Received empty native message.",
        ));
    }
    if len > MAX_INCOMING_MESSAGE_BYTES {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            format!(
                "Incoming message length {len} exceeds maximum allowed {MAX_INCOMING_MESSAGE_BYTES} bytes."
            ),
        ));
    }

    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

fn encode_message_with_limit(msg: &OutgoingMessage, max_bytes: usize) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(msg).map_err(|e| format!("Failed to serialize response: {e}"))?;
    if body.len() > max_bytes {
        return Err(format!(
            "Outgoing message size {} exceeds limit of {} bytes.",
            body.len(),
            max_bytes
        ));
    }
    let len =
        u32::try_from(body.len()).map_err(|_| "Outgoing message length overflow.".to_string())?;
    let mut frame = Vec::with_capacity(4 + body.len());
    frame.extend_from_slice(&len.to_le_bytes());
    frame.extend_from_slice(&body);
    Ok(frame)
}

fn write_response<W: Write>(writer: &mut W, msg: OutgoingMessage) -> io::Result<()> {
    let frame = match encode_message_with_limit(&msg, MAX_OUTGOING_MESSAGE_BYTES) {
        Ok(bytes) => bytes,
        Err(_) => {
            let fallback = OutgoingMessage::error(
                msg.id,
                "Metadata response exceeded Chrome's 1 MB native messaging limit.",
            );
            encode_message_with_limit(&fallback, MAX_OUTGOING_MESSAGE_BYTES)
                .map_err(|e| io::Error::new(ErrorKind::InvalidData, e))?
        }
    };
    writer.write_all(&frame)?;
    writer.flush()
}

/// Spawns a detached copy of this host binary running `--run-job <id>`.
fn spawn_detached_worker(job_id: &str) -> Result<(), String> {
    let host_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to determine host executable path: {e}"))?;

    clear_std_handle_inheritance();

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
        .map_err(|e| format!("Failed to spawn background download worker: {e}"))?;
    Ok(())
}

fn find_desktop_app_exe() -> Option<PathBuf> {
    // 1. Prefer the exact exe path recorded by the desktop app on startup.
    if let Ok(path_file) = vid_save_core::app_path_file()
        && let Some(recorded) = vid_save_core::read_validated_app_path(&path_file)
    {
        return Some(recorded);
    }

    // 2. Fall back to installed/dev locations.
    let mut candidates = Vec::new();

    if let Ok(host_exe) = std::env::current_exe()
        && let Some(dir) = host_exe.parent()
    {
        candidates.push(dir.join("vid-save.exe"));
        if let Some(parent) = dir.parent() {
            candidates.push(parent.join("vid-save.exe"));
        }
    }

    if let Ok(app_dir) = vid_save_core::app_data_dir() {
        candidates.push(app_dir.join("vid-save.exe"));
    }

    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..");
    candidates.push(repo_root.join("target").join("debug").join("vid-save.exe"));
    candidates.push(repo_root.join("target").join("release").join("vid-save.exe"));

    candidates.into_iter().find(|p| p.is_file())
}

fn launch_desktop_app() -> Result<(), String> {
    let Some(app_exe) = find_desktop_app_exe() else {
        return Err(
            "vid-save app is not installed yet. Run the installer, then try again.".to_string(),
        );
    };

    clear_std_handle_inheritance();

    let mut cmd = Command::new(&app_exe);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to launch vid-save ({}): {e}", app_exe.display()))?;
    Ok(())
}

fn maybe_launch_desktop_app() {
    if is_heartbeat_fresh(HEARTBEAT_MAX_AGE) {
        return;
    }
    if let Err(err) = launch_desktop_app() {
        eprintln!("[vid-save-host] best-effort desktop app launch skipped: {err}");
    }
}

fn handle_download_message(
    id: String,
    url: Option<String>,
    cookies: Option<Vec<BrowserCookie>>,
    extra: Value,
) -> OutgoingMessage {
    let mut obj = match extra {
        Value::Object(map) => map,
        _ => serde_json::Map::new(),
    };
    if let Some(u) = url {
        obj.insert("url".to_string(), Value::String(u));
    }

    let req: DownloadRequest = match serde_json::from_value(Value::Object(obj)) {
        Ok(parsed) => parsed,
        Err(e) => return OutgoingMessage::error(id, format!("Invalid download request: {e}")),
    };

    let validated = match validate_download_request(&req) {
        Ok(v) => v,
        Err(err) => return OutgoingMessage::error(id, err),
    };

    let job = new_queued_job(validated);

    // Only write temporary cookies when the user enabled the setting; never persist inside job JSON.
    let job_cookie_path = if load_settings().use_browser_cookies
        && let Some(raw_cookies) = cookies.as_deref()
        && !raw_cookies.is_empty()
    {
        let _ = write_session_cookies_merged(raw_cookies, &job.url);
        match write_job_cookies_for_url(&job.id, raw_cookies, &job.url) {
            Ok(path) => path,
            Err(err) => return OutgoingMessage::error(id, err),
        }
    } else {
        None
    };

    if let Err(err) = save_job(&job) {
        if let Some(ref cp) = job_cookie_path {
            let _ = fs::remove_file(cp);
        }
        return OutgoingMessage::error(id, format!("Failed to save download job: {err}"));
    }

    if let Err(err) = spawn_detached_worker(&job.id) {
        if let Some(ref cp) = job_cookie_path {
            let _ = fs::remove_file(cp);
        }
        let mut failed_job = job;
        failed_job.status = JobStatus::Failed;
        failed_job.error = Some(err.clone());
        failed_job.updated_at = now_millis();
        let _ = save_job(&failed_job);
        return OutgoingMessage::error(id, err);
    }

    maybe_launch_desktop_app();

    OutgoingMessage::success(
        id,
        json!({
            "job_id": job.id,
            "status": "queued",
        }),
    )
}

fn fetch_video_info_live(url: &str, cookies: Option<&[BrowserCookie]>) -> Result<vid_save_core::VideoInfo, String> {
    if load_settings().use_browser_cookies
        && let Some(raw_cookies) = cookies
        && !raw_cookies.is_empty()
    {
        let filtered = filter_cookies_for_url(raw_cookies, url);
        if !filtered.is_empty() {
            let _ = write_session_cookies_merged(&filtered, url);
            let temp = TempCookieFile::create_fetch_file(&filtered)?;
            return vid_save_core::fetch_video_info_with_cookies(url, Some(temp.path()));
        }
    }
    vid_save_core::fetch_video_info_sync(url)
}

fn handle_raw_request<F>(raw: &[u8], fetcher: F) -> OutgoingMessage
where
    F: FnOnce(&str, Option<&[BrowserCookie]>) -> Result<vid_save_core::VideoInfo, String>,
{
    handle_raw_request_with_launcher(raw, fetcher, launch_desktop_app)
}

fn handle_raw_request_with_launcher<F, L>(
    raw: &[u8],
    fetcher: F,
    launcher: L,
) -> OutgoingMessage
where
    F: FnOnce(&str, Option<&[BrowserCookie]>) -> Result<vid_save_core::VideoInfo, String>,
    L: FnOnce() -> Result<(), String>,
{
    let req: IncomingMessage = match serde_json::from_slice(raw) {
        Ok(parsed) => parsed,
        Err(e) => {
            let id = serde_json::from_slice::<Value>(raw)
                .ok()
                .and_then(|v| v.get("id").and_then(Value::as_str).map(ToOwned::to_owned))
                .unwrap_or_default();
            return OutgoingMessage::error(id, format!("Malformed request JSON: {e}"));
        }
    };

    match req.msg_type.as_str() {
        "ping" => OutgoingMessage::success(
            req.id,
            json!({
                "host": HOST_NAME,
                "version": HOST_VERSION,
                "use_browser_cookies": load_settings().use_browser_cookies,
            }),
        ),
        "get_video_info" => {
            let Some(url) = req.url.as_deref() else {
                return OutgoingMessage::error(
                    req.id,
                    "Missing required 'url' field for get_video_info.",
                );
            };
            match fetcher(url, req.cookies.as_deref()) {
                Ok(info) => match serde_json::to_value(info) {
                    Ok(value) => OutgoingMessage::success(req.id, value),
                    Err(e) => OutgoingMessage::error(
                        req.id,
                        format!("Failed to serialize video info: {e}"),
                    ),
                },
                Err(err) => OutgoingMessage::error(req.id, err),
            }
        }
        "download" => handle_download_message(req.id, req.url, req.cookies, req.extra),
        "open_app" => match launcher() {
            Ok(()) => OutgoingMessage::success(req.id, json!({ "launched": true })),
            Err(err) => OutgoingMessage::error(req.id, err),
        },
        other => OutgoingMessage::error(req.id, format!("Unknown message type: {other}")),
    }
}

/// Checks if a control action (Pause/Cancel/Resume) has superseded this worker epoch.
/// Returns `true` if this worker still owns the job and persisted successfully.
fn persist_if_current(job: &mut DownloadJob, my_epoch: u64) -> bool {
    if let Ok(latest) = load_job(&job.id)
        && (latest.control_epoch != my_epoch
            || matches!(latest.status, JobStatus::Paused | JobStatus::Cancelled))
    {
        return false;
    }
    job.updated_at = now_millis();
    save_job(job).is_ok()
}

fn mark_job_failed_if_current(job: &mut DownloadJob, my_epoch: u64, message: impl Into<String>) {
    job.status = JobStatus::Failed;
    job.error = Some(message.into());
    job.speed_bytes_per_sec = Some(0.0);
    job.eta_seconds = None;
    job.stalled = false;
    job.worker_pid = None;
    job.ytdlp_pid = None;
    let _ = persist_if_current(job, my_epoch);
}

enum WorkerEvent {
    StdoutLine(String),
    StderrLine(String),
}

fn run_worker(job_id: &str) {
    // Adopt any per-job temporary cookies file immediately so it is ALWAYS deleted on exit.
    let job_cookie_guard = job_cookies_path(job_id)
        .ok()
        .filter(|p| p.is_file())
        .map(TempCookieFile::adopt);

    let mut job = match load_job(job_id) {
        Ok(j) => j,
        Err(e) => {
            eprintln!("[vid-save-host] failed to load job {job_id}: {e}");
            return;
        }
    };

    // Capture the control epoch this worker owns. Any Pause/Cancel/Resume bumps it.
    let my_epoch = job.control_epoch;
    if matches!(job.status, JobStatus::Paused | JobStatus::Cancelled | JobStatus::Completed) {
        return;
    }

    let ytdlp_path = match resolve_ytdlp_path() {
        Ok(p) => p,
        Err(e) => {
            mark_job_failed_if_current(&mut job, my_epoch, e);
            return;
        }
    };

    let ffmpeg_path = match resolve_ffmpeg_path() {
        Ok(p) => p,
        Err(e) => {
            mark_job_failed_if_current(&mut job, my_epoch, e);
            return;
        }
    };

    let ffmpeg_dir = match ffmpeg_path.parent() {
        Some(dir) => dir.to_path_buf(),
        None => {
            mark_job_failed_if_current(&mut job, my_epoch, "Could not determine ffmpeg directory.");
            return;
        }
    };

    let settings = load_settings();
    let active_cookie_path = if settings.use_browser_cookies {
        job_cookie_guard.as_ref().map(TempCookieFile::path)
    } else {
        None
    };
    let used_cookies = active_cookie_path.is_some();

    let output_dir = match validate_download_dir(&settings.download_dir) {
        Ok(dir) => PathBuf::from(dir),
        Err(_) => match downloads_dir() {
            Ok(d) => d,
            Err(e) => {
                mark_job_failed_if_current(&mut job, my_epoch, e);
                return;
            }
        },
    };

    if let Err(e) = fs::create_dir_all(&output_dir) {
        mark_job_failed_if_current(
            &mut job,
            my_epoch,
            format!("Failed to create output folder ({}): {e}", output_dir.display()),
        );
        return;
    }

    let args = build_download_args_with_cookies(&job, &ffmpeg_dir, &output_dir, active_cookie_path);
    let mut cmd = Command::new(&ytdlp_path);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            mark_job_failed_if_current(
                &mut job,
                my_epoch,
                format!("Failed to start yt-dlp ({}): {e}", ytdlp_path.display()),
            );
            return;
        }
    };

    // Record worker + yt-dlp PIDs so Pause/Cancel kill ONLY this job's process tree.
    job.status = JobStatus::Downloading;
    job.error = None;
    job.stalled = false;
    job.speed_bytes_per_sec = Some(0.0);
    job.eta_seconds = None;
    job.worker_pid = Some(std::process::id());
    job.ytdlp_pid = Some(child.id());
    job.last_bytes_moved_at = Some(now_millis());
    if !persist_if_current(&mut job, my_epoch) {
        let _ = child.kill();
        let _ = child.wait();
        return;
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let (tx, rx) = mpsc::channel::<WorkerEvent>();

    let stdout_handle = stdout_pipe.map(|pipe| {
        let tx_out = tx.clone();
        thread::spawn(move || {
            let reader = BufReader::new(pipe);
            for line in reader.lines().map_while(Result::ok) {
                if tx_out.send(WorkerEvent::StdoutLine(line)).is_err() {
                    break;
                }
            }
        })
    });

    let stderr_handle = stderr_pipe.map(|pipe| {
        let tx_err = tx.clone();
        thread::spawn(move || {
            let reader = BufReader::new(pipe);
            for line in reader.lines().map_while(Result::ok) {
                if tx_err.send(WorkerEvent::StderrLine(line)).is_err() {
                    break;
                }
            }
        })
    });
    drop(tx);

    let mut stderr_lines: Vec<String> = Vec::new();
    let mut last_write = Instant::now();
    let mut dirty = false;
    let mut final_file: Option<String> = None;
    let mut already_downloaded_file: Option<String> = None;
    let mut superseded = false;

    loop {
        match rx.recv_timeout(WORKER_TICK_INTERVAL) {
            Ok(WorkerEvent::StderrLine(line)) => {
                if stderr_lines.len() < 100 {
                    stderr_lines.push(line);
                }
            }
            Ok(WorkerEvent::StdoutLine(line)) => {
                if let Some(parsed) = parse_output_line(&line) {
                    match parsed {
                        OutputEvent::Progress(update) => {
                            let now = now_millis();
                            apply_progress_update(&mut job, &update, now);
                            dirty = true;

                            if last_write.elapsed() >= PROGRESS_WRITE_INTERVAL {
                                if !persist_if_current(&mut job, my_epoch) {
                                    superseded = true;
                                    break;
                                }
                                last_write = Instant::now();
                                dirty = false;
                            }
                        }
                        OutputEvent::Merging => {
                            job.status = JobStatus::Merging;
                            job.progress_percent = 100.0;
                            job.speed_bytes_per_sec = Some(0.0);
                            job.eta_seconds = None;
                            job.stalled = false;
                            if !persist_if_current(&mut job, my_epoch) {
                                superseded = true;
                                break;
                            }
                            last_write = Instant::now();
                            dirty = false;
                        }
                        OutputEvent::FinalFile(path) => {
                            final_file = Some(path);
                        }
                    }
                } else if let Some(existing_path) = parse_already_downloaded_path(&line) {
                    already_downloaded_file = Some(existing_path);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                // Periodic stall check + liveness heartbeat while yt-dlp is silent.
                let stall_changed = update_stall_state(&mut job, false, 0.0, now_millis());
                if stall_changed || dirty || last_write.elapsed() >= Duration::from_secs(2) {
                    if !persist_if_current(&mut job, my_epoch) {
                        superseded = true;
                        break;
                    }
                    last_write = Instant::now();
                    dirty = false;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if superseded {
        let _ = child.kill();
        let _ = child.wait();
        if let Some(h) = stdout_handle {
            let _ = h.join();
        }
        if let Some(h) = stderr_handle {
            let _ = h.join();
        }
        return;
    }

    if let Some(h) = stdout_handle {
        let _ = h.join();
    }
    if let Some(h) = stderr_handle {
        let _ = h.join();
    }

    if dirty && !persist_if_current(&mut job, my_epoch) {
        return;
    }

    let exit_status = match child.wait() {
        Ok(status) => status,
        Err(e) => {
            mark_job_failed_if_current(
                &mut job,
                my_epoch,
                format!("Failed waiting for yt-dlp: {e}"),
            );
            return;
        }
    };

    if exit_status.success() {
        let resolved_output = final_file.or(already_downloaded_file);
        if let Some(ref p) = resolved_output
            && let Ok(meta) = fs::metadata(Path::new(p))
        {
            job.total_bytes = Some(meta.len());
            job.downloaded_bytes = meta.len();
        }
        job.status = JobStatus::Completed;
        job.progress_percent = 100.0;
        job.speed_bytes_per_sec = Some(0.0);
        job.eta_seconds = Some(0);
        job.stalled = false;
        job.worker_pid = None;
        job.ytdlp_pid = None;
        job.output_path = resolved_output;
        job.error = None;
        let _ = persist_if_current(&mut job, my_epoch);
    } else {
        let stderr_text = stderr_lines.join("\n");
        let err_msg = format_ytdlp_error_with_cookies(
            &stderr_text,
            exit_status.code(),
            &job.url,
            used_cookies,
        );
        mark_job_failed_if_current(&mut job, my_epoch, err_msg);
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() == 3 && args[1] == "--run-job" {
        run_worker(&args[2]);
        return;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut writer = io::BufWriter::new(stdout.lock());

    loop {
        let payload = match read_message(&mut reader) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break,
            Err(e) => {
                eprintln!("[vid-save-host] protocol read error: {e}");
                let _ = write_response(
                    &mut writer,
                    OutgoingMessage::error(String::new(), format!("Protocol error: {e}")),
                );
                break;
            }
        };

        // Best-effort timestamp so the desktop app knows the extension has connected.
        let _ = write_extension_last_seen();

        let response = handle_raw_request(&payload, fetch_video_info_live);
        if let Err(e) = write_response(&mut writer, response) {
            eprintln!("[vid-save-host] protocol write error: {e}");
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frame_raw(bytes: &[u8]) -> Vec<u8> {
        let mut buf = Vec::with_capacity(4 + bytes.len());
        buf.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        buf.extend_from_slice(bytes);
        buf
    }

    #[test]
    fn framing_round_trip() {
        let msg = OutgoingMessage::success("req-1".to_string(), json!({ "hello": "world" }));
        let encoded =
            encode_message_with_limit(&msg, MAX_OUTGOING_MESSAGE_BYTES).expect("should encode");

        let mut cursor = Cursor::new(encoded);
        let decoded = read_message(&mut cursor)
            .expect("should read")
            .expect("should contain frame");
        let parsed: Value = serde_json::from_slice(&decoded).expect("valid json");
        assert_eq!(parsed["id"], "req-1");
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["result"]["hello"], "world");

        assert_eq!(read_message(&mut cursor).expect("eof ok"), None);
    }

    #[test]
    fn read_message_rejects_empty_and_oversized_frames() {
        let zero = 0u32.to_le_bytes().to_vec();
        assert!(read_message(&mut Cursor::new(zero)).is_err());

        let huge = ((MAX_INCOMING_MESSAGE_BYTES as u32) + 1)
            .to_le_bytes()
            .to_vec();
        assert!(read_message(&mut Cursor::new(huge)).is_err());
    }

    #[test]
    fn read_message_handles_clean_eof_and_truncated_body() {
        assert_eq!(
            read_message(&mut Cursor::new(Vec::<u8>::new())).unwrap(),
            None
        );

        let mut truncated = Vec::new();
        truncated.extend_from_slice(&10u32.to_le_bytes());
        truncated.extend_from_slice(b"abc");
        assert!(read_message(&mut Cursor::new(truncated)).is_err());
    }

    #[test]
    fn encode_guard_rejects_oversized_outgoing_message() {
        let big = "x".repeat(200);
        let msg = OutgoingMessage::success("big-1".to_string(), json!({ "data": big }));
        assert!(encode_message_with_limit(&msg, 100).is_err());
    }

    #[test]
    fn write_response_replaces_oversized_payload_with_error_frame() {
        let huge = "a".repeat(MAX_OUTGOING_MESSAGE_BYTES + 10);
        let msg = OutgoingMessage::success("huge-1".to_string(), json!({ "blob": huge }));
        let mut out = Vec::new();
        write_response(&mut out, msg).expect("fallback frame should write");

        let mut cursor = Cursor::new(out);
        let decoded = read_message(&mut cursor).unwrap().unwrap();
        let parsed: Value = serde_json::from_slice(&decoded).unwrap();
        assert_eq!(parsed["id"], "huge-1");
        assert_eq!(parsed["ok"], false);
        assert!(parsed["error"].as_str().unwrap().contains("1 MB"));
    }

    #[test]
    fn ping_returns_host_name_and_version() {
        let raw = br#"{"id":"p1","type":"ping"}"#;
        let resp = handle_raw_request(raw, |_, _| unreachable!("fetcher must not run for ping"));
        assert_eq!(resp.id, "p1");
        assert!(resp.ok);
        let result = resp.result.unwrap();
        assert_eq!(result["host"], HOST_NAME);
        assert_eq!(result["version"], HOST_VERSION);
        assert!(result["use_browser_cookies"].is_boolean());
    }

    #[test]
    fn unknown_type_and_malformed_json_return_errors() {
        let unknown = br#"{"id":"u1","type":"explode"}"#;
        let resp = handle_raw_request(unknown, |_, _| unreachable!());
        assert_eq!(resp.id, "u1");
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Unknown message type"));

        let bad = br#"{"id":"m1","type":"#;
        let resp = handle_raw_request(bad, |_, _| unreachable!());
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Malformed request JSON"));
    }

    #[test]
    fn get_video_info_handles_missing_url_and_mocked_success() {
        let missing = br#"{"id":"g1","type":"get_video_info"}"#;
        let resp = handle_raw_request(missing, |_, _| unreachable!());
        assert_eq!(resp.id, "g1");
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Missing required 'url'"));

        let valid = br#"{"id":"g2","type":"get_video_info","url":"https://example.com/v","cookies":[{"domain":".example.com","name":"sid","value":"secret"}]}"#;
        let resp = handle_raw_request(valid, |url, cookies| {
            assert_eq!(url, "https://example.com/v");
            assert_eq!(cookies.map(|c| c.len()), Some(1));
            Ok(vid_save_core::VideoInfo {
                id: "v1".to_string(),
                title: "Test".to_string(),
                uploader: None,
                duration_seconds: Some(42.0),
                thumbnail_url: None,
                webpage_url: url.to_string(),
                extractor: Some("example".to_string()),
                video_options: vec![],
                audio_options: vec![],
            })
        });
        assert_eq!(resp.id, "g2");
        assert!(resp.ok);
        assert_eq!(resp.result.unwrap()["title"], "Test");
    }

    #[test]
    fn download_message_rejects_invalid_payloads() {
        let bad_fmt = br#"{"id":"d1","type":"download","url":"https://example.com/v","mode":"video","format_id":"22;calc"}"#;
        let resp = handle_raw_request(bad_fmt, |_, _| unreachable!());
        assert_eq!(resp.id, "d1");
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Invalid format_id"));

        let bad_mode = br#"{"id":"d2","type":"download","url":"https://example.com/v","mode":"other","format_id":"22"}"#;
        let resp = handle_raw_request(bad_mode, |_, _| unreachable!());
        assert_eq!(resp.id, "d2");
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Invalid download mode"));
    }

    #[test]
    fn read_message_reads_framed_bytes() {
        let framed = frame_raw(br#"{"id":"x","type":"ping"}"#);
        let got = read_message(&mut Cursor::new(framed)).unwrap().unwrap();
        assert_eq!(got, br#"{"id":"x","type":"ping"}"#);
    }

    #[test]
    fn clear_std_handle_inheritance_does_not_panic() {
        clear_std_handle_inheritance();
    }

    #[test]
    fn open_app_calls_launcher_and_returns_result() {
        let raw = br#"{"id":"o1","type":"open_app"}"#;
        let ok = handle_raw_request_with_launcher(
            raw,
            |_, _| unreachable!("fetcher must not run for open_app"),
            || Ok(()),
        );
        assert_eq!(ok.id, "o1");
        assert!(ok.ok);
        assert_eq!(ok.result.unwrap()["launched"], true);

        let err = handle_raw_request_with_launcher(
            raw,
            |_, _| unreachable!(),
            || Err("app missing".to_string()),
        );
        assert_eq!(err.id, "o1");
        assert!(!err.ok);
        assert_eq!(err.error.as_deref(), Some("app missing"));
    }
}
