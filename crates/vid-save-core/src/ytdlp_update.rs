use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::jobs::app_data_dir;

const VERSION_TIMEOUT: Duration = Duration::from_secs(15);
const UPDATE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct YtDlpInfo {
    pub path: String,
    pub exists: bool,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct YtDlpUpdateResult {
    pub old_version: String,
    pub new_version: String,
    pub updated: bool,
    pub message: String,
}

/// Returns the ONLY writable yt-dlp binary path that Settings is allowed to update:
/// `%LOCALAPPDATA%\vid-save\native-host\yt-dlp.exe`.
/// Never returns the copy inside the app install directory.
pub fn native_host_ytdlp_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("native-host").join("yt-dlp.exe"))
}

/// Extracts a clean yt-dlp version token from `--version` stdout (e.g. `"2026.12.12"`).
pub fn parse_ytdlp_version(output: &str) -> Option<String> {
    let first_line = output
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let token = first_line.split_whitespace().next()?;
    let valid = !token.is_empty()
        && token.bytes().next().is_some_and(|b| b.is_ascii_digit())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    if valid {
        Some(token.to_string())
    } else {
        None
    }
}

fn run_command_with_timeout(
    exe_path: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new(exe_path);
    cmd.args(args)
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
        .map_err(|e| format!("Failed to launch yt-dlp ({}): {e}", exe_path.display()))?;

    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture yt-dlp stdout.".to_string())?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture yt-dlp stderr.".to_string())?;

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

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "yt-dlp command timed out after {} seconds.",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(100));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Failed waiting for yt-dlp: {e}"));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    Ok((status.success(), stdout, stderr))
}

fn summarize_output(stdout: &str, stderr: &str, fallback: &str) -> String {
    let combined: Vec<&str> = stderr
        .lines()
        .chain(stdout.lines())
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| l.strip_prefix("ERROR:").map(str::trim).unwrap_or(l))
        .filter(|l| !l.is_empty())
        .collect();
    if combined.is_empty() {
        return fallback.to_string();
    }
    let joined = combined.join(" | ");
    if joined.chars().count() > 300 {
        format!("{}…", joined.chars().take(299).collect::<String>())
    } else {
        joined
    }
}

pub fn get_ytdlp_version(exe_path: &Path) -> Result<String, String> {
    if !exe_path.is_file() {
        return Err(format!(
            "Native-host yt-dlp.exe not found at {}. Install vid-save or run scripts/install-native-host.ps1.",
            exe_path.display()
        ));
    }
    let (ok, stdout, stderr) = run_command_with_timeout(exe_path, &["--version"], VERSION_TIMEOUT)?;
    if !ok {
        return Err(summarize_output(
            &stdout,
            &stderr,
            "Failed to read yt-dlp version.",
        ));
    }
    parse_ytdlp_version(&stdout)
        .ok_or_else(|| format!("Could not parse yt-dlp version from output: {}", stdout.trim()))
}

pub fn inspect_native_host_ytdlp() -> YtDlpInfo {
    let path = match native_host_ytdlp_path() {
        Ok(p) => p,
        Err(e) => {
            return YtDlpInfo {
                path: String::new(),
                exists: false,
                version: None,
                error: Some(e),
            };
        }
    };

    if !path.is_file() {
        return YtDlpInfo {
            path: path.to_string_lossy().into_owned(),
            exists: false,
            version: None,
            error: Some(
                "yt-dlp.exe is not installed in the native-host folder yet.".to_string(),
            ),
        };
    }

    match get_ytdlp_version(&path) {
        Ok(version) => YtDlpInfo {
            path: path.to_string_lossy().into_owned(),
            exists: true,
            version: Some(version),
            error: None,
        },
        Err(err) => YtDlpInfo {
            path: path.to_string_lossy().into_owned(),
            exists: true,
            version: None,
            error: Some(err),
        },
    }
}

/// Runs `yt-dlp.exe -U` strictly on the given binary path (expected to be
/// `%LOCALAPPDATA%\vid-save\native-host\yt-dlp.exe`), reporting old & new versions.
pub fn update_ytdlp_binary(exe_path: &Path) -> Result<YtDlpUpdateResult, String> {
    let old_version = get_ytdlp_version(exe_path)?;
    let (ok, stdout, stderr) = run_command_with_timeout(exe_path, &["-U"], UPDATE_TIMEOUT)?;
    if !ok {
        return Err(summarize_output(
            &stdout,
            &stderr,
            "yt-dlp self-update failed.",
        ));
    }
    let new_version = get_ytdlp_version(exe_path)?;
    let updated = old_version != new_version;
    let message = if updated {
        format!("Updated yt-dlp from {old_version} to {new_version}.")
    } else {
        format!("yt-dlp is already up to date ({new_version}).")
    };
    Ok(YtDlpUpdateResult {
        old_version,
        new_version,
        updated,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ytdlp_version_handles_standard_and_bad_outputs() {
        assert_eq!(parse_ytdlp_version("2026.12.12\n"), Some("2026.12.12".to_string()));
        assert_eq!(
            parse_ytdlp_version("\r\n  2026.12.12-nightly  \r\n"),
            Some("2026.12.12-nightly".to_string())
        );
        assert_eq!(
            parse_ytdlp_version("2025.01.15 extra info"),
            Some("2025.01.15".to_string())
        );
        assert_eq!(parse_ytdlp_version(""), None);
        assert_eq!(parse_ytdlp_version("   \n  "), None);
        assert_eq!(parse_ytdlp_version("ERROR: broken"), None);
    }

    #[test]
    fn native_host_ytdlp_path_targets_localappdata_not_install_dir() {
        if let Ok(p) = native_host_ytdlp_path() {
            let lower = p.to_string_lossy().to_ascii_lowercase();
            assert!(lower.ends_with(r"vid-save\native-host\yt-dlp.exe"));
        }
    }
}
