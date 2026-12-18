/** DevBrowser update state shown on devbrowser://settings/about. Plain data, no Electron types. */
export type UpdatePhase =
  | 'disabled' // development / unpackaged run: updates are off
  | 'idle' // never checked this run
  | 'checking'
  | 'up-to-date'
  | 'no-releases' // the GitHub repository has no release (yet); NOT an error
  | 'available' // found, nothing downloaded: waits for the user's consent
  | 'downloading'
  | 'downloaded' // ready: "Restart to update"
  | 'error';

export interface UpdateStateDto {
  phase: UpdatePhase;
  /** Version offered (available, downloading, downloaded). */
  version: string | null;
  /** 0-100 while downloading. */
  percent: number | null;
  /** User-safe message for `error` and `disabled`. */
  message: string | null;
  /** Epoch ms of the last completed check (any outcome), or null. */
  lastCheckedAt: number | null;
  autoCheck: boolean;
  /** Version currently running. */
  currentVersion: string;
}

export interface AboutInfoDto {
  name: string;
  version: string;
  electron: string;
  chromium: string;
  node: string;
  v8: string;
  platform: string;
  arch: string;
  packaged: boolean;
  /** Folder that holds LICENSE.electron.txt and LICENSES.chromium.html in an installed build; null in development. */
  licensesAvailable: boolean;
  updates: UpdateStateDto;
}

/**
 * Maps an electron-updater failure to a phase. A repository without any release (404, "No published versions", missing
 * latest.yml) means "no releases yet" and must never look like an error on every start. Everything else is an error with
 * a short, user-safe message (never the raw stack or URL).
 */
export function classifyUpdateError(raw: unknown): { phase: 'no-releases' | 'error'; message: string | null } {
  const text = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '';
  const m = text.toLowerCase();
  if (
    m.includes('no published versions') ||
    m.includes('cannot find latest') ||
    m.includes('cannot find channel') ||
    m.includes('unable to find latest version') ||
    /\b404\b/.test(m)
  ) {
    return { phase: 'no-releases', message: null };
  }
  if (/enotfound|econnrefused|econnreset|etimedout|eai_again|net::err_(internet_disconnected|name_not_resolved|connection|timed_out|network)/i.test(text)) {
    return { phase: 'error', message: 'Could not reach the update server. Check your internet connection and try again.' };
  }
  if (m.includes('sha512') || m.includes('checksum') || m.includes('signature')) {
    return { phase: 'error', message: 'The downloaded update failed its integrity check and was discarded.' };
  }
  if (/\b403\b|\b429\b|rate limit/i.test(text)) {
    return { phase: 'error', message: 'The update server refused the request (rate limit). Try again later.' };
  }
  return { phase: 'error', message: 'The update check failed. Try again later.' };
}

export interface TabsSettingsDto {
  discardEnabled: boolean;
  discardMinutes: number;
}

/** One-line status for the About page. */
export function updateHeadline(s: UpdateStateDto): string {
  switch (s.phase) {
    case 'disabled':
      return 'Updates are disabled in development builds.';
    case 'idle':
      return 'Updates have not been checked yet.';
    case 'checking':
      return 'Checking for updates...';
    case 'up-to-date':
      return `DevBrowser ${s.currentVersion} is up to date.`;
    case 'no-releases':
      return 'No releases found: there is nothing to update to yet. This is normal until the first release is published.';
    case 'available':
      return `DevBrowser ${s.version ?? ''} is available.`;
    case 'downloading':
      return `Downloading DevBrowser ${s.version ?? ''}${s.percent !== null ? ` (${s.percent}%)` : ''}...`;
    case 'downloaded':
      return `DevBrowser ${s.version ?? ''} is downloaded and ready to install.`;
    case 'error':
      return s.message ?? 'The update check failed.';
  }
}
