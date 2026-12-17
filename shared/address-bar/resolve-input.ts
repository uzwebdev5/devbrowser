import { buildSearchUrl, type SearchEngine } from './search-engines';
import { MAX_URL_LENGTH, WEB_SCHEMES, isAllowedUserNavigation } from './url-policy';

export type InvalidReason = 'empty' | 'too-long' | 'blocked-scheme' | 'embedded-credentials' | 'malformed' | 'control-characters';

export type ResolvedInput =
  | { kind: 'url'; url: string }
  | { kind: 'search'; url: string; query: string }
  | { kind: 'invalid'; reason: InvalidReason };

/** Schemes that are never navigable and must never be turned into a search either. */
const BLOCKED_SCHEMES = new Set([
  'javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'chrome', 'chrome-extension', 'chrome-untrusted',
  'view-source', 'devtools', 'filesystem', 'ftp', 'ws', 'wss', 'mailto', 'tel', 'sms', 'intent', 'ms-settings',
  'search-ms', 'ms-msdt', 'steam', 'vscode', 'electron', 'app',
]);

const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const HOST_PORT_RE = /^[^\s/?#@]+:\d{1,5}(?:[/?#]|$)/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function hostnameOf(authorityOrRest: string): string {
  // Strip userinfo, then path/query/fragment, then port. IPv6 literals keep their brackets.
  const noPath = authorityOrRest.split(/[/?#]/, 1)[0] ?? '';
  const noUser = noPath.slice(noPath.lastIndexOf('@') + 1);
  if (noUser.startsWith('[')) return noUser.slice(0, noUser.indexOf(']') + 1);
  return noUser.replace(/:\d*$/, '');
}

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.startsWith('[')) return true; // IPv6 literal
  if (IPV4_RE.test(h)) return true;
  return false;
}

function looksLikeHost(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  return isLocalHost(host) || DOMAIN_RE.test(host);
}

function finalizeUrl(candidate: string): ResolvedInput {
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    return { kind: 'invalid', reason: 'malformed' };
  }
  if (!WEB_SCHEMES.includes(u.protocol) && !isAllowedUserNavigation(u.href)) {
    return { kind: 'invalid', reason: 'blocked-scheme' };
  }
  if (u.username !== '' || u.password !== '') return { kind: 'invalid', reason: 'embedded-credentials' };
  if (u.hostname === '' && WEB_SCHEMES.includes(u.protocol)) return { kind: 'invalid', reason: 'malformed' };
  if (u.href.length > MAX_URL_LENGTH) return { kind: 'invalid', reason: 'too-long' };
  return { kind: 'url', url: u.href };
}

/**
 * Turns raw address bar text into a navigation target.
 *
 * - explicit http(s):// and devbrowser:// URLs are used as typed (devbrowser:// only for known internal pages)
 * - other `scheme://` and well-known dangerous `scheme:` inputs are rejected, never searched
 * - bare hosts (domain, localhost, IPv4/IPv6, host:port) become URLs: https:// for public names,
 *   http:// for localhost / IPs / .local (HTTPS-first for the public web)
 * - everything else becomes a search on the given engine
 */
export function resolveInput(raw: string, engine: SearchEngine): ResolvedInput {
  const input = raw.trim();
  if (input.length === 0) return { kind: 'invalid', reason: 'empty' };
  if (input.length > MAX_URL_LENGTH) return { kind: 'invalid', reason: 'too-long' };
  if (CONTROL_RE.test(input)) return { kind: 'invalid', reason: 'control-characters' };

  const schemeMatch = SCHEME_RE.exec(input);
  if (schemeMatch && !HOST_PORT_RE.test(input)) {
    const scheme = (schemeMatch[1] ?? '').toLowerCase();
    const rest = input.slice(schemeMatch[0].length);
    if (rest.startsWith('//')) {
      if (scheme === 'http' || scheme === 'https' || scheme === 'devbrowser') return finalizeUrl(input);
      return { kind: 'invalid', reason: 'blocked-scheme' };
    }
    if (BLOCKED_SCHEMES.has(scheme)) return { kind: 'invalid', reason: 'blocked-scheme' };
    // "note: buy milk" and similar are searches (falls through).
  }

  if (!/\s/.test(input)) {
    const hostPort = HOST_PORT_RE.test(input);
    const hasNoScheme = !schemeMatch || hostPort;
    // "name@host" without a scheme is not a URL we should guess at (looks like an email): search it.
    if (hasNoScheme && !/^[^/?#]*@/.test(input)) {
      const host = hostnameOf(input);
      if (looksLikeHost(host)) {
        const scheme = isLocalHost(host) ? 'http' : 'https';
        return finalizeUrl(`${scheme}://${input}`);
      }
    }
  }

  return { kind: 'search', url: buildSearchUrl(engine, input), query: input };
}
