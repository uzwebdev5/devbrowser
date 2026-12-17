import { EventEmitter } from 'node:events';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRepositories, openMemoryDatabase, type Repositories } from '../../database';
import { DownloadService, type DownloadItemLike } from '../../electron/main/downloads/download-service';
import { UnsafePathError, isDangerousFile, isPathInside, resolveDownloadTarget, sanitizeFilename, validateStoredPath } from '../../electron/main/downloads/path-safety';

describe('sanitizeFilename', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['..\\..\\Windows\\system32\\evil.dll', 'evil.dll'],
    ['/abs/path/file.txt', 'file.txt'],
    ['a:b*c?.txt', 'a_b_c_.txt'],
    ['  .hidden. ', 'hidden'],
    ['', 'download'],
    ['...', 'download'],
    ['con.txt', '_con.txt'],
    ['NUL', '_NUL'],
    ['COM1.log', '_COM1.log'],
    ['file\u0000name.txt', 'file_name.txt'],
    ['evil\u202Egnp.exe', 'evilgnp.exe'],
    ['report.pdf.', 'report.pdf'],
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });
  it('bounds the length and keeps the extension', () => {
    const out = sanitizeFilename(`${'a'.repeat(400)}.tar.gz`);
    expect(out.length).toBeLessThanOrEqual(180);
    expect(out.endsWith('.gz')).toBe(true);
  });
});

describe('path containment', () => {
  it('detects traversal for posix and windows flavours', () => {
    expect(isPathInside('/home/u/Downloads', '/home/u/Downloads/a.txt', path.posix)).toBe(true);
    expect(isPathInside('/home/u/Downloads', '/home/u/Downloads/../.ssh/id', path.posix)).toBe(false);
    expect(isPathInside('/home/u/Downloads', '/home/u/Downloads2/a', path.posix)).toBe(false);
    expect(isPathInside('/home/u/Downloads', '/home/u/Downloads/..foo', path.posix)).toBe(true);
    expect(isPathInside('C:\\Users\\u\\Downloads', 'C:\\Users\\u\\Downloads\\a.txt', path.win32)).toBe(true);
    expect(isPathInside('C:\\Users\\u\\Downloads', 'C:\\Users\\u\\Downloads\\..\\Secret\\a', path.win32)).toBe(false);
    expect(isPathInside('C:\\Users\\u\\Downloads', 'D:\\Users\\u\\Downloads\\a', path.win32)).toBe(false);
    expect(isPathInside('C:\\Users\\u\\Downloads', 'c:\\users\\U\\downloads\\a', path.win32)).toBe(true);
    expect(validateStoredPath('C:\\Users\\u\\Downloads', 'c:\\users\\u\\downloads\\doc.pdf', path.win32)).toBe('c:\\users\\u\\downloads\\doc.pdf');
    expect(() => validateStoredPath('C:\\Users\\u\\Downloads', 'C:\\Windows\\system32\\x.exe', path.win32)).toThrow();
    expect(isPathInside('relative', '/x', path.posix)).toBe(false);
  });
  it('resolveDownloadTarget sanitises, suffixes collisions and stays inside the folder', () => {
    const taken = new Set(['/dl/a.txt', '/dl/a (1).txt']);
    const r = resolveDownloadTarget('/dl', '../a.txt', (p) => taken.has(p), path.posix);
    expect(r).toEqual({ filename: 'a (2).txt', savePath: '/dl/a (2).txt' });
    expect(resolveDownloadTarget('/dl', '..\\..\\x', () => false, path.posix).savePath).toBe('/dl/x');
  });
  it('validateStoredPath rejects anything outside the downloads folder', () => {
    expect(validateStoredPath('/dl', '/dl/ok.bin', path.posix)).toBe('/dl/ok.bin');
    for (const bad of ['/dl', '/dl/../etc/passwd', '/etc/passwd', 'rel/x', '/dl/a\0b', '/dl2/x']) {
      expect(() => validateStoredPath('/dl', bad, path.posix)).toThrow(UnsafePathError);
    }
  });
  it('flags executable and script extensions', () => {
    for (const f of ['a.exe', 'B.PS1', 'x.msi', 'y.js', 'z.lnk']) expect(isDangerousFile(f)).toBe(true);
    for (const f of ['a.pdf', 'b.txt', 'exe', 'archive.zip']) expect(isDangerousFile(f)).toBe(false);
  });
});

class FakeItem extends EventEmitter {
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted' = 'progressing';
  paused = false;
  received = 0;
  savePath = '';
  resumable = true;
  constructor(
    public name = 'file.bin',
    public total = 1000,
  ) {
    super();
  }
  getURL = () => 'http://localhost/file.bin';
  getFilename = () => this.name;
  getMimeType = () => 'application/octet-stream';
  getTotalBytes = () => this.total;
  getReceivedBytes = () => this.received;
  getETag = () => '';
  getLastModifiedTime = () => '';
  getState = () => this.state;
  isPaused = () => this.paused;
  canResume = () => this.resumable;
  setSavePath = (p: string) => void (this.savePath = p);
  pause = () => void (this.paused = true);
  resume = () => void (this.paused = false);
  cancel = () => {
    this.state = 'cancelled';
    this.emit('done', {}, 'cancelled');
  };
}

describe('DownloadService', () => {
  let repos: Repositories;
  let svc: DownloadService;
  let existing: Set<string>;
  let shell: { openPath: ReturnType<typeof vi.fn<(p: string) => Promise<string>>>; showItemInFolder: ReturnType<typeof vi.fn<(p: string) => void>> };
  let confirm: ReturnType<typeof vi.fn<(n: string) => Promise<boolean>>>;
  let changes: number;
  const dir = path.resolve(path.sep, 'dl');

  beforeEach(() => {
    repos = createRepositories(openMemoryDatabase());
    existing = new Set();
    shell = { openPath: vi.fn<(p: string) => Promise<string>>().mockResolvedValue(''), showItemInFolder: vi.fn<(p: string) => void>() };
    confirm = vi.fn<(n: string) => Promise<boolean>>().mockResolvedValue(true);
    changes = 0;
    svc = new DownloadService({
      repo: repos.downloads,
      getDownloadsDir: () => dir,
      exists: (p) => existing.has(p),
      ensureDir: () => {},
      shell,
      confirmOpenDangerous: confirm,
      onChange: () => void (changes += 1),
    });
  });
  const start = (item: FakeItem, persistent = true) => svc.handleWillDownload(item as unknown as DownloadItemLike, { persistent });

  it('assigns a safe save path synchronously and persists progress through completion', () => {
    const item = new FakeItem('../../evil.txt');
    start(item);
    expect(item.savePath).toBe(path.join(dir, 'evil.txt'));
    const [d] = svc.list();
    expect(d).toMatchObject({ state: 'in_progress', filename: 'evil.txt', canPause: true });
    item.received = 500;
    item.emit('updated', {}, 'progressing');
    expect(svc.summary()).toMatchObject({ active: 1, progress: 0.5 });
    item.received = 1000;
    item.state = 'completed';
    existing.add(item.savePath);
    item.emit('done', {}, 'completed');
    expect(repos.downloads.list(5)[0]).toMatchObject({ state: 'completed', receivedBytes: 1000 });
    expect(svc.summary()).toMatchObject({ active: 0, completedUnseen: 1 });
    expect(svc.list()[0]).toMatchObject({ fileMissing: false, canPause: false });
    expect(changes).toBeGreaterThan(0);
    svc.markSeen();
    expect(svc.summary().completedUnseen).toBe(0);
  });

  it('pauses, resumes (when supported) and cancels', () => {
    const item = new FakeItem();
    start(item);
    const id = svc.list()[0]?.id as string;
    svc.pause(id);
    expect(svc.list()[0]).toMatchObject({ state: 'paused', canResume: true });
    svc.resume(id);
    expect(svc.list()[0]?.state).toBe('in_progress');
    item.resumable = false;
    svc.pause(id);
    expect(svc.list()[0]?.canResume).toBe(false);
    expect(() => svc.resume(id)).toThrow(/cannot be resumed/);
    svc.cancel(id);
    expect(repos.downloads.get(id)?.state).toBe('cancelled');
    expect(() => svc.pause(id)).toThrow();
  });

  it('records interruptions and never stores incognito downloads', () => {
    const a = new FakeItem('a.bin');
    start(a);
    a.emit('updated', {}, 'interrupted');
    expect(svc.list()[0]?.state).toBe('interrupted');
    const inc = new FakeItem('secret.bin');
    start(inc, false);
    expect(svc.list().some((x) => x.filename === 'secret.bin')).toBe(true);
    expect(repos.downloads.list(10).some((x) => x.filename === 'secret.bin')).toBe(false);
    inc.state = 'completed';
    inc.emit('done', {}, 'completed');
    expect(repos.downloads.list(10).some((x) => x.filename === 'secret.bin')).toBe(false);
  });

  it('open / show-in-folder validate the path and confirm executables', async () => {
    const ok = new FakeItem('doc.pdf');
    start(ok);
    ok.state = 'completed';
    existing.add(ok.savePath);
    ok.emit('done', {}, 'completed');
    const exe = new FakeItem('setup.exe');
    start(exe);
    exe.state = 'completed';
    existing.add(exe.savePath);
    exe.emit('done', {}, 'completed');
    const all = svc.list();
    const exeDto = all.find((x) => x.filename === 'setup.exe');
    const okDto = all.find((x) => x.filename === 'doc.pdf');
    await svc.openFile(okDto?.id as string);
    expect(shell.openPath).toHaveBeenCalledWith(path.join(dir, 'doc.pdf'));
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(false);
    await svc.openFile(exeDto?.id as string);
    expect(confirm).toHaveBeenCalledWith('setup.exe');
    expect(shell.openPath).toHaveBeenCalledTimes(1);
    await svc.showInFolder(okDto?.id as string);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(dir, 'doc.pdf'));
  });

  it('refuses to open a tampered record pointing outside the downloads folder', async () => {
    const rec = repos.downloads.insert(
      { url: 'http://x/', referrer: null, filename: 'passwd', savePath: path.join(path.sep, 'etc', 'passwd'), mimeType: null, totalBytes: null, receivedBytes: 0, state: 'completed', canResume: false, error: null, etag: null, lastModified: null, startedAt: 1 },
      null,
    );
    await expect(svc.openFile(rec.id)).rejects.toThrow(/outside the downloads folder/);
    await expect(svc.showInFolder(rec.id)).rejects.toThrow();
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    await expect(svc.openFile('missing-id')).rejects.toThrow();
  });

  it('marks completed downloads whose file vanished, and reconciles stale rows on start', () => {
    const item = new FakeItem('gone.txt');
    start(item);
    item.state = 'completed';
    item.emit('done', {}, 'completed');
    expect(svc.list()[0]?.fileMissing).toBe(true);
    repos.downloads.insert({ url: 'http://x/', referrer: null, filename: 'p', savePath: '/dl/p', mimeType: null, totalBytes: null, receivedBytes: 0, state: 'in_progress', canResume: false, error: null, etag: null, lastModified: null, startedAt: 5 }, null);
    svc.reconcileOnStart();
    expect(svc.list().filter((d) => d.state === 'in_progress')).toHaveLength(0);
  });

  it('removes entries and clears finished ones without touching active downloads', () => {
    const done = new FakeItem('d.txt');
    start(done);
    done.state = 'completed';
    done.emit('done', {}, 'completed');
    const active = new FakeItem('act.txt');
    start(active);
    const ids = svc.list();
    expect(() => svc.remove(ids.find((x) => x.filename === 'act.txt')?.id as string)).toThrow();
    svc.clearFinished();
    expect(svc.list().map((x) => x.filename)).toEqual(['act.txt']);
  });
});
