/** Validation of user-supplied filter list URLs. Pure. */
export function validateListUrl(input: string): { ok: true; url: string } | { ok: false; reason: string } {
  const raw = input.trim();
  if (raw.length === 0) return { ok: false, reason: 'Enter a list URL' };
  if (raw.length > 2048) return { ok: false, reason: 'The URL is too long' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'This is not a valid URL' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'Only https:// lists are allowed' };
  if (u.username || u.password) return { ok: false, reason: 'The URL must not contain a user name or password' };
  if (!u.hostname || !u.hostname.includes('.')) return { ok: false, reason: 'The URL needs a public host name' };
  u.hash = '';
  return { ok: true, url: u.href };
}
