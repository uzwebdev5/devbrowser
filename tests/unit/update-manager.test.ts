import { describe, expect, it, vi } from 'vitest';
import { UpdateManager, isNewer, type UpdaterLike } from '../../electron/main/updates/update-manager';
import { classifyUpdateError, updateHeadline } from '../../shared/updates/types';

type Handlers = { 'download-progress'?: (p: { percent: number }) => void; 'update-downloaded'?: (i: { version: string }) => void; error?: (e: Error) => void };

function fakeUpdater(over: Partial<{ check: () => Promise<{ updateInfo: { version: string } } | null>; download: () => Promise<unknown> }> = {}) {
  const handlers: Handlers = {};
  const u = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    allowDowngrade: true,
    checkForUpdates: vi.fn(over.check ?? (async () => null)),
    downloadUpdate: vi.fn(over.download ?? (async () => handlers['update-downloaded']?.({ version: '1.1.0' }))),
    quitAndInstall: vi.fn(),
    on: (ev: keyof Handlers, cb: never) => {
      (handlers as Record<string, unknown>)[ev] = cb;
      return u;
    },
  } as unknown as UpdaterLike & { checkForUpdates: ReturnType<typeof vi.fn>; downloadUpdate: ReturnType<typeof vi.fn>; quitAndInstall: ReturnType<typeof vi.fn> };
  return { u, handlers };
}

function make(opts: { packaged?: boolean; updater?: ReturnType<typeof fakeUpdater>; auto?: boolean } = {}) {
  const f = opts.updater ?? fakeUpdater();
  const downloaded: string[] = [];
  const logs: string[] = [];
  let auto = opts.auto ?? true;
  const m = new UpdateManager({
    packaged: opts.packaged ?? true,
    currentVersion: '1.0.0',
    loadUpdater: async () => f.u,
    getAutoCheck: () => auto,
    onDownloaded: (v) => downloaded.push(v),
    log: (s) => logs.push(s),
    now: () => 1234,
  });
  return { m, f, downloaded, logs, setAuto: (v: boolean) => (auto = v) };
}

describe('UpdateManager', () => {
  it('is disabled in development and never loads the updater', async () => {
    const loader = vi.fn();
    const m = new UpdateManager({ packaged: false, currentVersion: '1.0.0', loadUpdater: loader as never, getAutoCheck: () => true });
    expect(m.state().phase).toBe('disabled');
    expect(updateHeadline(m.state())).toMatch(/disabled in development/i);
    await m.check(true);
    await m.download();
    expect(m.install()).toBe(false);
    m.start();
    expect(loader).not.toHaveBeenCalled();
  });

  it('configures the updater to never download or install by itself', async () => {
    const t = make();
    await t.m.check(true);
    expect(t.f.u.autoDownload).toBe(false);
    expect(t.f.u.autoInstallOnAppQuit).toBe(false);
    expect(t.f.u.allowPrerelease).toBe(false);
    expect(t.f.u.allowDowngrade).toBe(false);
  });

  it('reports up to date when the feed has the same or an older version', async () => {
    const t = make({ updater: fakeUpdater({ check: async () => ({ updateInfo: { version: '1.0.0' } }) }) });
    expect((await t.m.check(true)).phase).toBe('up-to-date');
    expect(t.m.state().lastCheckedAt).toBe(1234);
  });

  it('treats a repository without releases as "no-releases", not as an error', async () => {
    for (const msg of ['No published versions on GitHub', 'Cannot find latest.yml in the latest release artifacts (https://x/latest.yml): HttpError: 404', 'HttpError: 404 Not Found']) {
      const t = make({ updater: fakeUpdater({ check: async () => Promise.reject(new Error(msg)) }) });
      const s = await t.m.check(false);
      expect(s.phase, msg).toBe('no-releases');
      expect(s.message).toBeNull();
    }
  });

  it('offers a newer version but waits for consent before downloading', async () => {
    const t = make({ updater: fakeUpdater({ check: async () => ({ updateInfo: { version: '1.1.0' } }) }) });
    const s = await t.m.check(false);
    expect(s).toMatchObject({ phase: 'available', version: '1.1.0' });
    expect(t.f.u.downloadUpdate).not.toHaveBeenCalled();
    expect(t.m.install()).toBe(false);
  });

  it('downloads only on request, then installs only on request', async () => {
    const t = make({ updater: fakeUpdater({ check: async () => ({ updateInfo: { version: '1.1.0' } }) }) });
    await t.m.check(true);
    const s = await t.m.download();
    expect(s.phase).toBe('downloaded');
    expect(t.downloaded).toEqual(['1.1.0']);
    expect(t.f.u.quitAndInstall).not.toHaveBeenCalled();
    expect(t.m.install()).toBe(true);
    expect(t.f.u.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('ignores a download request when nothing is available', async () => {
    const t = make();
    await t.m.download();
    expect(t.f.u.downloadUpdate).not.toHaveBeenCalled();
  });

  it('tracks download progress', async () => {
    let release!: () => void;
    const f = fakeUpdater({ check: async () => ({ updateInfo: { version: '2.0.0' } }), download: () => new Promise((r) => (release = () => r(null))) });
    const t = make({ updater: f });
    await t.m.check(true);
    const p = t.m.download();
    await Promise.resolve();
    await Promise.resolve();
    f.handlers['download-progress']?.({ percent: 41.6 });
    expect(t.m.state()).toMatchObject({ phase: 'downloading', percent: 42 });
    release();
    await p;
    expect(t.m.state().phase).toBe('downloaded');
  });

  it('shows manual-check failures but keeps automatic ones quiet', async () => {
    const t = make({ updater: fakeUpdater({ check: async () => Promise.reject(new Error('getaddrinfo ENOTFOUND github.com')) }) });
    const quiet = await t.m.check(false);
    expect(quiet.phase).toBe('idle');
    const loud = await t.m.check(true);
    expect(loud.phase).toBe('error');
    expect(loud.message).toMatch(/internet connection/);
    expect(loud.message).not.toMatch(/github|ENOTFOUND/);
  });

  it('reports a failed download as an error and allows retry from a fresh check', async () => {
    const f = fakeUpdater({ check: async () => ({ updateInfo: { version: '1.1.0' } }), download: async () => Promise.reject(new Error('sha512 checksum mismatch')) });
    const t = make({ updater: f });
    await t.m.check(true);
    const s = await t.m.download();
    expect(s.phase).toBe('error');
    expect(s.message).toMatch(/integrity/);
    expect(t.m.install()).toBe(false);
  });

  it('does not run two checks at once', async () => {
    let n = 0;
    const f = fakeUpdater({ check: async () => (n++, null) });
    const t = make({ updater: f });
    await Promise.all([t.m.check(true), t.m.check(true)]);
    expect(n).toBe(1);
  });

  it('schedules a delayed startup check and a periodic one, and respects the auto-check switch', async () => {
    const timeouts: Array<() => void> = [];
    const intervals: Array<() => void> = [];
    const f = fakeUpdater();
    let auto = true;
    const m = new UpdateManager({
      packaged: true,
      currentVersion: '1.0.0',
      loadUpdater: async () => f.u,
      getAutoCheck: () => auto,
      setTimeoutFn: (fn) => timeouts.push(fn),
      setIntervalFn: (fn) => intervals.push(fn),
      startupDelayMs: 60_000,
    });
    m.start();
    expect(f.u.checkForUpdates).not.toHaveBeenCalled();
    timeouts[0]!();
    await vi.waitFor(() => expect(f.u.checkForUpdates).toHaveBeenCalledTimes(1));
    auto = false;
    intervals[0]!();
    await Promise.resolve();
    expect(f.u.checkForUpdates).toHaveBeenCalledTimes(1);
    auto = true;
    intervals[0]!();
    await vi.waitFor(() => expect(f.u.checkForUpdates).toHaveBeenCalledTimes(2));
  });
});

describe('helpers', () => {
  it('compares versions numerically', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('0.9.0', '1.0.0')).toBe(false);
    expect(isNewer('1.0.1', '1.0')).toBe(true);
  });
  it('classifies updater errors without leaking raw text', () => {
    expect(classifyUpdateError(new Error('HttpError: 404 https://github.com/x')).phase).toBe('no-releases');
    expect(classifyUpdateError(new Error('rate limit exceeded 403')).message).toMatch(/rate limit/);
    expect(classifyUpdateError('weird').phase).toBe('error');
    expect(classifyUpdateError(undefined).message).toBe('The update check failed. Try again later.');
  });
});
