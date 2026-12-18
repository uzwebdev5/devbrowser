import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, clipboard, dialog, net, powerMonitor, safeStorage, session, shell } from 'electron';
import { BrowserCore } from './browser/browser-core';
import { NullDownloadRepository, openAndMigrate } from '../../database';
import { MigrationError } from '../../database/migrate';
import { importLegacySettings } from './browser/settings';
import { DownloadService, type DownloadItemLike } from './downloads/download-service';
import { PermissionManager, type PermissionPrompter } from './permissions/permission-manager';
import { ClearDataService } from './privacy/clear-data-service';
import { attachSessionPrivacy, isAttached, webContentsById } from './privacy/session-privacy';
import { clearIncognitoSession, newIncognitoPartition } from './incognito/incognito-session';
import type { ListFetch } from './shield/filter-list-service';
import { CoreRegistry } from './windows/core-registry';
import { WorkspaceSessions } from './workspaces/workspace-sessions';
import { VaultController } from './vault/vault-controller';
import { ClipboardGuard } from './vault/clipboard-guard';
import { EphemeralTestProtector } from './ai/test-protector';
import type { FetchLike } from './ai/provider';
import { SafeStorageProtector } from './vault/safe-storage-protector';
import { CrashLog } from './diagnostics/crash-log';
import { installTestHooks } from './test-hooks';
import { createServices } from './services';
import { registerIpcHandlers } from './ipc/handlers';
import { buildUiCsp } from './security/csp';
import { installGlobalGuards } from './security/guards';
import { APP_ORIGIN, installAppProtocol, installInternalPages, registerSchemePrivileges } from './security/protocol';
import { BROWSING_PARTITION, UI_PARTITION, hardenSession } from './sessions/harden';

// Global renderer sandbox. The container smoke test passes --no-sandbox on the CLI only (root, no SUID helper);
// that flag must never be used in a shipped build.
// SECURITY: DEVBROWSER_TEST=1 skips app.enableSandbox() ONLY for unpackaged runs (the container smoke test, which
// runs as root and needs --no-sandbox, and which app.enableSandbox() would override for child processes).
// A packaged build ignores the variable completely, so setting it can never weaken a shipped app.
if (app.isPackaged || process.env['DEVBROWSER_TEST'] !== '1') app.enableSandbox();
registerSchemePrivileges();
// Windows groups the taskbar button, notifications and the installer shortcuts by this id (electron-builder appId).
if (process.platform === 'win32') app.setAppUserModelId('com.devbrowser.app');

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && !!devServerUrl;

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();

  const userData = app.getPath('userData');
  // GPU / utility process crashes are logged (no page data). Repeated GPU failures are only logged: there is no
  // auto-fallback (documented in ARCHITECTURE.md section 9).
  const crashLog = new CrashLog(join(userData, 'crash.log'));
  app.on('render-process-gone', (_e, _wc, d) => {
    if (d.reason === 'clean-exit') return;
    crashLog.record({ kind: 'renderer', reason: d.reason, exitCode: d.exitCode });
  });
  app.on('child-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    crashLog.record({ kind: d.type, reason: d.reason, exitCode: d.exitCode, ...(d.name ? { name: d.name } : {}) });
  });
  let opened: ReturnType<typeof openAndMigrate>;
  try {
    opened = openAndMigrate(join(userData, 'devbrowser.db'));
  } catch (err) {
    const detail = err instanceof MigrationError ? `${err.message}${err.backupPath ? `\nA backup was saved at ${err.backupPath}` : ''}` : 'The database could not be opened.';
    dialog.showErrorBox('DevBrowser cannot start', detail);
    app.exit(1);
    return;
  }
  app.on('quit', () => {
    try {
      opened.db.close();
    } catch {
      /* already closed */
    }
  });

  // `core` exists only after the services; download changes reach the UI through this late binding.
  let core: BrowserCore | undefined;
  const cores = new CoreRegistry<BrowserCore>();
  // Permission prompts are shown by the window that owns the requesting tab.
  const promptRouter: PermissionPrompter = {
    ask: (req) => {
      const owner = cores.forWebContents(webContentsById(req.wcId));
      return owner ? owner.prompter.ask(req) : Promise.resolve(null);
    },
  };
  const vaultProtector = new SafeStorageProtector(safeStorage);
  await vaultProtector.init();
  const aiTest = aiTestEndpoints();
  const services = createServices({
    aiFetch: ((url, init) => net.fetch(url, init as never)) as FetchLike,
    ...(aiTest ? { aiTestEndpoints: aiTest, ...(vaultProtector.available() ? {} : { aiProtector: new EphemeralTestProtector() }) } : {}),
    // DevVPN: after connecting, drop pooled sockets so the IP check cannot reuse a connection that predates the tunnel.
    vpn: { resetConnections: () => session.defaultSession.closeAllConnections() },
    privacy: { fetch: listFetch(), prompter: promptRouter },
    vaultProtector,
    updates: {
      packaged: app.isPackaged,
      currentVersion: app.getVersion(),
      // electron-updater is loaded only in a packaged build (it reads resources/app-update.yml, which only exists there).
      loadUpdater: async () => (await import('electron-updater')).autoUpdater as never,
      onDownloaded: (version) => void promptRestartForUpdate(version, () => services.updates.install()),
    },
    db: opened.db,
    userDataDir: userData,
    partition: BROWSING_PARTITION,
    log: (m) => console.error(`[session] ${m}`),
    downloads: {
      getDownloadsDir: () => app.getPath('downloads'),
      shell: { openPath: (p) => shell.openPath(p), showItemInFolder: (p) => shell.showItemInFolder(p) },
      confirmOpenDangerous: (name) => confirmDangerous(name),
      onChange: () => core?.emitDownloads(),
    },
  });
  importLegacySettings(join(userData, 'settings.json'), services.settings, services.repos.searchEngines);
  services.downloads.reconcileOnStart();
  const { privacy } = services;

  // Every session gets download handling. A private window has its own in-memory DownloadService (no database).
  const downloadServices = new WeakMap<Electron.Session, DownloadService>();
  const attachDownloads = (ses: Electron.Session): void => {
    ses.on('will-download', (_e, item) => {
      const target = downloadServices.get(ses) ?? services.downloads;
      target.handleWillDownload(item as unknown as DownloadItemLike, { persistent: ses.isPersistent() });
    });
  };
  app.on('session-created', attachDownloads);

  const privacyDeps = (permissions: PermissionManager) => ({ shield: privacy.shield, permissions, sendGpc: () => privacy.sendGpc() });

  // Safety net for sessions nobody attached explicitly (default session, future workspace partitions): every web
  // session gets DevShield, the GPC header and the permission handlers. Deferred so explicit attaches win.
  app.on('session-created', (ses) => {
    setImmediate(() => {
      if (isAttached(ses)) return;
      const persistent = ses.isPersistent();
      hardenSession(ses, { stripElectronFromUserAgent: true });
      const perms = persistent ? privacy.permissions : privacy.createIncognitoPermissions();
      attachSessionPrivacy(ses, 'web', privacyDeps(perms), { incognito: !persistent });
    });
  });

  const uiSession = session.fromPartition(UI_PARTITION);
  const browsingSession = session.fromPartition(BROWSING_PARTITION);
  hardenSession(uiSession, { stripElectronFromUserAgent: false });
  hardenSession(browsingSession, { stripElectronFromUserAgent: true });
  attachSessionPrivacy(uiSession, 'ui', privacyDeps(privacy.permissions), { incognito: false });
  attachSessionPrivacy(browsingSession, 'web', privacyDeps(privacy.permissions), { incognito: false });

  // Workspaces: an isolated one gets its own persistent partition; each new partition gets the SAME guards as the
  // default one (hardening, DevShield, GPC, permissions, internal pages; downloads attach via `session-created`).
  const workspaceSessions = new WorkspaceSessions<Electron.Session>({
    defaultSession: browsingSession,
    fromPartition: (p) => session.fromPartition(p),
    prepare: (ses) => {
      hardenSession(ses, { stripElectronFromUserAgent: true });
      attachSessionPrivacy(ses, 'web', privacyDeps(privacy.permissions), { incognito: false });
      installInternalPages(ses, internalPages);
    },
  });
  const vaultClipboard = new ClipboardGuard({ readText: () => clipboard.readText(), writeText: (t) => clipboard.writeText(t), clear: () => clipboard.clear() });
  const vaultCtl = new VaultController(services.vault, services.settings, cores, vaultClipboard);
  vaultCtl.registerPageScriptHandlers();
  // Lock on suspend / lock screen / quit (idle auto-lock is inside VaultService).
  powerMonitor.on('lock-screen', () => services.vault.lock());
  powerMonitor.on('suspend', () => services.vault.lock());
  app.on('before-quit', () => {
    services.vault.lock();
    void vaultClipboard.clearIfUnchanged();
  });

  const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
  const uiCsp = buildUiCsp({ dev: isDev, ...(devOrigin ? { devServerOrigin: devOrigin } : {}) });
  const rendererDir = join(__dirname, '../renderer');
  installAppProtocol(uiSession, rendererDir, uiCsp);
  const internalPages = { rendererDir, backgroundPathFor: (f: string) => services.newtab.backgroundPathFor(f) };
  installInternalPages(browsingSession, internalPages);
  if (isDev) {
    // Dev server responses carry no CSP; apply the (dev-relaxed) policy to the UI session.
    uiSession.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [uiCsp] } });
    });
  }

  const uiUrl = isDev && devServerUrl ? devServerUrl : `${APP_ORIGIN}/index.html`;
  const trustedUiOrigin = isDev && devOrigin ? devOrigin : APP_ORIGIN;
  installGlobalGuards([trustedUiOrigin]);

  const overlayUrl = isDev && devServerUrl ? new URL('/overlay.html', devServerUrl).href : `${APP_ORIGIN}/overlay.html`;
  const panelUrl = isDev && devServerUrl ? new URL('/panel.html', devServerUrl).href : `${APP_ORIGIN}/panel.html`;
  const sidebarUrl = isDev && devServerUrl ? new URL('/sidebar.html', devServerUrl).href : `${APP_ORIGIN}/sidebar.html`;
  const baseOptions = {
    preloadPath: join(__dirname, '../preload/index.js'),
    overlayPreloadPath: join(__dirname, '../preload/overlay.js'),
    panelPreloadPath: join(__dirname, '../preload/panel.js'),
    sidebarPreloadPath: join(__dirname, '../preload/sidebar.js'),
    pagesPreloadPath: join(__dirname, '../preload/pages.js'),
    uiSession,
    settings: services.settingsStore,
    uiUrl,
    overlayUrl,
    panelUrl,
    sidebarUrl,
  };

  /**
   * Ctrl+Shift+N. A private window has its own unique in-memory partition (no `persist:` prefix), its own
   * permission store (memory), download service (no database) and nothing it does reaches history, the session
   * snapshot or the statistics. On close, storage and cache are cleared before the partition is dropped.
   */
  const openIncognitoWindow = (): void => {
    const partition = newIncognitoPartition();
    const ses = session.fromPartition(partition);
    hardenSession(ses, { stripElectronFromUserAgent: true });
    const permissions = privacy.createIncognitoPermissions();
    attachSessionPrivacy(ses, 'web', privacyDeps(permissions), { incognito: true });
    installInternalPages(ses, internalPages);
    let priv: BrowserCore | undefined;
    const downloads = new DownloadService({
      repo: new NullDownloadRepository(),
      exists: (p) => existsSync(p),
      ensureDir: (p) => void mkdirSync(p, { recursive: true }),
      getDownloadsDir: () => app.getPath('downloads'),
      shell: { openPath: (p) => shell.openPath(p), showItemInFolder: (p) => shell.showItemInFolder(p) },
      confirmOpenDangerous: (name) => confirmDangerous(name),
      onChange: () => priv?.emitDownloads(),
      askWhere: () => services.settings.get('downloads.ask_where'),
    });
    downloadServices.set(ses, downloads);
    priv = new BrowserCore({
      ...baseOptions,
      browsingSession: ses,
      browsingPartition: partition,
      incognito: true,
      services: { ...services, downloads },
      privacy: { shield: privacy.shield, shieldSites: privacy.shieldSettings, permissions, popups: privacy.createPopupGate(() => permissions) },
      openIncognitoWindow,
      vault: vaultCtl,
      onClosed: () => {
        if (priv) cores.remove(priv);
        downloadServices.delete(ses);
        void clearIncognitoSession(ses).then((err) => {
          if (err) console.error('[incognito] cleanup failed:', err.message);
        });
      },
    });
    cores.add(priv);
    void priv.start().catch((err: unknown) => console.error('[incognito] could not open window:', err instanceof Error ? err.message : err));
  };

  core = new BrowserCore({
    ...baseOptions,
    browsingSession,
    browsingPartition: BROWSING_PARTITION,
    incognito: false,
    services,
    privacy: {
      shield: privacy.shield,
      shieldSites: privacy.shieldSettings,
      permissions: privacy.permissions,
      popups: privacy.createPopupGate(() => privacy.permissions),
    },
    openIncognitoWindow,
    workspaceSupport: { service: services.workspaces, sessions: workspaceSessions },
    vault: vaultCtl,
  });
  cores.add(core);
  const clearData = new ClearDataService({
    history: services.history,
    downloads: services.downloads,
    session: browsingSession as unknown as ConstructorParameters<typeof ClearDataService>[0]['session'],
  });
  registerIpcHandlers(cores, services.settingsStore, services, trustedUiOrigin, clearData, vaultCtl);
  installTestHooks({ cores, services, vaultCtl, mainCore: core });
  const appCore = core;

  app.on('second-instance', () => {
    if (appCore.window.isDestroyed()) return;
    if (appCore.window.isMinimized()) appCore.window.restore();
    appCore.window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    privacy.lists.stop();
    services.updates.stop();
    privacy.recorder.dispose();
  });

  // DevShield: load cached lists (no network), then check for updates in the background.
  await privacy.lists.init();
  privacy.recorder.prune();
  privacy.lists.start();

  await appCore.start();
  smokeExitIfRequested(userData);
  if (!smokeRequested()) services.updates.start();
  // The Windows VPN outlives the app: if a DevBrowser profile is already connected, show it (never claims verification).
  void services.vpn.init().catch((e: unknown) => console.error('[vpn] startup check failed:', e instanceof Error ? e.message : e));
  if (opened.recoveredFrom) {
    void dialog.showMessageBox({
      type: 'warning',
      message: 'DevBrowser found a damaged database and started with a fresh one.',
      detail: `Your previous data was kept at:\n${opened.recoveredFrom}`,
    });
  }
}

/**
 * PACKAGED SMOKE RUN ONLY (CI install/uninstall job, docs/CI.md). When the packaged app is started with
 * DEVBROWSER_SMOKE_QUIT=1 it writes `smoke-ok.json` into its user-data folder once the window is up, then quits.
 * An unpackaged run ignores it (DEVBROWSER_TEST is the unpackaged switch); it opens nothing and exposes nothing, so
 * setting it can only make the app exit right after start.
 */
function smokeRequested(): boolean {
  return app.isPackaged && process.env['DEVBROWSER_SMOKE_QUIT'] === '1';
}

function smokeExitIfRequested(userData: string): void {
  if (!smokeRequested()) return;
  try {
    writeFileSync(join(userData, 'smoke-ok.json'), JSON.stringify({ ok: true, version: app.getVersion(), electron: process.versions.electron, packaged: true }));
  } catch (e) {
    console.error('[smoke] could not write marker:', e instanceof Error ? e.message : e);
  }
  setTimeout(() => app.quit(), 1500);
}

/** An update the user agreed to download is ready: ask before restarting (never installs silently). */
async function promptRestartForUpdate(version: string, install: () => boolean): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'info',
    buttons: ['Restart to update', 'Later'],
    defaultId: 0,
    cancelId: 1,
    message: `DevBrowser ${version} is ready to install.`,
    detail: 'Restart DevBrowser to finish updating. Your tabs are restored afterwards. If you choose Later, the update is installed only when you restart it from Settings > About.',
  });
  if (response === 0) install();
}

async function confirmDangerous(name: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Open anyway', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `"${name}" is a program or script.`,
    detail: 'Opening it can harm your computer. Only continue if you trust where it came from.',
  });
  return response === 0;
}

/**
 * Filter list downloads go through Electron's network stack (system proxy, certificate store). In an UNPACKAGED test
 * run (DEVBROWSER_TEST=1) `DEVBROWSER_TEST_LISTS` may map list URLs to local fixture files; a packaged app ignores it.
 */
function listFetch(): ListFetch {
  const testMap = !app.isPackaged && process.env['DEVBROWSER_TEST'] === '1' ? process.env['DEVBROWSER_TEST_LISTS'] : undefined;
  if (testMap) {
    const map = JSON.parse(testMap) as Record<string, string>;
    return async (url) => {
      const file = map[url];
      if (!file) return new Response('not found', { status: 404 }) as never;
      return new Response(readFileSync(file), { status: 200, headers: { 'content-type': 'text/plain', etag: '"test"' } }) as never;
    };
  }
  return (url, init) => net.fetch(url, { headers: init.headers, signal: init.signal, redirect: 'follow' }) as never;
}

/**
 * TEST ONLY. In an UNPACKAGED run with DEVBROWSER_TEST=1, `DEVBROWSER_TEST_AI` (JSON) may map provider names to base
 * URLs of local mock servers: { anthropic, openai, gemini, google, libretranslate }. Gated exactly like
 * DEVBROWSER_TEST_LISTS; a packaged app ignores it, so shipped builds only ever talk to the fixed https endpoints.
 */
function aiTestEndpoints(): { baseUrls: Partial<Record<'anthropic' | 'openai' | 'gemini', string>>; google?: string; libretranslate?: string } | undefined {
  const raw = !app.isPackaged && process.env['DEVBROWSER_TEST'] === '1' ? process.env['DEVBROWSER_TEST_AI'] : undefined;
  if (!raw) return undefined;
  const m = JSON.parse(raw) as Record<string, string | undefined>;
  return {
    baseUrls: { ...(m['anthropic'] ? { anthropic: m['anthropic'] } : {}), ...(m['openai'] ? { openai: m['openai'] } : {}), ...(m['gemini'] ? { gemini: m['gemini'] } : {}) },
    ...(m['google'] ? { google: m['google'] } : {}),
    ...(m['libretranslate'] ? { libretranslate: m['libretranslate'] } : {}),
  };
}

main().catch((err: unknown) => {
  console.error('DevBrowser failed to start:', err instanceof Error ? err.message : err);
  app.exit(1);
});
