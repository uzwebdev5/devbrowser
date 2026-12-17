import { webContents as electronWebContents, type Session, type WebContents } from 'electron';
import type { PermissionManager } from '../permissions/permission-manager';
import type { ShieldManager } from '../shield/shield-manager';

export type SessionKind = 'ui' | 'web';

export interface SessionPrivacyDeps {
  shield: ShieldManager;
  /** Permission decisions for this session. */
  permissions: PermissionManager;
  /** Sends `Sec-GPC: 1` / `DNT: 1` when true. */
  sendGpc(): boolean;
}

const WEB_URLS = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

const attached = new WeakSet<Session>();

export function isAttached(ses: Session): boolean {
  return attached.has(ses);
}

function topUrlOf(wc: WebContents | null | undefined): string | undefined {
  try {
    return wc && !wc.isDestroyed() ? wc.getURL() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Installs DevBrowser's per-session privacy handlers on `ses`:
 *   - web sessions (default, incognito, every future workspace partition): ONE `onBeforeRequest` listener (DevShield),
 *     ONE `onBeforeSendHeaders` listener (GPC / DNT) and the permission request + check handlers.
 *   - the chrome UI session ('ui'): permissions only fullscreen; no shield (it only loads our own bundle).
 * Electron keeps a single listener per webRequest event and session, which is why this is the only place that
 * installs them. A handler that throws lets the request through (a broken filter must not break browsing) but
 * permission handlers fail closed (deny).
 */
export function attachSessionPrivacy(ses: Session, kind: SessionKind, deps: SessionPrivacyDeps, opts: { incognito: boolean }): void {
  attached.add(ses);

  if (kind === 'ui') {
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      callback(permission === 'fullscreen' && /^https?:/.test(details.requestingUrl ?? ''));
    });
    ses.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');
    return;
  }

  ses.webRequest.onBeforeRequest({ urls: WEB_URLS }, (details, callback) => {
    try {
      const cancel = deps.shield.handle(
        {
          url: details.url,
          resourceType: details.resourceType,
          webContentsId: details.webContentsId,
          initiatorOrigin: details.initiatorOrigin,
          referrer: details.referrer,
        },
        { incognito: opts.incognito },
      );
      callback({ cancel });
    } catch {
      callback({});
    }
  });

  ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    try {
      if (!deps.sendGpc()) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      callback({ requestHeaders: { ...details.requestHeaders, 'Sec-GPC': '1', DNT: '1' } });
    } catch {
      callback({ requestHeaders: details.requestHeaders });
    }
  });

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const media = (details as { mediaTypes?: string[] }).mediaTypes;
    const securityOrigin = (details as { securityOrigin?: string }).securityOrigin;
    void deps.permissions
      .request({
        permission,
        mediaTypes: media,
        requestingUrl: details.requestingUrl,
        securityOrigin,
        isMainFrame: details.isMainFrame,
        wcId: wc.id,
        topUrl: topUrlOf(wc),
      })
      .then(callback, () => callback(false));
  });

  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    try {
      return deps.permissions.check({
        permission,
        mediaType: details.mediaType,
        requestingOrigin,
        requestingUrl: details.requestingUrl,
        isMainFrame: details.isMainFrame,
        topUrl: topUrlOf(wc),
      });
    } catch {
      return false;
    }
  });
}

/** Looks up a webContents by id (permission prompts address tabs by id). */
export function webContentsById(id: number): WebContents | undefined {
  return electronWebContents.fromId(id) ?? undefined;
}
