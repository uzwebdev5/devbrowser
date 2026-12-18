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
import { WorkspaceService } from './workspaces/workspace-service';
import { VaultService, type KeyProtector } from './vault/vault-service';
import { DEFAULT_WORKSPACE_ID } from '../../shared/data/types';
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
  workspaces: WorkspaceService;
  vault: VaultService;
}

export interface ServiceOptions {
  db: Db;
  userDataDir: string;
  /** Electron partition of the main browsing session. */
  partition: string;
  /** Electron-bound pieces of the download service (shell, dialogs, folder). */
  downloads: Pick<DownloadDeps, 'getDownloadsDir' | 'shell' | 'confirmOpenDangerous' | 'onChange'>;
  privacy: Omit<PrivacyOptions, 'userDataDir' | 'log'>;
  /** OS key protection for the vault (Electron safeStorage); injected so this file stays Electron-free. */
  vaultProtector: KeyProtector;
  /** Test hook: lower scrypt cost. Production never sets it (D5 parameters apply). */
  vaultKdf?: { N: number; r: number; p: number };
  log?: (msg: string) => void;
}

/** Composition root for the data-backed services (pure given its inputs: no Electron import here). */
export function createServices(o: ServiceOptions): AppServices {
  // The active workspace is looked up lazily (the workspace service needs the repositories created here).
  let workspaceSvc: WorkspaceService | undefined;
  const activeWorkspaceId = (): string => workspaceSvc?.activeId() ?? DEFAULT_WORKSPACE_ID;
  const repos = createRepositories(o.db, Date.now, activeWorkspaceId);
  const settings = new SettingsService(repos.settings);
  const settingsStore = new SqliteSettingsStore(settings, repos.searchEngines);
  const engines = new SearchEngineLookup(repos.searchEngines);
  const history = new HistoryService(repos.history, Date.now, activeWorkspaceId);
  workspaceSvc = new WorkspaceService(repos.workspaces, settings, (id) => repos.searchEngines.get(id) !== undefined);
  const workspaces = workspaceSvc;
  const bookmarks = new BookmarkService(repos.bookmarks, (fn) => inTransaction(o.db, fn), activeWorkspaceId);
  const session = new SessionService(repos.session, o.partition, activeWorkspaceId, repos.workspaces);
  const sessionWriter = new SessionWriter(session, 2000, o.log);
  const downloads = new DownloadService({
    repo: repos.downloads,
    exists: (p) => existsSync(p),
    ensureDir: (p) => void mkdirSync(p, { recursive: true }),
    askWhere: () => settings.get('downloads.ask_where'),
    workspaceId: activeWorkspaceId,
    ...o.downloads,
  });
  const suggest = new SuggestService(history, bookmarks, () => engines.current());
  const newtab = new NewTabService(settings, history, bookmarks, join(o.userDataDir, 'newtab'), () => engines.current().name);
  const privacy = createPrivacyServices(repos, settings, { ...o.privacy, userDataDir: o.userDataDir, ...(o.log ? { log: o.log } : {}) });
  const vault = new VaultService({
    repo: repos.vault,
    protector: o.vaultProtector,
    autoLockMs: () => settings.get('vault.autolock_minutes') * 60_000,
    ...(o.vaultKdf ? { kdf: o.vaultKdf, minN: o.vaultKdf.N } : {}),
  });
  return { workspaces, vault, db: o.db, repos, settings, settingsStore, engines, history, bookmarks, session, sessionWriter, downloads, suggest, newtab, privacy };
}
