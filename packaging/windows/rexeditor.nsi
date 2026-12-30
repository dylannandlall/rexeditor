; Windows installer (NSIS). Per user, so it needs no administrator rights.
; Build from the repository root (paths are relative to it):
;   makensis -DVERSION=0.1.0 -DBINARY=target/release/rexeditor.exe packaging/windows/rexeditor.nsi
; Silent install / uninstall: rexeditor-<version>-windows-x64-setup.exe /S, uninstall.exe /S
Unicode true
!cd "../.." ; makensis starts in this script's folder
!ifndef VERSION
  !error "pass -DVERSION=x.y.z"
!endif
!ifndef BINARY
  !define BINARY "target/release/rexeditor.exe"
!endif
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RexEditor"
!define APP_PATHS_KEY "Software\Microsoft\Windows\CurrentVersion\App Paths\rexeditor.exe"

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "RexEditor ${VERSION}"
OutFile "dist/rexeditor-${VERSION}-windows-x64-setup.exe"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\RexEditor"
InstallDirRegKey HKCU "Software\RexEditor" "InstallDir"
SetCompressor /SOLID lzma

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "RexEditor"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "RexEditor installer"
VIAddVersionKey "LegalCopyright" "MIT License"

!define MUI_FINISHPAGE_RUN "$INSTDIR\rexeditor.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start RexEditor"
!insertmacro MUI_PAGE_LICENSE "LICENSE"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "RexEditor" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  ; Fails visibly (and with exit code 2 when silent) if RexEditor is still running.
  ClearErrors
  File "/oname=rexeditor.exe" "${BINARY}"
  IfErrors 0 +3
    SetErrorLevel 2
    Abort "Could not write rexeditor.exe. Close RexEditor and try again."
  File "README.md"
  File "/oname=LICENSE.txt" "LICENSE"
  File "dist/THIRD-PARTY-NOTICES.txt"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\RexEditor.lnk" "$INSTDIR\rexeditor.exe"

  WriteRegStr HKCU "Software\RexEditor" "InstallDir" "$INSTDIR"
  ; Lets Win+R and "start rexeditor" find the program.
  WriteRegStr HKCU "${APP_PATHS_KEY}" "" "$INSTDIR\rexeditor.exe"

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "RexEditor"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\rexeditor.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "RexEditor"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "URLInfoAbout" "https://github.com/dylannandlall/rexeditor"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" $0
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section /o "Desktop shortcut" SecDesktop
  CreateShortcut "$DESKTOP\RexEditor.lnk" "$INSTDIR\rexeditor.exe"
SectionEnd

; Removes only what the installer wrote; saved overlays and settings in
; %APPDATA%\rexedit are kept.
Section "Uninstall"
  Delete "$INSTDIR\rexeditor.exe"
  Delete "$INSTDIR\README.md"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\THIRD-PARTY-NOTICES.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\RexEditor.lnk"
  Delete "$DESKTOP\RexEditor.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${APP_PATHS_KEY}"
  DeleteRegKey HKCU "Software\RexEditor"
SectionEnd
