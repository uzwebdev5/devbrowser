import type { SecurityKind } from '../browser/types';

export const MAX_URL_LENGTH = 8192;

/** Schemes a web page (or the user) may navigate a tab to. */
export const WEB_SCHEMES: readonly string[] = ['http:', 'https:'];

/** Internal pages a tab may show. `app` (the chrome UI) is deliberately NOT here. */
export const INTERNAL_PAGE_HOSTS: readonly string[] = ['newtab', 'error', 'history', 'bookmarks', 'downloads', 'settings', 'vault'];

export const INTERNAL_SCHEME = 'devbrowser:';
export const NEW_TAB_URL = 'devbrowser://newtab';

function parse(url: string): URL | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function isInternalPageUrl(url: string): boolean {
  const u = parse(url);
  return !!u && u.protocol === INTERNAL_SCHEME && INTERNAL_PAGE_HOSTS.includes(u.hostname);
}

/**
 * True if navigation initiated BY A PAGE (link, redirect, location=...) may go
 * to this URL: http(s) only.
 */
export function isAllowedPageNavigation(url: string): boolean {
  const u = parse(url);
  return !!u && WEB_SCHEMES.includes(u.protocol);
}

/**
 * True if navigation initiated by the browser UI on behalf of the user may go
 * to this URL: http(s), or a known internal page.
 */
export function isAllowedUserNavigation(url: string): boolean {
  return isAllowedPageNavigation(url) || isInternalPageUrl(url);
}

export function securityKindForUrl(url: string): SecurityKind {
  const u = parse(url);
  if (!u) return 'error';
  if (u.protocol === 'https:') return 'secure';
  if (u.protocol === 'http:') return 'insecure';
  if (isInternalPageUrl(url)) return 'internal';
  return 'error';
}

/** What the address bar shows for a tab URL (blank for the new tab page). */
export function displayUrl(url: string): string {
  return url === NEW_TAB_URL || url === NEW_TAB_URL + '/' ? '' : url;
}
