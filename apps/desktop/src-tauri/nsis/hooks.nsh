; Custom NSIS hooks for vid-save per-user installer.
; Registers Chrome/Edge/Brave Native Messaging under HKCU without admin rights.
; Uninstall removes registration and native-host binaries while preserving
; user downloads, %LOCALAPPDATA%\vid-save\jobs, and %LOCALAPPDATA%\vid-save\settings.json.

!define VIDSAVE_HOST_NAME "com.vidsave.host"
!define VIDSAVE_EXT_ID "nclphdaahecnbcgggmloenilacidajbg"
!define VIDSAVE_DATA_DIR "$LOCALAPPDATA\vid-save"
!define VIDSAVE_HOST_DIR "$LOCALAPPDATA\vid-save\native-host"
!define VIDSAVE_HOST_MANIFEST "$LOCALAPPDATA\vid-save\native-host\com.vidsave.host.json"

; Pure NSIS backslash escaper for writing valid JSON paths.
; Input: $R0 (raw path), Output: $R1 (JSON-escaped path)
!macro EscapeBackslashes
  Push $R2
  Push $R3
  Push $R4
  StrCpy $R1 ""
  StrLen $R2 $R0
  StrCpy $R3 0
  ${DoWhile} $R3 < $R2
    StrCpy $R4 $R0 1 $R3
    ${If} $R4 == "\"
      StrCpy $R1 "$R1\\"
    ${Else}
      StrCpy $R1 "$R1$R4"
    ${EndIf}
    IntOp $R3 $R3 + 1
  ${Loop}
  Pop $R4
  Pop $R3
  Pop $R2
!macroend

!macro CheckHostNotRunning ActionLabel
  Push $0
  Push $1
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq vid-save-host.exe" /NH /FO CSV'
  Pop $0
  Pop $1
  ${If} $1 != ""
    StrCpy $2 ""
    Push $3
    Push $4
    StrLen $3 $1
    StrCpy $4 0
    ${DoWhile} $4 < $3
      StrCpy $2 $1 17 $4
      ${If} $2 == "vid-save-host.exe"
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION \
          "A vid-save background download is currently running (vid-save-host.exe).$\r$\n$\r$\nClick OK to stop it and continue ${ActionLabel}, or Cancel to exit. Partial download files and job history are kept safe." \
          /SD IDOK IDCANCEL _abort_${ActionLabel}
        nsExec::Exec 'taskkill /IM vid-save-host.exe /T /F'
        ${Break}
        _abort_${ActionLabel}:
        Abort
      ${EndIf}
      IntOp $4 $4 + 1
    ${Loop}
    Pop $4
    Pop $3
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro CheckHostNotRunning "installing"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "${VIDSAVE_HOST_DIR}"

  ; Copy native messaging host and sidecars into the stable HKCU registration path.
  CopyFiles /SILENT "$INSTDIR\vid-save-host.exe" "${VIDSAVE_HOST_DIR}\vid-save-host.exe"
  CopyFiles /SILENT "$INSTDIR\yt-dlp.exe" "${VIDSAVE_HOST_DIR}\yt-dlp.exe"
  CopyFiles /SILENT "$INSTDIR\ffmpeg.exe" "${VIDSAVE_HOST_DIR}\ffmpeg.exe"

  ; Write com.vidsave.host.json with JSON-escaped path and pinned extension origin.
  StrCpy $R0 "${VIDSAVE_HOST_DIR}\vid-save-host.exe"
  !insertmacro EscapeBackslashes

  FileOpen $9 "${VIDSAVE_HOST_MANIFEST}" w
  FileWrite $9 '{$\r$\n'
  FileWrite $9 '  "name": "${VIDSAVE_HOST_NAME}",$\r$\n'
  FileWrite $9 '  "description": "vid-save native messaging host",$\r$\n'
  FileWrite $9 '  "path": "$R1",$\r$\n'
  FileWrite $9 '  "type": "stdio",$\r$\n'
  FileWrite $9 '  "allowed_origins": [$\r$\n'
  FileWrite $9 '    "chrome-extension://${VIDSAVE_EXT_ID}/"$\r$\n'
  FileWrite $9 '  ]$\r$\n'
  FileWrite $9 '}$\r$\n'
  FileClose $9

  ; Register per-user Native Messaging host keys (no administrator elevation required).
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\${VIDSAVE_HOST_NAME}" "" "${VIDSAVE_HOST_MANIFEST}"
  WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\${VIDSAVE_HOST_NAME}" "" "${VIDSAVE_HOST_MANIFEST}"
  WriteRegStr HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\${VIDSAVE_HOST_NAME}" "" "${VIDSAVE_HOST_MANIFEST}"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CheckHostNotRunning "uninstalling"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove Native Messaging registry keys.
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\${VIDSAVE_HOST_NAME}"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\${VIDSAVE_HOST_NAME}"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\${VIDSAVE_HOST_NAME}"

  ; Remove native-host binaries/manifest and stale runtime pointers.
  RMDir /r "${VIDSAVE_HOST_DIR}"
  Delete "${VIDSAVE_DATA_DIR}\app-path.txt"
  Delete "${VIDSAVE_DATA_DIR}\app.heartbeat"

  ; Intentionally preserve:
  ;   - ${VIDSAVE_DATA_DIR}\jobs
  ;   - ${VIDSAVE_DATA_DIR}\settings.json
  ;   - All user files in the download folder
!macroend
