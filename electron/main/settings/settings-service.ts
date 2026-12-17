import type { SettingsRepository } from '../../../database/repositories';
import { AppError } from '../../../database/errors';
import { SETTINGS_SCHEMAS, SETTING_DEFAULTS, isSettingKey, type SettingKey, type SettingValue } from '../../../shared/schemas/settings';

/**
 * Typed, validated access to `browser_settings` (global scope in Phase 1). Unknown keys are rejected; a stored
 * value that no longer validates falls back to the default instead of crashing the app.
 */
export class SettingsService {
  private listeners = new Set<(key: SettingKey) => void>();

  constructor(private readonly repo: SettingsRepository) {}

  get<K extends SettingKey>(key: K): SettingValue<K> {
    const stored = this.repo.get(key);
    if (stored === undefined) return SETTING_DEFAULTS[key];
    const parsed = SETTINGS_SCHEMAS[key].safeParse(stored);
    return parsed.success ? (parsed.data as SettingValue<K>) : SETTING_DEFAULTS[key];
  }

  /** True if a value has been stored explicitly (as opposed to the default being in effect). */
  has(key: SettingKey): boolean {
    return this.repo.get(key) !== undefined;
  }

  set<K extends SettingKey>(key: K, value: SettingValue<K>): void {
    if (!isSettingKey(key)) throw new AppError('INVALID', 'Unknown setting');
    const parsed = SETTINGS_SCHEMAS[key].safeParse(value);
    if (!parsed.success) throw new AppError('INVALID', `Invalid value for ${key}`);
    this.repo.set(key, parsed.data);
    for (const l of this.listeners) l(key);
  }

  /** Dynamic variant for untrusted callers (key arrives as a string). */
  setUnknown(key: string, value: unknown): void {
    if (!isSettingKey(key)) throw new AppError('INVALID', 'Unknown setting');
    this.set(key, value as never);
  }

  onChange(listener: (key: SettingKey) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
