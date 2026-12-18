/**
 * Maps a request path on devbrowser://app to a relative asset path inside the
 * renderer output directory, or null if it must be refused (traversal,
 * absolute, NUL, backslashes, encoded separators).
 */
export function resolveAssetPath(pathname: string): string | null {
  // An encoded separator in the raw path is never legitimate for our hashed asset names.
  if (/%2f|%5c/i.test(pathname)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  // Reject encoded separators/dots that survived a first decode (double encoding).
  if (/%2e|%2f|%5c/i.test(decoded)) return null;
  const rel = decoded.replace(/^\/+/, '');
  const parts = rel === '' ? ['index.html'] : rel.split('/');
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..') return null;
  }
  return parts.join('/');
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2',
  woff: 'font/woff',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
};

/** Fixed MIME map; unknown extensions are refused. */
export function mimeFor(relPath: string): string | null {
  const ext = relPath.split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext] ?? null;
}
