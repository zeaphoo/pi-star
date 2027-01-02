; Keep the Windows installer (NSIS) page focused on progress instead of
; scrolling every extracted file. Matching the Electron shell, details stay
; hidden and per-file "Extract: ..." status lines are suppressed; progress
; still reflects the extraction.

ShowInstDetails nevershow
ShowUninstDetails nevershow

!macro NSIS_HOOK_PREINSTALL
  SetDetailsPrint none
!macroend
