import type { Db } from '../connection';
import { AppError, guard } from '../errors';
import { newId } from '../ids';

export type VpnRowProtocol = 'l2tp' | 'sstp' | 'ikev2';
export type VpnRowSource = 'vpngate' | 'custom';

export interface VpnProfileConfig {
  auth: 'mschapv2' | 'chap' | 'pap' | 'eap';
  country?: string | null;
}

export interface VpnProfileRow {
  id: string;
  name: string;
  source: VpnRowSource;
  serverAddress: string;
  protocol: VpnRowProtocol;
  usernameEnc: Buffer | null;
  secretEnc: Buffer | null;
  config: VpnProfileConfig;
  systemEntryName: string;
  lastConnectedAt: number | null;
  createdAt: number;
}

export type NewVpnProfile = Omit<VpnProfileRow, 'id' | 'createdAt' | 'lastConnectedAt'>;

export interface VpnRepository {
  list(): VpnProfileRow[];
  get(id: string): VpnProfileRow | undefined;
  getByEntry(entry: string): VpnProfileRow | undefined;
  create(p: NewVpnProfile): VpnProfileRow;
  delete(id: string): void;
  touchConnected(id: string, at: number): void;
}

export class SqliteVpnRepository implements VpnRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  private row(r: Record<string, unknown>): VpnProfileRow {
    let config: VpnProfileConfig = { auth: 'mschapv2' };
    try {
      const c = JSON.parse((r['config_json'] as string | null) ?? '{}') as Partial<VpnProfileConfig>;
      config = { auth: c.auth === 'chap' || c.auth === 'pap' || c.auth === 'eap' ? c.auth : 'mschapv2', country: typeof c.country === 'string' ? c.country : null };
    } catch {
      /* keep defaults */
    }
    return {
      id: r['id'] as string,
      name: r['name'] as string,
      source: r['source'] as VpnRowSource,
      serverAddress: r['server_address'] as string,
      protocol: r['protocol'] as VpnRowProtocol,
      usernameEnc: r['username_enc'] ? Buffer.from(r['username_enc'] as Buffer) : null,
      secretEnc: r['secret_enc'] ? Buffer.from(r['secret_enc'] as Buffer) : null,
      config,
      systemEntryName: r['system_entry_name'] as string,
      lastConnectedAt: (r['last_connected_at'] as number | null) ?? null,
      createdAt: r['created_at'] as number,
    };
  }

  list(): VpnProfileRow[] {
    return guard(() => (this.db.prepare('SELECT * FROM vpn_profiles ORDER BY created_at, id').all() as Record<string, unknown>[]).map((r) => this.row(r)));
  }

  get(id: string): VpnProfileRow | undefined {
    return guard(() => {
      const r = this.db.prepare('SELECT * FROM vpn_profiles WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      return r ? this.row(r) : undefined;
    });
  }

  getByEntry(entry: string): VpnProfileRow | undefined {
    return guard(() => {
      const r = this.db.prepare('SELECT * FROM vpn_profiles WHERE system_entry_name = ?').get(entry) as Record<string, unknown> | undefined;
      return r ? this.row(r) : undefined;
    });
  }

  create(p: NewVpnProfile): VpnProfileRow {
    return guard(() => {
      const ts = this.now();
      const id = newId(ts);
      if (this.db.prepare('SELECT 1 FROM vpn_profiles WHERE name = ?').get(p.name)) throw new AppError('INVALID', 'A VPN profile with this name already exists.');
      this.db
        .prepare(
          `INSERT INTO vpn_profiles (id, name, provider_kind, source, server_address, protocol, username_enc, secret_enc, config_json, system_entry_name, created_at, updated_at)
           VALUES (?, ?, 'windows_ras', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, p.name, p.source, p.serverAddress, p.protocol, p.usernameEnc, p.secretEnc, JSON.stringify(p.config), p.systemEntryName, ts, ts);
      return this.get(id) as VpnProfileRow;
    });
  }

  delete(id: string): void {
    guard(() => this.db.prepare('DELETE FROM vpn_profiles WHERE id = ?').run(id));
  }

  touchConnected(id: string, at: number): void {
    guard(() => this.db.prepare('UPDATE vpn_profiles SET last_connected_at = ?, updated_at = ? WHERE id = ?').run(at, this.now(), id));
  }
}
