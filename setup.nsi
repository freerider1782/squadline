Unicode true
Name "Squadline"
OutFile "Squadline-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Squadline"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AutoCloseWindow true
Page instfiles
Section
  SetOutPath "$INSTDIR"
  File /r "dist/Squadline-win32-x64/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Squadline.lnk" "$INSTDIR\Squadline.exe"
  CreateShortcut "$SMPROGRAMS\Squadline.lnk" "$INSTDIR\Squadline.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline" "DisplayName" "Squadline"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  Exec "$INSTDIR\Squadline.exe"
SectionEnd
Section "Uninstall"
  Delete "$DESKTOP\Squadline.lnk"
  Delete "$SMPROGRAMS\Squadline.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Squadline"
SectionEnd
