import { classifyUpdateError, type UpdatePhase, type UpdateStateDto } from '../../../shared/updates/types';

/** The part of electron-updater's AppUpdater the manager uses (a fake in tests). */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<{ updateInfo: { version: string } } | null | undefined>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', cb: (p: { percent: number }) => void): unknown;
  on(event: 'update-downloaded', cb: (i: { version: string }) => void): unknown;
  on(event: 'error', cb: (e: Error) => void): unknown;
}

export interface UpdateManagerDeps {
  /** True only for an installed (packaged) build; development shows "updates are disabled". */
  packaged: boolean;
  currentVersion: string;
  /** Lazily creates the updater (electron-updater is loaded only in packaged builds). */
  loadUpdater: () => Promise<UpdaterLike>;
  getAutoCheck: () => boolean;
  setLastChecked?: (ts: number) => void;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearTimerFn?: (t: unknown) => void;
  /** Delay before the first automatic check after start. */
  startupDelayMs?: number;
  /** Repeat interval (default 6 hours). */
  intervalMs?: number;
  /** Called when a downloaded update is ready, so the app can show the "Restart to update" prompt. */
  onDownloaded?: (version: string) => void;
  log?: (m: string) => void;
}

export const DEFAULT_STARTUP_DELAY_MS = 60_000;
export const DEFAULT_INTERVAL_MS = 6 * 60 * 60_000;

/**
 * Update Manager. Rules (SECURITY.md section 11):
 *  - works only in packaged builds; checks are silent in the background (no popups, errors only recorded);
 *  - nothing is downloaded until the user asks (`download()`), and nothing is installed until the user chooses
 *    "Restart to update" (`install()`); `autoInstallOnAppQuit` stays off so an update never installs by surprise;
 *  - a repository with no release is the state `no-releases`, not an error.
 */
export class UpdateManager {
  private phase: UpdatePhase;
  private version: string | null = null;
  private percent: number | null = null;
  private message: string | null = null;
  private lastCheckedAt: number | null = null;
  private updater: UpdaterLike | null = null;
  private listeners = new Set<() => void>();
  private timers: unknown[] = [];
  private busy = false;

  constructor(private readonly d: UpdateManagerDeps) {
    this.phase = d.packaged ? 'idle' : 'disabled';
    if (!d.packaged) this.message = 'Updates are disabled in development builds. Install a packaged DevBrowser to receive updates.';
  }

  state(): UpdateStateDto {
    return {
      phase: this.phase,
      version: this.version,
      percent: this.percent,
      message: this.message,
      lastCheckedAt: this.lastCheckedAt,
      autoCheck: this.d.getAutoCheck(),
      currentVersion: this.d.currentVersion,
    };
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Schedules the delayed startup check and the periodic one. A no-op when unpackaged. */
  start(): void {
    if (!this.d.packaged) return;
    const st = this.d.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    const si = this.d.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
    const auto = (): void => {
      if (this.d.getAutoCheck()) void this.check(false);
    };
    this.timers.push(st(auto, this.d.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS));
    this.timers.push(si(auto, this.d.intervalMs ?? DEFAULT_INTERVAL_MS));
  }

  stop(): void {
    const clear = this.d.clearTimerFn ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    for (const t of this.timers) clear(t);
    this.timers = [];
  }

  /** `manual` = the user pressed "Check for updates": failures are shown; automatic ones stay quiet. */
  async check(manual: boolean): Promise<UpdateStateDto> {
    if (!this.d.packaged) return this.state();
    if (this.busy || this.phase === 'downloading' || this.phase === 'downloaded') return this.state();
    this.busy = true;
    const before = this.snapshot();
    this.set('checking');
    try {
      const u = await this.getUpdater();
      const res = await u.checkForUpdates();
      const offered = res?.updateInfo?.version;
      if (offered && offered !== this.d.currentVersion && isNewer(offered, this.d.currentVersion)) {
        this.version = offered;
        this.set('available');
      } else {
        this.version = null;
        this.set('up-to-date');
      }
    } catch (err) {
      const c = classifyUpdateError(err);
      this.d.log?.(`[updates] check failed (${c.phase}): ${err instanceof Error ? err.message.split('\n')[0] : 'unknown'}`);
      if (c.phase === 'no-releases') {
        this.set('no-releases');
      } else if (manual) {
        this.message = c.message;
        this.set('error');
      } else {
        // Background failure: do not alarm the user; keep the previous display.
        this.restore(before);
      }
    } finally {
      this.lastCheckedAt = (this.d.now ?? Date.now)();
      this.d.setLastChecked?.(this.lastCheckedAt);
      this.busy = false;
      this.emit();
    }
    return this.state();
  }

  /** User consent given: download the offered update in the background. */
  async download(): Promise<UpdateStateDto> {
    if (this.phase !== 'available' || this.busy) return this.state();
    this.busy = true;
    this.percent = 0;
    this.set('downloading');
    try {
      const u = await this.getUpdater();
      await u.downloadUpdate();
      // `update-downloaded` normally fired already; make the end state certain.
      if ((this.phase as UpdatePhase) === 'downloading') this.markDownloaded();
    } catch (err) {
      const c = classifyUpdateError(err);
      this.d.log?.(`[updates] download failed: ${err instanceof Error ? err.message.split('\n')[0] : 'unknown'}`);
      this.percent = null;
      this.message = c.message ?? 'The update could not be downloaded.';
      this.set('error');
    } finally {
      this.busy = false;
    }
    return this.state();
  }

  /** "Restart to update": only after a completed download. Returns false when there is nothing to install. */
  install(): boolean {
    if (this.phase !== 'downloaded' || !this.updater) return false;
    this.updater.quitAndInstall(false, true);
    return true;
  }

  private async getUpdater(): Promise<UpdaterLike> {
    if (this.updater) return this.updater;
    const u = await this.d.loadUpdater();
    u.autoDownload = false;
    u.autoInstallOnAppQuit = false;
    u.allowPrerelease = false;
    u.allowDowngrade = false;
    u.on('download-progress', (p) => {
      this.percent = Math.max(0, Math.min(100, Math.round(p.percent)));
      this.emit();
    });
    u.on('update-downloaded', (i) => {
      this.version = i.version;
      this.markDownloaded();
    });
    u.on('error', (e) => this.d.log?.(`[updates] updater error: ${e.message.split('\n')[0]}`));
    this.updater = u;
    return u;
  }

  private markDownloaded(): void {
    if (this.phase === 'downloaded') return;
    this.percent = 100;
    this.set('downloaded');
    if (this.version) this.d.onDownloaded?.(this.version);
  }

  private snapshot(): { phase: UpdatePhase; version: string | null; message: string | null } {
    return { phase: this.phase, version: this.version, message: this.message };
  }

  private restore(s: { phase: UpdatePhase; version: string | null; message: string | null }): void {
    this.phase = s.phase === 'checking' ? 'idle' : s.phase;
    this.version = s.version;
    this.message = s.message;
  }

  private set(phase: UpdatePhase): void {
    this.phase = phase;
    if (phase !== 'error' && phase !== 'disabled') this.message = null;
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

/** Numeric compare of dotted versions (ignores pre-release tags: those are never offered, allowPrerelease is off). */
export function isNewer(offered: string, current: string): boolean {
  const a = offered.split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const b = current.split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}
