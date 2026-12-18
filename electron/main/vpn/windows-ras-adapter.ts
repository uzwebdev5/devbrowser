import type { VpnProtocol } from '../../../shared/vpn/types';
import {
  buildPsAdd,
  buildPsGet,
  buildPsList,
  buildPsProbe,
  buildPsRemove,
  buildRasdialConnect,
  buildRasdialDisconnect,
  parsePsOutput,
  systemExecutables,
  toPsConnection,
  type AddProfileParams,
  type PsConnection,
  type PsInvocation,
} from './commands';
import type { ProcessRunner, RunResult } from './process-runner';
import { extractRasCode, mapRasError, type RasFailure } from './ras-errors';

export class VpnSystemError extends Error {
  constructor(
    message: string,
    readonly kind: 'unsupported' | 'powershell' | 'invalid' = 'powershell',
  ) {
    super(message);
    this.name = 'VpnSystemError';
  }
}

export type RasConnectOutcome = { ok: true } | { ok: false; cancelled: boolean; failure: RasFailure };

/** What the connection manager needs from the operating system. WindowsRasAdapter is the only real implementation. */
export interface VpnSystemAdapter {
  readonly supported: boolean;
  /** Checks that the VpnClient cmdlets exist (Windows PowerShell 5.1). */
  probe(): Promise<{ ok: boolean; error: string | null }>;
  listManaged(): Promise<PsConnection[]>;
  getConnection(entry: string): Promise<PsConnection | null>;
  createProfile(p: AddProfileParams): Promise<PsConnection>;
  removeProfile(entry: string): Promise<boolean>;
  connect(entry: string, username: string, password: string, opts: { protocol: VpnProtocol; signal?: AbortSignal; timeoutMs: number }): Promise<RasConnectOutcome>;
  disconnect(entry: string): Promise<{ ok: boolean; error: string | null }>;
}

export interface WindowsRasOptions {
  runner: ProcessRunner;
  platform?: NodeJS.Platform;
  systemRoot?: string;
  psTimeoutMs?: number;
}

/**
 * Windows RAS integration without native modules: per-user profiles through the built-in VpnClient cmdlets and
 * `rasdial.exe` for connect/disconnect. All process starts go through the injected ProcessRunner with argument arrays.
 * Only profiles named `DevBrowser - <id>` are ever read, created or removed.
 */
export class WindowsRasAdapter implements VpnSystemAdapter {
  private readonly runner: ProcessRunner;
  private readonly exe: { powershell: string; rasdial: string };
  private readonly psTimeoutMs: number;
  readonly supported: boolean;

  constructor(o: WindowsRasOptions) {
    this.runner = o.runner;
    this.supported = (o.platform ?? process.platform) === 'win32';
    this.exe = systemExecutables(o.systemRoot ?? process.env['SystemRoot'] ?? 'C:\\Windows');
    this.psTimeoutMs = o.psTimeoutMs ?? 45_000;
  }

  private requireSupported(): void {
    if (!this.supported) throw new VpnSystemError('DevVPN requires Windows.', 'unsupported');
  }

  private async ps<T>(inv: PsInvocation): Promise<T> {
    this.requireSupported();
    const r: RunResult = await this.runner.run(inv.file, inv.args, { stdin: inv.stdin, timeoutMs: this.psTimeoutMs });
    if (r.spawnError) throw new VpnSystemError('Windows PowerShell could not be started.');
    if (r.timedOut) throw new VpnSystemError('Windows PowerShell did not answer in time.');
    const out = parsePsOutput<T>(r.stdout);
    if (!out.ok) throw new VpnSystemError(out.error);
    return out.data;
  }

  async probe(): Promise<{ ok: boolean; error: string | null }> {
    if (!this.supported) return { ok: false, error: 'DevVPN requires Windows.' };
    try {
      await this.ps<{ cmdlets: string[] }>(buildPsProbe(this.exe));
      return { ok: true, error: null };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'unknown error' };
    }
  }

  async listManaged(): Promise<PsConnection[]> {
    const data = await this.ps<unknown>(buildPsList(this.exe));
    const arr = Array.isArray(data) ? data : data ? [data] : [];
    return arr.map(toPsConnection).filter((c): c is PsConnection => c !== null);
  }

  async getConnection(entry: string): Promise<PsConnection | null> {
    const inv = buildPsGet(this.exe, entry);
    if (!inv.ok) throw new VpnSystemError(inv.error, 'invalid');
    const data = await this.ps<unknown>(inv.value);
    return toPsConnection(data);
  }

  async createProfile(p: AddProfileParams): Promise<PsConnection> {
    const inv = buildPsAdd(this.exe, p);
    if (!inv.ok) throw new VpnSystemError(inv.error, 'invalid');
    const c = toPsConnection(await this.ps<unknown>(inv.value));
    if (!c) throw new VpnSystemError('Windows did not confirm that the profile was created.');
    return c;
  }

  async removeProfile(entry: string): Promise<boolean> {
    const inv = buildPsRemove(this.exe, entry);
    if (!inv.ok) throw new VpnSystemError(inv.error, 'invalid');
    const r = await this.ps<{ removed?: boolean }>(inv.value);
    return r?.removed === true;
  }

  async connect(entry: string, username: string, password: string, opts: { protocol: VpnProtocol; signal?: AbortSignal; timeoutMs: number }): Promise<RasConnectOutcome> {
    this.requireSupported();
    const inv = buildRasdialConnect(this.exe, entry, username, password);
    if (!inv.ok) return { ok: false, cancelled: false, failure: { reason: 'os_error', message: inv.error, hint: null, code: null } };
    const r = await this.runner.run(inv.value.file, inv.value.args, { timeoutMs: opts.timeoutMs, ...(opts.signal ? { signal: opts.signal } : {}) });
    if (r.aborted) {
      await this.disconnect(entry); // cancel: tear down whatever rasdial had started
      return { ok: false, cancelled: true, failure: { reason: 'user_cancelled', message: 'Connection cancelled.', hint: null, code: null } };
    }
    if (r.timedOut) {
      await this.disconnect(entry);
      return { ok: false, cancelled: false, failure: { reason: 'timeout', message: 'The server did not answer within a minute.', hint: 'Public servers are often overloaded. Try another one.', code: null } };
    }
    if (r.spawnError) return { ok: false, cancelled: false, failure: { reason: 'os_error', message: 'rasdial.exe could not be started.', hint: null, code: null } };
    if (r.code === 0) return { ok: true };
    // rasdial exits with the RAS error number; fall back to the number printed in its output. Argv is never echoed.
    const code = r.code !== null && r.code >= 600 ? r.code : extractRasCode(`${r.stdout}\n${r.stderr}`);
    return { ok: false, cancelled: false, failure: mapRasError(code, opts.protocol) };
  }

  async disconnect(entry: string): Promise<{ ok: boolean; error: string | null }> {
    this.requireSupported();
    const inv = buildRasdialDisconnect(this.exe, entry);
    if (!inv.ok) return { ok: false, error: inv.error };
    const r = await this.runner.run(inv.value.file, inv.value.args, { timeoutMs: 30_000 });
    if (r.spawnError) return { ok: false, error: 'rasdial.exe could not be started.' };
    if (r.timedOut) return { ok: false, error: 'Disconnecting timed out.' };
    return r.code === 0 ? { ok: true, error: null } : { ok: false, error: `Windows reported error ${r.code ?? 'unknown'} while disconnecting.` };
  }
}
