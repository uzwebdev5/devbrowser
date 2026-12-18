import type { AddProfileParams, PsConnection } from '../../electron/main/vpn/commands';
import type { ProcessRunner, RunOptions, RunResult } from '../../electron/main/vpn/process-runner';
import type { MonitorTimers } from '../../electron/main/vpn/status-monitor';
import type { RasConnectOutcome, VpnSystemAdapter } from '../../electron/main/vpn/windows-ras-adapter';
import type { VpnProtocol } from '../../shared/vpn/types';

export const flush = async (n = 8): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};

/** Manual clock: nothing happens until `advance` is called. */
export class FakeTimers implements MonitorTimers {
  now = 0;
  private n = 0;
  private q: { id: number; at: number; fn: () => void }[] = [];
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.n;
    this.q.push({ id, at: this.now + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.q = this.q.filter((t) => t.id !== h);
  }
  pending(): number {
    return this.q.length;
  }
  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    for (;;) {
      this.q.sort((a, b) => a.at - b.at);
      const next = this.q[0];
      if (!next || next.at > target) break;
      this.q.shift();
      this.now = next.at;
      next.fn();
      await flush();
    }
    this.now = target;
    await flush();
  }
}

export interface RunCall {
  file: string;
  args: readonly string[];
  opts: RunOptions;
}

/** Records every process start; answers come from `respond`. No process is ever started. */
export class FakeRunner implements ProcessRunner {
  calls: RunCall[] = [];
  constructor(public respond: (c: RunCall) => Partial<RunResult> | Promise<Partial<RunResult>> = () => ({ code: 0 })) {}
  async run(file: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
    const call = { file, args, opts };
    this.calls.push(call);
    const r = await this.respond(call);
    return { code: 0, stdout: '', stderr: '', timedOut: false, aborted: false, spawnError: null, ...r };
  }
}

export const psOk = (data: unknown): Partial<RunResult> => ({ code: 0, stdout: JSON.stringify({ ok: true, data }) });
export const psErr = (error: string): Partial<RunResult> => ({ code: 0, stdout: JSON.stringify({ ok: false, error }) });

export function conn(name: string, status = 'Disconnected', over: Partial<PsConnection> = {}): PsConnection {
  return { name, server: 'vpn.example.org', tunnel: 'Sstp', auth: 'MSChapv2', encryption: 'Required', status, remember: false, splitTunneling: false, ...over };
}

/** In-memory stand-in for Windows' VPN profile store and rasdial, used only by tests. */
export class FakeSystem implements VpnSystemAdapter {
  supported = true;
  profiles = new Map<string, PsConnection>();
  status = new Map<string, string>();
  created: AddProfileParams[] = [];
  removed: string[] = [];
  connectCalls: { entry: string; username: string; password: string; protocol: VpnProtocol }[] = [];
  disconnectCalls: string[] = [];
  connectOutcome: () => Promise<RasConnectOutcome> | RasConnectOutcome = () => ({ ok: true });
  /** After a successful connect the OS reports this (tests set 'Disconnected' to simulate a lying rasdial). */
  statusAfterConnect = 'Connected';
  failCreate: string | null = null;
  failRemove: string | null = null;
  failList = false;
  disconnectResult: { ok: boolean; error: string | null } = { ok: true, error: null };
  keepConnectedOnDisconnect = false;

  async probe() {
    return { ok: true, error: null };
  }
  async listManaged(): Promise<PsConnection[]> {
    if (this.failList) throw new Error('list failed');
    return [...this.profiles.values()].map((p) => ({ ...p, status: this.status.get(p.name) ?? 'Disconnected' }));
  }
  async getConnection(entry: string): Promise<PsConnection | null> {
    const p = this.profiles.get(entry);
    return p ? { ...p, status: this.status.get(entry) ?? 'Disconnected' } : null;
  }
  async createProfile(p: AddProfileParams): Promise<PsConnection> {
    if (this.failCreate) throw Object.assign(new Error(this.failCreate), { name: 'VpnSystemError', kind: 'powershell' });
    this.created.push(p);
    const c = conn(p.name, 'Disconnected', { server: p.server });
    this.profiles.set(p.name, c);
    return c;
  }
  async removeProfile(entry: string): Promise<boolean> {
    if (this.failRemove) throw Object.assign(new Error(this.failRemove), { name: 'VpnSystemError', kind: 'powershell' });
    this.removed.push(entry);
    return this.profiles.delete(entry);
  }
  async connect(entry: string, username: string, password: string, o: { protocol: VpnProtocol; signal?: AbortSignal; timeoutMs: number }): Promise<RasConnectOutcome> {
    this.connectCalls.push({ entry, username, password, protocol: o.protocol });
    const out = await this.connectOutcome();
    if (out.ok) this.status.set(entry, this.statusAfterConnect);
    return out;
  }
  async disconnect(entry: string) {
    this.disconnectCalls.push(entry);
    if (!this.keepConnectedOnDisconnect) this.status.set(entry, 'Disconnected');
    return this.disconnectResult;
  }
}
