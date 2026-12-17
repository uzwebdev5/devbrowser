import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { protocol, type Session } from 'electron';
import { INTERNAL_PAGE_CSP } from './csp';
import { resolveAssetPath, mimeFor } from './asset-path';
import { errorPageHtml, newTabHtml } from './internal-pages';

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

/** Browsing session: serves only the static internal pages tabs may show (`newtab`, `error`). */
export function installInternalPages(browsingSession: Session): void {
  browsingSession.protocol.handle('devbrowser', (request) => {
    const url = new URL(request.url);
    if (url.hostname === 'newtab') return htmlResponse(newTabHtml());
    if (url.hostname === 'error') {
      const failed = url.searchParams.get('url') ?? '';
      const desc = url.searchParams.get('desc') ?? 'Unknown error';
      const code = Number.parseInt(url.searchParams.get('code') ?? '0', 10) || 0;
      return htmlResponse(errorPageHtml({ url: failed.slice(0, 2048), description: desc.slice(0, 256), code }));
    }
    return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
  });
}
