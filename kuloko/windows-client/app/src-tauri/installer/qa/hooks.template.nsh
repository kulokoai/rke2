; Kuloko QA installer hooks - TEMPLATE. build-qa-installer.ps1 prepends the
; KQA_* defines (address, host, IP, and KQA_SRC: this folder, absolute) and
; writes hooks.generated.nsh, which tauri.qa.conf.json names. Absolute paths
; because Tauri copies the hooks file into target before running makensis,
; so nothing can be found relative to it.
;
; Points the installed app at the QA appliance: appliance address + CA in
; %PROGRAMDATA%\Kuloko\Prep (where api_proxy.rs reads them) and a hosts entry
; for the QA host name. The work is in qa-setup.ps1; these hooks only ship it
; and run it. qa-ca.crt is copied into this folder by the build script.
;
; The installer is per-machine (one UAC prompt): the hosts file and
; %PROGRAMDATA% need it.

!macro NSIS_HOOK_POSTINSTALL
  ; Kept in the install folder so the uninstaller can reverse it.
  SetOutPath "$INSTDIR"

  ; Workstation document preparation is NOT in the installer (WP-RT1): the
  ; app downloads its runtime from the appliance on first start
  ; (src-tauri/src/runtime.rs). An earlier installer's $INSTDIR\prep-runtime
  ; is removed below on uninstall; an upgrade leaves it, and the app prefers
  ; the downloaded runtime once it is in place.

  File "/oname=qa-setup.ps1" "${KQA_SRC}\qa-setup.ps1"
  File "/oname=qa-ca.crt" "${KQA_SRC}\qa-ca.crt"
  DetailPrint "Pointing Kuloko at the QA appliance (${KQA_URL})..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\qa-setup.ps1" -Action install -Url "${KQA_URL}" -HostName "${KQA_HOST}" -Ip "${KQA_IP}" -CaFile "$INSTDIR\qa-ca.crt"'
  Pop $0
  StrCmp $0 "0" +2
    MessageBox MB_ICONEXCLAMATION|MB_OK "Kuloko was installed, but it could not be pointed at the QA server (code $0).$\r$\nPlease send a screenshot of this message to the Kuloko team."
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  IfFileExists "$INSTDIR\qa-setup.ps1" 0 +3
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\qa-setup.ps1" -Action uninstall -Url "${KQA_URL}" -HostName "${KQA_HOST}"'
    Pop $0
  Delete "$INSTDIR\qa-setup.ps1"
  Delete "$INSTDIR\qa-ca.crt"
  ; The unpacked runtime is not in the installer's file list, so the
  ; uninstaller would leave it behind: remove it explicitly.
  IfFileExists "$INSTDIR\prep-runtime-setup.ps1" 0 +3
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\prep-runtime-setup.ps1" -Action uninstall -InstallDir "$INSTDIR"'
    Pop $0
  RMDir /r "$INSTDIR\prep-runtime"
  Delete "$INSTDIR\prep-runtime-setup.ps1"
!macroend
