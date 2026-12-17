import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRepositories, type Db, type Repositories } from '../../database';
import { inTransaction } from '../../database/connection';
import { SearchEngineLookup } from './address-bar/search-engine-lookup';
import { SuggestService } from './address-bar/suggest-service';
import { BookmarkService } from './bookmarks/bookmark-service';
import { SqliteSettingsStore, type SettingsStore } from './browser/settings';
import { DownloadService, type DownloadDeps } from './downloads/download-service';
import { HistoryService } from './history/history-service';
import { NewTabService } from './newtab/newtab-service';
import { SessionService, SessionWriter } from './session/session-service';
import { SettingsService } from './settings/settings-service';
import { createPrivacyServices, type PrivacyOptions, type PrivacyServices } from './privacy/privacy-services';

export interface AppServices {
  db: Db;
  repos: Repositories;
  settings: SettingsService;
  settingsStore: SettingsStore;
  engines: SearchEngineLookup;
  history: HistoryService;
  bookmarks: BookmarkService;
  session: SessionService;
  sessionWriter: SessionWriter;
  downloads: DownloadService;
  suggest: SuggestService;
  newtab: NewTabService;
  privacy: PrivacyServices;
}

export interface ServiceOptions {
  db: Db;
  userDataDir: string;
  /** Electron partition of the main browsing session. */
  partition: string;
  /** Electron-bound pieces of the download service (shell, dialogs, folder). */
  downloads: Pick<DownloadDeps, 'getDownloadsDir' | 'shell' | 'confirmOpenDangerous' | 'onChange'>;
  privacy: Omit<PrivacyOptions, 'userDataDir' | 'log'>;
  log?: (msg: string) => void;
}

/** Composition root for the data-backed services (pure given its inputs: no Electron import here). */
export function createServices(o: ServiceOptions): AppServices {
  const repos = createRepositories(o.db);
  const settings = new SettingsService(repos.settings);
  const settingsStore = new SqliteSettingsStore(settings, repos.searchEngines);
  const engines = new SearchEngineLookup(repos.searchEngines);
  const history = new HistoryService(repos.history);
  const bookmarks = new BookmarkService(repos.bookmarks, (fn) => inTransaction(o.db, fn));
  const session = new SessionService(repos.session, o.partition);
  const sessionWriter = new SessionWriter(session, 2000, o.log);
  const downloads = new DownloadService({
    repo: repos.downloads,
    exists: (p) => existsSync(p),
    ensureDir: (p) => void mkdirSync(p, { recursive: true }),
    askWhere: () => settings.get('downloads.ask_where'),
    ...o.downloads,
  });
  const suggest = new SuggestService(history, bookmarks, () => engines.current());
  const newtab = new NewTabService(settings, history, bookmarks, join(o.userDataDir, 'newtab'), () => engines.current().name);
  const privacy = createPrivacyServices(repos, settings, { ...o.privacy, userDataDir: o.userDataDir, ...(o.log ? { log: o.log } : {}) });
  return { db: o.db, repos, settings, settingsStore, engines, history, bookmarks, session, sessionWriter, downloads, suggest, newtab, privacy };
}
