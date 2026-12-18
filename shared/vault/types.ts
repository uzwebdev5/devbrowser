/** Vault DTOs and constants shared by main and the devbrowser://vault page. No secrets in any type except where named. */

export interface GeneratorOptions {
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  /** Drop look-alike characters (I l 1 O 0 o). */
  avoidAmbiguous: boolean;
}

export const GENERATOR_DEFAULTS: GeneratorOptions = { length: 20, lower: true, upper: true, digits: true, symbols: true, avoidAmbiguous: false };
export const GENERATOR_MIN = 8;
export const GENERATOR_MAX = 128;

export interface VaultStatusDto {
  initialized: boolean;
  unlocked: boolean;
  /** How the wrapped key is protected at rest; null before setup. */
  protection: 'kdf' | 'kdf+safestorage' | null;
  /** The OS key store (DPAPI on Windows) can be used on this machine right now. */
  osProtectionAvailable: boolean;
  entryCount: number | null;
  kdf: { N: number; r: number; p: number } | null;
  autoLockMinutes: number;
  neverSave: string[];
  lastBackupAt: number | null;
  /** Entries exist and no encrypted backup was made in the last 30 days (D9 reminder). */
  backupReminderDue: boolean;
}

export interface VaultEntrySummaryDto {
  id: string;
  origin: string;
  title: string;
  username: string;
  hasNotes: boolean;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

/** Full entry INCLUDING the password: only returned for an explicit reveal/edit of one entry. */
export interface VaultEntryDetailDto {
  id: string;
  origin: string;
  title: string;
  username: string;
  password: string;
  notes: string;
}

export interface VaultImportPreviewDto {
  token: string;
  format: string;
  count: number;
  duplicates: number;
  skipped: number;
  skippedSamples: string[];
  sample: { title: string; origin: string; username: string }[];
}

/** Save-login prompt (overlay panel). Never contains the password. */
export interface SaveLoginPromptState {
  id: string;
  origin: string;
  username: string;
  /** The vault is locked: the prompt asks for the master password to unlock and save. */
  needsUnlock: boolean;
  /** An entry for this origin and username exists with another password. */
  isUpdate: boolean;
  /** Set when the form posts to another site: shown as a warning. */
  warning: string | null;
  /** Last unlock attempt failed (wrong master password, rate limit, ...). */
  error: string | null;
}

export const BACKUP_REMINDER_DAYS = 30;
export const AUTOLOCK_CHOICES = [1, 5, 15, 30, 60, 0] as const;
