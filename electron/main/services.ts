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
import { AiService } from './ai/ai-service';
import { ConsentService } from './ai/consent';
import { createProviderFactory } from './ai/factory';
import { SecretBox } from './ai/key-store';
import type { FetchLike } from './ai/provider';
import { UpdateManager, type UpdateManagerDeps } from './updates/update-manager';
import { VpnService, type VpnServiceOptions } from './vpn/vpn-service';
import { TranslateService, type TranslateTestEndpoints } from './translate/translate-service';
import type { AiProviderKind } from '../../shared/ai/types';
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
  ai: AiService;
  consent: ConsentService;
  translate: TranslateService;
  vpn: VpnService;
  updates: UpdateManager;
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
  /** Protector for API keys (defaults to `vaultProtector`); tests may substitute an in-memory one (see index.ts gating). */
  aiProtector?: KeyProtector;
  /** Network for AI / translation providers (Electron `net.fetch` in the app). */
  aiFetch?: FetchLike;
  /** TEST ONLY: base URLs of local mock servers (gated in index.ts like DEVBROWSER_TEST_LISTS). */
  aiTestEndpoints?: { baseUrls?: Partial<Record<AiProviderKind, string>> } & TranslateTestEndpoints;
  /** DevVPN: Electron-bound or test-injected pieces (connection reset hook; fakes in tests). */
  vpn?: Partial<Pick<VpnServiceOptions, 'resetConnections' | 'runner' | 'platform' | 'system' | 'fetchText' | 'timers' | 'manager'>>;
  /** Updates: packaged flag, version, updater loader (Electron-bound, injected). Defaults to disabled. */
  updates?: Pick<UpdateManagerDeps, 'packaged' | 'currentVersion' | 'loadUpdater'> & Partial<Pick<UpdateManagerDeps, 'onDownloaded' | 'startupDelayMs' | 'intervalMs'>>;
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
  const box = new SecretBox(o.aiProtector ?? o.vaultProtector);
  const consent = new ConsentService(repos.ai);
  const ai = new AiService({
    repo: repos.ai,
    settings,
    box,
    consent,
    makeProvider: createProviderFactory({ ...(o.aiFetch ? { fetch: o.aiFetch } : {}), ...(o.aiTestEndpoints?.baseUrls ? { baseUrls: o.aiTestEndpoints.baseUrls } : {}) }),
    ...(o.log ? { log: o.log } : {}),
  });
  const translate = new TranslateService({
    repo: repos.ai,
    settings,
    box,
    ai,
    ...(o.aiFetch ? { fetch: o.aiFetch } : {}),
    ...(o.aiTestEndpoints ? { testEndpoints: { ...(o.aiTestEndpoints.google ? { google: o.aiTestEndpoints.google } : {}), ...(o.aiTestEndpoints.libretranslate ? { libretranslate: o.aiTestEndpoints.libretranslate } : {}) } } : {}),
  });
  const vpn = new VpnService({
    repo: repos.vpn,
    settings,
    box,
    fetch: o.aiFetch ?? ((url, init) => fetch(url, init)),
    ...(o.log ? { log: o.log } : {}),
    ...o.vpn,
  });
  const updates = new UpdateManager({
    packaged: false,
    currentVersion: '0.0.0',
    loadUpdater: () => Promise.reject(new Error('updater not configured')),
    ...o.updates,
    getAutoCheck: () => settings.get('updates.auto_check'),
    setLastChecked: (ts) => settings.set('updates.last_checked_at', ts),
    ...(o.log ? { log: o.log } : {}),
  });
  return { updates, vpn, ai, consent, translate, workspaces, vault, db: o.db, repos, settings, settingsStore, engines, history, bookmarks, session, sessionWriter, downloads, suggest, newtab, privacy };
}
