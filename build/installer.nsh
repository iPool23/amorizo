; Included by electron-builder (package.json → build.nsis.include).
;
; The app registers itself to start at login under its AppUserModelId
; (app.setLoginItemSettings in src/main.js). Remove that entry on a real
; uninstall so Windows doesn't keep a startup item pointing at a deleted exe.
; Skipped during updates: the new version re-registers itself on launch.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.erizo.on-desk"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.erizo.on-desk"
  ${endIf}
!macroend
