/** Content-Security-Policy for the chrome UI (ARCHITECTURE/SECURITY: strict, no remote scripts). */
export function buildUiCsp(opts: { dev: boolean; devServerOrigin?: string }): string {
  const dev = opts.dev;
  const devOrigin = opts.devServerOrigin ?? '';
  const directives: Record<string, string> = {
    'default-src': "'none'",
    // Dev only: Vite HMR / react-refresh preamble needs inline + eval-free module scripts from the dev server.
    'script-src': dev ? `'self' 'unsafe-inline' ${devOrigin}` : "'self'",
    'style-src': dev ? `'self' 'unsafe-inline' ${devOrigin}` : "'self'",
    'style-src-attr': "'unsafe-inline'",
    // Favicons of visited sites are remote images until the favicon cache protocol lands (Part B).
    'img-src': "'self' data: https: http:",
    'font-src': dev ? `'self' ${devOrigin}` : "'self'",
    'connect-src': dev ? `'self' ${devOrigin} ${devOrigin.replace(/^http/, 'ws')}` : "'none'",
    'object-src': "'none'",
    'base-uri': "'none'",
    'form-action': "'none'",
    'frame-ancestors': "'none'",
  };
  return Object.entries(directives)
    .map(([k, v]) => `${k} ${v.trim()}`)
    .join('; ');
}

/**
 * CSP for devbrowser:// pages shown in tabs (new tab, history, bookmarks, downloads, error): scripts only from
 * the page's own origin (bundled assets), no network access, images only from self/data (no remote favicons).
 */
export const INTERNAL_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
