; Combined khLink installer: the desktop console and the background connector
; are installed by one NSIS package. The connector keeps running as its own
; scheduled task, so closing the console never takes the phone connection down.
;
; The connector payload is copied by Tauri into "$INSTDIR\connector".
; The task script is idempotent; PREINSTALL stops the previous copy so its
; node.exe and native modules can be replaced on upgrade.

; Set on a first install (no khLink there yet): the console then starts
; with Windows by default. An upgrade keeps whatever the user chose.
Var KhFreshInstall
!define KH_STOP_SCRIPT "${__FILEDIR__}\..\..\ops\connector-task.ps1"

!macro NSIS_HOOK_PREINSTALL
  StrCpy $KhFreshInstall "1"
  IfFileExists "$INSTDIR\kh-link-desktop.exe" 0 +2
    StrCpy $KhFreshInstall "0"
  DetailPrint "正在停止旧版 khLink 后台引擎……"
  ; Use the current process matcher even when upgrading a version whose
  ; stop script matched unrelated processes by a directory substring.
  IfFileExists "$INSTDIR\connector\connector-task.ps1" 0 kh_stop_done
    InitPluginsDir
    File "/oname=$PLUGINSDIR\khLink-stop.ps1" "${KH_STOP_SCRIPT}"
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\khLink-stop.ps1" -Action stop -ConnectorDir "$INSTDIR\connector"'
  kh_stop_done:
  ; An opted-in helper may still be mapped by Windows. Make room for the
  ; new file without stopping a running helper or changing a phone grant.
  IfFileExists "$INSTDIR\connector\scripts\khLink-SkydiveMic.exe" 0 kh_mic_done
    Push $0
    ClearErrors
    GetTempFileName $0 "$INSTDIR\connector\scripts"
    IfErrors kh_mic_restore
    Delete "$0"
    Rename "$INSTDIR\connector\scripts\khLink-SkydiveMic.exe" "$0"
    Delete "$0"
  kh_mic_restore:
    Pop $0
    ClearErrors
  kh_mic_done:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$INSTDIR\connector\scripts\Skydive-Manage.cmd" 0 +2
    CreateShortcut "$SMPROGRAMS\khLink - Skydive 手机授权.lnk" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-STA -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "$INSTDIR\connector\scripts\skydive-share.ps1" -ManageTrust' "$INSTDIR\kh-link-desktop.exe" 0 SW_SHOWMINIMIZED
  DetailPrint "正在配置 khLink 内置后台引擎……"
  StrCmp $KhFreshInstall "1" 0 kh_upgrade_autostart
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KHLink" '"$INSTDIR\kh-link-desktop.exe" --background'
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\connector\connector-task.ps1" -Action install'
    Goto kh_postinstall_done
  kh_upgrade_autostart:
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KHLink"
    StrCmp $0 "" 0 kh_upgrade_with_autostart
      nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\connector\connector-task.ps1" -Action install -NoAutoStart'
      Goto kh_postinstall_done
  kh_upgrade_with_autostart:
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\connector\connector-task.ps1" -Action install'
  kh_postinstall_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$SMPROGRAMS\khLink - Skydive 手机授权.lnk"
  ; The optional Skydive helper lives in Program Files, so removing it asks
  ; Windows once. If that is declined the helper is switched off and stays idle.
  ${If} $UpdateMode <> 1
  ${AndIfNot} ${Silent}
  ${AndIf} ${FileExists} "$PROGRAMFILES64\khLink Skydive\*.*"
    DetailPrint "正在移除 Skydive 开麦助手……"
    nsExec::ExecToLog 'powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\connector\scripts\skydive-share.ps1" -RemoveMic'
  ${EndIf}
  DetailPrint "正在清理 khLink 后台引擎与系统注册……"
  IfFileExists "$INSTDIR\connector\connector-task.ps1" 0 +2
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\connector\connector-task.ps1" -Action remove'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KHLink"
  DeleteRegKey HKCU "Software\Classes\khlink"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\vip.khlink.desktop"
!macroend
