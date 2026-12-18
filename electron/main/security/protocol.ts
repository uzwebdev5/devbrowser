import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { protocol, type Session } from 'electron';
import { INTERNAL_PAGE_CSP } from './csp';
import { resolveAssetPath, mimeFor } from './asset-path';
import { errorPageHtml } from './internal-pages';
import { IMAGE_MIME, type ImageType } from '../newtab/image-type';

export const APP_ORIGIN = 'devbrowser://app';

/** Must run before `app.ready` (D14: privileged devbrowser:// scheme, no bypassCSP / corsEnabled). */
export function registerSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'devbrowser', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': INTERNAL_PAGE_CSP },
  });
}

/** Chrome UI session: serves only `devbrowser://app/*` from the packaged renderer output. */
export function installAppProtocol(uiSession: Session, rendererDir: string, uiCsp: string): void {
  uiSession.protocol.handle('devbrowser', async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'app') return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
    const rel = resolveAssetPath(url.pathname);
    const mime = rel ? mimeFor(rel) : null;
    if (!rel || !mime) return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS });
    try {
      const body = await readFile(join(rendererDir, ...rel.split('/')));
      const headers: Record<string, string> = { ...SECURITY_HEADERS, 'Content-Type': mime };
      if (mime.startsWith('text/html')) headers['Content-Security-Policy'] = uiCsp;
      return new Response(new Uint8Array(body), { headers });
    } catch {
      return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
    }
  });
}

/** Internal page hosts that are backed by a bundled React entry (`<host>.html` in the renderer output). */
export const BUNDLED_PAGE_HOSTS: readonly string[] = ['newtab', 'history', 'bookmarks', 'downloads', 'settings', 'vault'];
/** Client-side routes of the settings page (one HTML entry, the route is picked from the path). */
const SETTINGS_ROUTES = new Set(['/', '', '/privacy', '/permissions', '/workspaces', '/ai', '/vpn', '/about', '/performance']);
const STATIC_ASSET_EXT = new Set(['js', 'css', 'woff2', 'woff', 'svg', 'png', 'map']);

export interface InternalPagesOptions {
  rendererDir: string;
  /** Absolute path of the configured New Tab background for a generated file name, or null. */
  backgroundPathFor(file: string): string | null;
}

/**
 * Browsing session: serves the internal pages tabs may show.
 *  - `devbrowser://<host>/`           -> `<host>.html` of the bundled renderer (fixed host allowlist)
 *  - `devbrowser://<host>/assets/*`   -> hashed bundle files only (js/css/fonts), no path traversal
 *  - `devbrowser://newtab/background/<file>` -> the single configured background image
 *  - `devbrowser://error/?...`        -> generated error page
 */
export function installInternalPages(browsingSession: Session, opts: InternalPagesOptions): void {
  browsingSession.protocol.handle('devbrowser', async (request) => {
    const url = new URL(request.url);
    const host = url.hostname;

    if (host === 'error') {
      const failed = url.searchParams.get('url') ?? '';
      const desc = url.searchParams.get('desc') ?? 'Unknown error';
      const code = Number.parseInt(url.searchParams.get('code') ?? '0', 10) || 0;
      return htmlResponse(errorPageHtml({ url: failed.slice(0, 2048), description: desc.slice(0, 256), code }));
    }
    if (!BUNDLED_PAGE_HOSTS.includes(host)) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });

    try {
      if (url.pathname === '/' || url.pathname === '' || (host === 'settings' && SETTINGS_ROUTES.has(url.pathname.replace(/\/+$/, '')))) {
        return htmlResponse(await readFile(join(opts.rendererDir, `${host}.html`), 'utf8'));
      }
      if (host === 'newtab' && url.pathname.startsWith('/background/')) {
        const file = decodeURIComponent(url.pathname.slice('/background/'.length));
        const path = opts.backgroundPathFor(file);
        const ext = extname(file).slice(1).replace('jpeg', 'jpg') as ImageType;
        const mime = IMAGE_MIME[ext];
        if (!path || !mime) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
        return new Response(new Uint8Array(await readFile(path)), { headers: { ...SECURITY_HEADERS, 'Content-Type': mime, 'Cache-Control': 'no-store' } });
      }
      if (url.pathname.startsWith('/assets/')) {
        const rel = resolveAssetPath(url.pathname);
        const ext = rel?.split('.').pop()?.toLowerCase() ?? '';
        const mime = rel ? mimeFor(rel) : null;
        if (!rel || !mime || !STATIC_ASSET_EXT.has(ext)) return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS });
        return new Response(new Uint8Array(await readFile(join(opts.rendererDir, ...rel.split('/')))), { headers: { ...SECURITY_HEADERS, 'Content-Type': mime } });
      }
    } catch {
      return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
    }
    return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
  });
}
