import type { Session } from 'electron';

export const BROWSING_PARTITION = 'persist:default';
export const UI_PARTITION = 'persist:devbrowser-ui';

/** Permissions we allow without prompting. Everything else is denied (full permission manager: Phase 2). */
const ALLOWED_PERMISSIONS = new Set(['fullscreen']);

/**
 * Baseline hardening applied once to every session we create.
 * Deny-by-default permission handling, no device access, product UA.
 */
export function hardenSession(ses: Session, opts: { stripElectronFromUserAgent: boolean }): void {
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const url = details.requestingUrl ?? '';
    const okOrigin = url.startsWith('https://') || url.startsWith('http://');
    callback(ALLOWED_PERMISSIONS.has(permission) && okOrigin);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    const okOrigin = requestingOrigin.startsWith('https://') || requestingOrigin.startsWith('http://');
    return ALLOWED_PERMISSIONS.has(permission) && okOrigin;
  });
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => {
    // Screen/tab capture denied until the Phase 2 permission manager exists.
    callback({});
  });
  if (opts.stripElectronFromUserAgent) {
    const ua = ses
      .getUserAgent()
      .replace(/\sElectron\/\S+/i, '')
      .replace(/\sdevbrowser\/\S+/i, '');
    ses.setUserAgent(ua);
  }
}
