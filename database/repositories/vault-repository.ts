import type { Db } from '../connection';
import { guard } from '../errors';

/** Opaque stored header (JSON bytes; contains KDF parameters and WRAPPED keys only). */
export interface VaultHeaderRow {
  payload: Buffer;
  formatVersion: number;
}

export interface VaultEntryRow {
  id: string;
  originHash: Buffer | null;
  payload: Buffer;
  nonce: Buffer;
  tag: Buffer;
  formatVersion: number;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

export interface VaultRepository {
  getHeader(): VaultHeaderRow | undefined;
  /** Inserts or replaces the single header row. */
  putHeader(h: VaultHeaderRow): void;
  listEntries(): VaultEntryRow[];
  getEntry(id: string): VaultEntryRow | undefined;
  /** Insert or replace. */
  putEntry(e: Omit<VaultEntryRow, 'createdAt' | 'updatedAt' | 'lastUsedAt'> & { createdAt?: number; lastUsedAt?: number | null }): void;
  deleteEntry(id: string): boolean;
  touchEntry(id: string): void;
  /** Re-writes many entries and the header atomically (master-key rotation / import). */
  transaction<T>(fn: () => T): T;
  /** Removes the header and every entry (vault reset). */
  wipe(): void;
}

const HEADER_ID = 'vault-header';

export class SqliteVaultRepository implements VaultRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  getHeader(): VaultHeaderRow | undefined {
    const r = this.db.prepare("SELECT payload, format_version FROM password_vault WHERE kind = 'header'").get() as { payload: Buffer; format_version: number } | undefined;
    return r ? { payload: Buffer.from(r.payload), formatVersion: r.format_version } : undefined;
  }

  putHeader(h: VaultHeaderRow): void {
    const ts = this.now();
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO password_vault (id, kind, payload, format_version, created_at, updated_at) VALUES (?, 'header', ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, format_version = excluded.format_version, updated_at = excluded.updated_at`,
        )
        .run(HEADER_ID, h.payload, h.formatVersion, ts, ts),
    );
  }

  private map(r: Record<string, unknown>): VaultEntryRow {
    return {
      id: r['id'] as string,
      originHash: r['origin_hash'] ? Buffer.from(r['origin_hash'] as Buffer) : null,
      payload: Buffer.from(r['payload'] as Buffer),
      nonce: Buffer.from(r['nonce'] as Buffer),
      tag: Buffer.from(r['tag'] as Buffer),
      formatVersion: r['format_version'] as number,
      createdAt: r['created_at'] as number,
      updatedAt: r['updated_at'] as number,
      lastUsedAt: (r['last_used_at'] as number | null) ?? null,
    };
  }

  listEntries(): VaultEntryRow[] {
    return (this.db.prepare("SELECT * FROM password_vault WHERE kind = 'entry' ORDER BY created_at").all() as Record<string, unknown>[]).map((r) => this.map(r));
  }

  getEntry(id: string): VaultEntryRow | undefined {
    const r = this.db.prepare("SELECT * FROM password_vault WHERE kind = 'entry' AND id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.map(r) : undefined;
  }

  putEntry(e: Omit<VaultEntryRow, 'createdAt' | 'updatedAt' | 'lastUsedAt'> & { createdAt?: number; lastUsedAt?: number | null }): void {
    const ts = this.now();
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO password_vault (id, kind, origin_hash, payload, nonce, tag, format_version, created_at, updated_at, last_used_at)
           VALUES (?, 'entry', ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET origin_hash = excluded.origin_hash, payload = excluded.payload, nonce = excluded.nonce,
             tag = excluded.tag, format_version = excluded.format_version, updated_at = excluded.updated_at`,
        )
        .run(e.id, e.originHash, e.payload, e.nonce, e.tag, e.formatVersion, e.createdAt ?? ts, ts, e.lastUsedAt ?? null),
    );
  }

  deleteEntry(id: string): boolean {
    return this.db.prepare("DELETE FROM password_vault WHERE kind = 'entry' AND id = ?").run(id).changes > 0;
  }

  touchEntry(id: string): void {
    this.db.prepare('UPDATE password_vault SET last_used_at = ? WHERE id = ?').run(this.now(), id);
  }

  transaction<T>(fn: () => T): T {
    if (this.db.inTransaction) return fn();
    return this.db.transaction(fn).immediate();
  }

  wipe(): void {
    this.db.prepare('DELETE FROM password_vault').run();
  }
}
