import { app, type WebContents } from 'electron';
import { isAllowedPageNavigation } from '../../../shared/address-bar/url-policy';

export type WebContentsRole = 'chrome' | 'tab' | 'overlay' | 'sidebar';

/** role registry: a webContents without a role may not navigate anywhere. */
const roles = new Map<number, WebContentsRole>();

export function registerRole(wc: WebContents, role: WebContentsRole): void {
  roles.set(wc.id, role);
  wc.once('destroyed', () => roles.delete(wc.id));
}

export function roleOf(wc: WebContents): WebContentsRole | undefined {
  return roles.get(wc.id);
}

/**
 * Global guards, installed once for every webContents ever created (so no view
 * can escape them). `allowedChromeOrigins` are the only origins the chrome UI
 * view may navigate within.
 */
export function installGlobalGuards(allowedChromeOrigins: readonly string[]): void {
  app.on('web-contents-created', (_event, wc) => {
    // Default: no popups. Tab views override this with their own handler that opens managed tabs.
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    wc.on('will-attach-webview', (e) => e.preventDefault());

    const guard = (e: { preventDefault(): void }, url: string): void => {
      const role = roles.get(wc.id);
      if (role === 'tab') {
        if (!isAllowedPageNavigation(url)) e.preventDefault();
        return;
      }
      if (role === 'chrome' || role === 'overlay' || role === 'sidebar') {
        let origin = '';
        try {
          const u = new URL(url);
          origin = `${u.protocol}//${u.host}`;
        } catch {
          /* fallthrough: blocked */
        }
        if (!allowedChromeOrigins.includes(origin)) e.preventDefault();
        return;
      }
      e.preventDefault();
    };
    wc.on('will-navigate', (e) => guard(e, e.url));
    wc.on('will-redirect', (e) => guard(e, e.url));
    wc.on('will-frame-navigate', (e) => {
      // Subframes may load web content only; never privileged schemes.
      if (!e.isMainFrame && !isAllowedPageNavigation(e.url) && e.url !== 'about:blank') e.preventDefault();
    });
  });
}
