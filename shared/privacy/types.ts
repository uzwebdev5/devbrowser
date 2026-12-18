/** DTOs for the privacy features (DevShield, permissions, privacy settings). No runtime dependencies. */
import type { ConsentPromptState, TranslatePopupState } from '../ai/types';
import type { PermissionKind, PermissionSetting } from './permissions';
import type { SaveLoginPromptState } from '../vault/types';
import type { VpnPanelState } from '../vpn/types';

export const BLOCK_CATEGORIES = ['ad', 'tracker', 'malicious', 'custom'] as const;
export type BlockCategory = (typeof BLOCK_CATEGORIES)[number];

/** Per-tab counters; reset when the tab navigates to a new site. */
export interface ShieldTabStats {
  ads: number;
  trackers: number;
  /** Known-malicious + user rules. */
  other: number;
  total: number;
}

export const EMPTY_STATS: ShieldTabStats = { ads: 0, trackers: 0, other: 0, total: 0 };

export type FilterListStatus = 'pending' | 'ok' | 'updating' | 'error' | 'disabled';

export interface FilterListDto {
  id: string;
  name: string;
  kind: 'builtin' | 'custom';
  category: BlockCategory;
  sourceUrl: string | null;
  enabled: boolean;
  status: FilterListStatus;
  version: string | null;
  ruleCount: number;
  invalidRuleCount: number;
  lastError: string | null;
  lastCheckedAt: number | null;
  lastUpdatedAt: number | null;
}

export interface ShieldSettingsDto {
  enabled: boolean;
  customRules: string;
  lists: FilterListDto[];
  /** Hosts for which protection is switched off. */
  allowlist: string[];
  /** Network rules currently active in the engine (0 until a list has been downloaded). */
  activeRules: number;
  updating: boolean;
  /** Blocked requests recorded in the last 7 days (normal windows only). */
  blockedLast7Days: ShieldTabStats;
}

export interface ShieldPopupState {
  /** Hostname of the active tab (null for internal pages / no tab). */
  host: string | null;
  /** True when the page is http(s), i.e. the shield applies to it. */
  applicable: boolean;
  globalEnabled: boolean;
  siteEnabled: boolean;
  stats: ShieldTabStats;
  /** Network rules loaded; 0 means no list has been downloaded yet, so nothing can be blocked. */
  activeRules: number;
  popupsBlocked: number;
  incognito: boolean;
}

export interface PrivacySettingsDto {
  /** Send `Sec-GPC: 1` and `DNT: 1` request headers. */
  sendGpc: boolean;
  /** Ask where to save each download (default off). */
  askDownloadLocation: boolean;
}

export interface PermissionEntryDto {
  origin: string;
  permission: PermissionKind;
  setting: PermissionSetting;
}

export interface ClearDataRequest {
  range: 'hour' | 'day' | 'week' | 'month' | 'all';
  history: boolean;
  cookies: boolean;
  cache: boolean;
  downloads: boolean;
}

export interface ClearDataResult {
  history: number;
  downloads: number;
  cookiesAndStorage: boolean;
  cache: boolean;
}

// ----- overlay panel (shield popup / permission prompt) -----
export interface PermissionPromptState {
  id: string;
  origin: string;
  kinds: PermissionKind[];
  incognito: boolean;
  /** Further prompts waiting behind this one. */
  queued: number;
}

export type PanelState =
  | { kind: 'shield'; shield: ShieldPopupState }
  | { kind: 'permission'; prompt: PermissionPromptState }
  | { kind: 'save-login'; login: SaveLoginPromptState }
  | { kind: 'ai-consent'; consent: ConsentPromptState }
  | { kind: 'translate'; translate: TranslatePopupState }
  | { kind: 'vpn'; vpn: VpnPanelState };

export type PanelAction =
  | { type: 'shield-set-site'; enabled: boolean }
  | { type: 'shield-open-settings' }
  | { type: 'shield-allow-popups' }
  | { type: 'permission-answer'; id: string; decision: 'allow' | 'deny'; remember: boolean }
  | { type: 'login-save'; id: string; masterPassword?: string }
  | { type: 'login-never'; id: string }
  | { type: 'login-dismiss'; id: string }
  | { type: 'ai-consent-answer'; id: string; answer: 'once' | 'always' | 'cancel' }
  | { type: 'translate-popup-close' }
  | { type: 'translate-popup-copy' }
  | { type: 'vpn-connect'; profileId: string }
  | { type: 'vpn-disconnect' }
  | { type: 'vpn-cancel' }
  | { type: 'vpn-reconnect' }
  | { type: 'vpn-open-settings' }
  | { type: 'close' };

export const PRIVACY_LIMITS = {
  /** Max size of a downloaded filter list. EasyList is ~1 MB, EasyPrivacy ~1 MB; 16 MiB leaves room, bounds abuse. */
  maxListBytes: 16 * 1024 * 1024,
  maxCustomRulesBytes: 256 * 1024,
  maxCustomRuleLines: 5000,
  maxCustomLists: 10,
  maxRuleLineLength: 4096,
} as const;
