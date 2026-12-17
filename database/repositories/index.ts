import type { Db } from '../connection';
import { SqliteBookmarkRepository, type BookmarkRepository } from './bookmark-repository';
import { NullDownloadRepository, SqliteDownloadRepository, type DownloadRepository } from './download-repository';
import { SqliteFilterListRepository, type FilterListRepository } from './filter-list-repository';
import { SqlitePermissionRepository, type PermissionStore } from './permission-repository';
import { SqliteShieldRepository, type ShieldRepository } from './shield-repository';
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
  filterLists: FilterListRepository;
  shield: ShieldRepository;
  permissions: PermissionStore;
}

export function createRepositories(db: Db, now: () => number = Date.now): Repositories {
  return {
    settings: new SqliteSettingsRepository(db, now),
    searchEngines: new SqliteSearchEngineRepository(db, now),
    session: new SqliteSessionRepository(db, now),
    bookmarks: new SqliteBookmarkRepository(db, now),
    history: new SqliteHistoryRepository(db),
    downloads: new SqliteDownloadRepository(db, now),
    filterLists: new SqliteFilterListRepository(db, now),
    shield: new SqliteShieldRepository(db, now),
    permissions: new SqlitePermissionRepository(db, now),
  };
}

export { MemoryPermissionStore } from './permission-repository';
export { NullDownloadRepository };
export type { FilterListRecord, FilterListPatch } from './filter-list-repository';
export type { BlockedAggregate, BlockedSummaryRow } from './shield-repository';
export type { PermissionRecord } from './permission-repository';
export type { FilterListRepository, ShieldRepository, PermissionStore, BookmarkRepository, DownloadRepository, HistoryRepository, SearchEngineRepository, SessionRepository, SettingsRepository };
