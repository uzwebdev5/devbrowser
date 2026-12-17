/**
 * Exact-origin helpers (scheme + host + port). Permission decisions are keyed by these strings, so the
 * comparison must be exact: `https://a.com` != `https://a.com:8443` != `http://a.com` != `https://sub.a.com`.
 * Only http(s) origins are ever valid: opaque origins ("null"), file:, data:, blob:, devbrowser: have none.
 */

/** Canonical origin of an http(s) URL or origin string, or null if it has none (or is not http/https). */
export function exactOrigin(urlOrOrigin: string | undefined | null): string | null {
  if (typeof urlOrOrigin !== 'string' || urlOrOrigin.length === 0 || urlOrOrigin.length > 8192) return null;
  let u: URL;
  try {
    u = new URL(urlOrOrigin);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.hostname.length === 0) return null;
  // URL.origin lower-cases the host, punycodes IDNs and drops the default port (80 for http, 443 for https).
  return u.origin;
}

/** True only if both values have a valid http(s) origin and the origins are identical. */
export function sameOrigin(a: string | undefined | null, b: string | undefined | null): boolean {
  const oa = exactOrigin(a);
  return oa !== null && oa === exactOrigin(b);
}

/** Lower-cased hostname without brackets/userinfo/port, or null. Used as the "site" key of the shield. */
export function hostnameOf(url: string | undefined | null): string | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > 8192) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    return u.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}
