const MAX = 8192;

/**
 * Normalizes a URL for bookmarking/history: http(s) only, no credentials, lowercase scheme/host (via URL).
 * Returns null for anything else (javascript:, data:, file:, devbrowser:, ...).
 */
export function normalizeBookmarkUrl(input: string): string | null {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX) return null;
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  u.username = '';
  u.password = '';
  return u.href;
}

/** History URLs additionally drop the fragment (DATABASE.md 2.7). */
export function normalizeHistoryUrl(input: string): { url: string; host: string } | null {
  const n = normalizeBookmarkUrl(input);
  if (!n) return null;
  const u = new URL(n);
  u.hash = '';
  return { url: u.href, host: u.hostname };
}
