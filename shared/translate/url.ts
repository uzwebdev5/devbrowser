export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

/**
 * LibreTranslate endpoint validation (the one place a user URL is accepted; self-hosting is the point):
 * https only, no credentials in the URL, no query/fragment, a real host. Private / LAN hosts are allowed on purpose.
 */
export function validateEndpointUrl(raw: string): UrlCheck {
  const s = raw.trim();
  if (!s || s.length > 2048) return { ok: false, reason: 'Enter the server address, for example https://translate.example.com' };
  if (/[\s\u0000-\u001f]/.test(s)) return { ok: false, reason: 'The address must not contain spaces or control characters.' };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, reason: 'This is not a valid URL.' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'Only https:// addresses are accepted.' };
  if (u.username || u.password) return { ok: false, reason: 'Do not put a user name or password in the address.' };
  if (!u.hostname) return { ok: false, reason: 'The address has no host name.' };
  if (u.search || u.hash) return { ok: false, reason: 'Remove the query string and fragment from the address.' };
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, '')}` };
}
