import { join } from 'node:path';
import { app, session } from 'electron';
import { BrowserCore } from './browser/browser-core';
import { JsonFileSettingsStore } from './browser/settings';
import { registerIpcHandlers } from './ipc/handlers';
import { buildUiCsp } from './security/csp';
import { installGlobalGuards } from './security/guards';
import { APP_ORIGIN, installAppProtocol, installInternalPages, registerSchemePrivileges } from './security/protocol';
import { BROWSING_PARTITION, UI_PARTITION, hardenSession } from './sessions/harden';

// Global renderer sandbox. The container smoke test passes --no-sandbox on the CLI only (root, no SUID helper);
// that flag must never be used in a shipped build.
// DEVBROWSER_TEST=1 is set only by the container smoke test (running as root needs --no-sandbox, which
// app.enableSandbox() would override for child processes).
if (process.env['DEVBROWSER_TEST'] !== '1') app.enableSandbox();
registerSchemePrivileges();

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && !!devServerUrl;

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();

  const settings = new JsonFileSettingsStore(join(app.getPath('userData'), 'settings.json'));

  const uiSession = session.fromPartition(UI_PARTITION);
  const browsingSession = session.fromPartition(BROWSING_PARTITION);
  hardenSession(uiSession, { stripElectronFromUserAgent: false });
  hardenSession(browsingSession, { stripElectronFromUserAgent: true });

  const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
  const uiCsp = buildUiCsp({ dev: isDev, ...(devOrigin ? { devServerOrigin: devOrigin } : {}) });
  const rendererDir = join(__dirname, '../renderer');
  installAppProtocol(uiSession, rendererDir, uiCsp);
  installInternalPages(browsingSession);
  if (isDev) {
    // Dev server responses carry no CSP; apply the (dev-relaxed) policy to the UI session.
    uiSession.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [uiCsp] } });
    });
  }

  const uiUrl = isDev && devServerUrl ? devServerUrl : `${APP_ORIGIN}/index.html`;
  const trustedUiOrigin = isDev && devOrigin ? devOrigin : APP_ORIGIN;
  installGlobalGuards([trustedUiOrigin]);

  const core = new BrowserCore({
    preloadPath: join(__dirname, '../preload/index.js'),
    uiSession,
    browsingSession,
    settings,
    uiUrl,
  });
  registerIpcHandlers(core, settings, trustedUiOrigin);

  app.on('second-instance', () => {
    if (core.window.isMinimized()) core.window.restore();
    core.window.focus();
  });
  app.on('window-all-closed', () => app.quit());

  await core.start();
}

main().catch((err: unknown) => {
  console.error('DevBrowser failed to start:', err instanceof Error ? err.message : err);
  app.exit(1);
});
