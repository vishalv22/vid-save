use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::jobs::{app_data_dir, downloads_dir};

static SETTINGS_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn default_true() -> bool {
    true
}

fn default_download_dir_string() -> String {
    downloads_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Persistent user settings stored at `%LOCALAPPDATA%\vid-save\settings.json`.
/// Unknown fields are ignored automatically (no `deny_unknown_fields`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Settings {
    #[serde(default = "default_download_dir_string")]
    pub download_dir: String,
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    #[serde(default)]
    pub extension_guide_dismissed: bool,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub use_browser_cookies: bool,
}

impl Settings {
    pub fn default_with_dir(download_dir: impl Into<String>) -> Self {
        Self {
            download_dir: download_dir.into(),
            notifications_enabled: true,
            minimize_to_tray: true,
            extension_guide_dismissed: false,
            auto_check_updates: true,
            use_browser_cookies: false,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self::default_with_dir(default_download_dir_string())
    }
}

/// Returns `%LOCALAPPDATA%\vid-save\settings.json`.
pub fn settings_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("settings.json"))
}

fn normalize_for_prefix_compare(path: &Path) -> String {
    let mut s = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    // Strip Windows extended-length prefix if present.
    if let Some(stripped) = s.strip_prefix("\\\\?\\") {
        s = stripped.to_string();
    }
    // Trim trailing backslashes unless it is a bare drive root like "c:\".
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

fn is_bare_drive_root(norm: &str) -> bool {
    let bytes = norm.as_bytes();
    bytes.len() == 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'\\'
}

fn is_under_dir(norm_target: &str, norm_dir: &str) -> bool {
    if norm_dir.is_empty() {
        return false;
    }
    if norm_target == norm_dir {
        return true;
    }
    let prefix = if norm_dir.ends_with('\\') {
        norm_dir.to_string()
    } else {
        format!("{norm_dir}\\")
    };
    norm_target.starts_with(&prefix)
}

fn blocked_system_dirs() -> Vec<String> {
    let mut dirs: Vec<String> = Vec::new();
    for env_key in ["WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
        if let Some(val) = std::env::var_os(env_key)
            && !val.is_empty()
        {
            dirs.push(normalize_for_prefix_compare(Path::new(&val)));
        }
    }
    // Always block standard Windows system locations even if env vars are unset in tests.
    for fallback in [
        r"C:\Windows",
        r"C:\Program Files",
        r"C:\Program Files (x86)",
        r"C:\ProgramData",
        r"C:\$Recycle.Bin",
        r"C:\System Volume Information",
    ] {
        let norm = normalize_for_prefix_compare(Path::new(fallback));
        if !dirs.contains(&norm) {
            dirs.push(norm);
        }
    }
    dirs
}

/// Validates a user-chosen download directory:
/// - Non-empty, no null bytes
/// - Must be an absolute path (e.g. `D:\Videos`)
/// - Must not be a bare drive root (`C:\`) or inside a Windows system folder
/// - Must not point to an existing regular file
pub fn validate_download_dir(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Download folder cannot be empty.".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Download folder contains invalid characters.".to_string());
    }

    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err("Download folder must be an absolute path (for example, D:\\Videos).".to_string());
    }

    let norm = normalize_for_prefix_compare(path);
    if is_bare_drive_root(&norm) {
        return Err("Please choose a subfolder instead of a drive root.".to_string());
    }

    for blocked in blocked_system_dirs() {
        if is_under_dir(&norm, &blocked) {
            return Err(format!(
                "System folders cannot be used as the download folder ({trimmed})."
            ));
        }
    }

    if path.exists() && path.is_file() {
        return Err("Download folder path points to an existing file.".to_string());
    }

    Ok(trimmed.to_string())
}

/// Loads settings from `path`, falling back to defaults when missing or corrupt.
/// Unknown JSON fields are ignored.
pub fn load_settings_from(path: &Path, default_dir: &Path) -> Settings {
    let fallback_dir = default_dir.to_string_lossy().into_owned();
    let Ok(raw) = fs::read_to_string(path) else {
        return Settings::default_with_dir(fallback_dir);
    };
    let Ok(mut parsed) = serde_json::from_str::<Settings>(&raw) else {
        return Settings::default_with_dir(fallback_dir);
    };
    match validate_download_dir(&parsed.download_dir) {
        Ok(clean) => parsed.download_dir = clean,
        Err(_) => parsed.download_dir = fallback_dir,
    }
    parsed
}

pub fn load_settings() -> Settings {
    let default_dir = downloads_dir().unwrap_or_default();
    match settings_path() {
        Ok(path) => load_settings_from(&path, &default_dir),
        Err(_) => Settings::default_with_dir(default_dir.to_string_lossy().into_owned()),
    }
}

/// Validates and atomically writes settings (temp file -> sync -> rename).
pub fn save_settings_to(path: &Path, settings: &Settings) -> Result<Settings, String> {
    let clean_dir = validate_download_dir(&settings.download_dir)?;
    let validated = Settings {
        download_dir: clean_dir,
        notifications_enabled: settings.notifications_enabled,
        minimize_to_tray: settings.minimize_to_tray,
        extension_guide_dismissed: settings.extension_guide_dismissed,
        auto_check_updates: settings.auto_check_updates,
        use_browser_cookies: settings.use_browser_cookies,
    };

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create settings directory ({}): {e}", parent.display()))?;
    }

    let seq = SETTINGS_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
    let json = serde_json::to_vec_pretty(&validated)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;

    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(&json)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write temp settings file: {e}"));
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to save settings file: {e}"));
    }

    Ok(validated)
}

pub fn save_settings(settings: &Settings) -> Result<Settings, String> {
    save_settings_to(&settings_path()?, settings)
}

/// Returns the allowed folders for deleting completed job files:
/// the currently configured `download_dir` plus the default `Downloads\vid-save`
/// (so older jobs completed before changing folders can still be deleted).
pub fn allowed_download_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let settings = load_settings();
    if let Ok(clean) = validate_download_dir(&settings.download_dir) {
        dirs.push(PathBuf::from(clean));
    }
    if let Ok(default_dir) = downloads_dir()
        && !dirs.iter().any(|d| d == &default_dir)
    {
        dirs.push(default_dir);
    }
    dirs
}

/// Removes the heartbeat file on true app exit so the native host knows the app stopped.
pub fn remove_heartbeat_at(path: &Path) {
    let _ = fs::remove_file(path);
}

/// Connection status reported from `%LOCALAPPDATA%\vid-save\extension-last-seen.txt`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionConnectionStatus {
    pub connected: bool,
    pub last_seen_ms: Option<u64>,
    pub age_seconds: Option<u64>,
}

/// Returns `%LOCALAPPDATA%\vid-save\extension-last-seen.txt`.
pub fn extension_last_seen_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("extension-last-seen.txt"))
}

/// Atomically records the last time the native host heard from the browser extension.
pub fn write_extension_last_seen_to(path: &Path, now_ms: u64) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create app data dir ({}): {e}", parent.display()))?;
    }
    let seq = SETTINGS_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("txt.{}.{seq}.tmp", std::process::id()));
    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(now_ms.to_string().as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to write temp extension-last-seen file: {e}"));
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to update extension-last-seen.txt: {e}")
    })
}

pub fn write_extension_last_seen() -> Result<(), String> {
    write_extension_last_seen_to(&extension_last_seen_path()?, crate::jobs::now_millis())
}

/// Reads extension connection status from `path` relative to `now_ms`.
pub fn read_extension_last_seen_from(path: &Path, now_ms: u64) -> ExtensionConnectionStatus {
    if !path.is_file() {
        return ExtensionConnectionStatus {
            connected: false,
            last_seen_ms: None,
            age_seconds: None,
        };
    }
    let last_seen_ms = fs::read_to_string(path)
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok());
    let age_seconds = last_seen_ms.map(|ts| now_ms.saturating_sub(ts) / 1000);
    ExtensionConnectionStatus {
        connected: true,
        last_seen_ms,
        age_seconds,
    }
}

pub fn read_extension_last_seen() -> ExtensionConnectionStatus {
    match extension_last_seen_path() {
        Ok(path) => read_extension_last_seen_from(&path, crate::jobs::now_millis()),
        Err(_) => ExtensionConnectionStatus {
            connected: false,
            last_seen_ms: None,
            age_seconds: None,
        },
    }
}

/// Returns `%LOCALAPPDATA%\vid-save\app-path.txt`.
pub fn app_path_file() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("app-path.txt"))
}

/// Atomically writes the desktop app's executable path to `path_file`.
pub fn write_app_path_to(path_file: &Path, exe_path: &Path) -> Result<(), String> {
    if let Some(parent) = path_file.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create app data dir ({}): {e}", parent.display()))?;
    }
    let tmp = path_file.with_extension(format!("txt.{}.tmp", std::process::id()));
    let text = exe_path.to_string_lossy();
    fs::write(&tmp, text.as_bytes())
        .map_err(|e| format!("Failed to write temp app-path file: {e}"))?;
    fs::rename(&tmp, path_file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to update app-path.txt: {e}")
    })
}

pub fn write_app_path(exe_path: &Path) -> Result<(), String> {
    write_app_path_to(&app_path_file()?, exe_path)
}

/// Reads `path_file` and returns the path ONLY if it exists as a file and ends with `vid-save.exe`.
pub fn read_validated_app_path(path_file: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(path_file).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(trimmed);
    let file_name = candidate.file_name()?.to_str()?;
    if !file_name.eq_ignore_ascii_case("vid-save.exe") {
        return None;
    }
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "vid-save-settings-test-{name}-{}-{}",
            std::process::id(),
            SETTINGS_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn settings_missing_and_corrupt_fall_back_to_defaults() {
        let dir = temp_dir("fallback");
        let path = dir.join("settings.json");
        let default_dir = dir.join("Downloads").join("vid-save");

        // Missing file -> defaults
        let s1 = load_settings_from(&path, &default_dir);
        assert_eq!(s1.download_dir, default_dir.to_string_lossy());
        assert!(s1.notifications_enabled);
        assert!(s1.minimize_to_tray);
        assert!(s1.auto_check_updates);
        assert!(!s1.use_browser_cookies);

        // Corrupt JSON -> defaults
        fs::write(&path, "{ broken json").unwrap();
        let s2 = load_settings_from(&path, &default_dir);
        assert_eq!(s2, s1);

        // Unknown future fields ignored; invalid download_dir sanitized back to default
        fs::write(
            &path,
            r#"{"download_dir":"C:\\Windows","notifications_enabled":false,"minimize_to_tray":true,"future_flag":42}"#,
        )
        .unwrap();
        let s3 = load_settings_from(&path, &default_dir);
        assert_eq!(s3.download_dir, default_dir.to_string_lossy());
        assert!(!s3.notifications_enabled);
        assert!(s3.minimize_to_tray);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_round_trip_is_atomic_and_ignores_unknown_fields() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("settings.json");
        let custom_dir = dir.join("MyVideos");
        let default_dir = dir.join("DefaultVideos");

        let saved = save_settings_to(
            &path,
            &Settings {
                download_dir: custom_dir.to_string_lossy().into_owned(),
                notifications_enabled: false,
                minimize_to_tray: false,
                extension_guide_dismissed: true,
                auto_check_updates: false,
                use_browser_cookies: true,
            },
        )
        .expect("save should succeed");

        let loaded = load_settings_from(&path, &default_dir);
        assert_eq!(loaded, saved);

        // Inject unknown field and reload
        let mut val: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        val["some_future_option"] = serde_json::json!("hello");
        fs::write(&path, serde_json::to_string(&val).unwrap()).unwrap();
        let reloaded = load_settings_from(&path, &default_dir);
        assert_eq!(reloaded, saved);

        // No stray temp files left behind
        let has_tmp = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("tmp"));
        assert!(!has_tmp);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_download_dir_rejects_relative_roots_and_system_dirs() {
        assert!(validate_download_dir("").is_err());
        assert!(validate_download_dir("   ").is_err());
        assert!(validate_download_dir("Downloads\\vid-save").is_err());
        assert!(validate_download_dir("relative/path").is_err());
        assert!(validate_download_dir("C:\\").is_err());
        assert!(validate_download_dir("C:\\Windows").is_err());
        assert!(validate_download_dir("c:/windows/system32").is_err());
        assert!(validate_download_dir("C:\\Program Files\\vid-save").is_err());
        assert!(validate_download_dir("C:\\Program Files (x86)\\Foo").is_err());
        assert!(validate_download_dir("C:\\ProgramData\\Bar").is_err());

        // Normal folders (including names starting with "Windows") are allowed
        let dir = temp_dir("valid");
        let good = dir.join("WindowsBackupVideos");
        assert!(validate_download_dir(&good.to_string_lossy()).is_ok());

        // Existing regular file is rejected
        let file = dir.join("not-a-dir.txt");
        fs::write(&file, b"hi").unwrap();
        assert!(validate_download_dir(&file.to_string_lossy()).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_validated_app_path_checks_exists_and_filename() {
        let dir = temp_dir("apppath");
        let path_file = dir.join("app-path.txt");

        // Missing file
        assert_eq!(read_validated_app_path(&path_file), None);

        // Wrong executable name (even if it exists)
        let wrong_exe = dir.join("other.exe");
        fs::write(&wrong_exe, b"x").unwrap();
        write_app_path_to(&path_file, &wrong_exe).unwrap();
        assert_eq!(read_validated_app_path(&path_file), None);

        // Right name, does not exist
        let missing_exe = dir.join("vid-save.exe");
        write_app_path_to(&path_file, &missing_exe).unwrap();
        assert_eq!(read_validated_app_path(&path_file), None);

        // Right name and exists
        fs::write(&missing_exe, b"x").unwrap();
        assert_eq!(read_validated_app_path(&path_file), Some(missing_exe));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extension_last_seen_round_trip_missing_and_corrupt() {
        let dir = temp_dir("extseen");
        let path = dir.join("extension-last-seen.txt");

        // Missing file -> not connected
        assert_eq!(
            read_extension_last_seen_from(&path, 10_000),
            ExtensionConnectionStatus {
                connected: false,
                last_seen_ms: None,
                age_seconds: None,
            }
        );

        // Atomic write + read with age calculation
        write_extension_last_seen_to(&path, 100_000).unwrap();
        assert_eq!(
            read_extension_last_seen_from(&path, 105_500),
            ExtensionConnectionStatus {
                connected: true,
                last_seen_ms: Some(100_000),
                age_seconds: Some(5),
            }
        );

        // Future timestamp saturates age to 0
        assert_eq!(
            read_extension_last_seen_from(&path, 90_000),
            ExtensionConnectionStatus {
                connected: true,
                last_seen_ms: Some(100_000),
                age_seconds: Some(0),
            }
        );

        // No stray temp files left behind
        let has_tmp = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("tmp"));
        assert!(!has_tmp);

        // Corrupt content still reports file exists (connected) with null timestamp/age
        fs::write(&path, "not-a-timestamp").unwrap();
        assert_eq!(
            read_extension_last_seen_from(&path, 120_000),
            ExtensionConnectionStatus {
                connected: true,
                last_seen_ms: None,
                age_seconds: None,
            }
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
