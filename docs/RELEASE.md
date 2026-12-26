# vid-save — Release Checklist

Use this checklist to cut, sign, and publish a new **vid-save** Windows release.

## 1. Bump Version Everywhere

Update the version number (e.g. `1.0.0` → `1.0.1`) consistently in all of these files:

- `apps/desktop/package.json` (`"version"`)
- `apps/desktop/package-lock.json` (run `npm install --package-lock-only` in `apps/desktop`)
- `apps/desktop/src-tauri/tauri.conf.json` (`"version"`)
- `apps/desktop/src-tauri/Cargo.toml` (`version =`)
- `crates/vid-save-core/Cargo.toml` (`version =`)
- `apps/native-host/Cargo.toml` (`version =`)
- `Cargo.lock` (updated automatically by `cargo check` / `cargo test`)
- `extension/manifest.json` (`"version"`)

## 2. Run Pre-Release Tests

```powershell
cargo test -p vid-save-core -p vid-save-host
cargo check -p vid-save
cd apps/desktop && npm run build && cd ../..
node --test extension/popup-logic.test.mjs
node --test apps/desktop/src/updater-logic.test.mjs
node --test scripts/make-latest-json.test.mjs
```

Commit the version bump and tag it locally only after tests pass.

## 3. Set Signing Environment Variables (Your Own Shell Only)

Do **not** commit or share your private key or password. Set them in your PowerShell session:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "C:\path\to\your\updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<your password>"
```

## 4. Build the Signed NSIS Installer

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/build-installer.ps1 -SkipFetch
```

Confirm the script reports:
- `TAURI_SIGNING_PRIVATE_KEY : SET`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD : SET`
- `target\release\bundle\nsis\vid-save_<version>_x64-setup.exe`
- `target\release\bundle\nsis\vid-save_<version>_x64-setup.exe.sig`

## 5. Generate `latest.json`

```powershell
node scripts/make-latest-json.mjs `
  --version <version> `
  --sig target\release\bundle\nsis\vid-save_<version>_x64-setup.exe.sig `
  --notes "Release notes here" `
  --out target\release\bundle\nsis\latest.json
```

Verify the generated `url` matches:
`https://github.com/vishalv22/vid-save/releases/download/v<version>/vid-save_<version>_x64-setup.exe`

## 6. Publish GitHub Release

1. Create a new GitHub Release on `https://github.com/vishalv22/vid-save/releases` with tag `v<version>`.
2. Upload **both** assets:
   - `vid-save_<version>_x64-setup.exe`
   - `latest.json`
   *(Optionally also upload the `.sig` file for record keeping.)*
3. Publish the release (do not leave as draft/pre-release — `releases/latest/download/latest.json` points only to the latest published non-prerelease).

## 7. Test Upgrading From the Previous Version

1. Install the previous release (`v1.0.0`).
2. Launch it → **Settings → About & updates → Check for updates**.
3. Confirm it finds `v<version>`, shows release notes, downloads with progress %, installs passively on **Restart now**, and launches the new version with jobs and settings preserved.

## 8. Extension Update Note (Manual for Now)

Chromium extensions loaded unpacked do not auto-update with the desktop app installer. If `extension/` changed in a release:
1. Mention it clearly in the release notes.
2. Users open `chrome://extensions` (or `edge://extensions` / `brave://extensions`) and click **Reload** on the **vid-save** card (since the installer replaces the bundled `extension/` files inside the install folder).

## 9. Important Reminders

- **Windows SmartScreen:** Until the installer is Authenticode code-signed, Windows SmartScreen warns on fresh installs (**More info → Run anyway**).
- **Private key backups:** Keep offline encrypted backups of **both**:
  - Your Tauri updater signing private key (losing it prevents existing installs from accepting signed updates)
  - `secrets/extension-key.pem` (losing it changes the pinned extension ID)
- Never commit private keys, passwords, `yt-dlp.exe`, `ffmpeg.exe`, or installer `.exe` binaries to git.
