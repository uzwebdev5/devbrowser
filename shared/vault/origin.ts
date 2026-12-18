/**
 * Origin rules for DevVault autofill / save (SECURITY.md "Autofill origin checks"). Pure; no Electron.
 * Policy: EXACT origin only (scheme + host + port, IDNA/punycode-normalised by the URL parser, lowercase).
 * There is no subdomain sharing: https://login.example.com and https://example.com are different origins.
 */

/** `scheme://host[:port]` for http(s) URLs, otherwise null (about:blank, data:, blob:, file:, devbrowser:, junk). */
export function parseOrigin(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!u.hostname) return null;
  return u.origin; // default ports are dropped, host is lowercased and punycoded by the WHATWG parser
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '[::1]') return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return !!m && Number(m[1]) === 127 && [m[2], m[3], m[4]].every((p) => Number(p) <= 255);
}

/** Origins vault entries may be saved for and filled on: https, or http only for loopback (developers). */
export function isFillEligibleOrigin(origin: string | null): origin is string {
  if (!origin) return false;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.origin !== origin) return false; // must be a bare origin
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && isLoopbackHost(u.hostname);
}

export function sameOrigin(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a === b;
}

/** Second-level suffixes under which people register names (tiny stand-in for the Public Suffix List). */
const TWO_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'co.nz', 'co.jp', 'ne.jp', 'or.jp',
  'com.br', 'com.cn', 'com.tr', 'com.mx', 'com.ar', 'com.sg', 'com.hk', 'com.tw', 'co.in', 'co.kr', 'co.za', 'com.ua', 'com.ru',
  'github.io', 'gitlab.io', 'herokuapp.com', 'blogspot.com', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev',
]);

/**
 * Approximate registrable domain (eTLD+1). Without the Public Suffix List this errs on the strict side for unknown
 * suffixes (two labels), and treats hosting suffixes such as github.io as public. IP addresses are their own domain.
 */
export function registrableDomain(hostname: string): string {
  const h = hostname.toLowerCase();
  if (h.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return h;
  const labels = h.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const last2 = labels.slice(-2).join('.');
  return TWO_PART_SUFFIXES.has(last2) ? labels.slice(-3).join('.') : last2;
}

export type FormActionVerdict = { ok: true } | { ok: false; reason: 'downgrade' | 'cross-domain' | 'unsupported'; actionHost: string | null };

/**
 * "Prevent credential submission to unrelated domains": where would the form POST? Same origin is fine; another
 * origin is fine only on the same registrable domain and without leaving https. Everything else is refused.
 * `action` must already be an absolute URL (the form's resolved `action` property); an empty action means the page.
 */
export function checkFormAction(pageOrigin: string, action: string | null): FormActionVerdict {
  if (action === null || action === '') return { ok: true };
  let a: URL;
  let p: URL;
  try {
    a = new URL(action);
    p = new URL(pageOrigin);
  } catch {
    return { ok: false, reason: 'unsupported', actionHost: null };
  }
  if (a.protocol !== 'https:' && a.protocol !== 'http:') return { ok: false, reason: 'unsupported', actionHost: null };
  if (a.origin === p.origin) return { ok: true };
  if (p.protocol === 'https:' && a.protocol !== 'https:') return { ok: false, reason: 'downgrade', actionHost: a.hostname };
  if (registrableDomain(a.hostname) !== registrableDomain(p.hostname)) return { ok: false, reason: 'cross-domain', actionHost: a.hostname };
  return { ok: true };
}
