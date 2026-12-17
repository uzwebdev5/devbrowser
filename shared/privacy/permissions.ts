import { exactOrigin } from './origin';

/** Permissions DevBrowser manages. Everything else Electron can ask for is denied outright. */
export const PERMISSION_KINDS = ['camera', 'microphone', 'geolocation', 'notifications', 'popups', 'clipboard-read', 'clipboard-write'] as const;
export type PermissionKind = (typeof PERMISSION_KINDS)[number];

export const PERMISSION_LABELS: Record<PermissionKind, string> = {
  camera: 'Use your camera',
  microphone: 'Use your microphone',
  geolocation: 'Know your location',
  notifications: 'Show notifications',
  popups: 'Open pop-up windows',
  'clipboard-read': 'See text and images you copied',
  'clipboard-write': 'Write to your clipboard',
};

export type PermissionSetting = 'allow' | 'deny';
/** What applies when nothing is stored: `ask` shows the prompt, `allow`/`deny` apply silently. */
export type PermissionDefault = 'ask' | 'allow' | 'deny';

/**
 * Defaults for origins without a stored decision.
 *  - camera, microphone, geolocation, notifications, clipboard-read: ask (prompt UI).
 *  - clipboard-write: the "sanitized write" Electron exposes is plain text/image writes after a user gesture
 *    (what every site can do in any browser), so it is allowed by default; a stored `deny` still blocks it.
 *  - popups: window.open is allowed only right after a user gesture (see popup-policy); 'ask' here means
 *    "gesture-less pop-ups are blocked and the user can allow the site".
 */
export const PERMISSION_DEFAULTS: Record<PermissionKind, PermissionDefault> = {
  camera: 'ask',
  microphone: 'ask',
  geolocation: 'ask',
  notifications: 'ask',
  popups: 'ask',
  'clipboard-read': 'ask',
  'clipboard-write': 'allow',
};

export type ElectronMediaType = 'video' | 'audio' | 'unknown';

/** Electron permission names that are granted to http(s) pages without asking (approved decision 6). */
export const ALWAYS_ALLOWED = new Set(['fullscreen']);

export type MappedPermission = { kind: 'managed'; kinds: PermissionKind[] } | { kind: 'always' } | { kind: 'deny' };

/**
 * Maps an Electron permission name (+ media types for `media`) to managed kinds.
 * Unknown / unsupported names (midi, hid, usb, serial, display-capture, openExternal, ...) map to `deny`.
 */
export function mapElectronPermission(permission: string, mediaTypes?: readonly (ElectronMediaType | string)[]): MappedPermission {
  if (ALWAYS_ALLOWED.has(permission)) return { kind: 'always' };
  switch (permission) {
    case 'geolocation':
    case 'geolocation-approximate':
      return { kind: 'managed', kinds: ['geolocation'] };
    case 'notifications':
      return { kind: 'managed', kinds: ['notifications'] };
    case 'clipboard-read':
    case 'deprecated-sync-clipboard-read':
      return { kind: 'managed', kinds: ['clipboard-read'] };
    case 'clipboard-sanitized-write':
      return { kind: 'managed', kinds: ['clipboard-write'] };
    case 'media': {
      const kinds: PermissionKind[] = [];
      for (const t of mediaTypes ?? []) {
        if (t === 'video' && !kinds.includes('camera')) kinds.push('camera');
        if (t === 'audio' && !kinds.includes('microphone')) kinds.push('microphone');
      }
      // A `media` request that names no (known) media type is treated as camera + microphone: the strictest reading.
      return { kind: 'managed', kinds: kinds.length > 0 ? kinds : ['camera', 'microphone'] };
    }
    default:
      return { kind: 'deny' };
  }
}

export function isPermissionKind(v: string): v is PermissionKind {
  return (PERMISSION_KINDS as readonly string[]).includes(v);
}

/**
 * Pure decision for one origin and kinds, given the stored decisions.
 *  - any stored `deny` -> deny; all stored `allow` -> allow; otherwise ask for the undecided ones.
 */
export type Verdict = { result: 'allow' } | { result: 'deny' } | { result: 'ask'; kinds: PermissionKind[] };

export function evaluate(stored: (kind: PermissionKind) => PermissionSetting | undefined, kinds: readonly PermissionKind[]): Verdict {
  const undecided: PermissionKind[] = [];
  for (const k of kinds) {
    const s = stored(k);
    const eff: PermissionDefault = s ?? PERMISSION_DEFAULTS[k];
    if (eff === 'deny') return { result: 'deny' };
    if (eff === 'ask') undecided.push(k);
  }
  return undecided.length > 0 ? { result: 'ask', kinds: undecided } : { result: 'allow' };
}

/** The origin a permission request is keyed by; null (=> deny) unless it is a valid http(s) origin. */
export function requestOrigin(requestingUrl: string | undefined, securityOrigin?: string): string | null {
  const fromUrl = exactOrigin(requestingUrl);
  if (!fromUrl) return null;
  // For `media` the securityOrigin must agree with the requesting URL when given.
  if (securityOrigin !== undefined && securityOrigin !== '' && exactOrigin(securityOrigin) !== fromUrl) return null;
  return fromUrl;
}
