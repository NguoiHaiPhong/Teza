!macro NSIS_HOOK_POSTUNINSTALL
  ; Clean up per-user Windows auto-start Registry entries left by Teza
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Teza"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Teza"
!macroend
