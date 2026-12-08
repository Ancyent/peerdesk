; NSIS setup for the PeerDesk viewer, built with makensis on Linux.
; See peerdesk-viewer.wxs for why these definitions are ours rather than
; Tauri's. This script carries its own WebView2 detection and install block
; below, mirroring the MSI's mechanism since the two formats share no
; tooling. Current builds land around 12.5 MB compressed.

!include LogicLib.nsh

!ifndef VERSION
  !error "VERSION must be passed: makensis -DVERSION=1.2.3"
!endif
!ifndef OUTFILE
  !error "OUTFILE must be passed: makensis -DOUTFILE=path.exe"
!endif
!ifndef PRODUCT_NAME
  !error "PRODUCT_NAME must be passed: makensis -DPRODUCT_NAME=..."
!endif
!ifndef BINARY_NAME
  !error "BINARY_NAME must be passed: makensis -DBINARY_NAME=..."
!endif

!define APPNAME "${PRODUCT_NAME}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}"
!define WV2KEY "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

Name "${APPNAME} ${VERSION}"
OutFile "${OUTFILE}"

; The app's own icon for the setup and uninstall programs, instead of the
; default NSIS one. build.sh copies it in from desktop/src-tauri/icons, where a
; branded build has already put the brand's icon.
!ifdef ICON
  Icon "${ICON}"
  UninstallIcon "${ICON}"
!endif
InstallDir "$PROGRAMFILES64\${APPNAME}"
InstallDirRegKey HKLM "${UNINSTKEY}" "InstallLocation"
RequestExecutionLevel admin
Unicode true

; LZMA brings the 53 MB binary down to roughly what the MSI achieves, so the
; two formats stay comparable rather than one looking better on size alone.
SetCompressor /SOLID lzma

Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  ; WebView2. Detection mirrors the MSI: look in all three places the
  ; runtime can be registered -- HKLM's 64-bit view, HKLM's 32-bit view,
  ; then HKCU -- and act only if none of them has it. The per-user view
  ; matters -- a runtime installed for the current user is invisible to an
  ; HKLM-only check, and we would install a second copy on top of a working
  ; one. SetRegView is reset to 32 (NSIS's default view) once detection is
  ; done, not left at 64: it persists for the rest of the process, and 64
  ; would split the ARP writes below from the 32-bit view that InstallDirRegKey,
  ; the previous-version lookup below and the separate uninstaller process all
  ; use, breaking upgrade and uninstall.
  ;
  ; The download itself uses PowerShell's Invoke-WebRequest, the same
  ; mechanism the MSI's custom action shells out to -- not NSISdl, NSIS's
  ; own downloader plugin, which links no TLS provider and cannot reach an
  ; https URL (the http fwlink 301s to one). The download and the
  ; bootstrapper run as two separate steps, each checked against its own
  ; exit code, so a download failure and a runtime-installer failure produce
  ; distinguishable messages -- the MSI's single combined PowerShell call
  ; cannot tell those apart. This whole block runs before SetOutPath/File:
  ; NSIS has no transactional rollback, so failing here, before anything is
  ; written, is what keeps a failed install from leaving an orphaned
  ; Program Files entry with no shortcut, no uninstaller and no Add/Remove
  ; Programs listing, and, on an upgrade, from having already removed the
  ; previous version (see the uninstall step after this block).
  ;
  ; powershell.exe is invoked by its full $SYSDIR path, not bare. With
  ; RequestExecutionLevel admin, CreateProcess's unqualified-name search
  ; order would check the directory setup.exe was launched from -- usually
  ; Downloads -- before system32; a powershell.exe planted there would run
  ; elevated. Running this block before SetOutPath (see above) means the
  ; CWD hasn't even moved to $INSTDIR yet, so the full path is load-bearing
  ; here, not belt-and-suspenders.
  ;
  ; Do NOT "fix" peerdesk-viewer.wxs to match this. The MSI deliberately
  ; keeps the bare name "powershell.exe", and that asymmetry is intentional,
  ; not an oversight someone forgot to clean up: the MSI's path lives in the
  ; Property table, whose Value column is Text and not Formatted, so a
  ; "[SystemFolder]..." value would reach CreateProcess with the brackets
  ; still in it and fail the install on exactly the machines the block
  ; exists for. That regression was written once and reverted once already.
  ; The .wxs carries the full reasoning next to its Property declaration.
  ;
  ; The TLS 1.2 line mirrors the MSI's, which mirrors the reference
  ; installer's: on a host whose PowerShell defaults to TLS 1.0 the HTTPS
  ; request fails outright and the install aborts below. It is wrapped in
  ; try/catch because assigning an unsupported protocol throws on very old
  ; .NET, and failing to *raise* the protocol must not itself be fatal.
  SetRegView 64
  ReadRegStr $0 HKLM "${WV2KEY}" "pv"
  ${If} $0 == ""
    SetRegView 32
    ReadRegStr $0 HKLM "${WV2KEY}" "pv"
  ${EndIf}
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${WV2KEY}" "pv"
  ${EndIf}
  SetRegView 32

  ${If} $0 == ""
    DetailPrint "WebView2 runtime not found - downloading"
    ExecWait `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -WindowStyle Hidden -Command "$$ErrorActionPreference='Stop'; try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}; Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile '$TEMP\MicrosoftEdgeWebview2Setup.exe'"` $1
    ${If} $1 != 0
      Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
      Abort "Could not download the WebView2 runtime (powershell exit $1). ${APPNAME} cannot run without it."
    ${EndIf}
    ExecWait '"$TEMP\MicrosoftEdgeWebview2Setup.exe" /silent /install' $2
    Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
    ${If} $2 != 0
      Abort "The WebView2 runtime installer failed (exit $2). ${APPNAME} cannot run without it."
    ${EndIf}
  ${EndIf}

  ; Replace an existing install rather than stacking a second copy beside it.
  ;
  ; This runs here, after the WebView2 block, and not in .onInit, where it used
  ; to: NSIS has no transactional rollback, so an old version removed before a
  ; step that can Abort is simply gone. Run from .onInit, a failed WebView2
  ; download on an upgrade left the machine with neither version. Here, every
  ; Abort above happens while the previous version is still installed and
  ; untouched. The one below, if the user declines to close a running copy,
  ; happens before anything has been removed either.
  ;
  ; The old uninstaller is pointed at the directory the previous version
  ; recorded, not at $INSTDIR: the directory page has run by now, so $INSTDIR
  ; is what the user chose this time, which need not be where the old copy
  ; lives. `_?=` makes it run in place (it would otherwise copy itself to
  ; %TEMP% and return at once, before it had removed anything), which also
  ; means it cannot delete its own file; that is removed below, once it has
  ; exited, together with the directory if this install is going elsewhere.
  ReadRegStr $3 HKLM "${UNINSTKEY}" "UninstallString"
  ReadRegStr $4 HKLM "${UNINSTKEY}" "InstallLocation"

  ; Close a running copy first. Windows lets nobody overwrite an executable
  ; that is running, and NSIS skips such a file silently under /S: on real
  ; Windows, an upgrade over a running viewer exited 0 and recorded the new
  ; version in Programs and Features while the old binary stayed on disk.
  ; Opening the installed binary for writing is the cheapest reliable test of
  ; whether it is in use. taskkill ends every instance of it, in every
  ; session, because the binary being replaced is shared by all of them. A
  ; silent install (and the updater, which exits the app before the setup
  ; gets here) closes it without asking.
  ${If} $4 != ""
  ${AndIf} ${FileExists} "$4\${BINARY_NAME}"
    ClearErrors
    FileOpen $5 "$4\${BINARY_NAME}" a
    ${If} ${Errors}
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION "${APPNAME} is running and will be closed to continue." /SD IDOK IDOK close_running
      Abort "${APPNAME} is still running; nothing was changed."
      close_running:
      DetailPrint "Closing the running ${APPNAME}"
      nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${BINARY_NAME}"'
      Pop $5
      Sleep 2000
    ${Else}
      FileClose $5
    ${EndIf}
  ${EndIf}

  ${If} $3 != ""
  ${AndIf} $4 != ""
  ${AndIf} ${FileExists} "$3"
    DetailPrint "Removing the installed version from $4"
    ExecWait '"$3" /S _?=$4'
    Delete "$3"
    RMDir "$4"
  ${EndIf}

  SetOutPath "$INSTDIR"
  File "${BINARY_NAME}"
  ; The windows-gnu viewer imports WebView2Loader.dll and exits with
  ; 0xC0000135 without it; see the WebView2Loader component in
  ; peerdesk-viewer.wxs.
  File "WebView2Loader.dll"

  ; Inbound firewall rule for the app, so the first WebRTC session it hosts
  ; does not stop at a Windows Defender Firewall prompt. Delete-then-add keeps
  ; it idempotent: a reinstall or an upgrade over a build that predates this
  ; (whose uninstaller never removed it) still ends with exactly one rule.
  ; nsExec runs netsh without a console window, and neither exit code is
  ; checked: "no rules match" on a first install is expected, and a firewall
  ; that cannot be configured must not fail the install. Full $SYSDIR path for
  ; the same reason as powershell.exe above.
  nsExec::Exec '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${APPNAME}"'
  Pop $0
  nsExec::Exec '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="${APPNAME}" dir=in action=allow program="$INSTDIR\${BINARY_NAME}" enable=yes profile=any'
  Pop $0

  ; All users' Start menu, like the MSI's ProgramMenuFolder in a perMachine
  ; install. NSIS defaults to the current user's, which on real Windows put
  ; the only shortcut to a machine-wide install in the installing admin's
  ; own profile. The uninstaller sets the same context to find it again.
  SetShellVarContext all
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortcut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${BINARY_NAME}"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; The entries Add/Remove Programs reads. Tauri writes these for us today;
  ; doing it by hand is part of what taking over the installer definition costs.
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayName"     "${APPNAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayVersion"  "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "Publisher"       "${APPNAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTKEY}" "UninstallString" "$INSTDIR\uninstall.exe"
  ; Add/Remove Programs shows the icon embedded in the viewer binary.
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayIcon"     "$INSTDIR\${BINARY_NAME},0"
SectionEnd

Section "Uninstall"
  ; A running viewer keeps its binary locked, and Delete fails silently under
  ; /S; close it first, as the install section does. "Not found" (exit 128)
  ; is the normal case and is ignored.
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${BINARY_NAME}"'
  Pop $0
  ${If} $0 == 0
    Sleep 2000
  ${EndIf}
  nsExec::Exec '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${APPNAME}"'
  Pop $0
  Delete "$INSTDIR\${BINARY_NAME}"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\uninstall.exe"
  SetShellVarContext all
  Delete "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\${APPNAME}"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTKEY}"
SectionEnd
