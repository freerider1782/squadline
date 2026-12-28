Unicode true
Name "Squadline"
Icon "icon.ico"
UninstallIcon "icon.ico"
OutFile "Squadline-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Squadline"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AutoCloseWindow true
Page instfiles
!define /date BUILD "%Y%m%d%H%M%S"
Function .onInit
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline" "Build"
  StrCmp $0 "${BUILD}" 0 install
  IfFileExists "$INSTDIR\Squadline.exe" 0 install
  Exec '"$INSTDIR\Squadline.exe"'
  Abort
  install:
FunctionEnd
Section
  IfSilent 0 +2
  Sleep 4000
  SetOutPath "$INSTDIR"
  File /r "dist/Squadline-win32-x64/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Squadline.lnk" "$INSTDIR\Squadline.exe"
  CreateShortcut "$SMPROGRAMS\Squadline.lnk" "$INSTDIR\Squadline.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline" "DisplayName" "Squadline"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline" "Build" "${BUILD}"
  Exec "$INSTDIR\Squadline.exe"
SectionEnd
Section "Uninstall"
  Delete "$DESKTOP\Squadline.lnk"
  Delete "$SMPROGRAMS\Squadline.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline"
SectionEnd
