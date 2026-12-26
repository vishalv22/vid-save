mod metadata;

use std::fs;
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;
use vid_save_core::{
    DownloadJob, JobStatus, can_cancel, can_delete_file, can_pause, can_remove, can_resume,
    delete_file_inside_dir, delete_job, downloads_dir, kill_process_tree, load_job, now_millis,
    recover_stale_jobs, resolve_host_exe_path, save_job, write_heartbeat,
};

#[tauri::command]
fn list_jobs() -> Result<Vec<DownloadJob>, String> {
    recover_stale_jobs()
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
        let allowed_dir = downloads_dir()?;
        delete_file_inside_dir(output_path, &allowed_dir)?;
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
            let _ = recover_stale_jobs();
            spawn_heartbeat_thread();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            metadata::get_video_info,
            list_jobs,
            open_downloads_folder,
            pause_job,
            cancel_job,
            resume_job,
            remove_job,
            delete_job_file,
            clear_completed_jobs
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
