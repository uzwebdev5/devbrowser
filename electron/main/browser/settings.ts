import { existsSync, readFileSync, renameSync } from 'node:fs';
import { z } from 'zod';
import type { SearchEngineRepository } from '../../../database/repositories';
import { DEFAULT_SEARCH_ENGINE_ID } from '../../../shared/address-bar/search-engines';
import { THEMES, type BrowserSettings } from '../../../shared/ipc/contract';
import type { SettingsService } from '../settings/settings-service';

export const DEFAULT_SETTINGS: BrowserSettings = { theme: 'dark', searchEngineId: DEFAULT_SEARCH_ENGINE_ID };

/** Interface the window code depends on (kept from Phase 1A); now backed by SQLite. */
export interface SettingsStore {
  get(): BrowserSettings;
  set(patch: Partial<BrowserSettings>): BrowserSettings;
  onChange(listener: (s: BrowserSettings) => void): () => void;
}

/**
 * Theme lives in `browser_settings` (`ui.theme`); the default search engine lives in
 * `search_engines.is_default` (DATABASE.md 2.10).
 */
export class SqliteSettingsStore implements SettingsStore {
  private listeners = new Set<(s: BrowserSettings) => void>();

  constructor(
    private readonly settings: SettingsService,
    private readonly engines: SearchEngineRepository,
  ) {}

  get(): BrowserSettings {
    return { theme: this.settings.get('ui.theme'), searchEngineId: this.engines.getDefault().id };
  }

  set(patch: Partial<BrowserSettings>): BrowserSettings {
    if (patch.theme !== undefined) this.settings.set('ui.theme', patch.theme);
    if (patch.searchEngineId !== undefined) this.engines.setDefault(patch.searchEngineId);
    const now = this.get();
    for (const l of this.listeners) l(now);
    return now;
  }

  onChange(listener: (s: BrowserSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

const LegacySchema = z.object({ theme: z.enum(THEMES), searchEngineId: z.string() });

/**
 * One-time import of the Phase 1A `userData/settings.json` into SQLite. Runs once (flag
 * `meta.legacy_settings_imported`); the old file is renamed to `settings.json.imported`, not deleted.
 * Returns true if values were imported.
 */
export function importLegacySettings(filePath: string, settings: SettingsService, engines: SearchEngineRepository): boolean {
  if (settings.get('meta.legacy_settings_imported')) return false;
  let imported = false;
  if (existsSync(filePath)) {
    try {
      const parsed = LegacySchema.safeParse(JSON.parse(readFileSync(filePath, 'utf8')));
      if (parsed.success) {
        settings.set('ui.theme', parsed.data.theme);
        if (engines.get(parsed.data.searchEngineId)) engines.setDefault(parsed.data.searchEngineId);
        imported = true;
      }
    } catch {
      /* unreadable legacy file: ignore, defaults apply */
    }
    try {
      renameSync(filePath, `${filePath}.imported`);
    } catch {
      /* best effort */
    }
  }
  settings.set('meta.legacy_settings_imported', true);
  return imported;
}
