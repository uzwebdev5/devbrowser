import { join } from 'node:path';
import type { Repositories } from '../../../database';
import { MemoryPermissionStore } from '../../../database';
import { PermissionManager, PopupGate, type PermissionPrompter } from '../permissions/permission-manager';
import type { SettingsService } from '../settings/settings-service';
import { BlockedStatsRecorder } from '../shield/blocked-stats';
import { ShieldMatcher } from '../shield/engine';
import { FilterCache } from '../shield/filter-cache';
import { FilterListService, type ListFetch } from '../shield/filter-list-service';
import { ShieldManager } from '../shield/shield-manager';
import { ShieldSettingsStore } from '../shield/shield-settings';

export interface PrivacyServices {
  matcher: ShieldMatcher;
  shield: ShieldManager;
  shieldSettings: ShieldSettingsStore;
  lists: FilterListService;
  recorder: BlockedStatsRecorder;
  /** Permission decisions of every persistent session (SQLite). */
  permissions: PermissionManager;
  /** Creates the manager of one incognito window: memory-only decisions. */
  createIncognitoPermissions(): PermissionManager;
  createPopupGate(manager: () => PermissionManager | null): PopupGate;
  sendGpc(): boolean;
}

export interface PrivacyOptions {
  userDataDir: string;
  fetch: ListFetch;
  prompter: PermissionPrompter;
  log?: (msg: string) => void;
}

/** Composition of DevShield and the permission manager (Electron-free). */
export function createPrivacyServices(repos: Repositories, settings: SettingsService, o: PrivacyOptions): PrivacyServices {
  const matcher = new ShieldMatcher();
  const shieldSettings = new ShieldSettingsStore(repos.shield);
  const recorder = new BlockedStatsRecorder(repos.shield, Date.now, o.log);
  const shield = new ShieldManager(matcher, shieldSettings, recorder);
  const lists = new FilterListService({
    repo: repos.filterLists,
    shield: repos.shield,
    cache: new FilterCache(join(o.userDataDir, 'filters')),
    matcher,
    fetch: o.fetch,
    ...(o.log ? { log: o.log } : {}),
  });
  const permissions = new PermissionManager(repos.permissions, { incognito: false, prompter: o.prompter });
  return {
    matcher,
    shield,
    shieldSettings,
    lists,
    recorder,
    permissions,
    createIncognitoPermissions: () => new PermissionManager(new MemoryPermissionStore(), { incognito: true, prompter: o.prompter }),
    createPopupGate: (manager) => new PopupGate(manager),
    sendGpc: () => settings.get('privacy.send_gpc'),
  };
}
