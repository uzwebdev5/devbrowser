/**
 * Strict validation of everything that reaches the OS command layer (PowerShell / rasdial). The values come from a
 * downloaded server list or from user input, so they are treated as hostile: allow-list patterns, length caps, no
 * quotes, semicolons, backticks, `$`, braces, whitespace or control characters in addresses and names. These checks
 * are repeated inside the PowerShell script (defence in depth) and values are never pasted into a command string.
 */
import type { VpnAuthMethod, VpnProtocol } from './types';

export type Check<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Check<T> => ({ ok: true, value });
const bad = (error: string): Check<never> => ({ ok: false, error });

/** Prefix of every Windows VPN profile DevBrowser creates. Only names matching `MANAGED_NAME_RE` are ever touched. */
export const PROFILE_PREFIX = 'DevBrowser - ';
export const MANAGED_NAME_RE = /^DevBrowser - [a-z0-9]{8,32}$/;

export function isManagedEntryName(name: string): boolean {
  return typeof name === 'string' && name.length <= 64 && MANAGED_NAME_RE.test(name);
}

/** Profile names are the fixed prefix plus a generated id; nothing user-chosen ever becomes part of one. */
export function makeEntryName(suffix: string): string {
  const name = `${PROFILE_PREFIX}${suffix}`;
  if (!isManagedEntryName(name)) throw new Error('Invalid profile name suffix');
  return name;
}

const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isIPv4(s: string): boolean {
  const m = IPV4_RE.exec(s);
  if (!m) return false;
  return m.slice(1).every((p) => p.length === String(Number(p)).length && Number(p) <= 255);
}

/** Hostname (letters, digits, hyphen, dots) or dotted IPv4. IPv6 literals are not accepted in v1. */
export function validateServerAddress(raw: string): Check<string> {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s.length === 0) return bad('Enter a server address.');
  if (s.length > 253) return bad('The server address is too long.');
  if (isIPv4(s)) {
    if (s === '0.0.0.0' || s.startsWith('127.') || s === '255.255.255.255') return bad('That server address is not usable.');
    return ok(s);
  }
  if (/^[\d.]+$/.test(s)) return bad('That is not a valid IPv4 address.');
  const labels = s.split('.');
  if (labels.some((l) => !LABEL_RE.test(l))) return bad('Server addresses may only contain letters, digits, hyphens and dots.');
  const last = labels[labels.length - 1] ?? '';
  if (/^\d+$/.test(last)) return bad('That is not a valid host name.');
  return ok(s.toLowerCase());
}

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Windows user name: any printable text except a double quote; cannot start with a switch character. */
export function validateUsername(raw: string): Check<string> {
  if (typeof raw !== 'string' || raw.length === 0) return bad('Enter a user name.');
  if (raw.length > 128) return bad('The user name is too long.');
  if (CONTROL_RE.test(raw) || raw.includes('"')) return bad('The user name contains characters that are not allowed.');
  if (raw !== raw.trim()) return bad('The user name cannot start or end with a space.');
  if (raw.startsWith('/') || raw.startsWith('-')) return bad('The user name cannot start with "/" or "-".');
  return ok(raw);
}

/**
 * Passwords and pre-shared keys are never trimmed or altered. They are passed to rasdial as one argv element, so the
 * only characters that cannot be carried safely are control characters and the double quote.
 */
export function validateSecret(raw: string, what: 'password' | 'pre-shared key'): Check<string> {
  if (typeof raw !== 'string' || raw.length === 0) return bad(`Enter a ${what}.`);
  if (raw.length > 256) return bad(`The ${what} is too long.`);
  if (CONTROL_RE.test(raw) || raw.includes('"')) return bad(`The ${what} contains characters that cannot be passed safely (control characters or a double quote).`);
  if (raw.startsWith('/')) return bad(`The ${what} cannot start with "/" (Windows would read it as a command switch).`);
  return ok(raw);
}

export function validateLabel(raw: string): Check<string> {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s.length === 0) return bad('Enter a name for this profile.');
  if (s.length > 60) return bad('The name is too long (60 characters at most).');
  if (CONTROL_RE.test(s)) return bad('The name contains characters that are not allowed.');
  return ok(s);
}

const PROTOCOLS: readonly VpnProtocol[] = ['l2tp', 'sstp', 'ikev2'];
const AUTHS: readonly VpnAuthMethod[] = ['mschapv2', 'chap', 'pap', 'eap'];
export const isProtocol = (s: unknown): s is VpnProtocol => typeof s === 'string' && (PROTOCOLS as readonly string[]).includes(s);
/** Windows: IKEv2 accepts only EAP (or a machine certificate); L2TP and SSTP take the password protocols. */
export function authAllowedFor(protocol: VpnProtocol, auth: VpnAuthMethod): boolean {
  return protocol === 'ikev2' ? auth === 'eap' : auth !== 'eap';
}
export const isAuthMethod = (s: unknown): s is VpnAuthMethod => typeof s === 'string' && (AUTHS as readonly string[]).includes(s);

/** The IP echo endpoint: https only, no credentials or fragment, a valid host. */
export function validateEchoUrl(raw: string): Check<string> {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s.length === 0 || s.length > 300) return bad('Enter an https address (at most 300 characters).');
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return bad('That is not a valid address.');
  }
  if (u.protocol !== 'https:') return bad('The IP check address must use https.');
  if (u.username || u.password) return bad('The address cannot contain a user name or password.');
  if (u.hash) return bad('The address cannot contain a fragment.');
  const host = validateServerAddress(u.hostname);
  if (!host.ok) return bad('The address has an invalid host name.');
  return ok(u.href);
}
