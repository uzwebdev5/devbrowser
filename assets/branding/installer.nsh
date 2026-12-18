; DevBrowser NSIS customisation (electron-builder `nsis.include`).
; Uninstall asks two questions, both default to KEEP and are skipped for silent uninstalls and for in-place updates:
;   1. remove user data (history, bookmarks, vault file, settings, cookies)?
;   2. remove the Windows VPN profiles DevBrowser created?
; The VPN step runs ONE FIXED PowerShell script (assets/branding/uninstall-vpn.ps1, encoded below; a unit test checks
; that the two stay identical). It takes no input and only touches connections whose name matches
; ^DevBrowser - [a-z0-9]{8,32}$ (the same pattern the app itself uses), so other VPN profiles are never touched.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${ifNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your DevBrowser data (history, bookmarks, saved passwords vault, settings)?$\r$\n$\r$\nChoose No to keep it, for example if you plan to reinstall DevBrowser." /SD IDNO IDYES devbrowserRemoveData IDNO devbrowserKeepData
      devbrowserRemoveData:
        ${if} $installMode == "all"
          SetShellVarContext current
        ${endif}
        RMDir /r "$APPDATA\${APP_FILENAME}"
        !ifdef APP_PACKAGE_NAME
          RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
        !endif
        ${if} $installMode == "all"
          SetShellVarContext all
        ${endif}
      devbrowserKeepData:
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove the Windows VPN profiles created by DevBrowser (named $\"DevBrowser - ...$\")?$\r$\n$\r$\nOther VPN profiles are not touched." /SD IDNO IDYES devbrowserRemoveVpn IDNO devbrowserKeepVpn
      devbrowserRemoveVpn:
        nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -NoLogo -EncodedCommand JABFAHIAcgBvAHIAQQBjAHQAaQBvAG4AUAByAGUAZgBlAHIAZQBuAGMAZQAgAD0AIAAnAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgB0AGkAbgB1AGUAJwAKAEcAZQB0AC0AVgBwAG4AQwBvAG4AbgBlAGMAdABpAG8AbgAgAHwAIABXAGgAZQByAGUALQBPAGIAagBlAGMAdAAgAHsAIAAkAF8ALgBOAGEAbQBlACAALQBjAG0AYQB0AGMAaAAgACcAXgBEAGUAdgBCAHIAbwB3AHMAZQByACAALQAgAFsAYQAtAHoAMAAtADkAXQB7ADgALAAzADIAfQAkACcAIAB9ACAAfAAgAEYAbwByAEUAYQBjAGgALQBPAGIAagBlAGMAdAAgAHsAIAAmACAAIgAkAGUAbgB2ADoAUwB5AHMAdABlAG0AUgBvAG8AdABcAFMAeQBzAHQAZQBtADMAMgBcAHIAYQBzAGQAaQBhAGwALgBlAHgAZQAiACAAJABfAC4ATgBhAG0AZQAgAC8AZABpAHMAYwBvAG4AbgBlAGMAdAAgAHwAIABPAHUAdAAtAE4AdQBsAGwAOwAgAFIAZQBtAG8AdgBlAC0AVgBwAG4AQwBvAG4AbgBlAGMAdABpAG8AbgAgAC0ATgBhAG0AZQAgACQAXwAuAE4AYQBtAGUAIAAtAEYAbwByAGMAZQAgAH0ACgA='
        Pop $0
      devbrowserKeepVpn:
    ${endIf}
  ${endIf}
!macroend
