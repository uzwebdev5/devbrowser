import { VPN_LIMITS, type VpnPhase, type VpnProtocol, type VpnReason, type VpnStateDto, type VpnVerification } from '../../../shared/vpn/types';
import { normalizeStatus, type OsConnectionStatus } from './commands';
import type { VpnCredentials } from './provider';
import { evaluateVerification, type EchoResult } from './ip-check';
import type { RasFailure } from './ras-errors';
import { VpnStatusMonitor, realTimers, type MonitorTimers } from './status-monitor';
import type { VpnSystemAdapter } from './windows-ras-adapter';

/** Everything the manager needs to know about one profile (loaded fresh from the database for each attempt). */
export interface ConnectTarget {
  id: string;
  label: string;
  entry: string;
  server: string;
  protocol: VpnProtocol;
  openCredentials(): Promise<VpnCredentials>;
}

export interface ManagerDeps {
  system: VpnSystemAdapter;
  loadTarget(id: string): ConnectTarget | undefined;
  /** Fetches the public IP through the configured echo service. */
  fetchIp(): Promise<EchoResult>;
  settings: { verifyIp(): boolean; autoReconnect(): boolean };
  /** Drops idle sockets so the post-connect IP check cannot reuse a connection opened before the tunnel existed. */
  resetConnections?: () => Promise<void>;
  onConnected?: (profileId: string, at: number) => void;
  now?: () => number;
  timers?: MonitorTimers;
  monitorIntervalMs?: number;
  /** Waits before reconnect attempts 1..n. */
  reconnectDelaysMs?: readonly number[];
  connectTimeoutMs?: number;
  /** Delays between IP-check tries after connecting (the route and DNS need a moment). */
  verifyRetryDelaysMs?: readonly number[];
  log?: (m: string) => void;
}

export class VpnBusyError extends Error {
  constructor(message = 'A VPN operation is already in progress.') {
    super(message);
    this.name = 'VpnBusyError';
  }
}

interface Failure {
  reason: VpnReason;
  message: string;
  hint: string | null;
  rasError: number | null;
}

type EstablishResult = { ok: true } | { ok: false; cancelled: boolean; failure: Failure };

const NO_RETRY: ReadonlySet<VpnReason> = new Set<VpnReason>(['bad_credentials', 'profile_missing', 'key_store', 'not_windows']);

const idleState = (): VpnStateDto => ({
  phase: 'disconnected',
  reason: null,
  message: null,
  hint: null,
  rasError: null,
  profileId: null,
  profileLabel: null,
  serverAddress: null,
  protocol: null,
  connectedAt: null,
  verification: null,
  publicIp: null,
  previousIp: null,
  reconnectAttempt: 0,
  reconnectMax: VPN_LIMITS.reconnectMax,
});

/**
 * VPN state machine: disconnected -> connecting -> connected -> disconnecting -> disconnected, with reconnecting
 * (bounded, at most `reconnectMax` automatic tries) and error. Only the OS can make it "connected": after rasdial
 * succeeds it re-reads `Get-VpnConnection` and only then, optionally, compares the public IP. It never invents a tunnel.
 */
export class VpnConnectionManager {
  private st: VpnStateDto = idleState();
  private target: ConnectTarget | null = null;
  private baseline: EchoResult | null = null;
  private abort: AbortController | null = null;
  private busy = false;
  private userStopped = false;
  private monitor: VpnStatusMonitor | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly timers: MonitorTimers;
  private readonly delays: readonly number[];
  private readonly retryDelays: readonly number[];

  constructor(private readonly d: ManagerDeps) {
    this.now = d.now ?? Date.now;
    this.timers = d.timers ?? realTimers;
    this.delays = d.reconnectDelaysMs ?? [3000, 10_000, 30_000];
    this.retryDelays = d.verifyRetryDelaysMs ?? [500, 1500, 3000];
  }

  state(): VpnStateDto {
    return { ...this.st };
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private set(patch: Partial<VpnStateDto>): void {
    this.st = { ...this.st, ...patch };
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        /* a listener must never break the state machine */
      }
    }
  }

  private fail(f: Failure, phase: VpnPhase = 'error'): void {
    this.set({ phase, reason: f.reason, message: f.message, hint: f.hint, rasError: f.rasError, connectedAt: null, verification: null, publicIp: null, reconnectAttempt: 0 });
  }

  private toFailure(r: RasFailure): Failure {
    return { reason: r.reason, message: r.message, hint: r.hint, rasError: r.code };
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const h = this.timers.setTimeout(() => {
        signal.removeEventListener('abort', done);
        resolve();
      }, ms);
      const done = (): void => {
        this.timers.clearTimeout(h);
        resolve();
      };
      signal.addEventListener('abort', done, { once: true });
    });
  }

  // ---------- connect ----------
  /** Starts a connection to a profile. Resolves with the final state of this attempt (connected / error / disconnected). */
  async connect(profileId: string): Promise<VpnStateDto> {
    if (this.busy || (this.st.phase !== 'disconnected' && this.st.phase !== 'error')) throw new VpnBusyError();
    if (!this.d.system.supported) {
      this.fail({ reason: 'not_windows', message: 'DevVPN requires Windows.', hint: null, rasError: null });
      return this.state();
    }
    const target = this.d.loadTarget(profileId);
    if (!target) {
      this.fail({ reason: 'profile_missing', message: 'That VPN profile no longer exists.', hint: null, rasError: null });
      return this.state();
    }
    this.busy = true;
    this.userStopped = false;
    this.target = target;
    this.baseline = null;
    const ctl = new AbortController();
    this.abort = ctl;
    try {
      const r = await this.establish(target, ctl.signal, false);
      if (r.ok) return this.state();
      if (r.cancelled) this.set({ phase: 'disconnected', reason: 'user_cancelled', message: 'Connection cancelled.', hint: null, rasError: null, reconnectAttempt: 0 });
      else this.fail(r.failure);
      return this.state();
    } finally {
      this.busy = false;
      if (this.abort === ctl) this.abort = null;
    }
  }

  /**
   * One connection attempt: profile check, baseline IP, rasdial, OS status check, IP verification. On success the state is
   * `connected` and the monitor runs. On failure it returns the failure WITHOUT setting the final state (callers decide).
   */
  private async establish(t: ConnectTarget, signal: AbortSignal, auto: boolean): Promise<EstablishResult> {
    const cancelled: EstablishResult = { ok: false, cancelled: true, failure: { reason: 'user_cancelled', message: 'Connection cancelled.', hint: null, rasError: null } };
    this.monitor?.stop();
    this.set({
      phase: auto ? 'reconnecting' : 'connecting',
      ...(auto ? {} : { reason: null, message: null, hint: null, rasError: null, reconnectAttempt: 0 }),
      profileId: t.id,
      profileLabel: t.label,
      serverAddress: t.server,
      protocol: t.protocol,
      connectedAt: null,
      verification: null,
      publicIp: null,
      ...(auto ? {} : { previousIp: null }),
    });
    try {
      const existing = await this.d.system.getConnection(t.entry);
      if (signal.aborted) return cancelled;
      if (!existing) return { ok: false, cancelled: false, failure: { reason: 'profile_missing', message: 'The VPN profile is no longer in Windows.', hint: 'Delete this profile here and add it again.', rasError: null } };

      const verify = this.d.settings.verifyIp();
      if (verify && !auto) {
        this.baseline = await this.d.fetchIp();
        if (signal.aborted) return cancelled;
        this.set({ previousIp: this.baseline.ok ? this.baseline.ip : null });
      }

      let creds: VpnCredentials;
      try {
        creds = await t.openCredentials();
      } catch (e) {
        this.d.log?.(`vpn: credentials unavailable: ${e instanceof Error ? e.name : 'error'}`);
        return { ok: false, cancelled: false, failure: { reason: 'key_store', message: 'The saved credentials could not be read from the Windows key store.', hint: 'Delete the profile and add it again.', rasError: null } };
      }
      if (signal.aborted) return cancelled;

      const out = await this.d.system.connect(t.entry, creds.username, creds.password, { protocol: t.protocol, signal, timeoutMs: this.d.connectTimeoutMs ?? VPN_LIMITS.connectTimeoutMs });
      if (!out.ok) return out.cancelled ? cancelled : { ok: false, cancelled: false, failure: this.toFailure(out.failure) };
      if (signal.aborted) {
        await this.d.system.disconnect(t.entry);
        return cancelled;
      }

      // rasdial said "connected": do not believe it until Windows' own status agrees.
      const os = await this.d.system.getConnection(t.entry);
      if (!os || normalizeStatus(os.status) !== 'connected') {
        await this.d.system.disconnect(t.entry);
        return { ok: false, cancelled: false, failure: { reason: 'status_mismatch', message: 'The connection command finished, but Windows does not report the VPN as connected.', hint: 'Open Windows Settings > Network > VPN to see the profile state.', rasError: null } };
      }

      const connectedAt = this.now();
      let verification: VpnVerification = 'disabled';
      let publicIp: string | null = null;
      if (verify) {
        const after = await this.measureAfter(signal);
        if (signal.aborted) {
          await this.d.system.disconnect(t.entry);
          return cancelled;
        }
        verification = evaluateVerification({ enabled: true, before: this.baseline, after });
        publicIp = after.ok ? after.ip : null;
      }
      this.set({ phase: 'connected', reason: null, message: null, hint: null, rasError: null, connectedAt, verification, publicIp, reconnectAttempt: 0 });
      this.d.onConnected?.(t.id, connectedAt);
      this.startMonitor(t);
      return { ok: true };
    } catch (e) {
      this.d.log?.(`vpn: connect failed: ${e instanceof Error ? e.message : 'error'}`);
      return { ok: false, cancelled: false, failure: { reason: 'os_error', message: e instanceof Error ? e.message : 'Windows could not be asked about the VPN.', hint: null, rasError: null } };
    }
  }

  private async measureAfter(signal: AbortSignal): Promise<EchoResult> {
    try {
      await this.d.resetConnections?.();
    } catch {
      /* best effort */
    }
    let last: EchoResult = { ok: false, error: 'not measured' };
    for (let i = 0; i <= this.retryDelays.length; i++) {
      if (signal.aborted) return last;
      last = await this.d.fetchIp();
      if (last.ok) return last;
      const wait = this.retryDelays[i];
      if (wait !== undefined) await this.sleep(wait, signal);
    }
    return last;
  }

  // ---------- cancel / disconnect ----------
  /** Cancels a connection attempt or a pending automatic reconnect. */
  cancel(): void {
    if (this.abort && (this.st.phase === 'connecting' || this.st.phase === 'reconnecting')) {
      this.userStopped = true;
      this.abort.abort();
    }
  }

  async disconnect(): Promise<VpnStateDto> {
    const phase = this.st.phase;
    if (phase === 'connecting') {
      this.cancel();
      return this.state();
    }
    if (phase === 'disconnected') return this.state();
    if (phase === 'disconnecting') throw new VpnBusyError();
    const t = this.target;
    this.userStopped = true;
    this.abort?.abort();
    this.monitor?.stop();
    if (!t) {
      this.set({ ...idleState(), reason: 'user_disconnected' });
      return this.state();
    }
    this.set({ phase: 'disconnecting', message: null, hint: null });
    const r = await this.d.system.disconnect(t.entry);
    let still: OsConnectionStatus | null = null;
    try {
      const os = await this.d.system.getConnection(t.entry);
      still = os ? normalizeStatus(os.status) : 'disconnected';
    } catch {
      still = null;
    }
    if (still === 'connected' || (!r.ok && still === null)) {
      this.fail({ reason: 'os_error', message: r.error ?? 'Windows still reports the VPN as connected.', hint: 'Disconnect it in Windows Settings > Network > VPN.', rasError: null });
      this.startMonitor(t);
    } else {
      this.set({ ...idleState(), reason: 'user_disconnected', message: 'Disconnected.', previousIp: null });
    }
    return this.state();
  }

  /** "Reconnect" button after a drop or error: same profile, fresh baseline. */
  async reconnect(): Promise<VpnStateDto> {
    const id = this.st.profileId;
    if (!id) throw new VpnBusyError('There is no profile to reconnect.');
    return this.connect(id);
  }

  // ---------- monitoring, drops, bounded reconnect ----------
  private startMonitor(t: ConnectTarget): void {
    this.monitor?.stop();
    this.monitor = new VpnStatusMonitor({
      poll: async () => {
        const c = await this.d.system.getConnection(t.entry);
        return c ? normalizeStatus(c.status) : 'disconnected';
      },
      onStatus: (s) => this.onOsStatus(t, s),
      ...(this.d.monitorIntervalMs !== undefined ? { intervalMs: this.d.monitorIntervalMs } : {}),
      timers: this.timers,
    });
    this.monitor.start();
  }

  private onOsStatus(t: ConnectTarget, s: OsConnectionStatus | null): void {
    if (this.busy) return;
    const phase = this.st.phase;
    if (phase !== 'connected' && phase !== 'reconnecting') return;
    if (s === 'connected') {
      if (phase === 'reconnecting' && this.st.reconnectAttempt === 0) this.set({ phase: 'connected', reason: null, message: null, hint: null });
      return;
    }
    if (s === 'connecting') {
      // Windows itself is re-establishing (for example IKEv2 after a network change).
      if (phase === 'connected') this.set({ phase: 'reconnecting', reason: 'dropped', message: 'Windows is re-establishing the connection.', hint: null });
      return;
    }
    if (s === 'disconnected') void this.handleDrop(t);
  }

  private async handleDrop(t: ConnectTarget): Promise<void> {
    if (this.busy || this.userStopped) return;
    this.busy = true;
    this.monitor?.stop();
    const ctl = new AbortController();
    this.abort = ctl;
    try {
      const droppedMsg = 'The VPN connection was lost.';
      this.d.log?.('vpn: connection dropped');
      if (!this.d.settings.autoReconnect()) {
        this.fail({ reason: 'dropped', message: droppedMsg, hint: 'Choose Reconnect to try again.', rasError: null });
        return;
      }
      let last: Failure | null = null;
      for (let attempt = 1; attempt <= VPN_LIMITS.reconnectMax; attempt++) {
        this.set({ phase: 'reconnecting', reason: 'dropped', message: `${droppedMsg} Reconnecting (attempt ${attempt} of ${VPN_LIMITS.reconnectMax})...`, hint: null, reconnectAttempt: attempt, connectedAt: null, verification: null });
        await this.sleep(this.delays[Math.min(attempt - 1, this.delays.length - 1)] ?? 3000, ctl.signal);
        if (ctl.signal.aborted) break;
        const fresh = this.d.loadTarget(t.id) ?? t;
        const r = await this.establish(fresh, ctl.signal, true);
        if (r.ok) return;
        if (r.cancelled) break;
        last = r.failure;
        if (NO_RETRY.has(r.failure.reason)) break;
        this.set({ phase: 'reconnecting', reconnectAttempt: attempt });
      }
      if (ctl.signal.aborted) {
        this.set({ phase: 'disconnected', reason: 'user_cancelled', message: 'Reconnecting was cancelled.', hint: null, reconnectAttempt: 0, connectedAt: null, verification: null, publicIp: null });
        await this.d.system.disconnect(t.entry);
        return;
      }
      this.fail({ reason: 'dropped', message: `${droppedMsg} It could not be restored automatically${last ? `: ${last.message}` : '.'}`, hint: last?.hint ?? 'Choose Reconnect to try again, or pick another server.', rasError: last?.rasError ?? null });
    } finally {
      this.busy = false;
      if (this.abort === ctl) this.abort = null;
    }
  }

  // ---------- startup sync ----------
  /** If a DevBrowser profile is already connected at startup (the VPN outlives the app), show it truthfully. */
  async adoptExisting(): Promise<void> {
    if (!this.d.system.supported || this.st.phase !== 'disconnected') return;
    let list;
    try {
      list = await this.d.system.listManaged();
    } catch {
      return;
    }
    for (const c of list) {
      if (normalizeStatus(c.status) !== 'connected') continue;
      const id = this.findTargetIdByEntry(c.name);
      const t = id ? this.d.loadTarget(id) : undefined;
      if (!t) continue;
      this.target = t;
      this.set({ phase: 'connected', reason: null, message: null, hint: null, profileId: t.id, profileLabel: t.label, serverAddress: t.server, protocol: t.protocol, connectedAt: null, verification: 'no-baseline', publicIp: null, previousIp: null });
      this.startMonitor(t);
      return;
    }
  }

  private entryLookup: (entry: string) => string | undefined = () => undefined;
  /** Wired by the service: maps a Windows profile name back to our profile id. */
  setEntryLookup(fn: (entry: string) => string | undefined): void {
    this.entryLookup = fn;
  }
  private findTargetIdByEntry(entry: string): string | undefined {
    return this.entryLookup(entry);
  }

  /** Forgets everything about a deleted profile (the service disconnects first). */
  forget(profileId: string): void {
    if (this.st.profileId === profileId && (this.st.phase === 'disconnected' || this.st.phase === 'error')) {
      this.set({ ...idleState() });
      this.target = null;
    }
  }

  dispose(): void {
    this.monitor?.stop();
    this.abort?.abort();
    this.listeners.clear();
  }
}

