import type { Db } from '../connection';
import { guard } from '../errors';
import { newId } from '../ids';

export interface SettingsRepository {
  get(key: string, workspaceId?: string | null): unknown | undefined;
  set(key: string, value: unknown, workspaceId?: string | null): void;
  delete(key: string, workspaceId?: string | null): void;
  keys(workspaceId?: string | null): string[];
}

/** Raw key/value access. Keys and values are validated by SettingsService (shared/schemas/settings.ts), not here. */
export class SqliteSettingsRepository implements SettingsRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string, workspaceId: string | null = null): unknown | undefined {
    const row = this.db
      .prepare("SELECT value_json FROM browser_settings WHERE key = ? AND COALESCE(workspace_id, '') = ?")
      .get(key, workspaceId ?? '') as { value_json: string } | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.value_json);
    } catch {
      return undefined;
    }
  }

  set(key: string, value: unknown, workspaceId: string | null = null): void {
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error('Value is not JSON serializable');
    const ts = this.now();
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO browser_settings (id, workspace_id, key, value_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (COALESCE(workspace_id, ''), key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(newId(ts), workspaceId, key, json, ts, ts),
    );
  }

  delete(key: string, workspaceId: string | null = null): void {
    this.db.prepare("DELETE FROM browser_settings WHERE key = ? AND COALESCE(workspace_id, '') = ?").run(key, workspaceId ?? '');
  }

  keys(workspaceId: string | null = null): string[] {
    return (
      this.db.prepare("SELECT key FROM browser_settings WHERE COALESCE(workspace_id, '') = ? ORDER BY key").all(workspaceId ?? '') as {
        key: string;
      }[]
    ).map((r) => r.key);
  }
}
