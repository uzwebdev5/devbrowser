import { join } from 'node:path';
import { app, dialog, session, shell } from 'electron';
import { BrowserCore } from './browser/browser-core';
import { openAndMigrate } from '../../database';
import { MigrationError } from '../../database/migrate';
import { importLegacySettings } from './browser/settings';
import type { DownloadItemLike } from './downloads/download-service';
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

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && !!devServerUrl;

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();

  const userData = app.getPath('userData');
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
  const services = createServices({
    db: opened.db,
    userDataDir: userData,
    partition: BROWSING_PARTITION,
    log: (m) => console.error(`[session] ${m}`),
    downloads: {
      getDownloadsDir: () => app.getPath('downloads'),
      shell: { openPath: (p) => shell.openPath(p), showItemInFolder: (p) => shell.showItemInFolder(p) },
      confirmOpenDangerous: async (name) => {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          buttons: ['Open anyway', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          message: `"${name}" is a program or script.`,
          detail: 'Opening it can harm your computer. Only continue if you trust where it came from.',
        });
        return response === 0;
      },
      onChange: () => core?.emitDownloads(),
    },
  });
  importLegacySettings(join(userData, 'settings.json'), services.settings, services.repos.searchEngines);
  services.downloads.reconcileOnStart();

  // Every session gets download handling (browsing now, incognito sessions later). Non-persistent sessions
  // never leave a database row.
  const attachDownloads = (ses: Electron.Session): void => {
    ses.on('will-download', (_e, item) => {
      services.downloads.handleWillDownload(item as unknown as DownloadItemLike, { persistent: ses.isPersistent() });
    });
  };
  app.on('session-created', attachDownloads);

  const uiSession = session.fromPartition(UI_PARTITION);
  const browsingSession = session.fromPartition(BROWSING_PARTITION);
  hardenSession(uiSession, { stripElectronFromUserAgent: false });
  hardenSession(browsingSession, { stripElectronFromUserAgent: true });

  const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
  const uiCsp = buildUiCsp({ dev: isDev, ...(devOrigin ? { devServerOrigin: devOrigin } : {}) });
  const rendererDir = join(__dirname, '../renderer');
  installAppProtocol(uiSession, rendererDir, uiCsp);
  installInternalPages(browsingSession, { rendererDir, backgroundPathFor: (f) => services.newtab.backgroundPathFor(f) });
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
  core = new BrowserCore({
    preloadPath: join(__dirname, '../preload/index.js'),
    overlayPreloadPath: join(__dirname, '../preload/overlay.js'),
    pagesPreloadPath: join(__dirname, '../preload/pages.js'),
    uiSession,
    browsingSession,
    browsingPartition: BROWSING_PARTITION,
    settings: services.settingsStore,
    services,
    uiUrl,
    overlayUrl,
  });
  registerIpcHandlers(core, services.settingsStore, services, trustedUiOrigin);
  const appCore = core;

  app.on('second-instance', () => {
    if (appCore.window.isMinimized()) appCore.window.restore();
    appCore.window.focus();
  });
  app.on('window-all-closed', () => app.quit());

  await appCore.start();
  if (opened.recoveredFrom) {
    void dialog.showMessageBox({
      type: 'warning',
      message: 'DevBrowser found a damaged database and started with a fresh one.',
      detail: `Your previous data was kept at:\n${opened.recoveredFrom}`,
    });
  }
}

main().catch((err: unknown) => {
  console.error('DevBrowser failed to start:', err instanceof Error ? err.message : err);
  app.exit(1);
});
