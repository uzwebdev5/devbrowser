import type { Db } from '../connection';
import { SqliteBookmarkRepository, type BookmarkRepository } from './bookmark-repository';
import { NullDownloadRepository, SqliteDownloadRepository, type DownloadRepository } from './download-repository';
import { SqliteFilterListRepository, type FilterListRepository } from './filter-list-repository';
import { SqlitePermissionRepository, type PermissionStore } from './permission-repository';
import { SqliteShieldRepository, type ShieldRepository } from './shield-repository';
import { SqliteHistoryRepository, type HistoryRepository } from './history-repository';
import { SqliteSearchEngineRepository, type SearchEngineRepository } from './search-engine-repository';
import { SqliteSessionRepository, type SessionRepository } from './session-repository';
import { SqliteWorkspaceRepository, type WorkspaceRepository } from './workspace-repository';
import { SqliteVaultRepository, type VaultRepository } from './vault-repository';
import { SqliteAiRepository, type AiRepository } from './ai-repository';
import { SqliteVpnRepository, type VpnRepository } from './vpn-repository';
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
  workspaces: WorkspaceRepository;
  vault: VaultRepository;
  ai: AiRepository;
  vpn: VpnRepository;
}

export function createRepositories(db: Db, now: () => number = Date.now, activeWorkspace: () => string | null = () => null): Repositories {
  return {
    settings: new SqliteSettingsRepository(db, now),
    searchEngines: new SqliteSearchEngineRepository(db, now),
    session: new SqliteSessionRepository(db, now),
    bookmarks: new SqliteBookmarkRepository(db, now, activeWorkspace),
    history: new SqliteHistoryRepository(db),
    downloads: new SqliteDownloadRepository(db, now),
    filterLists: new SqliteFilterListRepository(db, now),
    shield: new SqliteShieldRepository(db, now),
    permissions: new SqlitePermissionRepository(db, now),
    workspaces: new SqliteWorkspaceRepository(db, now),
    vault: new SqliteVaultRepository(db, now),
    ai: new SqliteAiRepository(db, now),
    vpn: new SqliteVpnRepository(db, now),
  };
}

export { MemoryPermissionStore } from './permission-repository';
export { NullDownloadRepository };
export type { FilterListRecord, FilterListPatch } from './filter-list-repository';
export type { BlockedAggregate, BlockedSummaryRow } from './shield-repository';
export type { PermissionRecord } from './permission-repository';
export type { WorkspaceRepository, VaultRepository, AiRepository, VpnRepository };
export type { VpnProfileRow, VpnProfileConfig, NewVpnProfile } from './vpn-repository';
export type { AiKind, AiProviderRow, AiConversationRow, AiMessageRow, TranslationHistoryRow, TranslationProviderRow } from './ai-repository';
export type { VaultEntryRow, VaultHeaderRow } from './vault-repository';
export type { FilterListRepository, ShieldRepository, PermissionStore, BookmarkRepository, DownloadRepository, HistoryRepository, SearchEngineRepository, SessionRepository, SettingsRepository };
