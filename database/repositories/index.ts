import type { Db } from '../connection';
import { SqliteBookmarkRepository, type BookmarkRepository } from './bookmark-repository';
import { SqliteDownloadRepository, type DownloadRepository } from './download-repository';
import { SqliteHistoryRepository, type HistoryRepository } from './history-repository';
import { SqliteSearchEngineRepository, type SearchEngineRepository } from './search-engine-repository';
import { SqliteSessionRepository, type SessionRepository } from './session-repository';
import { SqliteSettingsRepository, type SettingsRepository } from './settings-repository';

export interface Repositories {
  settings: SettingsRepository;
  searchEngines: SearchEngineRepository;
  session: SessionRepository;
  bookmarks: BookmarkRepository;
  history: HistoryRepository;
  downloads: DownloadRepository;
}

export function createRepositories(db: Db, now: () => number = Date.now): Repositories {
  return {
    settings: new SqliteSettingsRepository(db, now),
    searchEngines: new SqliteSearchEngineRepository(db, now),
    session: new SqliteSessionRepository(db, now),
    bookmarks: new SqliteBookmarkRepository(db, now),
    history: new SqliteHistoryRepository(db),
    downloads: new SqliteDownloadRepository(db, now),
  };
}

export type { BookmarkRepository, DownloadRepository, HistoryRepository, SearchEngineRepository, SessionRepository, SettingsRepository };
