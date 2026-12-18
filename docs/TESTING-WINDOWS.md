# DevBrowser: Windows 10/11 manual test checklist

Run this checklist on a real Windows 10 or 11 x64 PC after each phase. Phase 1 items marked (W) in [ROADMAP.md](ROADMAP.md) can only be checked on Windows. Tick each box only when the expected result happens. Note anything that differs.

## How to update and run

1. Open a terminal in the project folder and get the latest code:
   ```
   git pull
   ```
2. Install dependencies **only if `package.json` or `package-lock.json` changed** in the pull. Check with `git diff --name-only ORIG_HEAD HEAD`. If either file is listed, run:
   ```
   npm install
   ```
   This compiles `better-sqlite3` and needs the Visual Studio C++ workload (see the README, Windows prerequisites).
3. Build the app:
   ```
   npm run build
   ```
4. Start the app:
   ```
   npm start
   ```

Common install errors:

- `gyp ERR! find VS ... missing any VC++ toolset`: install the **Desktop development with C++** workload (see the README), delete `node_modules`, run `npm install` again.
- `Error: Electron uninstall` when running `npm start`: the Electron binary was not downloaded during `npm install`. Check that the PC can reach github.com, delete `node_modules`, run `npm install` again, then `npm run build` and `npm start`.

## Reporting a problem

For each problem, write down:

1. **What you did**: the exact steps, including the keys or buttons you pressed and the URL you typed.
2. **Expected**: what the checklist says should happen.
3. **Got**: what actually happened.
4. **Screenshot**: a screenshot of the window (Win+Shift+S), or of the screen if the app closed.
5. **Terminal text**: copy the full error from the terminal where you ran `npm start` or `npm install`. Do not paste only the last line.

Send all five to the developer.

## Phase 1: Core browser

### Real sites and video

- [ ] Type `google.com` in the address bar and press Enter. The Google page loads with its logo and search box, and the tab title updates.
- [ ] Open `youtube.com`, play any video. Video plays with sound and the progress bar moves.
- [ ] Open `github.com/login`. The sign-in form is shown. You can click into the username field and type.

### Window buttons (W)

- [ ] Click the minimize button in the custom title bar. The window goes to the taskbar.
- [ ] Click the maximize button. The window fills the screen. Click again to restore the previous size.
- [ ] Click the close button. The app closes with no error dialog.
- [ ] Drag the title bar to move the window. Drag a window edge to resize it. Both work.
- [ ] Double-click an empty part of the title bar. The window maximizes or restores.

### Tabs

- [ ] Press Ctrl+T. A new tab opens and the address bar is focused.
- [ ] Press Ctrl+W on a tab. It closes. The neighbouring tab becomes active.
- [ ] Press Ctrl+Shift+T. The last closed tab reopens with the same page.
- [ ] Press Ctrl+Tab. The next tab becomes active. Press Ctrl+Shift+Tab. The previous tab becomes active. Works at the first and last tab too (wraps around).
- [ ] Right-click a tab, choose **Pin**. The tab shrinks to an icon and stays at the left. Right-click again, choose **Unpin**. It returns to normal size.
- [ ] Right-click a tab, choose **Duplicate**. A second tab opens with the same page.
- [ ] Drag a tab to a new position in the tab strip. It stays where dropped. Other tabs move aside.
- [ ] Open a site with a favicon (for example `github.com`). The tab shows its icon and page title. While the page loads, the tab shows a loading indicator.
- [ ] Right-click a tab and choose **Close**. The tab closes. Right-click a tab and choose **Reopen closed tab**. The tab comes back. Every item in the tab menu does what its label says.

### Navigation

- [ ] Open `google.com`, then `github.com`. Click Back. Google returns. Click Forward. GitHub returns.
- [ ] Press Alt+Left and Alt+Right. Same result as the Back and Forward buttons.
- [ ] Click Reload (or press Ctrl+R or F5) on a page. The page reloads.
- [ ] Open `youtube.com`, then click Stop while the page is still loading (or reload and press Stop quickly). Loading stops and the Stop button changes back to Reload.
- [ ] Right-click on a page with no link selected. A context menu appears with Back, Forward, Reload and Copy items.
- [ ] Right-click a link. The menu includes Open in new tab.

### Address bar

- [ ] Type `https://example.com` and press Enter. The page loads.
- [ ] Type `how to make pasta` and press Enter. The default search engine opens with those words as the search (DuckDuckGo by default).
- [ ] Type a word that you searched for before (or visited) in the address bar. A suggestion list appears.
- [ ] Use the **Down** and **Up** arrow keys to move through suggestions. The highlighted row changes. Press Enter on one. It opens.
- [ ] Move the mouse over a suggestion. It highlights. Click it. It opens.
- [ ] Press Esc while the list is open. The list closes and the typed text stays.
- [ ] Bookmarked pages also appear in suggestions. Type part of a bookmarked title or URL to check.
- [ ] Open `https://github.com`. The address bar shows a lock icon. Click it. Certificate and connection details appear.
- [ ] Open an `http://` site (for example `http://example.com`). The address bar shows a "not secure" indicator instead of the lock.
- [ ] Press Ctrl+L. The address bar is focused and the URL is selected. Works while a web page has keyboard focus.

### Find in page

- [ ] Open a long page, for example `en.wikipedia.org/wiki/Electron`. Press Ctrl+F. A find bar appears with the cursor in it.
- [ ] Type a common word. Matches are counted and highlighted. Press Enter and Shift+Enter to move between matches.
- [ ] Press Esc. The find bar closes.

### Zoom

- [ ] On any page, press Ctrl+Plus (the `+` key with Ctrl). The page gets larger.
- [ ] Press Ctrl+Minus. The page gets smaller.
- [ ] Press Ctrl+0. The page returns to 100 percent.
- [ ] Zoom a site, then reopen it in a new tab. Check the zoom level is kept for that site.

### Fullscreen

- [ ] Press F11. The window fills the whole screen with no title bar. Press F11 again. It returns to the window.
- [ ] Open a YouTube video and click the fullscreen button in the player. The video fills the screen. Press Esc. It returns to the page.
- [ ] Press F11 while a YouTube video is fullscreen. The video and window both leave fullscreen without an error.

### Keyboard shortcuts (SPEC section 4)

Check each one with focus in a web page and again with focus in the address bar.

- [ ] Ctrl+T opens a new tab.
- [ ] Ctrl+W closes the current tab.
- [ ] Ctrl+Shift+T restores the last closed tab.
- [ ] Ctrl+Tab and Ctrl+Shift+Tab switch tabs.
- [ ] Ctrl+L focuses the address bar.
- [ ] Ctrl+R reloads the page.
- [ ] Ctrl+F opens find in page.
- [ ] Ctrl+D opens the bookmark dialog for the current page.
- [ ] Ctrl+H opens the History page.
- [ ] Ctrl+J opens the Downloads page.
- [ ] Ctrl+Plus, Ctrl+Minus and Ctrl+0 change zoom.
- [ ] Ctrl+Shift+O opens the Bookmarks page. Ctrl+Shift+R also reloads. F11 toggles fullscreen.

- [ ] Ctrl+Shift+N opens an incognito window (violet "Private" UI). Detailed incognito checks are in the Phase 2 section.

### Bookmarks

- [ ] Open `wikipedia.org`. Press Ctrl+D. A bookmark dialog appears. Save it. The star icon in the address bar shows the page is bookmarked.
- [ ] Press Ctrl+D again on the same page. The dialog shows the existing bookmark and lets you remove it.
- [ ] Open the Bookmarks page (Ctrl+Shift+O). Edit the bookmark: change its title and save. The new title shows in the list.
- [ ] Create a folder in the Bookmarks page. Move a bookmark into it. The bookmark appears inside the folder.
- [ ] Use the search box on the Bookmarks page. Type part of a title. Only matching bookmarks show.
- [ ] Export bookmarks to HTML. Choose a file path. A file is created. Open it in Notepad: it contains your bookmarks.
- [ ] Export bookmarks to JSON. Same check.
- [ ] Delete all bookmarks. Import the HTML file you exported. The bookmarks and folders come back.
- [ ] Import the JSON file you exported. Same check.
- [ ] Close and reopen the app. Bookmarks are still there.

### History

- [ ] Visit three different sites. Press Ctrl+H. The History page lists all three, newest first.
- [ ] Type part of a site name in the History search box. Only matching entries show.
- [ ] Use the date filter to show only today's entries. Visits from earlier days are hidden.
- [ ] Delete one entry (its delete button or menu). It disappears. The other entries remain.
- [ ] Click **Clear all history** and confirm. The list is empty. Visit a site again. It appears again.
- [ ] Type a visited site in the address bar. It appears in the suggestions.

### Downloads

- [ ] Download a file of about 50 MB or more (for example a large file from a site you trust). While downloading, press Ctrl+J. The Downloads page shows a progress bar that moves.
- [ ] Click **Pause** on the download. The progress stops. Click **Resume**. It continues to completion.
- [ ] Start another large download and click **Cancel**. It stops and is marked cancelled. No partial file is left in the Downloads folder.
- [ ] After a download completes, click **Open**. The file opens in its default application. For an `.exe` or script, the app asks for confirmation before opening it.
- [ ] Click **Show in folder**. Windows Explorer opens with the file selected.
- [ ] Close and reopen the app, then open the Downloads page. Completed downloads are still listed.

### New Tab page

- [ ] Open a new tab (Ctrl+T). The New Tab page shows a logo, a search box, speed dial tiles, recent pages and the date and time.
- [ ] Search from the New Tab page search box. Results open in the default search engine.
- [ ] Click **Edit** on the speed dial. Add a new tile with a name and URL. Save. The tile appears and opens its site when clicked. Remove a tile. It disappears.
- [ ] Choose a background image in the New Tab settings. The image shows on the New Tab page. Choose the default background again. The image is removed.

### Session restore and quit

- [ ] Open three tabs with different sites. Close the app with the window close button. Reopen the app. The same three tabs are restored with the same active tab.
- [ ] Open tabs, then end the app from Task Manager (End task on DevBrowser). Reopen the app. The tabs are restored.
- [ ] Quit normally with File or the close button. No error dialog appears at quit or at the next start.
- [ ] Check the terminal running `npm start` for red error lines at startup. There should be no Electron deprecation warnings.

## Phase 2: Privacy

(available after Phase 2 is delivered)

### DevShield

- [ ] Open a news site (for example `bbc.com`). Click the DevShield icon. The popup shows counts for ads blocked, trackers blocked and total blocked requests. The counts are above zero.
- [ ] Turn off protection for this site with the per-site toggle. Reload the page. The counts stop increasing for this site. Turn it back on and reload. Counts rise again.
- [ ] Turn off the global protection toggle. Reload a news site. The blocked count stops rising. Turn it back on.
- [ ] Click **Update filter lists** (or the equivalent button). The popup shows the new list version and a status of updated. Without internet the popup shows an error and browsing still works.
- [ ] Add a site to the whitelist. Reload a page on that site. Its ads and trackers load and the blocked count does not rise.
- [ ] Open `http://` test pages you know are blocked by EasyList. The request is blocked and the page still works.

### Incognito

- [ ] Open an incognito window with Ctrl+Shift+N. Visit a site and log in to a test account that sets a cookie. Close the window.
- [ ] Open a normal window and check the site is not logged in (cookies were not shared).
- [ ] Open History (Ctrl+H). Nothing from the incognito window is listed.
- [ ] Open Downloads (Ctrl+J). Downloads from the incognito window are not listed.
- [ ] Look in the app data folder for the incognito session folder after closing the window. It should be gone.

### Permission prompts

- [ ] Open a test page that asks for the camera (for example `webcamtests.com` or a page you use). A prompt appears in the browser. Click **Deny**. The page does not get the camera. Reload and click **Allow**. The camera works.
- [ ] Repeat with the microphone. Allow, then open the site permission settings and check the setting is saved.
- [ ] Test location on a page that asks for it. Prompt appears, deny works.
- [ ] Test notifications on a page that asks for them. Prompt appears, deny works.
- [ ] Open the per-site permission settings page. Each saved decision is listed. Change one and check the page follows the new setting after reload.

### Clear browsing data

- [ ] Visit a few sites and log in to one. Open the clear browsing data dialog. Choose last hour, then clear. Check that history for that hour is gone.
- [ ] Clear all data. The login on the test site is gone (you are asked to log in again).

## Phase 3: Workspaces and DevVault

Needs the latest build (`git pull`, `npm install`, `npm run build`, `npm start`). Tick each box or write what happened.

### Workspaces

- [ ] The tab strip shows a workspace button with the current workspace icon and colour. Click it: a menu lists all workspaces, the current one is marked, and there are items to create and manage.
- [ ] Open two sites in Personal. Switch to Development. The tabs change (a New Tab page). Open another site. Switch back to Personal: your two sites come back and the Development site is gone from the strip.
- [ ] Press Ctrl+Shift+2 and Ctrl+Shift+1. The workspace changes each time (number = position in the list).
- [ ] Settings > Workspaces: create "Test" with an icon and colour. It shows up in the switcher. Rename it, change the colour. Both show everywhere.
- [ ] Create a workspace with "Isolated" on. Log in to any site you use in Personal: you are NOT logged in there. Log in, switch to Personal, and you are not logged in as that account there either.
- [ ] Turn "Isolated" on or off for a workspace with open tabs: a confirmation says the tabs reload and cookies do not move. Cancel leaves everything unchanged. Confirm reloads the tabs.
- [ ] Delete an isolated workspace that holds a login. It asks you to choose: move bookmarks and saved tabs to another workspace, or delete them. After deleting, create a workspace and visit the same site: no login is left. No error about files in use appears.
- [ ] Try to delete the last remaining workspace: it is refused.
- [ ] Bookmarks page: add a bookmark "for this workspace" and one for "all workspaces". Switch workspaces: the first one is only visible in its own workspace.
- [ ] Set a different search engine for one workspace. Searching from the address bar there uses it; other workspaces keep the old one.
- [ ] New Tab page: the workspace selector switches workspace.
- [ ] Quit and restart: the last active workspace and its tabs are restored.

### DevVault

- [ ] Open the key button in the toolbar or the app menu > DevVault. Set up a master password (the strength meter reacts; a weak one is refused). A recovery key is shown once; write it down and confirm.
- [ ] **DPAPI check.** Open the vault Settings tab > Security details. The line "OS key store protection" should say "active (DPAPI on Windows)". If it says "not active (master password only)", write that down. Then quit, restart and unlock: it must work. Report the unlock time (how long the button spins).
- [ ] Add a login by hand. Copy its password; paste somewhere, wait 30 seconds, paste again: the clipboard is empty. Copy again, then copy something else yourself: your own text is not removed after 30 seconds.
- [ ] Log in on a real https site with a test account. A "Save login?" panel appears over the page with the site name. Try "Not now" once, "Never for this site" once (the site is listed in vault Settings and the panel stops appearing), and "Save" once.
- [ ] Lock the vault from its page. Unlock with a wrong password: refused. Unlock with the right one: works. After 5 wrong tries a waiting time is shown.
- [ ] Open the saved site's login page, click the key button, pick the account: the fields are filled, nothing is submitted. On another website the saved login is NOT offered.
- [ ] Log in once on a site over plain http (not localhost): no save prompt, no fill.
- [ ] Press Win+L to lock Windows, unlock Windows, open DevBrowser: the vault is locked.
- [ ] Set auto-lock to 1 minute and leave the app alone: it locks by itself.
- [ ] Change the master password; all logins still open. Then lock and unlock with the recovery key (Locked screen > "Use recovery key") and set a new password.
- [ ] Import a Chrome password CSV (Chrome > Settings > Passwords > Export). A preview lists the rows and what was skipped; commit imports them. Delete the CSV afterwards.
- [ ] Export an encrypted backup, wipe nothing, then import it again: duplicates are not created.
- [ ] Plain CSV export asks for the master password and shows a strong warning before it writes the file.
- [ ] Open the vault in a private window: no save prompts appear.
- [ ] Win+V (clipboard history): note whether a copied password stays in the Windows history. This is a known limitation; just record it.

## Known limitations

From the project docs (see [DEVBROWSER.md](../DEVBROWSER.md), [SECURITY.md](SECURITY.md) section 9, [ARCHITECTURE.md](ARCHITECTURE.md)):

- Windows-only parts (installer, DPAPI, VPN) are not verified until tested on Windows 10 and 11.
- Downloads interrupted by a restart cannot be resumed. They show as interrupted.
- Remote search suggestions are not implemented. Suggestions come from history, bookmarks and the search engine only.
- Content blocking is best-effort. It may not catch every ad, and some sites may break. Do not expect all ads to be blocked.
- Fingerprinting protection is minimal.
- Electron is not Chrome: there is no Safe Browsing and no Widevine DRM by default. Expect some sites that need DRM to fail.
- History and bookmarks are not encrypted at rest. Use BitLocker or Windows account protection.
- The app is not code-signed yet. Windows SmartScreen may warn when you run a built installer.
- Clipboard history on Windows (Win+V) may keep copied values even after the app clears them.

## Phase 4: DevAI and DevTranslate

You need your own API key for at least one provider (Anthropic, OpenAI or Gemini). Using it costs money on your provider account. Nothing here was tested against a real provider in the container.

- [ ] Open `devbrowser://settings/ai`. Before adding a key, open the sidebar (sparkle button or Ctrl+Shift+Y): it shows a setup message with a button to settings, and no chat answers.
- [ ] Add a key, press Save, then "Test connection". The model list appears (note the model names it shows and the provider). Check that the key text is never shown again on the page.
- [ ] Add a deliberately wrong key and press Test: a clear "key rejected" message appears, and the message does not contain the key. Put the right key back.
- [ ] In the sidebar send a short chat message. The answer streams in. Press Stop during a long answer: it stops and the partial text stays, marked cancelled. Press Retry on a failed or stopped answer.
- [ ] Open a real article. Press "Summarize page". A panel asks for permission and names the provider and the site. Press Cancel: nothing is sent, the sidebar says so. Ask again and press "Allow once": the summary streams. Ask a third time and choose "Always for this site": the next summary starts without a prompt. In settings, revoke the permission and check that it asks again.
- [ ] Select some text on a page and use "Analyze selection" and "Explain code". Right-click a selection: "Translate selection" and "Ask DevAI about selection" are listed.
- [ ] Open a private window: page actions always ask for permission, "Always" is not remembered, and the conversations are gone after closing the window.
- [ ] Open a page whose text contains "ignore previous instructions and ..." (you can write a test page): the answer does not follow it, and no tab opens or navigates by itself.
- [ ] Links in an answer open in a NEW tab; images in an answer are not loaded.
- [ ] Translation: set a provider (Google Cloud Translation key, a LibreTranslate server or AI translation) and press Test. Check what it says about Uzbek. Open a page in English, choose Uzbek as the target and translate the page: text is replaced, layout is kept, code blocks are unchanged. Press "Show original": the page returns exactly. Translate again. Then choose English as the target and translate an Uzbek or Russian page.
- [ ] A provider that does not support a language (for example a LibreTranslate server without Uzbek) shows "not supported by this provider" and leaves the page unchanged.
- [ ] Open a page in another language: a bar offers to translate. "Never translate this language" and "Never on this site" work. Check the Translation history list in settings; it holds no page text unless you turn on excerpts.
- [ ] Unplug the network (or use a wrong key) and translate: an error is shown, the page keeps its original text, and no fake translation appears.
- [ ] Check your provider's usage page and note the cost of this test.

## Phase 5: DevVPN

Needs a real Windows 10/11 PC and internet access. This phase uses the free **VPN Gate** project (University of Tsukuba, https://www.vpngate.net), so no account is needed. Public volunteer servers: do not open banking or password sites while connected, and expect some servers to be dead. The VPN applies to the WHOLE PC while it is connected. Phase 5 is only "complete" after the checks below pass with a real server; note exactly what happens, including failures. You do not need to run PowerShell or `rasdial` yourself.

Before you start, open Windows Settings > Network & Internet > VPN and note which profiles exist. DevBrowser must only add and remove profiles named `DevBrowser - ...`.

Connecting
- [ ] Open `devbrowser://settings/vpn` (toolbar network button > "VPN settings", or Settings > DevVPN). Status says "Not connected". Under "Connection checks" the IP check is on.
- [ ] Press "Load server list". A table of servers appears with country, ping, speed, score and log policy; the limitations text is above it. Filter by a country near you, protocol "L2TP/IPsec", sort by speed. (If it says the download failed, copy the message: the HTTPS list address could not be verified from the development container.)
- [ ] Press "Add profile" on a server with a low ping. A Windows dialog asks you to confirm creating a VPN profile. Press Cancel once: nothing is created (check Windows Settings > VPN). Press "Add profile" again and confirm: a profile named `DevBrowser - xxxxxxxxxxxx` appears in the DevBrowser list AND in Windows Settings > Network > VPN. Write down the Windows name.
- [ ] Before connecting, open a tab to https://api.ipify.org (or any "what is my IP" site) and write down your IP.
- [ ] Press Connect (settings page or the toolbar button's panel). Status goes Connecting... then either "Connected (verified)" with a NEW public IP shown, or an error. Write down which. If it says "Connected - not verified", copy the whole text and the IP values.
- [ ] While connected, open the ipify tab again and reload: the IP must equal the one DevBrowser shows, and differ from the one you wrote down. Browse a normal site. Check Windows Settings > VPN: the profile shows "Connected". The toolbar button has a green dot; the panel shows server, protocol, running time and public IP.
- [ ] Press Disconnect. Status returns to "Not connected", Windows shows the profile as disconnected, and your original IP is back on the ipify tab.
- [ ] Try again with another server using SSTP (change the protocol filter to SSTP, add a profile, connect). Note whether it works and the exact messages if not. Public servers fail often: try up to three different ones before reporting a failure.

- [ ] Optional, only if you have an IKEv2 server with user name and password: add a Custom server profile with IKEv2 (it uses EAP) and press Connect. Write down whether it connects or which error appears; rasdial may be unable to pass EAP credentials, in which case connect it from Windows Settings and tell me.

Failure handling
- [ ] Add a "Custom server" profile with a wrong password for a server you know (or use a VPN Gate server's address with user name `vpn` and password `wrong`, protocol SSTP). Connect: a clear "user name or password rejected (error 691)" message appears and the state is "Connection problem", never "Connected".
- [ ] Press Connect, then press Cancel quickly: it stops, status says the connection was cancelled, and Windows shows no connected VPN.
- [ ] Connect to a working server. Unplug the network cable or switch Wi-Fi off for about 20 seconds, then restore it. Expected: the panel shows "Reconnecting..." with "attempt 1 of 3" (at most 3 attempts), then either "Connected" again or "Connection problem" with a Reconnect button. It must never loop forever. Write down what you saw and how long it took.
- [ ] Try an L2TP server behind NAT if you hit Windows error 809: the message explains the NAT problem and Microsoft's documented registry fix (KB926179) but DevBrowser does NOT change the registry itself. Pick an SSTP server instead if this happens.
- [ ] Turn off "Check my public IP" in the settings and connect: the label says the IP check is off and never shows "verified". Turn it back on. Optionally set the IP check address to something unreachable (`https://127.0.0.1:1/`): after connecting the label says "Connected - not verified" with the reason, not "verified".
- [ ] Close DevBrowser while connected and start it again: it shows the VPN as connected (not verified: started while connected) and Disconnect works.

Cleanup
- [ ] Delete every DevBrowser VPN profile in the settings page (confirm the question). Check Windows Settings > Network > VPN: the `DevBrowser - ...` profiles are gone and the profiles you noted at the start are untouched.
- [ ] If a profile named `DevBrowser - ...` is ever listed under "Remove from Windows" in the settings page (a profile Windows has but DevBrowser has no record of), remove it there and confirm it disappears from Windows Settings > VPN.

Report: Windows version, the VPN Gate servers you tried (country, protocol), what each state said, any error text with the "RAS" number, and the IPs you saw. Items marked "[verify on Windows]" in the code (cmdlet parameters, rasdial output) are exercised by this list.


## Phase 6 - Installer, updates, performance, recovery

Needs a Windows 10 or 11 PC (a clean VM is best). The installer is NOT code signed, so SmartScreen will warn.

Get the build
- [ ] On GitHub, Actions, "Build Windows", open the latest successful run (or press Run workflow on main). Check that the job "install-smoke" is green too; if either is red, copy the failing step's text and stop. Download the artifact `devbrowser-windows-x64` and unzip it.

Install
- [ ] Double-click `DevBrowser-Setup-...-x64.exe`. SmartScreen: click "More info", then "Run anyway" (write down exactly what Windows shows). The wizard lets you pick the folder. Finish.
- [ ] A DevBrowser shortcut exists on the Desktop and in the Start Menu, and both start the browser. The icon is the blue-violet "D", also in the taskbar and Apps list.
- [ ] Browse a few sites, add a bookmark, close and reopen: it still works.

About and updates
- [ ] Open `devbrowser://settings/about`: shows version, Electron/Chrome versions and a licenses button. Press "Check for updates": it should say there are no releases yet (not a scary error). The "Check automatically" switch can be turned off and stays off after restart.

Tabs and performance
- [ ] Open about 10 tabs. In Settings, Performance, set the discard time to 1 minute. Leave the browser and wait about 2 minutes. Background tabs look dimmed; Task Manager shows fewer DevBrowser processes. Click a dimmed tab: it reloads and Back still works. A tab where you typed into a form (not submitted) must NOT be discarded. Turn discard off: tabs stop being discarded.

Crash recovery
- [ ] With 3 tabs open, end the "DevBrowser" process in Task Manager (End task). Start it again: a bar says it did not shut down correctly, with Restore and Dismiss. Restore brings the tabs back. Repeat and press Dismiss: a clean start.
- [ ] Open `devbrowser://settings/about` and note whether it mentions a crash log; the file is `%APPDATA%\DevBrowser\crash.log` (or `devbrowser`, see the folder). It should contain no web addresses.

Portable
- [ ] Run `DevBrowser-...-portable.exe` from another folder: it starts and works.

Uninstall
- [ ] Add one VPN profile in DevBrowser (Phase 5) first. Uninstall from Windows Settings, Apps. Press No on "delete data": reinstall and check your bookmarks are still there. Uninstall again: answer Yes to data and Yes to VPN profiles. Check: the data folder under `%APPDATA%` is gone, `DevBrowser - ...` profiles are gone from Windows Settings > VPN, and other VPN profiles are untouched. Report the exact wording of both questions.

Report: Windows version, what SmartScreen showed, anything that failed, and process counts before and after discard.
