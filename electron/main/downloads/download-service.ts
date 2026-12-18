import { basename, dirname } from 'node:path';
import type { DownloadRepository } from '../../../database/repositories';
import { AppError } from '../../../database/errors';
import { newId } from '../../../database/ids';
import { DEFAULT_WORKSPACE_ID, type DownloadRecord, type DownloadState } from '../../../shared/data/types';
import type { DownloadDto, DownloadsSummary } from '../../../shared/downloads/types';
import { UnsafePathError, isDangerousFile, resolveDownloadTarget, validateStoredPath } from './path-safety';

/** The subset of Electron's DownloadItem the service uses (lets tests drive it without Electron). */
export interface DownloadItemLike {
  getURL(): string;
  getFilename(): string;
  getMimeType(): string;
  getTotalBytes(): number;
  getReceivedBytes(): number;
  getETag(): string;
  getLastModifiedTime(): string;
  getState(): 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  isPaused(): boolean;
  canResume(): boolean;
  setSavePath(path: string): void;
  /** Path chosen in the native Save As dialog (empty until chosen). Only used in "ask where to save" mode. */
  getSavePath?(): string;
  setSaveDialogOptions?(options: { defaultPath?: string; title?: string }): void;
  pause(): void;
  resume(): void;
  cancel(): void;
  on(event: 'updated', listener: (e: unknown, state: 'progressing' | 'interrupted') => void): unknown;
  on(event: 'done', listener: (e: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown;
}

export interface DownloadDeps {
  repo: DownloadRepository;
  getDownloadsDir(): string;
  exists(path: string): boolean;
  ensureDir(path: string): void;
  shell: {
    openPath(path: string): Promise<string>;
    showItemInFolder(path: string): void;
  };
  confirmOpenDangerous(filename: string): Promise<boolean>;
  now?: () => number;
  /** Called (throttled) whenever a download changes. */
  onChange?: () => void;
  /** "Ask where to save each download" setting (default off: save straight into the downloads folder). */
  askWhere?: () => boolean;
  /** Id of the workspace new downloads are attributed to (default: the seeded one). */
  workspaceId?: () => string;
}

const DB_WRITE_INTERVAL_MS = 2000;
const EMIT_INTERVAL_MS = 250;

interface Live {
  record: DownloadRecord;
  item: DownloadItemLike;
  persistent: boolean;
  lastWrite: number;
}

export class DownloadService {
  private readonly live = new Map<string, Live>();
  /** Records of non-persistent (incognito) sessions: never written to the database, gone on restart. */
  private readonly memoryOnly = new Map<string, DownloadRecord>();
  private lastEmit = 0;
  private emitTimer: NodeJS.Timeout | null = null;
  private completedUnseen = 0;
  /** Paths picked by the user in the native Save As dialog during this run (may lie outside the downloads folder). */
  private readonly userChosen = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly d: DownloadDeps) {
    this.now = d.now ?? Date.now;
  }

  /** After a restart, nothing can still be downloading: stale rows become `interrupted`. */
  reconcileOnStart(): void {
    this.d.repo.markStaleInterrupted();
  }

  /**
   * Entry point for `session.on('will-download')`. `persistent` is false for incognito sessions: those
   * downloads work but leave no database row.
   */
  handleWillDownload(item: DownloadItemLike, opts: { persistent: boolean; referrer?: string | null }): void {
    const dir = this.d.getDownloadsDir();
    const started = this.now();
    let target: { filename: string; savePath: string };
    try {
      this.d.ensureDir(dir);
      target = resolveDownloadTarget(dir, item.getFilename(), (p) => this.d.exists(p));
    } catch (err) {
      item.cancel();
      const msg = err instanceof UnsafePathError ? 'Unsafe download path' : 'Could not prepare downloads folder';
      this.recordFailure(item, msg, opts.persistent, started);
      return;
    }
    // "Ask where to save": do NOT set a path, so Electron shows the native Save As dialog (pre-filled with our safe
    // name). The chosen path is read back on the first update.
    const asking = (this.d.askWhere?.() ?? false) && typeof item.setSaveDialogOptions === 'function' && typeof item.getSavePath === 'function';
    if (asking) item.setSaveDialogOptions?.({ defaultPath: target.savePath, title: 'Save as' });
    else item.setSavePath(target.savePath);

    const base = {
      url: item.getURL(),
      referrer: opts.referrer ?? null,
      filename: target.filename,
      savePath: target.savePath,
      mimeType: item.getMimeType() || null,
      totalBytes: item.getTotalBytes() > 0 ? item.getTotalBytes() : null,
      receivedBytes: 0,
      state: 'in_progress' as DownloadState,
      canResume: false,
      error: null,
      etag: item.getETag() || null,
      lastModified: item.getLastModifiedTime() || null,
      startedAt: started,
    };
    const record: DownloadRecord = opts.persistent
      ? this.d.repo.insert(base, this.d.workspaceId?.() ?? DEFAULT_WORKSPACE_ID)
      : { ...base, id: newId(started), completedAt: null };
    if (!opts.persistent) this.memoryOnly.set(record.id, record);
    const entry: Live = { record, item, persistent: opts.persistent, lastWrite: started };
    this.live.set(record.id, entry);

    const adoptChosenPath = (): void => {
      if (!asking) return;
      const chosen = item.getSavePath?.() ?? '';
      if (chosen && chosen !== entry.record.savePath) {
        entry.record.savePath = chosen;
        entry.record.filename = basename(chosen);
        this.userChosen.add(chosen);
        this.persist(entry, true);
      }
    };
    item.on('updated', (_e, state) => {
      adoptChosenPath();
      const r = entry.record;
      r.receivedBytes = item.getReceivedBytes();
      const total = item.getTotalBytes();
      r.totalBytes = total > 0 ? total : r.totalBytes;
      r.canResume = item.canResume();
      const next: DownloadState = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'in_progress';
      const changed = next !== r.state;
      r.state = next;
      this.persist(entry, changed);
      this.emit(changed);
    });
    item.on('done', (_e, state) => {
      adoptChosenPath();
      const r = entry.record;
      r.receivedBytes = item.getReceivedBytes();
      r.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
      r.canResume = false;
      r.completedAt = state === 'completed' ? this.now() : null;
      if (state === 'interrupted') r.error = 'Download interrupted';
      if (state === 'completed') this.completedUnseen += 1;
      this.persist(entry, true);
      this.live.delete(r.id);
      this.emit(true);
    });
    this.emit(true);
  }

  private recordFailure(item: DownloadItemLike, error: string, persistent: boolean, startedAt: number): void {
    const failed = {
      url: item.getURL(),
      referrer: null,
      filename: 'download',
      savePath: this.d.getDownloadsDir(),
      mimeType: null,
      totalBytes: null,
      receivedBytes: 0,
      state: 'failed' as DownloadState,
      canResume: false,
      error,
      etag: null,
      lastModified: null,
      startedAt,
    };
    if (persistent) this.d.repo.insert(failed, this.d.workspaceId?.() ?? DEFAULT_WORKSPACE_ID);
    else this.memoryOnly.set(newId(startedAt), { ...failed, id: newId(startedAt), completedAt: null });
    this.emit(true);
  }

  private persist(entry: Live, force: boolean): void {
    if (!entry.persistent) return;
    const t = this.now();
    if (!force && t - entry.lastWrite < DB_WRITE_INTERVAL_MS) return;
    entry.lastWrite = t;
    const r = entry.record;
    this.d.repo.update(r.id, {
      receivedBytes: r.receivedBytes,
      totalBytes: r.totalBytes,
      state: r.state,
      canResume: r.canResume,
      error: r.error,
      completedAt: r.completedAt,
      savePath: r.savePath,
      filename: r.filename,
    });
  }

  // ---------- queries ----------
  private records(): DownloadRecord[] {
    const fromDb = this.d.repo.list(500).map((r) => this.live.get(r.id)?.record ?? r);
    const mem = [...this.memoryOnly.values()];
    return [...mem, ...fromDb].sort((a, b) => b.startedAt - a.startedAt);
  }

  private find(id: string): DownloadRecord | undefined {
    return this.live.get(id)?.record ?? this.memoryOnly.get(id) ?? this.d.repo.get(id);
  }

  list(): DownloadDto[] {
    return this.records().map((r) => this.toDto(r));
  }

  toDto(r: DownloadRecord): DownloadDto {
    const live = this.live.get(r.id);
    return {
      id: r.id,
      url: r.url,
      filename: r.filename,
      savePath: r.savePath,
      mimeType: r.mimeType,
      totalBytes: r.totalBytes,
      receivedBytes: r.receivedBytes,
      state: r.state,
      canPause: !!live && r.state === 'in_progress',
      canResume: !!live && r.state === 'paused' && r.canResume,
      error: r.error,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      fileMissing: r.state === 'completed' && !this.d.exists(r.savePath),
    };
  }

  summary(): DownloadsSummary {
    const active = [...this.live.values()].map((l) => l.record);
    const sized = active.filter((r) => r.totalBytes);
    const total = sized.reduce((n, r) => n + (r.totalBytes ?? 0), 0);
    const got = sized.reduce((n, r) => n + r.receivedBytes, 0);
    return { active: active.length, progress: total > 0 ? Math.min(1, got / total) : null, completedUnseen: this.completedUnseen };
  }

  markSeen(): void {
    if (this.completedUnseen === 0) return;
    this.completedUnseen = 0;
    this.emit(true);
  }

  // ---------- actions (addressed by id; paths are never taken from callers) ----------
  pause(id: string): void {
    const l = this.live.get(id);
    if (!l) throw new AppError('NOT_FOUND', 'Download is not active');
    if (l.record.state !== 'in_progress') return;
    l.item.pause();
    l.record.state = 'paused';
    l.record.canResume = l.item.canResume();
    this.persist(l, true);
    this.emit(true);
  }

  resume(id: string): void {
    const l = this.live.get(id);
    if (!l) throw new AppError('NOT_FOUND', 'Download is not active');
    if (l.record.state !== 'paused') return;
    if (!l.item.canResume()) throw new AppError('INVALID', 'This download cannot be resumed');
    l.item.resume();
    l.record.state = 'in_progress';
    this.persist(l, true);
    this.emit(true);
  }

  cancel(id: string): void {
    const l = this.live.get(id);
    if (!l) throw new AppError('NOT_FOUND', 'Download is not active');
    l.item.cancel(); // 'done' fires with state cancelled and finalises the record
  }

  /** Removes the history entry only; the file on disk is never deleted. */
  remove(id: string): void {
    if (this.live.has(id)) throw new AppError('INVALID', 'Cancel the download first');
    this.memoryOnly.delete(id);
    this.d.repo.delete(id);
    this.emit(true);
  }

  /** Clear-browsing-data: removes finished entries that started at or after `from` (null = all). Files stay on disk. */
  clearHistorySince(from: number | null): number {
    let n = 0;
    for (const [id, r] of this.memoryOnly) {
      if (r.state !== 'in_progress' && r.state !== 'paused' && (from === null || r.startedAt >= from)) {
        this.memoryOnly.delete(id);
        n += 1;
      }
    }
    n += from === null ? this.d.repo.clearFinished() : this.d.repo.clearFinishedSince(from);
    this.emit(true);
    return n;
  }

  clearFinished(): void {
    for (const [id, r] of this.memoryOnly) if (r.state !== 'in_progress' && r.state !== 'paused') this.memoryOnly.delete(id);
    this.d.repo.clearFinished();
    this.emit(true);
  }

  private resolveCompletedPath(id: string): { record: DownloadRecord; path: string } {
    const record = this.find(id);
    if (!record) throw new AppError('NOT_FOUND', 'Download not found');
    let path: string;
    try {
      path = validateStoredPath(this.d.getDownloadsDir(), record.savePath);
    } catch {
      // A location the user picked in the Save As dialog during this run is trusted (it came from the OS dialog).
      if (this.userChosen.has(record.savePath)) return { record, path: record.savePath };
      throw new AppError('INVALID', 'File is outside the downloads folder');
    }
    return { record, path };
  }

  async openFile(id: string): Promise<void> {
    const { record, path } = this.resolveCompletedPath(id);
    if (record.state !== 'completed') throw new AppError('INVALID', 'Download is not finished');
    if (!this.d.exists(path)) throw new AppError('NOT_FOUND', 'File no longer exists');
    // Executables and scripts are never opened without an explicit confirmation.
    if (isDangerousFile(record.filename) && !(await this.d.confirmOpenDangerous(record.filename))) return;
    const err = await this.d.shell.openPath(path);
    if (err) throw new AppError('INVALID', 'Could not open the file');
  }

  async showInFolder(id: string): Promise<void> {
    const { path } = this.resolveCompletedPath(id);
    if (this.d.exists(path)) this.d.shell.showItemInFolder(path);
    else {
      const err = await this.d.shell.openPath(dirname(path));
      if (err) throw new AppError('INVALID', 'Could not open the folder');
    }
  }

  // ---------- change notification (throttled) ----------
  private emit(immediate: boolean): void {
    if (!this.d.onChange) return;
    const t = this.now();
    if (immediate || t - this.lastEmit >= EMIT_INTERVAL_MS) {
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.lastEmit = t;
      this.d.onChange();
      return;
    }
    if (!this.emitTimer) {
      this.emitTimer = setTimeout(() => {
        this.emitTimer = null;
        this.lastEmit = this.now();
        this.d.onChange?.();
      }, EMIT_INTERVAL_MS);
    }
  }
}
