import { randomBytes } from 'node:crypto';
import type { VaultEntryRow, VaultRepository } from '../../../database/repositories';
import { newId } from '../../../database/ids';
import { isFillEligibleOrigin, parseOrigin } from '../../../shared/vault/origin';
import { masterPasswordProblem } from '../../../shared/vault/strength';
import { toCsv, type ImportRow } from '../../../shared/vault/csv';
import {
  CryptoError,
  DEFAULT_KDF,
  FORMAT_VERSION,
  MIN_KDF_N,
  aad,
  decodeRecoveryKey,
  deriveEntryKey,
  deriveIndexKey,
  deriveKek,
  deriveRecoveryKek,
  encodeRecoveryKey,
  newKdf,
  open,
  originHash,
  pack,
  randomKey,
  seal,
  unpack,
  validateKdf,
  zero,
  type KdfParams,
} from './vault-crypto';

export type VaultErrorCode =
  | 'NOT_INITIALIZED'
  | 'ALREADY_INITIALIZED'
  | 'LOCKED'
  | 'WRONG_PASSWORD'
  | 'WRONG_RECOVERY_KEY'
  | 'WEAK_PASSWORD'
  | 'RATE_LIMITED'
  | 'DEVICE_KEY_UNAVAILABLE'
  | 'CORRUPT'
  | 'NOT_FOUND'
  | 'INVALID';

export class VaultError extends Error {
  constructor(
    readonly code: VaultErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VaultError';
  }
}

/** OS-level protection of the wrapped key at rest (Electron safeStorage; DPAPI on Windows). */
export interface KeyProtector {
  /** True only when the OS offers real protection (Linux `basic_text` counts as unavailable). */
  available(): boolean;
  protect(plain: Buffer): Buffer | Promise<Buffer>;
  unprotect(cipher: Buffer): Buffer | Promise<Buffer>;
}

export type Protection = 'kdf' | 'kdf+safestorage';

interface Header {
  v: number;
  kdf: KdfParams;
  protection: Protection;
  /** base64 of pack(sealed DEK) under KEK_pw; with safestorage: base64 of the OS-encrypted bytes of that blob. */
  dekPw: string;
  recSalt: string;
  dekRec: string;
  fails: number;
  failAt: number;
  createdAt: number;
}

export interface EntryFields {
  origin: string;
  title: string;
  username: string;
  password: string;
  notes: string;
}
export interface EntrySummary {
  id: string;
  origin: string;
  title: string;
  username: string;
  hasNotes: boolean;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}
export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  protection: Protection | null;
  /** Whether the OS key store is usable on this machine right now (shown in the UI). */
  osProtectionAvailable: boolean;
  entryCount: number | null;
  kdf: { N: number; r: number; p: number } | null;
}

export interface VaultServiceOptions {
  repo: VaultRepository;
  protector: KeyProtector;
  now?: () => number;
  /** Idle time before locking, in ms; 0 = never. Read at every (re)arm. */
  autoLockMs?: () => number;
  timers?: { set(fn: () => void, ms: number): unknown; clear(t: unknown): void };
  /** scrypt work factor for NEW vaults / password changes (defaults to D5). Existing vaults use their header. */
  kdf?: { N: number; r: number; p: number };
  /** Lowest N accepted when reading a header (tests lower it; production keeps MIN_KDF_N). */
  minN?: number;
}

const LIMITS = { title: 200, username: 320, password: 1024, notes: 10_000, origin: 300 };
const FREE_ATTEMPTS = 5;
const MAX_DELAY_S = 300;

const b64 = (b: Buffer): string => b.toString('base64');
const unb64 = (s: string): Buffer => Buffer.from(s, 'base64');

/**
 * DevVault core (main process only). Keys exist only in this object while unlocked and are zero-filled on lock.
 * Renderers receive summaries; passwords leave only through `reveal`, `secretForFill` or the explicit exports.
 */
export class VaultService {
  private readonly now: () => number;
  private readonly timers: NonNullable<VaultServiceOptions['timers']>;
  private dek: Buffer | null = null;
  private entryKey: Buffer | null = null;
  private indexKey: Buffer | null = null;
  private meta = new Map<string, EntrySummary>();
  private timer: unknown = null;
  private readonly lockListeners = new Set<(unlocked: boolean) => void>();
  private readonly dataListeners = new Set<() => void>();

  constructor(private readonly o: VaultServiceOptions) {
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as NodeJS.Timeout) };
  }

  // ---------------------------------------------------------------- status
  private header(): Header | null {
    const row = this.o.repo.getHeader();
    if (!row) return null;
    try {
      const h = JSON.parse(row.payload.toString('utf8')) as Header;
      if (h.v !== FORMAT_VERSION) throw new Error('version');
      validateKdf(h.kdf, this.o.minN ?? MIN_KDF_N);
      if (h.protection !== 'kdf' && h.protection !== 'kdf+safestorage') throw new Error('protection');
      return h;
    } catch {
      throw new VaultError('CORRUPT', 'The vault header is damaged or uses unsupported settings');
    }
  }

  private writeHeader(h: Header): void {
    this.o.repo.putHeader({ payload: Buffer.from(JSON.stringify(h), 'utf8'), formatVersion: FORMAT_VERSION });
  }

  get unlocked(): boolean {
    return this.dek !== null;
  }

  status(): VaultStatus {
    let h: Header | null = null;
    try {
      h = this.header();
    } catch {
      /* reported as initialized-but-unusable below */
    }
    const initialized = this.o.repo.getHeader() !== undefined;
    return {
      initialized,
      unlocked: this.unlocked,
      protection: h?.protection ?? null,
      osProtectionAvailable: this.o.protector.available(),
      entryCount: this.unlocked ? this.meta.size : null,
      kdf: h ? { N: h.kdf.N, r: h.kdf.r, p: h.kdf.p } : null,
    };
  }

  // ---------------------------------------------------------------- setup / unlock
  /** First-time setup. Returns the recovery key, which is shown ONCE and never stored. */
  async setup(masterPassword: string): Promise<{ recoveryKey: string }> {
    if (this.o.repo.getHeader()) throw new VaultError('ALREADY_INITIALIZED', 'The vault already exists');
    const problem = masterPasswordProblem(masterPassword);
    if (problem) throw new VaultError('WEAK_PASSWORD', problem);
    const dek = randomKey();
    const recovery = randomKey();
    try {
      const header = await this.buildHeader(masterPassword, dek, recovery, { fails: 0, failAt: 0, createdAt: this.now() });
      this.writeHeader(header);
      this.becomeUnlocked(Buffer.from(dek));
      return { recoveryKey: encodeRecoveryKey(recovery) };
    } finally {
      zero(dek, recovery);
    }
  }

  private async buildHeader(password: string, dek: Buffer, recovery: Buffer, base: Pick<Header, 'fails' | 'failAt' | 'createdAt'>): Promise<Header> {
    const kdf = newKdf(this.o.kdf ?? DEFAULT_KDF);
    const kek = await deriveKek(password, kdf, this.o.minN ?? MIN_KDF_N);
    const recSalt = randomBytes(16);
    const recKek = deriveRecoveryKek(recovery, recSalt);
    try {
      const { blob, protection } = await this.wrapForPassword(kek, dek);
      return {
        v: FORMAT_VERSION,
        kdf,
        protection,
        dekPw: blob,
        recSalt: b64(recSalt),
        dekRec: b64(pack(seal(recKek, dek, aad.wrapRecovery()))),
        ...base,
      };
    } finally {
      zero(kek, recKek);
    }
  }

  /** Wraps the DEK under the password KEK and, when the OS offers it, additionally under the OS key store. */
  private async wrapForPassword(kek: Buffer, dek: Buffer): Promise<{ blob: string; protection: Protection }> {
    const packed = pack(seal(kek, dek, aad.wrapPassword()));
    if (this.o.protector.available()) return { blob: b64(await this.o.protector.protect(packed)), protection: 'kdf+safestorage' };
    return { blob: b64(packed), protection: 'kdf' };
  }

  private async unwrapWithPassword(h: Header, password: string): Promise<Buffer> {
    this.checkRateLimit(h);
    let packed: Buffer;
    if (h.protection === 'kdf+safestorage') {
      if (!this.o.protector.available()) {
        throw new VaultError('DEVICE_KEY_UNAVAILABLE', 'This vault is protected by the key store of the computer it was created on, which is not available here. Unlock with your recovery key instead');
      }
      try {
        packed = await this.o.protector.unprotect(unb64(h.dekPw));
      } catch {
        throw new VaultError('DEVICE_KEY_UNAVAILABLE', 'The operating system could not unprotect the vault key (different Windows user or computer?). Unlock with your recovery key instead');
      }
    } else {
      packed = unb64(h.dekPw);
    }
    const kek = await deriveKek(password, h.kdf, this.o.minN ?? MIN_KDF_N);
    try {
      return open(kek, unpack(packed), aad.wrapPassword());
    } catch (err) {
      if (err instanceof CryptoError) {
        this.registerFailure(h);
        throw new VaultError('WRONG_PASSWORD', 'Wrong master password');
      }
      throw err;
    } finally {
      zero(kek);
    }
  }

  private checkRateLimit(h: Header): void {
    if (h.fails < FREE_ATTEMPTS) return;
    const delayS = Math.min(2 ** (h.fails - FREE_ATTEMPTS), MAX_DELAY_S);
    const waitMs = h.failAt + delayS * 1000 - this.now();
    if (waitMs > 0) throw new VaultError('RATE_LIMITED', `Too many wrong attempts. Try again in ${Math.ceil(waitMs / 1000)} seconds`);
  }

  private registerFailure(h: Header): void {
    this.writeHeader({ ...h, fails: h.fails + 1, failAt: this.now() });
  }

  private resetFailures(h: Header): void {
    if (h.fails !== 0) this.writeHeader({ ...h, fails: 0, failAt: 0 });
  }

  async unlock(masterPassword: string): Promise<void> {
    const h = this.header();
    if (!h) throw new VaultError('NOT_INITIALIZED', 'The vault has not been set up');
    const dek = await this.unwrapWithPassword(h, masterPassword);
    this.resetFailures(h);
    this.becomeUnlocked(dek);
  }

  /** Unlock with the recovery key and choose a NEW master password (the old one is gone). */
  async unlockWithRecovery(recoveryKeyText: string, newMasterPassword: string): Promise<void> {
    const h = this.header();
    if (!h) throw new VaultError('NOT_INITIALIZED', 'The vault has not been set up');
    const problem = masterPasswordProblem(newMasterPassword);
    if (problem) throw new VaultError('WEAK_PASSWORD', problem);
    this.checkRateLimit(h);
    const recovery = decodeRecoveryKey(recoveryKeyText);
    if (!recovery) throw new VaultError('WRONG_RECOVERY_KEY', 'That is not a valid recovery key');
    const recKek = deriveRecoveryKek(recovery, unb64(h.recSalt));
    let dek: Buffer;
    try {
      dek = open(recKek, unpack(unb64(h.dekRec)), aad.wrapRecovery());
    } catch {
      this.registerFailure(h);
      throw new VaultError('WRONG_RECOVERY_KEY', 'Wrong recovery key');
    } finally {
      zero(recKek);
    }
    try {
      // Re-wrap under the new password; the recovery key itself stays valid.
      const kdf = newKdf(this.o.kdf ?? DEFAULT_KDF);
      const kek = await deriveKek(newMasterPassword, kdf, this.o.minN ?? MIN_KDF_N);
      const { blob, protection } = await this.wrapForPassword(kek, dek);
      zero(kek);
      this.writeHeader({ ...h, kdf, protection, dekPw: blob, fails: 0, failAt: 0 });
      this.becomeUnlocked(Buffer.from(dek));
    } finally {
      zero(dek, recovery);
    }
  }

  async verifyMasterPassword(masterPassword: string): Promise<boolean> {
    const h = this.header();
    if (!h) throw new VaultError('NOT_INITIALIZED', 'The vault has not been set up');
    try {
      const dek = await this.unwrapWithPassword(h, masterPassword);
      zero(dek);
      this.resetFailures(h);
      return true;
    } catch (err) {
      if (err instanceof VaultError && err.code === 'WRONG_PASSWORD') return false;
      throw err;
    }
  }

  /** Re-wraps the DEK only (entries are not re-encrypted). */
  async changeMasterPassword(oldPassword: string, newPassword: string): Promise<void> {
    this.requireUnlocked();
    const h = this.header();
    if (!h) throw new VaultError('NOT_INITIALIZED', 'The vault has not been set up');
    const problem = masterPasswordProblem(newPassword);
    if (problem) throw new VaultError('WEAK_PASSWORD', problem);
    const dek = await this.unwrapWithPassword(h, oldPassword);
    try {
      const kdf = newKdf(this.o.kdf ?? DEFAULT_KDF);
      const kek = await deriveKek(newPassword, kdf, this.o.minN ?? MIN_KDF_N);
      const { blob, protection } = await this.wrapForPassword(kek, dek);
      zero(kek);
      this.writeHeader({ ...h, kdf, protection, dekPw: blob, fails: 0, failAt: 0 });
    } finally {
      zero(dek);
    }
  }

  /** Replaces the recovery key (the old one stops working). Needs the master password. Returns the new key text. */
  async regenerateRecoveryKey(masterPassword: string): Promise<{ recoveryKey: string }> {
    this.requireUnlocked();
    const h = this.header();
    if (!h) throw new VaultError('NOT_INITIALIZED', 'The vault has not been set up');
    const dek = await this.unwrapWithPassword(h, masterPassword);
    const recovery = randomKey();
    try {
      const recSalt = randomBytes(16);
      const recKek = deriveRecoveryKek(recovery, recSalt);
      const dekRec = b64(pack(seal(recKek, dek, aad.wrapRecovery())));
      zero(recKek);
      this.writeHeader({ ...h, recSalt: b64(recSalt), dekRec });
      return { recoveryKey: encodeRecoveryKey(recovery) };
    } finally {
      zero(dek, recovery);
    }
  }

  // ---------------------------------------------------------------- lock state
  private becomeUnlocked(dek: Buffer): void {
    this.lock(true);
    this.dek = dek;
    this.entryKey = deriveEntryKey(dek);
    this.indexKey = deriveIndexKey(dek);
    try {
      this.loadMeta();
    } catch (err) {
      this.lock();
      throw err;
    }
    this.arm();
    for (const l of this.lockListeners) l(true);
  }

  lock(silent = false): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const was = this.dek !== null;
    zero(this.dek, this.entryKey, this.indexKey);
    this.dek = this.entryKey = this.indexKey = null;
    this.meta.clear();
    if (was && !silent) for (const l of this.lockListeners) l(false);
  }

  /** Resets the idle timer. Call on every user-driven vault action. */
  touch(): void {
    if (this.unlocked) this.arm();
  }

  private arm(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const ms = this.o.autoLockMs?.() ?? 5 * 60_000;
    if (ms > 0) this.timer = this.timers.set(() => this.lock(), ms);
  }

  /** Re-reads the timeout setting (the user changed it). */
  rearm(): void {
    this.touch();
  }

  onLockChange(l: (unlocked: boolean) => void): () => void {
    this.lockListeners.add(l);
    return () => this.lockListeners.delete(l);
  }

  onDataChange(l: () => void): () => void {
    this.dataListeners.add(l);
    return () => this.dataListeners.delete(l);
  }

  private requireUnlocked(): { entryKey: Buffer; indexKey: Buffer } {
    if (!this.entryKey || !this.indexKey) throw new VaultError('LOCKED', 'The vault is locked');
    return { entryKey: this.entryKey, indexKey: this.indexKey };
  }

  // ---------------------------------------------------------------- entries
  private decryptRow(row: VaultEntryRow): EntryFields {
    const { entryKey } = this.requireUnlocked();
    try {
      const plain = open(entryKey, { nonce: row.nonce, ct: row.payload, tag: row.tag }, aad.entry(row.id));
      try {
        return JSON.parse(plain.toString('utf8')) as EntryFields;
      } finally {
        zero(plain);
      }
    } catch (err) {
      if (err instanceof CryptoError) throw new VaultError('CORRUPT', 'An entry failed its integrity check (damaged or tampered)');
      throw err;
    }
  }

  private summarize(row: VaultEntryRow, f: EntryFields): EntrySummary {
    return {
      id: row.id,
      origin: f.origin,
      title: f.title,
      username: f.username,
      hasNotes: f.notes.length > 0,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastUsedAt: row.lastUsedAt,
    };
  }

  private loadMeta(): void {
    this.meta.clear();
    for (const row of this.o.repo.listEntries()) {
      try {
        this.meta.set(row.id, this.summarize(row, this.decryptRow(row)));
      } catch (err) {
        // One damaged entry must not make the whole vault unusable; it is simply not listed.
        if (!(err instanceof VaultError && err.code === 'CORRUPT')) throw err;
      }
    }
  }

  private clean(f: Partial<EntryFields>, base?: EntryFields): EntryFields {
    const origin = parseOrigin(f.origin ?? base?.origin ?? '');
    if (!origin) throw new VaultError('INVALID', 'The website must be an http or https address');
    const out: EntryFields = {
      origin,
      title: (f.title ?? base?.title ?? '').trim().slice(0, LIMITS.title) || new URL(origin).hostname,
      username: (f.username ?? base?.username ?? '').slice(0, LIMITS.username),
      password: f.password ?? base?.password ?? '',
      notes: f.notes ?? base?.notes ?? '',
    };
    if (out.password.length === 0) throw new VaultError('INVALID', 'A password is required');
    if (out.password.length > LIMITS.password) throw new VaultError('INVALID', 'The password is too long');
    if (out.notes.length > LIMITS.notes) throw new VaultError('INVALID', 'The notes are too long');
    return out;
  }

  private writeEntry(id: string, f: EntryFields, createdAt?: number): VaultEntryRow {
    const { entryKey, indexKey } = this.requireUnlocked();
    const plain = Buffer.from(JSON.stringify(f), 'utf8');
    try {
      const s = seal(entryKey, plain, aad.entry(id));
      this.o.repo.putEntry({
        id,
        originHash: originHash(indexKey, f.origin),
        payload: s.ct,
        nonce: s.nonce,
        tag: s.tag,
        formatVersion: FORMAT_VERSION,
        ...(createdAt !== undefined ? { createdAt } : {}),
      });
    } finally {
      zero(plain);
    }
    const row = this.o.repo.getEntry(id) as VaultEntryRow;
    this.meta.set(id, this.summarize(row, f));
    return row;
  }

  private changed(): void {
    for (const l of this.dataListeners) l();
  }

  create(input: Partial<EntryFields> & { origin: string; password: string }): EntrySummary {
    this.requireUnlocked();
    this.touch();
    const id = newId(this.now());
    this.writeEntry(id, this.clean(input));
    this.changed();
    return this.meta.get(id) as EntrySummary;
  }

  update(id: string, patch: Partial<EntryFields>): EntrySummary {
    this.requireUnlocked();
    this.touch();
    const row = this.o.repo.getEntry(id);
    if (!row) throw new VaultError('NOT_FOUND', 'Entry not found');
    this.writeEntry(id, this.clean(patch, this.decryptRow(row)), row.createdAt);
    this.changed();
    return this.meta.get(id) as EntrySummary;
  }

  delete(id: string): void {
    this.requireUnlocked();
    this.touch();
    if (!this.o.repo.deleteEntry(id)) throw new VaultError('NOT_FOUND', 'Entry not found');
    this.meta.delete(id);
    this.changed();
  }

  list(): EntrySummary[] {
    this.requireUnlocked();
    this.touch();
    return [...this.meta.values()].sort((a, b) => a.title.localeCompare(b.title) || a.username.localeCompare(b.username));
  }

  /** Case-insensitive substring search over title, origin and username (never over passwords or notes). */
  search(text: string): EntrySummary[] {
    const q = text.trim().toLowerCase();
    const all = this.list();
    return q ? all.filter((e) => `${e.title}\n${e.origin}\n${e.username}`.toLowerCase().includes(q)) : all;
  }

  /** Entries whose origin is EXACTLY `origin`. */
  findForOrigin(origin: string): EntrySummary[] {
    this.requireUnlocked();
    return [...this.meta.values()].filter((e) => e.origin === origin);
  }

  /** The full record including password and notes (user clicked "reveal"/"edit"). */
  reveal(id: string): EntryFields {
    this.requireUnlocked();
    this.touch();
    const row = this.o.repo.getEntry(id);
    if (!row) throw new VaultError('NOT_FOUND', 'Entry not found');
    return this.decryptRow(row);
  }

  /** Credentials for an autofill / copy. Marks the entry as used. */
  secretForFill(id: string): { origin: string; username: string; password: string } {
    const f = this.reveal(id);
    this.o.repo.touchEntry(id);
    return { origin: f.origin, username: f.username, password: f.password };
  }

  /** Save-login: updates the password of the entry with the same origin + username, otherwise creates one. */
  upsertLogin(origin: string, username: string, password: string): { id: string; updated: boolean } {
    this.requireUnlocked();
    const o = parseOrigin(origin);
    if (!o || !isFillEligibleOrigin(o)) throw new VaultError('INVALID', 'Logins can only be saved for https sites (or local http)');
    const existing = this.findForOrigin(o).find((e) => e.username === username);
    if (existing) {
      this.update(existing.id, { password });
      return { id: existing.id, updated: true };
    }
    return { id: this.create({ origin: o, username, password, title: new URL(o).hostname }).id, updated: false };
  }

  /** True if an entry for exactly this origin + username + password already exists (skip the save prompt). */
  hasSameLogin(origin: string, username: string, password: string): boolean {
    const match = this.findForOrigin(origin).find((e) => e.username === username);
    return !!match && this.reveal(match.id).password === password;
  }

  // ---------------------------------------------------------------- import / export
  /** Adds parsed rows; identical origin+username+password rows are skipped. One logical batch. */
  importRows(rows: readonly ImportRow[]): { added: number; duplicates: number } {
    this.requireUnlocked();
    this.touch();
    let added = 0;
    let duplicates = 0;
    this.o.repo.transaction(() => {
      for (const r of rows) {
        if (this.hasSameLogin(r.origin, r.username, r.password)) {
          duplicates++;
          continue;
        }
        this.writeEntry(newId(this.now()), this.clean({ origin: r.origin, title: r.title, username: r.username, password: r.password, notes: r.notes }));
        added++;
      }
    });
    this.changed();
    return { added, duplicates };
  }

  private allRecords(): (EntryFields & { createdAt: number })[] {
    return this.o.repo.listEntries().map((row) => ({ ...this.decryptRow(row), createdAt: row.createdAt }));
  }

  /** Plaintext CSV (Chrome-style columns). Re-verifies the master password; the caller shows the warning first. */
  async exportCsv(masterPassword: string): Promise<string> {
    this.requireUnlocked();
    if (!(await this.verifyMasterPassword(masterPassword))) throw new VaultError('WRONG_PASSWORD', 'Wrong master password');
    this.touch();
    const rows = [['name', 'url', 'username', 'password', 'note'], ...this.allRecords().map((r) => [r.title, r.origin, r.username, r.password, r.notes])];
    return toCsv(rows);
  }

  /** Encrypted export: its own KDF header + AES-256-GCM under a SEPARATE export passphrase. */
  async exportEncrypted(masterPassword: string, passphrase: string): Promise<Buffer> {
    this.requireUnlocked();
    if (!(await this.verifyMasterPassword(masterPassword))) throw new VaultError('WRONG_PASSWORD', 'Wrong master password');
    const problem = masterPasswordProblem(passphrase);
    if (problem) throw new VaultError('WEAK_PASSWORD', problem.replace('master password', 'export passphrase'));
    this.touch();
    const kdf = newKdf(this.o.kdf ?? DEFAULT_KDF);
    const key = await deriveKek(passphrase, kdf, this.o.minN ?? MIN_KDF_N);
    const plain = Buffer.from(JSON.stringify({ entries: this.allRecords() }), 'utf8');
    try {
      const s = seal(key, plain, aad.exportFile());
      return Buffer.from(JSON.stringify({ format: 'devbrowser-vault-export', v: FORMAT_VERSION, kdf, nonce: b64(s.nonce), ct: b64(s.ct), tag: b64(s.tag) }), 'utf8');
    } finally {
      zero(key, plain);
    }
  }

  /** Reads an encrypted export and returns its rows (not yet imported). */
  async readEncryptedExport(file: Buffer, passphrase: string): Promise<ImportRow[]> {
    let doc: { format?: string; v?: number; kdf: KdfParams; nonce: string; ct: string; tag: string };
    try {
      doc = JSON.parse(file.toString('utf8')) as typeof doc;
    } catch {
      throw new VaultError('INVALID', 'This is not a DevBrowser vault export');
    }
    if (doc.format !== 'devbrowser-vault-export' || doc.v !== FORMAT_VERSION) throw new VaultError('INVALID', 'Unsupported export file');
    let key: Buffer;
    try {
      key = await deriveKek(passphrase, doc.kdf, this.o.minN ?? MIN_KDF_N);
    } catch {
      throw new VaultError('INVALID', 'Unsupported export file');
    }
    try {
      const plain = open(key, { nonce: unb64(doc.nonce), ct: unb64(doc.ct), tag: unb64(doc.tag) }, aad.exportFile());
      try {
        const parsed = JSON.parse(plain.toString('utf8')) as { entries: EntryFields[] };
        return parsed.entries.map((e) => ({ title: e.title, origin: e.origin, username: e.username, password: e.password, notes: e.notes }));
      } finally {
        zero(plain);
      }
    } catch (err) {
      if (err instanceof CryptoError) throw new VaultError('WRONG_PASSWORD', 'Wrong export passphrase, or the file was modified');
      throw err;
    } finally {
      zero(key);
    }
  }

  /** Deletes the vault header and every entry (forgotten password AND recovery key). Irreversible. */
  wipe(): void {
    this.lock();
    this.o.repo.wipe();
    this.changed();
  }
}
