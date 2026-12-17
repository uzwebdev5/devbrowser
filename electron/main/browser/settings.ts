import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { DEFAULT_SEARCH_ENGINE_ID, SEARCH_ENGINES } from '../../../shared/address-bar/search-engines';
import { THEMES, type BrowserSettings } from '../../../shared/ipc/contract';

export const DEFAULT_SETTINGS: BrowserSettings = { theme: 'dark', searchEngineId: DEFAULT_SEARCH_ENGINE_ID };

const SettingsSchema = z.object({
  theme: z.enum(THEMES),
  searchEngineId: z.string().refine((id) => SEARCH_ENGINES.some((e) => e.id === id)),
});

/** Part B replaces the JSON file with the SQLite-backed SettingsService behind this interface. */
export interface SettingsStore {
  get(): BrowserSettings;
  set(patch: Partial<BrowserSettings>): BrowserSettings;
  onChange(listener: (s: BrowserSettings) => void): () => void;
}

export class JsonFileSettingsStore implements SettingsStore {
  private current: BrowserSettings;
  private listeners = new Set<(s: BrowserSettings) => void>();

  constructor(private readonly filePath: string) {
    this.current = this.load();
  }

  private load(): BrowserSettings {
    try {
      const parsed = SettingsSchema.safeParse(JSON.parse(readFileSync(this.filePath, 'utf8')));
      if (parsed.success) return parsed.data;
    } catch {
      /* missing or corrupt file: fall back to defaults */
    }
    return { ...DEFAULT_SETTINGS };
  }

  get(): BrowserSettings {
    return { ...this.current };
  }

  set(patch: Partial<BrowserSettings>): BrowserSettings {
    const merged = SettingsSchema.safeParse({ ...this.current, ...patch });
    if (!merged.success) throw new Error('Invalid settings');
    this.current = merged.data;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.current, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
    for (const l of this.listeners) l(this.get());
    return this.get();
  }

  onChange(listener: (s: BrowserSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
