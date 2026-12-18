import { z } from 'zod';
import { THEMES } from '../ipc/theme';

/** Background image files are copied into userData under generated names only (see NewTabService). */
export const BACKGROUND_FILE_PATTERN = /^background-\d{10,16}\.(png|jpg|webp|gif)$/;

export const SPEED_DIAL_MAX = 12;

export const SpeedDialEntrySchema = z
  .object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(100),
    url: z.string().min(1).max(2048),
  })
  .strict();
export type SpeedDialEntry = z.infer<typeof SpeedDialEntrySchema>;

/**
 * Single source of truth for `browser_settings` keys (DATABASE.md 2.1). Unknown keys are rejected by
 * SettingsService. Search engine choice lives in `search_engines.is_default`, not here.
 */
export const SETTINGS_SCHEMAS = {
  'ui.theme': z.enum(THEMES),
  'startup.mode': z.enum(['continue', 'newtab']),
  'session.clean_shutdown': z.boolean(),
  'newtab.speed_dial': z.array(SpeedDialEntrySchema).max(SPEED_DIAL_MAX),
  'newtab.background': z.object({ file: z.string().regex(BACKGROUND_FILE_PATTERN), name: z.string().max(256) }).strict().nullable(),
  'meta.legacy_settings_imported': z.boolean(),
  'privacy.send_gpc': z.boolean(),
  'downloads.ask_where': z.boolean(),
  'workspace.active': z.string().max(64),
  /** Minutes of vault inactivity before it locks; 0 = never (until quit). */
  'vault.autolock_minutes': z.number().int().min(0).max(1440),
  /** Exact origins for which the save-login prompt is suppressed ("Never for this site"). */
  'vault.never_save': z.array(z.string().min(1).max(300)).max(1000),
  'vault.last_backup_at': z.number().int().min(0).nullable(),
  /** DevAI: provider kind used by the sidebar (null = none chosen) and the chosen model per provider kind. */
  'ai.provider': z.enum(['openai', 'anthropic', 'gemini']).nullable(),
  'ai.models': z.record(z.string().max(32), z.string().max(200)),
  /** DevTranslate preferences. */
  'translate.provider': z.enum(['google', 'libretranslate', 'ai']).nullable(),
  'translate.target': z.enum(['uz', 'en', 'ru', 'tr', 'de', 'fr', 'es', 'zh']),
  'translate.auto_detect': z.boolean(),
  'translate.never_languages': z.array(z.string().min(1).max(16)).max(100),
  'translate.never_sites': z.array(z.string().min(1).max(253)).max(1000),
  'translate.store_excerpts': z.boolean(),
  /** DevVPN: check the public IP before/after connecting (opt-out), the HTTPS echo endpoint, bounded auto-reconnect, and the one-time consent to create Windows VPN profiles. */
  'vpn.verify_ip': z.boolean(),
  'vpn.ip_echo_url': z.string().min(1).max(300),
  'vpn.auto_reconnect': z.boolean(),
  'vpn.system_confirmed': z.boolean(),
  /** Updates: background checks (opt-out; nothing is downloaded or installed without the user) and the last check time. */
  'updates.auto_check': z.boolean(),
  'updates.last_checked_at': z.number().int().min(0).nullable(),
  /** Inactive-tab discard (Phase 6): free memory of background tabs after N idle minutes; 0 is not allowed, use the switch. */
  'tabs.discard_enabled': z.boolean(),
  'tabs.discard_minutes': z.number().int().min(1).max(1440),
} as const;

export type SettingKey = keyof typeof SETTINGS_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS_SCHEMAS)[K]>;

export const SETTING_DEFAULTS: { [K in SettingKey]: SettingValue<K> } = {
  'ui.theme': 'dark',
  'startup.mode': 'continue',
  'session.clean_shutdown': true,
  'newtab.speed_dial': [],
  'newtab.background': null,
  'meta.legacy_settings_imported': false,
  'privacy.send_gpc': true,
  'downloads.ask_where': false,
  'workspace.active': '',
  'vault.autolock_minutes': 5,
  'vault.never_save': [],
  'vault.last_backup_at': null,
  'ai.provider': null,
  'ai.models': {},
  'translate.provider': null,
  'translate.target': 'en',
  'translate.auto_detect': true,
  'translate.never_languages': [],
  'translate.never_sites': [],
  'translate.store_excerpts': false,
  'vpn.verify_ip': true,
  'vpn.ip_echo_url': 'https://api.ipify.org?format=json',
  'vpn.auto_reconnect': true,
  'vpn.system_confirmed': false,
  'updates.auto_check': true,
  'updates.last_checked_at': null,
  'tabs.discard_enabled': true,
  'tabs.discard_minutes': 30,
};

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTINGS_SCHEMAS, key);
}
