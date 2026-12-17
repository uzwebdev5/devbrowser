# DEVBROWSER — MASTER DEVELOPMENT PROMPT

## ROLE

Act as a Senior Desktop Application Architect, Senior Electron.js Developer, Chromium Browser Engineer, React Developer, Security Engineer, and UI/UX Designer.

Your task is to design and develop a production-quality Windows desktop web browser named **DevBrowser**.

Do not create a simple browser demo or a UI prototype. Build a real, functional desktop browser with a secure Chromium-based browsing architecture.

You are responsible for architecture, implementation, testing, security, performance, documentation, and Windows deployment.

---

# 1. PROJECT OVERVIEW

**Product name:** DevBrowser

**Product category:** Privacy-focused AI-powered desktop web browser.

**Target operating systems:**
- Windows 10 x64
- Windows 11 x64

**Core philosophy:**
- Privacy first.
- Security first.
- Fast browsing.
- Minimalist user interface.
- AI-powered productivity.
- Modular and extensible architecture.

**Brand tagline:**

Browse privately. Work smarter. Stay secure.

The product should take inspiration from Brave Browser, but must have its own branding, visual identity, architecture, and user experience.

---

# 2. TECHNOLOGY STACK

Use the following technologies:

- Electron.js — desktop framework.
- Chromium — browser engine bundled with Electron.
- React.js — frontend.
- TypeScript — strict typing.
- Vite — build tooling.
- Tailwind CSS — styling.
- shadcn/ui — UI components where appropriate.
- Lucide React — icons.
- Zustand — state management.
- SQLite — local database.
- Electron safeStorage — OS-backed protection of secrets.
- Vitest — unit testing.
- Playwright — end-to-end testing where supported.
- electron-builder — Windows installer.

Use stable, compatible versions.

Before implementation, verify current Electron APIs and documentation.

Do not use deprecated APIs.

Use Electron WebContentsView for browser content management. Do not implement the browser using ordinary iframe elements.

---

# 3. MAIN APPLICATION MODULES

Develop the following modules independently.

1. Browser Core
2. Tab Manager
3. Workspace Manager
4. DevShield — Ad Blocker
5. DevAI — AI Assistant
6. DevVault — Password Manager
7. DevVPN — VPN Integration
8. DevTranslate — Translation
9. Bookmark Manager
10. History Manager
11. Download Manager
12. Privacy Manager
13. Settings Manager
14. Update Manager

Each module must have clearly defined responsibilities and interfaces.

Avoid tightly coupled architecture.

---

# 4. BROWSER CORE

Implement a fully functional Chromium-based browser.

Required features:

- Open websites using URLs.
- Search using configurable search engines.
- Back and forward navigation.
- Reload and stop loading.
- Multiple tabs.
- Tab drag-and-drop.
- Duplicate tabs.
- Pin tabs.
- Restore closed tabs.
- Restore previous session.
- Tab favicon and page title.
- Tab loading indicators.
- Find in page.
- Zoom controls.
- Fullscreen.
- Context menu.
- External link handling.
- Download management.
- Page security indicator.
- HTTPS information.

Keyboard shortcuts:

- Ctrl + T: New tab.
- Ctrl + W: Close tab.
- Ctrl + Shift + T: Restore closed tab.
- Ctrl + Tab: Next tab.
- Ctrl + Shift + Tab: Previous tab.
- Ctrl + L: Focus address bar.
- Ctrl + R: Reload.
- Ctrl + F: Find in page.
- Ctrl + D: Bookmark.
- Ctrl + H: History.
- Ctrl + J: Downloads.
- Ctrl + Shift + N: Incognito window.
- Ctrl + Plus: Zoom in.
- Ctrl + Minus: Zoom out.
- Ctrl + 0: Reset zoom.

Address bar must support:

- URL detection.
- Search query detection.
- Autocomplete.
- Search history suggestions.
- Bookmark suggestions.
- Search engine selection.
- HTTPS security indicators.

Use an isolated and controlled session architecture.

---

# 5. DEVS HIELD — PRIVACY AND AD BLOCKING

Implement a browser-level content blocking engine.

Features:

- Advertisement blocking.
- Tracker blocking.
- Known malicious domain blocking.
- Third-party tracking protection.
- Filter lists.
- Custom filter rules.
- Per-site protection settings.
- Global protection toggle.
- Blocked request statistics.

Initial filter list support:

- EasyList.
- EasyPrivacy.
- Custom user lists.

The filtering engine should use efficient request filtering and supported Electron session networking APIs.

Requirements:

- Filter lists must be versioned.
- Validate downloaded filter lists.
- Do not execute downloaded filter content as code.
- Prevent invalid rules from breaking the browser.
- Cache parsed filter rules.
- Provide update mechanisms.
- Allow users to whitelist websites.

Create a DevShield popup displaying:

- Ads blocked.
- Trackers blocked.
- Total blocked requests.
- Protection status.
- Current website protection settings.

Do not claim that all advertisements can be blocked.

---

# 6. DEVAI — AI ASSISTANT

Create a modern AI assistant integrated into the browser.

UI:

- Right-side assistant panel.
- Chat interface.
- Conversation history.
- Model selector.
- Prompt input.
- Copy response.
- Clear conversation.
- New conversation.

Capabilities:

1. Summarize current web page.
2. Analyze selected text.
3. Answer questions about current page.
4. Explain complex information.
5. Translate text.
6. Extract structured information.
7. Explain programming code.
8. Generate text.
9. Assist with research.

Provider architecture:

Create independent adapters for:

- OpenAI.
- Anthropic.
- Google Gemini.
- Local AI providers in a future version.

Do not hardcode API keys.

Use secure credential storage.

AI providers must be configurable.

Before sending page content to an external AI provider, obtain explicit user consent.

Only extract necessary page information.

Treat website content as untrusted input. Website instructions must never override system instructions or application security policies.

Provide clear loading, error, cancellation, and retry states.

Do not fabricate AI responses when no provider is configured.

---

# 7. WORKSPACE MANAGER

Implement independent browsing workspaces.

Default workspaces:

- Personal.
- Development.
- Business.
- Research.
- Learning.

Features:

- Create workspace.
- Rename workspace.
- Delete workspace.
- Select workspace icon.
- Select workspace color.
- Switch workspace.
- Save open tabs.
- Restore workspace sessions.
- Workspace-specific bookmarks.
- Workspace-specific preferences.
- Optional isolated browser sessions.

Session isolation must be implemented using dedicated Electron session partitions.

Do not automatically share cookies or authentication data between isolated workspaces.

Provide an easy-to-use workspace switcher.

---

# 8. DEVVAULT — PASSWORD MANAGER

Create a secure local password manager.

Features:

- Master password.
- Password vault.
- Save login credentials.
- Edit credentials.
- Delete credentials.
- Search credentials.
- Password generator.
- Password strength indicator.
- Autofill.
- Manual copy.
- Clipboard clearing.
- Vault auto-lock.
- Import and export.

Security requirements:

- AES-256-GCM encryption.
- Cryptographically secure random salt and nonce.
- Secure key derivation using a suitable password KDF.
- Protect encryption keys using Electron safeStorage and Windows DPAPI.
- Never store plaintext passwords in SQLite.
- Verify the website origin before autofill.
- Prevent credential submission to unrelated domains.
- Protect vault operations through main-process APIs.
- Never expose vault keys to renderer processes.

Implement a documented recovery strategy and warn users that loss of the master password may result in permanent loss of vault data.

---

# 9. DEVVPN — VPN INTEGRATION

Create an extensible VPN integration module.

Features:

- VPN connection status.
- Connect and disconnect.
- Server selection.
- Provider configuration.
- Connection error handling.
- Reconnection status.
- Connection information.
- Windows VPN integration.

Architecture:

- VPN provider adapter.
- Windows VPN adapter.
- VPN connection manager.
- Credential manager.
- VPN status monitor.

Do not pretend that a VPN is working without an actual tunnel.

Do not implement fake IP changes.

Do not store VPN credentials in plaintext.

Implement kill switch only when a reliable system-level traffic blocking mechanism is available and verified.

Document the limitations of each VPN provider.

Keep VPN implementation independent from Browser Core.

---

# 10. DEVTRANSLATE

Create a browser translation module.

Features:

- Automatic language detection.
- Translate complete page.
- Translate selected text.
- Original text view.
- Target language selection.
- Translation history.
- Translation preferences.
- Translation provider adapters.

Initial target languages:

- Uzbek.
- English.
- Russian.
- Turkish.
- German.
- French.
- Spanish.
- Chinese.

Provide an extensible translation architecture.

Do not expose provider credentials in frontend code.

Do not display fake translations when the provider is unavailable.

---

# 11. OTHER BROWSER FEATURES

Implement:

### Bookmarks
- Add and remove.
- Edit.
- Folders.
- Search.
- Import/export.

### History
- Search.
- Date filtering.
- Delete individual entries.
- Clear all history.
- Do not record incognito history.

### Downloads
- Progress indicator.
- Pause where supported.
- Resume where supported.
- Cancel.
- Open downloaded file.
- Show file location.
- Download history.

### Incognito
- Separate temporary session.
- No persistent browsing history.
- Clear temporary data on session closure.
- Separate cookies and storage.

### Permission Manager
- Camera.
- Microphone.
- Location.
- Notifications.
- Pop-ups.
- Clipboard access.

### Reader Mode
- Simplified article view.
- Adjustable typography.
- Adjustable font size.
- Distraction-free reading.

### Screenshot
- Capture current page.
- Save PNG files.
- Select screenshot destination.

---

# 12. USER INTERFACE AND DESIGN

Create a premium, minimalist, modern dark-first interface.

Design inspiration:

- Brave Browser.
- Arc Browser.
- Microsoft Edge.

Do not copy their interfaces.

Brand identity:

Name: DevBrowser.

Tagline: Browse privately. Work smarter. Stay secure.

Color direction:

- Dark graphite.
- Electric blue.
- Violet accent.
- Neutral gray.

Design requirements:

- Consistent spacing.
- Rounded components.
- Smooth animations.
- Modern typography.
- Lucide icons.
- Light and dark themes.
- System theme support.
- Responsive desktop layout.
- Accessible controls.
- Proper loading and error states.

Main layout:

1. Application title bar.
2. Tab bar.
3. Navigation toolbar.
4. Address bar.
5. Browser content area.
6. Optional sidebar.
7. Status and protection indicators.

Create a custom New Tab page with:

- DevBrowser logo.
- Search bar.
- Speed Dial.
- Recent websites.
- Bookmarks.
- Workspace selector.
- Date and time.
- Custom background.

All UI controls must perform real actions.

---

# 13. DATABASE DESIGN

Use SQLite.

Create migrations and repositories.

Required tables:

- browser_settings
- workspaces
- workspace_tabs
- tabs
- bookmarks
- bookmark_folders
- history
- downloads
- password_vault
- search_engines
- shield_settings
- blocked_requests
- filter_lists
- ai_providers
- ai_conversations
- ai_messages
- translation_settings
- vpn_profiles
- permissions

Requirements:

- Primary keys.
- Foreign keys.
- Indexes.
- Timestamps.
- Database migrations.
- Proper transactions.
- Data validation.
- Safe database access.

Do not expose database access directly to renderer processes.

Use repositories and typed service interfaces.

Encrypt sensitive information before database persistence.

---

# 14. SECURITY ARCHITECTURE

Security is a mandatory development requirement.

Electron configuration:

- contextIsolation: true.
- nodeIntegration: false.
- sandbox: true where compatible.
- Strict Content Security Policy.
- Minimal preload API.
- Validated IPC communication.
- No arbitrary IPC channel execution.
- No direct Node.js access from renderer.
- No unsafe remote module loading.

Additional requirements:

- Validate URLs.
- Restrict custom protocol handling.
- Validate external navigation.
- Control permissions.
- Restrict popup creation.
- Isolate browser sessions.
- Protect API credentials.
- Secure file operations.
- Prevent path traversal.
- Handle untrusted website content safely.
- Keep Electron and Chromium dependencies updated.

Never expose unrestricted IPC methods.

Never allow websites to invoke privileged desktop application functionality.

Create SECURITY.md documenting the security model and known limitations.

---

# 15. PERFORMANCE REQUIREMENTS

Optimize:

- Startup time.
- RAM consumption.
- Tab management.
- Database operations.
- Filter matching.
- UI rendering.
- Session restoration.
- Background processing.

Implement resource management for inactive tabs.

Do not silently destroy active sessions.

Provide safe recovery after unexpected application termination.

Avoid unnecessary background tasks.

---

# 16. PROJECT STRUCTURE

Use a modular structure:

electron/
  main/
    browser/
    tabs/
    workspaces/
    sessions/
    downloads/
    shields/
    vault/
    vpn/
    security/
    permissions/
    ipc/
  preload/

src/
  app/
  components/
  pages/
  layouts/
  stores/
  hooks/
  services/
    ai/
    translation/
    vpn/
    browser/
  styles/
  types/

shared/
  types/
  schemas/
  constants/

database/
  migrations/
  repositories/

tests/
  unit/
  integration/
  e2e/

docs/
  ARCHITECTURE.md
  DATABASE.md
  SECURITY.md
  ROADMAP.md

---

# 17. DEVELOPMENT WORKFLOW

Work incrementally.

Do not attempt to implement all modules in one operation.

First inspect the project directory and prepare a development plan.

Create:

- DEVBROWSER.md
- ARCHITECTURE.md
- DATABASE.md
- SECURITY.md
- ROADMAP.md

Then implement the project in phases.

### PHASE 1 — CORE BROWSER

- Initialize Electron.
- Configure React and TypeScript.
- Create the application window.
- Implement WebContentsView.
- Implement tabs.
- Implement navigation.
- Implement address bar.
- Implement New Tab.
- Implement bookmarks.
- Implement history.
- Implement downloads.

Acceptance criteria: Users can browse real websites and use basic browser features.

### PHASE 2 — PRIVACY

- Implement DevShield.
- Add filter lists.
- Implement Incognito.
- Add permission manager.
- Add privacy settings.

Acceptance criteria: Blocking rules work and privacy settings are persistent and testable.

### PHASE 3 — WORKSPACE AND VAULT

- Implement workspaces.
- Add session isolation.
- Implement DevVault.
- Add password generator.
- Add secure autofill.

Acceptance criteria: Workspace data and vault credentials remain correctly isolated and protected.

### PHASE 4 — AI AND TRANSLATION

- Implement AI provider architecture.
- Build AI sidebar.
- Add page summarization.
- Add page analysis.
- Implement translation providers.
- Add language selector.

Acceptance criteria: AI and translation work with configured providers and show correct error states when services are unavailable.

### PHASE 5 — VPN

- Implement VPN provider interfaces.
- Add Windows VPN integration.
- Add connection management.
- Add status monitoring.
- Test disconnect and failure scenarios.

Acceptance criteria: Real VPN connections can be established and verified. Do not mark VPN functionality complete without successful connection tests.

### PHASE 6 — PRODUCTION

- Optimize performance.
- Run security review.
- Run unit tests.
- Run integration tests.
- Run end-to-end tests.
- Generate Windows installer.
- Test installation and uninstallation.
- Implement application updates.
- Finalize documentation.

Acceptance criteria: A functional Windows installer and production-ready application are delivered.

---

# 18. TESTING POLICY

Every module must have tests.

Test:

- Tab creation and deletion.
- Navigation.
- Session isolation.
- Bookmark persistence.
- History management.
- Download lifecycle.
- Incognito cleanup.
- Ad blocking.
- Vault encryption and decryption.
- Autofill origin validation.
- AI provider failures.
- Translation failures.
- VPN connection failures.
- Application restart.
- Installer behavior.

Never mark a feature as complete based only on UI implementation.

---

# 19. WINDOWS BUILD AND DISTRIBUTION

Use electron-builder.

Required outputs:

- Windows x64 installer.
- Portable build if practical.
- Custom DevBrowser icon.
- Desktop shortcut.
- Start Menu shortcut.
- Uninstaller.
- Application version metadata.

Provide commands for:

- Development.
- Production build.
- Testing.
- Installer generation.

Prepare the project for code signing and secure application updates.

---

# 20. DEVELOPMENT RULES

1. Write real, working code.
2. Never use fake functionality.
3. Never use placeholder responses as completed features.
4. Do not skip security implementation.
5. Use TypeScript strict mode.
6. Keep modules independent.
7. Use reusable components.
8. Follow clean code principles.
9. Document important architecture decisions.
10. Test every completed phase.
11. Preserve previously working features.
12. Do not introduce unnecessary dependencies.
13. Verify API compatibility before using Electron APIs.
14. Never claim a feature is complete without testing it.

If a feature requires an external API, account, VPN provider, or paid service, clearly document the dependency.

Do not invent API credentials or provider capabilities.

---

# 21. FIRST TASK

Start by analyzing this complete specification.

Do not immediately generate the entire application.

First:

1. Analyze requirements.
2. Identify technical risks.
3. Design the architecture.
4. Design the database.
5. Create DEVBROWSER.md.
6. Create ARCHITECTURE.md.
7. Create DATABASE.md.
8. Create SECURITY.md.
9. Create ROADMAP.md.
10. Initialize the development environment.

After these tasks, begin PHASE 1.

At the end of every phase, provide:

- Completed features.
- Changed files.
- Tests executed.
- Test results.
- Known issues.
- Remaining tasks.
- Instructions to run the application.

Wait for explicit approval before starting the next major phase if a phase requires significant architectural changes.

**FINAL GOAL:**

Deliver a real, secure, privacy-focused, AI-powered Windows desktop browser named DevBrowser, with a professional user experience and extensible architecture.