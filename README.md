# DevBrowser

DevBrowser is a privacy-focused, AI-assisted desktop browser built on Electron, React and TypeScript. It aims to block trackers and ads by default, keep browsing data on the device, and offer built-in tools for working with pages and AI. Full product and design notes are in [DEVBROWSER.md](DEVBROWSER.md).

## Status

Phase 1 is done: the browser shell, tabs, navigation, the local SQLite database with migrations, history, bookmarks, downloads and session restore. Phase 2 (privacy) is done: DevShield request blocking, incognito windows, a permission manager and a privacy settings page. Phase 3 (workspaces and DevVault) is verified on Windows 10. Phase 4 (DevAI and DevTranslate) was verified by the owner on Windows 10. Phase 5 (DevVPN, a front end for the VPN client built into Windows) was verified by the owner with real VPN Gate servers. Phase 6 (production) is implemented: Windows installer and portable builds, update checks, tab discard, crash recovery, Playwright end-to-end tests and a security review. The installer is built by CI and is NOT yet verified on Windows; builds are unsigned. See docs/TESTING-WINDOWS.md, Phase 6.

## Features

- DevShield: blocks requests that match filter lists (EasyList, EasyPrivacy, a malware list and your own lists or rules). Lists are downloaded on your computer when you press "Update now" or automatically once a day; none are bundled. Per-site and global switches, and a count of blocked requests per tab. It does not block every ad or tracker and does not hide page elements.
- Incognito windows (Ctrl+Shift+N): separate in-memory storage, no history, download list or session restore; everything is cleared when the window closes.
- Site permissions (camera, microphone, location, notifications, pop-ups, clipboard) with prompts and a page to review them.
- Workspaces: named groups of tabs with an icon and colour (Ctrl+Shift+1..9 to switch, switcher in the tab strip, manage at `devbrowser://settings/workspaces`). Each keeps its own tabs, can scope bookmarks and a search engine, and can be isolated with its own cookies and storage.
- DevVault (`devbrowser://vault`, key button in the toolbar): local password manager protected by a master password and a recovery key, with a generator, auto-lock, save-login prompt, fill on the exact site only, CSV import and encrypted export. The master password cannot be reset; keep the recovery key safe.
- DevAI sidebar (Ctrl+Shift+Y or the sparkle button): chat with Anthropic (Claude), OpenAI or Gemini using YOUR API key, plus page actions (summarize, ask about the page, analyze or explain a selection, extract JSON). Page text is sent only after you allow it for that site. See "DevAI and DevTranslate" below.
- DevTranslate: translate a whole page or a selection into Uzbek, English, Russian, Turkish, German, French, Spanish or Chinese with Google Cloud Translation, your own LibreTranslate server, or your AI provider. "Show original" restores the page.
- Settings at `devbrowser://settings/privacy`: filter lists, Do Not Track / Global Privacy Control headers, clear browsing data, ask where to save downloads. Later phases are listed in [docs/ROADMAP.md](docs/ROADMAP.md).
- DevVPN (Windows only, toolbar network button and `devbrowser://settings/vpn`): creates and controls profiles in the VPN client built into Windows (L2TP/IPsec, SSTP, IKEv2) for public VPN Gate servers or your own server. It checks that Windows reports the tunnel as up AND that your public IP address changed before it says "Connected (verified)"; otherwise it says "not verified". The VPN applies to every program on the PC, VPN Gate servers are run by volunteers (do not use them for sensitive traffic), and there is no kill switch. Phase 5 is awaiting the owner's real-connection test.

## Prerequisites

### Windows

- **Node.js 22 LTS** (https://nodejs.org)
- **Git**
- **Python 3** (any 3.x; used by node-gyp)
- **Visual Studio 2022 or newer Build Tools** with the **"Desktop development with C++"** workload. `better-sqlite3` has no prebuilt binary, so `npm install` compiles it, and this workload provides the MSVC toolset and Windows SDK that node-gyp needs.

  To install it:
  1. Install "Build Tools for Visual Studio" from https://visualstudio.microsoft.com/downloads/ (Tools for Visual Studio section).
  2. Open the **Visual Studio Installer**, click **Modify** on Build Tools.
  3. Tick **Desktop development with C++**.
  4. Click **Install** and wait for it to finish.

End users of the packaged installer do not need any of this. These prerequisites are only for building from source.

### Linux

- Node.js 22 LTS, Git
- `build-essential` and `python3` (for compiling `better-sqlite3`):

  ```sh
  sudo apt-get install -y build-essential python3
  ```

## Getting started

```sh
npm install        # compiles better-sqlite3 from source, then runs scripts/postinstall.mjs
npm run build      # electron-vite build -> out/main, out/preload, out/renderer
npm start          # run the built app
npm test           # unit tests (Vitest)
```

For development with hot reload, run `npm run build` once first (internal pages are served from `out/renderer`), then `npm run dev`.

## Installing (Windows)

Download `DevBrowser-Setup-<version>-x64.exe` (installer) or `DevBrowser-<version>-x64-portable.exe` from the CI run's artifact (Actions, "Build Windows", `devbrowser-windows-x64`) or, once published, from GitHub Releases. The builds are not code signed yet, so Windows SmartScreen shows "Windows protected your PC". Click "More info", then "Run anyway". Only do this for files you downloaded from this repository. The installer lets you choose the folder and creates desktop and Start Menu shortcuts. On uninstall it asks whether to delete your data (default: keep) and whether to remove DevBrowser's VPN profiles.

## Building the installer

```sh
npm run dist:dir   # unpacked app in release/ (runs on the build OS, used for smoke tests)
npm run dist:win   # Windows only: NSIS installer + portable exe in release/
npm run test:e2e   # Playwright tests (Linux: xvfb-run -a npm run test:e2e)
npm run perf       # relative performance benchmark (needs a display)
```

Release steps and signing: [docs/RELEASE.md](docs/RELEASE.md).

## Troubleshooting

### `gyp ERR! find VS ... missing any VC++ toolset` during `npm install`

node-gyp found Visual Studio Build Tools, but the **"Desktop development with C++"** workload is not installed, so there is no C++ compiler.

Fix:

1. Install the workload as described in the Windows prerequisites above.
2. Delete the `node_modules` folder in the project.
3. Run `npm install` again.

## Documentation

- [DEVBROWSER.md](DEVBROWSER.md): product overview, decisions and risks
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): architecture and design notes
- [docs/DATABASE.md](docs/DATABASE.md): schema and migrations
- [docs/VERSIONS.md](docs/VERSIONS.md): pinned versions and compatibility checks
- [docs/SECURITY.md](docs/SECURITY.md): security design
- [docs/RELEASE.md](docs/RELEASE.md), [docs/PERFORMANCE.md](docs/PERFORMANCE.md), [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md)
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md), [docs/CI.md](docs/CI.md), [docs/ROADMAP.md](docs/ROADMAP.md)
