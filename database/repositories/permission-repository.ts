import type { Db } from '../connection';
import { guard } from '../errors';
import { newId } from '../ids';
import { isPermissionKind, type PermissionKind, type PermissionSetting } from '../../shared/privacy/permissions';

export interface PermissionRecord {
  origin: string;
  permission: PermissionKind;
  setting: PermissionSetting;
  updatedAt: number;
}

/** Storage of per-origin decisions. SQLite for persistent sessions, memory for incognito (see permission-manager). */
export interface PermissionStore {
  get(origin: string, kind: PermissionKind): PermissionSetting | undefined;
  set(origin: string, kind: PermissionKind, setting: PermissionSetting): void;
  /** Removes one decision (back to "ask"). */
  delete(origin: string, kind: PermissionKind): void;
  deleteOrigin(origin: string): void;
  clearAll(): void;
  list(): PermissionRecord[];
}

export class MemoryPermissionStore implements PermissionStore {
  private readonly map = new Map<string, PermissionRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  private key(origin: string, kind: PermissionKind): string {
    return `${kind}\u0000${origin}`;
  }
  get(origin: string, kind: PermissionKind): PermissionSetting | undefined {
    return this.map.get(this.key(origin, kind))?.setting;
  }
  set(origin: string, kind: PermissionKind, setting: PermissionSetting): void {
    this.map.set(this.key(origin, kind), { origin, permission: kind, setting, updatedAt: this.now() });
  }
  delete(origin: string, kind: PermissionKind): void {
    this.map.delete(this.key(origin, kind));
  }
  deleteOrigin(origin: string): void {
    for (const [k, v] of this.map) if (v.origin === origin) this.map.delete(k);
  }
  clearAll(): void {
    this.map.clear();
  }
  list(): PermissionRecord[] {
    return [...this.map.values()].sort((a, b) => a.origin.localeCompare(b.origin) || a.permission.localeCompare(b.permission));
  }
}

interface Row {
  origin: string;
  permission: string;
  setting: PermissionSetting;
  updated_at: number;
}

export class SqlitePermissionRepository implements PermissionStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  get(origin: string, kind: PermissionKind): PermissionSetting | undefined {
    const r = this.db.prepare("SELECT setting FROM permissions WHERE origin = ? AND permission = ? AND workspace_id IS NULL").get(origin, kind) as
      | { setting: PermissionSetting }
      | undefined;
    return r?.setting;
  }

  set(origin: string, kind: PermissionKind, setting: PermissionSetting): void {
    const ts = this.now();
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO permissions (id, origin, workspace_id, permission, setting, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?)
           ON CONFLICT (COALESCE(workspace_id, ''), origin, permission) DO UPDATE SET setting = excluded.setting, updated_at = excluded.updated_at`,
        )
        .run(newId(ts), origin, kind, setting, ts, ts),
    );
  }

  delete(origin: string, kind: PermissionKind): void {
    this.db.prepare('DELETE FROM permissions WHERE origin = ? AND permission = ? AND workspace_id IS NULL').run(origin, kind);
  }

  deleteOrigin(origin: string): void {
    this.db.prepare('DELETE FROM permissions WHERE origin = ? AND workspace_id IS NULL').run(origin);
  }

  clearAll(): void {
    this.db.prepare('DELETE FROM permissions WHERE workspace_id IS NULL').run();
  }

  list(): PermissionRecord[] {
    return (this.db.prepare('SELECT origin, permission, setting, updated_at FROM permissions WHERE workspace_id IS NULL ORDER BY origin, permission').all() as Row[])
      .filter((r) => isPermissionKind(r.permission))
      .map((r) => ({ origin: r.origin, permission: r.permission as PermissionKind, setting: r.setting, updatedAt: r.updated_at }));
  }
}
