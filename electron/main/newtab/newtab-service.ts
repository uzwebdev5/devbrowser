import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../../../database/errors';
import { normalizeBookmarkUrl } from '../../../shared/bookmarks/url';
import type { NewTabData } from '../../../shared/newtab/types';
import { BACKGROUND_FILE_PATTERN, SPEED_DIAL_MAX, type SpeedDialEntry } from '../../../shared/schemas/settings';
import type { BookmarkService } from '../bookmarks/bookmark-service';
import type { HistoryService } from '../history/history-service';
import type { SettingsService } from '../settings/settings-service';
import { detectImageType } from './image-type';

export const MAX_BACKGROUND_BYTES = 12 * 1024 * 1024;
export const NEWTAB_BACKGROUND_PREFIX = 'devbrowser://newtab/background/';

export class NewTabService {
  constructor(
    private readonly settings: SettingsService,
    private readonly history: HistoryService,
    private readonly bookmarks: BookmarkService,
    /** Directory inside userData that holds the copied background image. */
    private readonly dir: string,
    private readonly getEngineName: () => string,
    private readonly now: () => number = Date.now,
  ) {}

  /** `privateMode` (incognito window): no history-derived content is shown. */
  getData(opts: { privateMode?: boolean } = {}): NewTabData {
    const bg = this.settings.get('newtab.background');
    return {
      speedDial: this.settings.get('newtab.speed_dial'),
      recent: opts.privateMode ? [] : this.history.recentSites(8).map((h) => ({ title: h.title || h.host, url: h.url })),
      bookmarks: this.bookmarks.recent(12).map((b) => ({ title: b.title, url: b.url })),
      backgroundUrl: bg ? `${NEWTAB_BACKGROUND_PREFIX}${bg.file}` : null,
      searchEngineName: this.getEngineName(),
    };
  }

  // ---- speed dial (stored as JSON in browser_settings `newtab.speed_dial`) ----
  addSite(input: { title: string; url: string }): SpeedDialEntry[] {
    const list = this.settings.get('newtab.speed_dial');
    if (list.length >= SPEED_DIAL_MAX) throw new AppError('INVALID', `At most ${SPEED_DIAL_MAX} shortcuts`);
    const entry = this.validate({ id: randomUUID(), ...input });
    this.settings.set('newtab.speed_dial', [...list, entry]);
    return this.settings.get('newtab.speed_dial');
  }

  updateSite(id: string, input: { title: string; url: string }): SpeedDialEntry[] {
    const list = this.settings.get('newtab.speed_dial');
    if (!list.some((e) => e.id === id)) throw new AppError('NOT_FOUND', 'Shortcut not found');
    const entry = this.validate({ id, ...input });
    this.settings.set(
      'newtab.speed_dial',
      list.map((e) => (e.id === id ? entry : e)),
    );
    return this.settings.get('newtab.speed_dial');
  }

  removeSite(id: string): SpeedDialEntry[] {
    this.settings.set(
      'newtab.speed_dial',
      this.settings.get('newtab.speed_dial').filter((e) => e.id !== id),
    );
    return this.settings.get('newtab.speed_dial');
  }

  private validate(e: { id: string; title: string; url: string }): SpeedDialEntry {
    const url = normalizeBookmarkUrl(e.url);
    if (!url) throw new AppError('INVALID', 'Enter a valid http(s) address');
    const title = e.title.replace(/\s+/g, ' ').trim().slice(0, 100) || new URL(url).hostname;
    return { id: e.id, title, url };
  }

  // ---- background image ----
  /**
   * Copies a user-chosen image into `userData/newtab` under a generated name. The source must be a regular file
   * of at most MAX_BACKGROUND_BYTES whose magic bytes are PNG/JPEG/WebP/GIF (extension is ignored). The page
   * only ever sees the generated name; no path from the renderer is used.
   */
  setBackgroundFrom(sourcePath: string): void {
    const st = statSync(sourcePath);
    if (!st.isFile()) throw new AppError('INVALID', 'Not a file');
    if (st.size > MAX_BACKGROUND_BYTES) throw new AppError('INVALID', 'Image is larger than 12 MB');
    const head = readFileSync(sourcePath).subarray(0, 16);
    const type = detectImageType(head);
    if (!type) throw new AppError('INVALID', 'Choose a PNG, JPEG, WebP or GIF image');
    mkdirSync(this.dir, { recursive: true });
    const file = `background-${this.now()}.${type}`;
    if (!BACKGROUND_FILE_PATTERN.test(file)) throw new AppError('INVALID', 'Unexpected file name');
    copyFileSync(sourcePath, join(this.dir, file));
    const previous = this.settings.get('newtab.background');
    const name = sourcePath.split(/[\\/]/).pop() ?? file;
    this.settings.set('newtab.background', { file, name: name.slice(0, 256) });
    if (previous && previous.file !== file) rmSync(join(this.dir, previous.file), { force: true });
  }

  clearBackground(): void {
    const previous = this.settings.get('newtab.background');
    this.settings.set('newtab.background', null);
    if (previous) rmSync(join(this.dir, previous.file), { force: true });
  }

  /** Absolute path for the protocol handler; only the currently configured file is ever served. */
  backgroundPathFor(file: string): string | null {
    const bg = this.settings.get('newtab.background');
    if (!bg || bg.file !== file || !BACKGROUND_FILE_PATTERN.test(file)) return null;
    const p = join(this.dir, file);
    return existsSync(p) ? p : null;
  }
}
